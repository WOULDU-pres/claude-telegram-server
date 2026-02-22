import { Input, Telegraf } from 'telegraf';
import { config } from './config.js';
import {
  createSession,
  incrementSessionMessageCount,
  sendMessage,
  sendMessageStream,
  getSessionInfo,
  listSessions,
  switchSession,
} from './claude.js';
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

const MAX_DOCUMENT_SIZE_BYTES = 256 * 1024;
const DOCUMENT_FETCH_TIMEOUT_MS = 15 * 1000;
const SUPPORTED_DOCUMENT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.mjs',
  '.cjs',
  '.py',
  '.java',
  '.go',
  '.rs',
  '.rb',
  '.php',
  '.sh',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.env',
  '.css',
  '.scss',
  '.html',
  '.xml',
  '.sql',
]);
const SUPPORTED_DOCUMENT_MIME_TYPES = new Set([
  'application/json',
  'application/xml',
  'application/javascript',
  'application/x-javascript',
  'application/x-yaml',
]);

function normalizeMimeType(rawMimeType) {
  return String(rawMimeType || '').split(';')[0].trim().toLowerCase();
}

function getFileExtension(fileName) {
  const lowerName = String(fileName || '').toLowerCase();
  const dotIndex = lowerName.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === lowerName.length - 1) return '';
  return lowerName.slice(dotIndex);
}

function isTextMimeType(mimeType) {
  return mimeType.startsWith('text/') || mimeType === 'application/octet-stream' || SUPPORTED_DOCUMENT_MIME_TYPES.has(mimeType);
}

function validateDocument(document, responseContentType = '') {
  const fileSize = Number(document?.file_size || 0);
  if (Number.isFinite(fileSize) && fileSize > MAX_DOCUMENT_SIZE_BYTES) {
    return `파일이 너무 큽니다. ${Math.floor(MAX_DOCUMENT_SIZE_BYTES / 1024)}KB 이하만 지원합니다.`;
  }

  const extension = getFileExtension(document?.file_name);
  if (extension && !SUPPORTED_DOCUMENT_EXTENSIONS.has(extension)) {
    return `지원되지 않는 파일 형식입니다 (${extension}).`;
  }

  const mimeCandidates = [document?.mime_type, responseContentType]
    .map(normalizeMimeType)
    .filter(Boolean);

  if (mimeCandidates.length > 0 && !mimeCandidates.some(isTextMimeType)) {
    return '텍스트 기반 문서만 처리할 수 있습니다.';
  }

  if (!extension && mimeCandidates.length === 0) {
    return '파일 형식을 확인할 수 없어 처리할 수 없습니다.';
  }

  return null;
}

function createTelegramFileUrl(filePath) {
  return `https://api.telegram.org/file/bot${config.botToken}/${filePath}`;
}

function extractRegexMatch(ctx) {
  if (!Array.isArray(ctx?.match)) return [];
  return ctx.match;
}

async function persistMessageCount(sessionInfo, chatId) {
  const targetChatId = chatId ?? sessionInfo?.chatId;
  if (targetChatId === undefined || targetChatId === null) return;
  try {
    await incrementSessionMessageCount(targetChatId, sessionInfo.sessionId);
  } catch (err) {
    console.error('Failed to persist message count:', err);
  }
}

async function downloadDocumentText(url, document) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), DOCUMENT_FETCH_TIMEOUT_MS);
  timeout.unref?.();

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`파일 다운로드 실패 (HTTP ${res.status})`);
    }

    const responseContentType = normalizeMimeType(res.headers.get('content-type'));
    const validationError = validateDocument(document, responseContentType);
    if (validationError) {
      throw new Error(validationError);
    }

    const contentLength = Number(res.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_DOCUMENT_SIZE_BYTES) {
      throw new Error(`파일이 너무 큽니다. ${Math.floor(MAX_DOCUMENT_SIZE_BYTES / 1024)}KB 이하만 지원합니다.`);
    }

    const contentBuffer = Buffer.from(await res.arrayBuffer());
    if (contentBuffer.length > MAX_DOCUMENT_SIZE_BYTES) {
      throw new Error(`파일이 너무 큽니다. ${Math.floor(MAX_DOCUMENT_SIZE_BYTES / 1024)}KB 이하만 지원합니다.`);
    }

    const content = contentBuffer.toString('utf8');
    if (!content.trim()) {
      throw new Error('파일 내용이 비어 있습니다.');
    }

    return content;
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(`파일 다운로드 시간이 ${Math.floor(DOCUMENT_FETCH_TIMEOUT_MS / 1000)}초를 초과했습니다.`);
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

function createChatQueueRunner() {
  const chatQueues = new Map();

  return async function runByChat(chatId, task) {
    const previous = chatQueues.get(chatId) ?? Promise.resolve();

    let releaseCurrent;
    const current = new Promise((resolve) => {
      releaseCurrent = resolve;
    });
    chatQueues.set(chatId, current);

    await previous.catch(() => {});

    try {
      return await task();
    } finally {
      if (chatQueues.get(chatId) === current) {
        chatQueues.delete(chatId);
      }
      releaseCurrent();
    }
  };
}

