import TelegramBot from 'node-telegram-bot-api';
import { config } from './config.js';
import { createSession, sendMessage, sendMessageStream, getSessionInfo, listSessions, switchSession } from './claude.js';
import { captureScreenshot } from './screenshot.js';
import { detectCreatedFiles, readCreatedFile } from './fileHandler.js';

function detectsFrontendChanges(text) {
  return /\.(tsx?|jsx?|vue|svelte|css|scss|html)/.test(text);
}

export function filterCodeBlocks(text) {
  return text.replace(/```[\s\S]*?```/g, '').trim();
}

export function splitMessage(text, maxLen = 4096) {
  const parts = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let splitAt = remaining.lastIndexOf('\n', maxLen);
    if (splitAt <= 0) {
      splitAt = maxLen;
    }
    parts.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).trimStart();
  }
  if (remaining.length > 0) {
    parts.push(remaining);
  }
  return parts;
}

export function setupBot() {
  const bot = new TelegramBot(config.botToken, { polling: true });
  const fullResponseChats = new Set();

  bot.on('polling_error', (err) => {
    console.error(`[${new Date().toISOString()}] Polling error: ${err.message}`);
  });

  function isAllowed(chatId) {
    return chatId === config.allowedChatId;
  }

  bot.onText(/^\/new(.*)$/, async (msg, match) => {
    const chatId = msg.chat.id;
    if (!isAllowed(chatId)) return;
    const name = match[1].trim() || '기본';
    const session = await createSession(chatId, name);
    await bot.sendMessage(chatId, `"${name}" 새 세션이 시작되었습니다.\nSession ID: ${session.sessionId}`);
  });

  bot.onText(/^\/project list$/, async (msg) => {
    const chatId = msg.chat.id;
    if (!isAllowed(chatId)) return;
    const list = listSessions(chatId);
    if (list.length === 0) {
      return bot.sendMessage(chatId, '저장된 세션이 없습니다. /new <이름> 으로 시작하세요.');
    }
    const active = getSessionInfo(chatId);
    const text = list.map(s =>
      `${s.sessionId === active?.sessionId ? '▶' : '  '} ${s.name} (메시지: ${s.messageCount})`
    ).join('\n');
    await bot.sendMessage(chatId, `세션 목록:\n${text}`);
  });

  bot.onText(/^\/project switch (.+)$/, async (msg, match) => {
    const chatId = msg.chat.id;
    if (!isAllowed(chatId)) return;
    const name = match[1].trim();
    const session = await switchSession(chatId, name);
    if (!session) return bot.sendMessage(chatId, `"${name}" 세션을 찾을 수 없습니다.`);
    await bot.sendMessage(chatId, `"${name}" 세션으로 전환했습니다.`);
  });

  bot.onText(/^\/status$/, async (msg) => {
    const chatId = msg.chat.id;
    if (!isAllowed(chatId)) return;
    const info = getSessionInfo(chatId);
    if (!info) {
      await bot.sendMessage(chatId, '현재 활성 세션이 없습니다. 메시지를 보내면 자동으로 생성됩니다.');
    } else {
      await bot.sendMessage(
        chatId,
        `세션 정보:\nID: ${info.sessionId}\n생성: ${info.createdAt}\n메시지 수: ${info.messageCount}`
      );
    }
  });

  bot.onText(/^\/full$/, async (msg) => {
    const chatId = msg.chat.id;
    if (!isAllowed(chatId)) return;
    fullResponseChats.add(chatId);
    await bot.sendMessage(chatId, '다음 응답에 코드 블록이 포함됩니다.');
  });

  bot.onText(/^\/screenshot (.+)$/, async (msg, match) => {
    const chatId = msg.chat.id;
    if (!isAllowed(chatId)) return;
    const url = match[1].trim();
    const buffer = await captureScreenshot(url);
    if (buffer) {
      await bot.sendPhoto(chatId, buffer);
    } else {
      await bot.sendMessage(chatId, '스크린샷 캡처에 실패했습니다.');
    }
  });


  bot.on('document', async (msg) => {
    const chatId = msg.chat.id;
    if (!isAllowed(chatId)) return;

    const file = await bot.getFile(msg.document.file_id);
    const url = `https://api.telegram.org/file/bot${config.botToken}/${file.file_path}`;
    const res = await fetch(url);
    const content = await res.text();
    const filename = msg.document.file_name;

    let sessionInfo = getSessionInfo(chatId);
    if (!sessionInfo) sessionInfo = await createSession(chatId);

    const prompt = `다음 파일을 받았습니다 (${filename}):\n\n${content}`;
    const workingMsg = await bot.sendMessage(chatId, `${filename} 처리 중...`);

    try {
      const response = await sendMessage(sessionInfo.sessionId, prompt);
      await bot.deleteMessage(chatId, workingMsg.message_id).catch(() => {});
      const text = filterCodeBlocks(response).trim();
      await bot.sendMessage(chatId, text || '파일을 처리했습니다.');
    } catch (err) {
      await bot.deleteMessage(chatId, workingMsg.message_id).catch(() => {});
      await bot.sendMessage(chatId, `오류: ${err.message}`);
    }
  });

  bot.on('message', async (msg) => {
    const chatId = msg.chat.id;
    if (!isAllowed(chatId)) return;
    if (msg.text && msg.text.startsWith('/')) return;
    if (!msg.text) return;

    let sessionInfo = getSessionInfo(chatId);
    if (!sessionInfo) {
      sessionInfo = await createSession(chatId, '기본');
    }

    const workingMsg = await bot.sendMessage(chatId, '작업 중...');
    console.log(`[${new Date().toISOString()}] Message from ${chatId}: ${msg.text}`);

    try {
      let accumulated = '';
      let lastEdit = Date.now();
      const EDIT_INTERVAL = 1500;

      const includeFull = fullResponseChats.has(chatId);
      fullResponseChats.delete(chatId);

      for await (const chunk of sendMessageStream(sessionInfo.sessionId, msg.text)) {
        accumulated += chunk;
        const now = Date.now();
        if (now - lastEdit > EDIT_INTERVAL && accumulated.trim()) {
          const preview = (includeFull ? accumulated : filterCodeBlocks(accumulated)).trim();
          if (preview) {
            await bot.editMessageText(preview.slice(-3800), {
              chat_id: chatId,
              message_id: workingMsg.message_id,
            }).catch(() => {});
            lastEdit = now;
          }
        }
      }

      console.log(`[${new Date().toISOString()}] Claude response length: ${accumulated.length}`);
      sessionInfo.messageCount = (sessionInfo.messageCount || 0) + 1;

      if (config.devServerUrl && detectsFrontendChanges(accumulated)) {
        try {
          await bot.sendMessage(chatId, '프론트엔드 변경 감지. 스크린샷 캡처 중...');
          const buffer = await captureScreenshot(config.devServerUrl);
          if (buffer) {
            await bot.sendPhoto(chatId, buffer, { caption: `${config.devServerUrl} - ${new Date().toLocaleTimeString()}` });
          }
        } catch (err) {
          console.error('Auto screenshot failed:', err.message);
        }
      }

      const createdFiles = detectCreatedFiles(accumulated);
      for (const filePath of createdFiles.slice(0, 3)) {
        const buf = await readCreatedFile(filePath);
        if (buf) {
          await bot.sendDocument(chatId, buf, {}, { filename: filePath.split('/').pop() });
        }
      }

      const finalText = (includeFull ? accumulated : filterCodeBlocks(accumulated)).trim();

      await bot.deleteMessage(chatId, workingMsg.message_id).catch(() => {});

      if (!finalText) {
        await bot.sendMessage(chatId, '(코드만 있는 응답입니다. /full 로 전체 보기)');
      } else {
        const parts = splitMessage(finalText, config.maxMessageLength).filter(p => p.trim());
        for (const part of parts) {
          await bot.sendMessage(chatId, part);
        }
      }
    } catch (err) {
      console.error('Message handling error:', err);
      await bot.deleteMessage(chatId, workingMsg.message_id).catch(() => {});
      await bot.sendMessage(chatId, `오류: ${err.message}`);
    }
  });

  return bot;
}
