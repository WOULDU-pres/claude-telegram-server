import { spawn } from 'node:child_process';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from './config.js';

const SESSIONS_FILE = join(process.cwd(), 'sessions.json');
const SESSIONS_TMP_FILE = `${SESSIONS_FILE}.tmp`;
const sessions = new Map();
const sessionLocks = new Map();

export async function loadSessions() {
  try {
    const data = await readFile(SESSIONS_FILE, 'utf8');
    const parsed = JSON.parse(data);
    sessions.clear();

    const canonicalBySessionId = new Map();
    for (const [key, sessionInfo] of Object.entries(parsed)) {
      if (!sessionInfo || typeof sessionInfo !== 'object') {
        continue;
      }

      const sessionId = typeof sessionInfo.sessionId === 'string' ? sessionInfo.sessionId : null;
      if (!sessionId) {
        sessions.set(key, sessionInfo);
        continue;
      }

      let canonical = canonicalBySessionId.get(sessionId);
      if (!canonical) {
        canonical = {
          ...sessionInfo,
          messageCount: Number.isFinite(sessionInfo.messageCount) ? sessionInfo.messageCount : 0,
        };
        canonicalBySessionId.set(sessionId, canonical);
      } else {
        canonical.messageCount = Math.max(
          Number.isFinite(canonical.messageCount) ? canonical.messageCount : 0,
          Number.isFinite(sessionInfo.messageCount) ? sessionInfo.messageCount : 0,
        );
      }

      sessions.set(key, canonical);
    }
  } catch (err) {
    if (err.code !== 'ENOENT') {
      console.error('Failed to load sessions:', err.message);
    }
  }
}

export async function saveSessions() {
  try {
    const obj = Object.fromEntries(sessions.entries());
    const serialized = JSON.stringify(obj, null, 2);
    await writeFile(SESSIONS_TMP_FILE, serialized, 'utf8');
    await rename(SESSIONS_TMP_FILE, SESSIONS_FILE);
  } catch (err) {
    console.error('Failed to save sessions:', err.message);
  }
}

export async function createSession(chatId, name = '기본') {
  const sessionId = crypto.randomUUID();
  const sessionInfo = {
    sessionId,
    chatId,
    name,
    createdAt: new Date().toISOString(),
    messageCount: 0,
  };
  sessions.set(`${chatId}:active`, sessionInfo);
  sessions.set(`${chatId}:${name}`, sessionInfo);
  await saveSessions();
  return sessionInfo;
}

export function listSessions(chatId) {
  const result = [];
  for (const [key, info] of sessions.entries()) {
    if (key.startsWith(`${chatId}:`) && !key.endsWith(':active')) {
      result.push(info);
    }
  }
  return result;
}

export async function switchSession(chatId, name) {
  const session = sessions.get(`${chatId}:${name}`);
  if (!session) return null;
  sessions.set(`${chatId}:active`, session);
  await saveSessions();
  return session;
}

export async function incrementSessionMessageCount(chatId, sessionId) {
  const matchedEntries = [];
  for (const [key, info] of sessions.entries()) {
    if (!key.startsWith(`${chatId}:`)) continue;
    if (info?.sessionId !== sessionId) continue;
    matchedEntries.push(info);
  }

  if (matchedEntries.length === 0) {
    return null;
  }

  const currentCount = matchedEntries.reduce((max, sessionInfo) => {
    const count = Number.isFinite(sessionInfo.messageCount) ? sessionInfo.messageCount : 0;
    return Math.max(max, count);
  }, 0);

  const nextCount = currentCount + 1;
  for (const sessionInfo of matchedEntries) {
    sessionInfo.messageCount = nextCount;
  }

  await saveSessions();
  return nextCount;
}

const MAX_RETRIES = 1;
const TIMEOUT_MS = 90 * 1000;
const INACTIVITY_TIMEOUT_MS = 20 * 1000;
const RESUME_IN_USE_RETRIES = 1;
const RESUME_RETRY_DELAY_MS = 600;
const NO_CONVERSATION_RE = /No conversation found with session ID/i;
const SESSION_IN_USE_RE = /Session ID .* is already in use/i;
const RESUME_SESSION_ERROR_RE = /(?:resume|session(?:\s+id)?).*(?:failed|invalid|error|not found|expired|timeout|timed out)/i;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireSessionLock(sessionId) {
  const previous = sessionLocks.get(sessionId) ?? Promise.resolve();

  let releaseCurrent;
  const current = new Promise((resolve) => {
    releaseCurrent = resolve;
  });
  sessionLocks.set(sessionId, current);

  await previous.catch(() => {});

  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (sessionLocks.get(sessionId) === current) {
      sessionLocks.delete(sessionId);
    }
    releaseCurrent();
  };
}

export function buildClaudeArgs(sessionId, message, useResume) {
  return [
    '-p',
    useResume ? '--resume' : '--session-id',
    sessionId,
    '--output-format',
    'stream-json',
    '--verbose',
    '--dangerously-skip-permissions',
    message,
  ];
}

