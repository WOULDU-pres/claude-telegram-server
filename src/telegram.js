import TelegramBot from 'node-telegram-bot-api';
import { config } from './config.js';
import { createSession, sendMessageStream, getSessionInfo } from './claude.js';
import { captureScreenshot } from './screenshot.js';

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

  function isAllowed(chatId) {
    return chatId === config.allowedChatId;
  }

  bot.onText(/^\/new$/, async (msg) => {
    const chatId = msg.chat.id;
    if (!isAllowed(chatId)) return;
    const session = await createSession(chatId);
    await bot.sendMessage(chatId, `새 세션이 시작되었습니다.\nSession ID: ${session.sessionId}`);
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

  bot.on('message', async (msg) => {
    const chatId = msg.chat.id;
    if (!isAllowed(chatId)) return;
    if (msg.text && msg.text.startsWith('/')) return;
    if (!msg.text) return;

    let sessionInfo = getSessionInfo(chatId);
    if (!sessionInfo) {
      sessionInfo = await createSession(chatId);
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
