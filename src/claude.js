import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from './config.js';

const execFileAsync = promisify(execFile);

const SESSIONS_FILE = join(process.cwd(), 'sessions.json');
const sessions = new Map();

export async function loadSessions() {
  try {
    const data = await readFile(SESSIONS_FILE, 'utf8');
    const parsed = JSON.parse(data);
    for (const [chatId, sessionInfo] of Object.entries(parsed)) {
      sessions.set(Number(chatId), sessionInfo);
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

export async function createSession(chatId) {
  const sessionId = crypto.randomUUID();
  const sessionInfo = {
    sessionId,
    chatId,
    createdAt: new Date().toISOString(),
    messageCount: 0,
  };
  sessions.set(chatId, sessionInfo);
  await saveSessions();
  return sessionInfo;
}

export async function sendMessage(sessionId, message) {
  try {
    const { stdout } = await execFileAsync(
      config.claudePath,
      ['-p', '--resume', sessionId, '--output-format', 'text', message],
      {
        timeout: 5 * 60 * 1000,
        cwd: config.workingDir,
        env: { ...process.env, CLAUDECODE: undefined },
      }
    );
    return stdout;
  } catch (err) {
    console.error('Claude execFile error:', err.message);
    return `Error: ${err.message}`;
  }
}

export function getSessionInfo(chatId) {
  return sessions.get(chatId) || null;
}