function extractDeltaChunks(event) {
  const chunks = [];

  if (typeof event?.delta === 'string') chunks.push(event.delta);
  if (typeof event?.delta?.text === 'string') chunks.push(event.delta.text);
  if (typeof event?.text_delta === 'string') chunks.push(event.text_delta);
  if (typeof event?.chunk?.text === 'string') chunks.push(event.chunk.text);
  if (typeof event?.content_block_delta?.delta?.text === 'string') chunks.push(event.content_block_delta.delta.text);
  if (typeof event?.text === 'string' && /delta|chunk/i.test(event?.type || '')) chunks.push(event.text);

  return chunks.filter(Boolean);
}

function extractFallbackText(event) {
  if (typeof event?.text === 'string' && event.text.trim()) {
    return event.text;
  }

  const content = event?.message?.content ?? event?.content;
  if (!Array.isArray(content)) return '';

  return content
    .filter((item) => item?.type === 'text' && typeof item.text === 'string')
    .map((item) => item.text)
    .join('');
}

function parseStructuredLine(line, parserState, structuredErrors) {
  const trimmed = line.trim();
  if (!trimmed) return [];

  try {
    const event = JSON.parse(trimmed);

    if (event?.type === 'error' && typeof event?.message === 'string') {
      structuredErrors.push(event.message);
    }
    if (typeof event?.error === 'string') {
      structuredErrors.push(event.error);
    }

    const deltaChunks = extractDeltaChunks(event);
    if (deltaChunks.length > 0) {
      parserState.sawDelta = true;
      return deltaChunks;
    }

    if (!parserState.sawDelta) {
      const fallback = extractFallbackText(event);
      if (fallback && fallback !== parserState.lastFallback) {
        parserState.lastFallback = fallback;
        return [fallback];
      }
    }

    return [];
  } catch {
    if (NO_CONVERSATION_RE.test(trimmed) || SESSION_IN_USE_RE.test(trimmed)) {
      structuredErrors.push(trimmed);
      return [];
    }
    return [line + '\n'];
  }
}

export function shouldFallbackToSessionId(useResume, result, combinedError, inUseRetryCount = 0) {
  if (!useResume) return false;

  if (NO_CONVERSATION_RE.test(combinedError)) {
    return true;
  }

  if (SESSION_IN_USE_RE.test(combinedError) && inUseRetryCount >= RESUME_IN_USE_RETRIES) {
    return true;
  }

  if (RESUME_SESSION_ERROR_RE.test(combinedError)) {
    return true;
  }

  if (!result.didYieldOutput) {
    return true;
  }

  return result.inactivityTimeoutHit || result.timedOut;
}

