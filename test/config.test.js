import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));

function importConfigWithEnv(allowedChatId) {
  return spawnSync(
    process.execPath,
    ['--input-type=module', '-e', "import './src/config.js';"],
    {
      cwd: projectRoot,
      env: {
        ...process.env,
        BOT_TOKEN: 'test-token',
        ALLOWED_CHAT_ID: allowedChatId,
      },
      encoding: 'utf8',
    },
  );
}

test('config fails fast when ALLOWED_CHAT_ID is not an integer', () => {
  const result = importConfigWithEnv('not-a-number');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /ALLOWED_CHAT_ID must be a valid integer/);
});

test('config loads when ALLOWED_CHAT_ID is a valid integer', () => {
  const result = importConfigWithEnv('-123456789');
  assert.equal(result.status, 0);
});
