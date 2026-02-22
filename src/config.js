import 'dotenv/config';

if (!process.env.BOT_TOKEN) {
  throw new Error('BOT_TOKEN environment variable is required');
}

if (!process.env.ALLOWED_CHAT_ID) {
  throw new Error('ALLOWED_CHAT_ID environment variable is required');
}

export const config = {
  botToken: process.env.BOT_TOKEN,
  allowedChatId: Number(process.env.ALLOWED_CHAT_ID),
  claudePath: process.env.CLAUDE_PATH || 'claude',
  workingDir: process.env.WORKING_DIR || process.env.HOME,
  maxMessageLength: 4096,
  devServerUrl: process.env.DEV_SERVER_URL || null,
};