async function* runClaudeAttempt(sessionId, message, useResume) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key === 'CLAUDECODE' || key.startsWith('CLAUDE_CODE')) {
      delete env[key];
    }
  }

  const child = spawn(
    config.claudePath,
    buildClaudeArgs(sessionId, message, useResume),
    { cwd: config.workingDir, env }
  );
  child.stdin?.on('error', () => {});
  child.stdin?.end();

  let stderr = '';
  let stdoutText = '';
  let spawnError = null;
  let caughtError = null;
  let killedForTimeout = false;
  let killedForInactivity = false;
  let stdoutBuffer = '';
  let didYieldOutput = false;
  const structuredErrors = [];
  const parserState = { sawDelta: false, lastFallback: '' };

  const closePromise = new Promise((resolve) => {
    child.once('close', (code, signal) => resolve({ type: 'close', code, signal }));
  });
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ type: 'exit', code, signal }));
  });
  const spawnErrorPromise = new Promise((resolve) => {
    child.once('error', (err) => {
      spawnError = err;
      console.error('Claude spawn error:', err.message);
      resolve({ type: 'spawn_error', error: err });
    });
  });

  let timeoutTimer;
  const timeoutPromise = new Promise((resolve) => {
    timeoutTimer = setTimeout(() => {
      killedForTimeout = true;
      child.kill();
      resolve({ type: 'timeout' });
    }, TIMEOUT_MS);
    timeoutTimer.unref?.();
  });

  let inactivityTimer;
  const resetInactivityTimer = () => {
    clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(() => {
      killedForInactivity = true;
      child.kill();
    }, INACTIVITY_TIMEOUT_MS);
    inactivityTimer.unref?.();
  };
  resetInactivityTimer();

  child.stderr.on('data', (chunk) => {
    resetInactivityTimer();
    const text = chunk.toString();
    stderr += text;
    console.error('Claude stderr:', text);
  });

  const parsedChunkQueue = [];
  let queueWaiter = null;
  let stdoutClosed = false;

  const wakeQueue = () => {
    if (queueWaiter) {
      queueWaiter();
      queueWaiter = null;
    }
  };

  const enqueueParsedLine = (line) => {
    for (const parsedChunk of parseStructuredLine(line, parserState, structuredErrors)) {
      parsedChunkQueue.push(parsedChunk);
    }
    wakeQueue();
  };

  const flushStdoutBuffer = () => {
    if (stdoutBuffer.trim()) {
      enqueueParsedLine(stdoutBuffer);
    }
    stdoutBuffer = '';
  };

  const closeStdout = () => {
    if (stdoutClosed) return;
    stdoutClosed = true;
    flushStdoutBuffer();
    wakeQueue();
  };

  child.stdout.on('data', (chunk) => {
    resetInactivityTimer();
    const chunkText = chunk.toString();
    stdoutText += chunkText;
    stdoutBuffer += chunkText;

    let newlineIdx;
    while ((newlineIdx = stdoutBuffer.indexOf('\n')) !== -1) {
      const line = stdoutBuffer.slice(0, newlineIdx);
      stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
      enqueueParsedLine(line);
    }
  });

  child.stdout.on('error', (err) => {
    caughtError = err;
    closeStdout();
  });

  child.stdout.on('end', closeStdout);
  child.on('close', closeStdout);

  const processSettledPromise = Promise.race([
    closePromise,
    exitPromise,
    spawnErrorPromise,
    timeoutPromise,
  ]).then((outcome) => {
    closeStdout();
    return outcome;
  });

  try {
    while (!stdoutClosed || parsedChunkQueue.length > 0) {
      if (parsedChunkQueue.length === 0) {
        await Promise.race([
          new Promise((resolve) => {
            queueWaiter = resolve;
          }),
          processSettledPromise,
        ]);
        continue;
      }

      didYieldOutput = true;
      yield parsedChunkQueue.shift();
    }

    const outcome = await processSettledPromise;
    const closeResult = await Promise.race([
      closePromise,
      delay(1500).then(() => null),
    ]);

    if (killedForTimeout) {
      structuredErrors.push(`Claude timeout after ${Math.floor(TIMEOUT_MS / 1000)}s`);
    }
    if (killedForInactivity) {
      structuredErrors.push(`No Claude output for ${Math.floor(INACTIVITY_TIMEOUT_MS / 1000)}s`);
    }

    return {
      code: closeResult?.code ?? outcome?.code ?? null,
      stderr,
      spawnError,
      caughtError,
      timedOut: killedForTimeout,
      inactivityTimeoutHit: killedForInactivity,
      structuredErrorText: structuredErrors.join('\n'),
      stdoutText,
      didYieldOutput,
    };
  } finally {
    clearTimeout(timeoutTimer);
    clearTimeout(inactivityTimer);
  }
}

export async function* sendMessageStream(sessionId, message, retryCount = 0) {
  const releaseLock = await acquireSessionLock(sessionId);
  let useResume = true;
  let usedSessionIdFallback = false;
  let generalRetryCount = retryCount;
  let inUseRetryCount = 0;

  try {
    while (true) {
      const result = yield* runClaudeAttempt(sessionId, message, useResume);
      const combinedError = [result.stderr, result.structuredErrorText, result.stdoutText]
        .filter(Boolean)
        .join('\n');

      const canRetryResumeInUse = useResume
        && SESSION_IN_USE_RE.test(combinedError)
        && inUseRetryCount < RESUME_IN_USE_RETRIES;

      if (canRetryResumeInUse) {
        inUseRetryCount += 1;
        await delay(RESUME_RETRY_DELAY_MS * inUseRetryCount);
        useResume = true;
        continue;
      }

      if (!usedSessionIdFallback && shouldFallbackToSessionId(useResume, result, combinedError, inUseRetryCount)) {
        usedSessionIdFallback = true;
        useResume = false;
        continue;
      }

      if (!result.spawnError && !result.caughtError && result.code === 0) {
        return;
      }

      if (result.inactivityTimeoutHit || result.timedOut) {
        const messageText = result.inactivityTimeoutHit
          ? `Claude 출력이 ${Math.floor(INACTIVITY_TIMEOUT_MS / 1000)}초 이상 없어 중단되었습니다.`
          : `Claude 응답이 ${Math.floor(TIMEOUT_MS / 1000)}초를 초과해 중단되었습니다.`;
        yield `\n오류: ${messageText}`;
        return;
      }

      if (generalRetryCount < MAX_RETRIES) {
        generalRetryCount += 1;
        await delay(300);
        useResume = !usedSessionIdFallback;
        continue;
      }

      const messageText = result.caughtError?.message
        || result.spawnError?.message
        || combinedError
        || `Claude exited with code ${result.code}`;

      yield `\n오류: ${messageText.slice(0, 300)}`;
      return;
    }
  } finally {
    releaseLock();
  }
}

export async function sendMessage(sessionId, message) {
  let result = '';
  for await (const chunk of sendMessageStream(sessionId, message)) {
    result += chunk;
  }
  return result;
}

export function getSessionInfo(chatId) {
  return sessions.get(`${chatId}:active`) || null;
}
