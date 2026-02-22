import { config } from './config.js';
import { loadSessions, saveSessions } from './claude.js';
import { setupBot } from './telegram.js';

async function main() {
  await loadSessions();

  const bot = await setupBot();

  async function shutdown(signal) {
    console.log(`Received ${signal}, saving sessions and shutting down...`);
    await saveSessions();
    bot.stopPolling();
    process.exit(0);
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  console.log('Bot started. Allowed chat ID:', config.allowedChatId);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
