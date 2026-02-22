import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from './config.js';

const SESSIONS_FILE = join(process.cwd(), 'sessions.json');
const sessions = new Map();

export async function loadSessions() {
  try {
    const data = await readFile(SESSIONS_FILE, 'utf8');
    const parsed = JSON.parse(data);
    for (const [key, sessionInfo] of Object.entries(parsed)) {
      sessions.set(key, sessionInfo);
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
    await writeFile(SESSIONS_FILE, JSON.stringify(obj, null, 2), 'utf8');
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

const MAX_RETRIES = 1;
const TIMEOUT_MS = 5 * 60 * 1000;

export async function* sendMessageStream(sessionId, message, retryCount = 0) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key === 'CLAUDECODE' || key.startsWith('CLAUDE_CODE')) {
      delete env[key];
    }
  }

  const child = spawn(
    config.claudePath,
    ['-p', '--session-id', sessionId, '--output-format', 'text', '--dangerously-skip-permissions', message],
    { cwd: config.workingDir, env }
  );

  const timeout = setTimeout(() => child.kill(), TIMEOUT_MS);
  let error = '';
  let spawnError = null;

  child.on('error', (err) => {
    spawnError = err;
    console.error('Claude spawn error:', err.message);
  });

  child.stderr.on('data', (chunk) => {
    error += chunk.toString();
    console.error('Claude stderr:', chunk.toString());
  });

  try {
    for await (const chunk of child.stdout) {
      yield chunk.toString();
    }

    if (spawnError) throw spawnError;

    const code = await new Promise((resolve) => child.on('close', resolve));
    clearTimeout(timeout);

    if (code !== 0 && retryCount < MAX_RETRIES) {
      console.log(`Retrying... (attempt ${retryCount + 1})`);
      yield* sendMessageStream(sessionId, message, retryCount + 1);
    } else if (code !== 0) {
      yield `\n오류 (exit ${code}): ${error.slice(0, 200)}`;
    }
  } catch (err) {
    clearTimeout(timeout);
    if (retryCount < MAX_RETRIES) {
      yield* sendMessageStream(sessionId, message, retryCount + 1);
    } else {
      yield `\n오류: ${err.message}`;
    }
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