function createPhotoInput(buffer, fileName = `image-${Date.now()}.png`) {
  return Input.fromBuffer(buffer, fileName);
}

function createDocumentInput(buffer, fileName = `file-${Date.now()}.txt`) {
  return Input.fromBuffer(buffer, fileName);
}

export async function setupBot() {
  const bot = new Telegraf(config.botToken);
  const fullResponseChats = new Set();
  const runByChat = createChatQueueRunner();

  function isAllowed(chatId) {
    return chatId === config.allowedChatId;
  }

  bot.catch((err, ctx) => {
    const updateId = ctx?.update?.update_id ?? 'unknown';
    console.error(`[${new Date().toISOString()}] Bot error at update ${updateId}:`, err);
  });

  bot.hears(/^\/new(?:@\w+)?(.*)$/s, async (ctx) => {
    const chatId = ctx.chat?.id;
    if (chatId == null || !isAllowed(chatId)) return;
    const [, rawName = ''] = extractRegexMatch(ctx);
    const name = rawName.trim() || '기본';
    const session = await createSession(chatId, name);
    await ctx.telegram.sendMessage(chatId, `"${name}" 새 세션이 시작되었습니다.\nSession ID: ${session.sessionId}`);
  });

  bot.hears(/^\/project list(?:@\w+)?$/i, async (ctx) => {
    const chatId = ctx.chat?.id;
    if (chatId == null || !isAllowed(chatId)) return;
    const list = listSessions(chatId);
    if (list.length === 0) {
      return ctx.telegram.sendMessage(chatId, '저장된 세션이 없습니다. /new <이름> 으로 시작하세요.');
    }
    const active = getSessionInfo(chatId);
    const text = list.map(s =>
      `${s.sessionId === active?.sessionId ? '▶' : '  '} ${s.name} (메시지: ${s.messageCount})`
    ).join('\n');
    await ctx.telegram.sendMessage(chatId, `세션 목록:\n${text}`);
  });

  bot.hears(/^\/project switch(?:@\w+)?\s+(.+)$/s, async (ctx) => {
    const chatId = ctx.chat?.id;
    if (chatId == null || !isAllowed(chatId)) return;
    const [, rawName = ''] = extractRegexMatch(ctx);
    const name = rawName.trim();
    const session = await switchSession(chatId, name);
    if (!session) {
      return ctx.telegram.sendMessage(chatId, `"${name}" 세션을 찾을 수 없습니다.`);
    }
    await ctx.telegram.sendMessage(chatId, `"${name}" 세션으로 전환했습니다.`);
  });

  bot.hears(/^\/status(?:@\w+)?$/i, async (ctx) => {
    const chatId = ctx.chat?.id;
    if (chatId == null || !isAllowed(chatId)) return;
    const info = getSessionInfo(chatId);
    if (!info) {
      await ctx.telegram.sendMessage(chatId, '현재 활성 세션이 없습니다. 메시지를 보내면 자동으로 생성됩니다.');
    } else {
      await ctx.telegram.sendMessage(
        chatId,
        `세션 정보:\nID: ${info.sessionId}\n생성: ${info.createdAt}\n메시지 수: ${info.messageCount}`,
      );
    }
  });

  bot.hears(/^\/full(?:@\w+)?$/i, async (ctx) => {
    const chatId = ctx.chat?.id;
    if (chatId == null || !isAllowed(chatId)) return;
    fullResponseChats.add(chatId);
    await ctx.telegram.sendMessage(chatId, '다음 응답에 코드 블록이 포함됩니다.');
  });

  bot.hears(/^\/screenshot(?:@\w+)?\s+(.+)$/s, async (ctx) => {
    const chatId = ctx.chat?.id;
    if (chatId == null || !isAllowed(chatId)) return;
    const [, rawUrl = ''] = extractRegexMatch(ctx);
    const url = rawUrl.trim();
    const buffer = await captureScreenshot(url);
    if (buffer) {
      await ctx.telegram.sendPhoto(chatId, createPhotoInput(buffer, 'screenshot.png'));
    } else {
      await ctx.telegram.sendMessage(chatId, '스크린샷 캡처에 실패했습니다.');
    }
  });

  bot.on('document', async (ctx) => {
    const msg = ctx.message;
    const chatId = msg?.chat?.id;
    if (chatId == null || !isAllowed(chatId)) return;
    if (!msg.document?.file_id) return;

    const initialValidationError = validateDocument(msg.document);
    if (initialValidationError) {
      await ctx.telegram.sendMessage(chatId, `파일 처리 불가: ${initialValidationError}`);
      return;
    }

    await runByChat(chatId, async () => {
      const filename = msg.document.file_name || 'document.txt';
      const workingMsg = await ctx.telegram.sendMessage(chatId, `${filename} 처리 중...`);

      try {
        const file = await ctx.telegram.getFile(msg.document.file_id);
        if (!file?.file_path) {
          throw new Error('텔레그램 파일 경로를 확인할 수 없습니다.');
        }

        const mergedDocument = {
          ...msg.document,
          file_size: file.file_size ?? msg.document.file_size,
        };

        const metadataValidationError = validateDocument(mergedDocument);
        if (metadataValidationError) {
          throw new Error(metadataValidationError);
        }

        const url = createTelegramFileUrl(file.file_path);
        const content = await downloadDocumentText(url, mergedDocument);

        let sessionInfo = getSessionInfo(chatId);
        if (!sessionInfo) sessionInfo = await createSession(chatId);

        const prompt = `다음 파일을 받았습니다 (${filename}):\n\n${content}`;
        const response = await sendMessage(sessionInfo.sessionId, prompt);
        await persistMessageCount(sessionInfo, chatId);

        await ctx.telegram.deleteMessage(chatId, workingMsg.message_id).catch(() => {});
        const text = filterCodeBlocks(response).trim();
        await ctx.telegram.sendMessage(chatId, text || '파일을 처리했습니다.');
      } catch (err) {
        await ctx.telegram.deleteMessage(chatId, workingMsg.message_id).catch(() => {});
        const message = err?.message || '알 수 없는 오류';
        await ctx.telegram.sendMessage(chatId, `오류: ${message}`);
      }
    });
  });

  bot.on('text', async (ctx) => {
    const msg = ctx.message;
    const chatId = msg?.chat?.id;
    if (chatId == null || !isAllowed(chatId)) return;
    const text = msg?.text ?? '';
    if (!text || text.startsWith('/')) return;

    await runByChat(chatId, async () => {
      let sessionInfo = getSessionInfo(chatId);
      if (!sessionInfo) {
        sessionInfo = await createSession(chatId, '기본');
      }

      const workingMsg = await ctx.telegram.sendMessage(chatId, '작업 중...');
      console.log(`[${new Date().toISOString()}] Message from ${chatId}: ${text}`);

      try {
        let accumulated = '';
        let lastEdit = Date.now();
        const EDIT_INTERVAL = 1500;

        const includeFull = fullResponseChats.has(chatId);
        fullResponseChats.delete(chatId);

        for await (const chunk of sendMessageStream(sessionInfo.sessionId, text)) {
          accumulated += chunk;
          const now = Date.now();
          if (now - lastEdit > EDIT_INTERVAL && accumulated.trim()) {
            const preview = (includeFull ? accumulated : filterCodeBlocks(accumulated)).trim();
            if (preview) {
              await ctx.telegram.editMessageText(
                chatId,
                workingMsg.message_id,
                undefined,
                preview.slice(-3800),
              ).catch(() => {});
              lastEdit = now;
            }
          }
        }

        console.log(`[${new Date().toISOString()}] Claude response length: ${accumulated.length}`);
        await persistMessageCount(sessionInfo, chatId);

        if (config.devServerUrl && detectsFrontendChanges(accumulated)) {
          try {
            await ctx.telegram.sendMessage(chatId, '프론트엔드 변경 감지. 스크린샷 캡처 중...');
            const buffer = await captureScreenshot(config.devServerUrl);
            if (buffer) {
              await ctx.telegram.sendPhoto(
                chatId,
                createPhotoInput(buffer, 'auto-screenshot.png'),
                { caption: `${config.devServerUrl} - ${new Date().toLocaleTimeString()}` },
              );
            }
          } catch (err) {
            console.error('Auto screenshot failed:', err.message);
          }
        }

        const createdFiles = detectCreatedFiles(accumulated);
        for (const filePath of createdFiles.slice(0, 3)) {
          const buf = await readCreatedFile(filePath);
          if (buf) {
            const fileName = filePath.split('/').pop() || 'artifact.txt';
            await ctx.telegram.sendDocument(chatId, createDocumentInput(buf, fileName));
          }
        }

        const finalText = (includeFull ? accumulated : filterCodeBlocks(accumulated)).trim();

        await ctx.telegram.deleteMessage(chatId, workingMsg.message_id).catch(() => {});

        if (!finalText) {
          await ctx.telegram.sendMessage(chatId, '(코드만 있는 응답입니다. /full 로 전체 보기)');
        } else {
          const parts = splitMessage(finalText, config.maxMessageLength).filter(p => p.trim());
          for (const part of parts) {
            await ctx.telegram.sendMessage(chatId, part);
          }
        }
      } catch (err) {
        console.error('Message handling error:', err);
        await ctx.telegram.deleteMessage(chatId, workingMsg.message_id).catch(() => {});
        await ctx.telegram.sendMessage(chatId, `오류: ${err.message}`);
      }
    });
  });

  await bot.launch();

  return {
    bot,
    stopPolling() {
      bot.stop('stopPolling');
    },
  };
}
