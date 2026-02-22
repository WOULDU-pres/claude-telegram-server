import 'dotenv/config';

function requireEnv(name) {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`${name} environment variable is required`);
  }
  return value.trim();
}

export function parseAllowedChatId(rawValue) {
  const normalized = String(rawValue ?? '').trim();
  if (!/^-?\d+$/.test(normalized)) {
    throw new Error('ALLOWED_CHAT_ID must be a valid integer');
  }

  const parsed = Number(normalized);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error('ALLOWED_CHAT_ID is outside the safe integer range');
  }

  return parsed;
}

const botToken = requireEnv('BOT_TOKEN');
const allowedChatId = parseAllowedChatId(requireEnv('ALLOWED_CHAT_ID'));

export const config = {
  botToken,
  allowedChatId,
  claudePath: process.env.CLAUDE_PATH || 'claude',
  workingDir: process.env.WORKING_DIR || process.env.HOME,
  maxMessageLength: 4096,
  devServerUrl: process.env.DEV_SERVER_URL || null,
};
