import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

function uniqueImport(modulePath) {
  const url = new URL(modulePath, import.meta.url);
  return import(`${url.href}?t=${Date.now()}-${Math.random()}`);
}

test('buildClaudeArgs enables stream-json verbose output', async () => {
  process.env.BOT_TOKEN = 'test-token';
  process.env.ALLOWED_CHAT_ID = '123';

  const { buildClaudeArgs } = await uniqueImport('../src/claude.js');
  const args = buildClaudeArgs('session-1', 'hello', true);

  assert.ok(args.includes('--output-format'));
  assert.ok(args.includes('stream-json'));
  assert.ok(args.includes('--verbose'));
});

test('incrementSessionMessageCount keeps duplicate session entries in sync', () => {
  const claudeModuleUrl = pathToFileURL(fileURLToPath(new URL('../src/claude.js', import.meta.url))).href;

  const script = `
    import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
    import { tmpdir } from 'node:os';
    import { join } from 'node:path';
    import { chdir } from 'node:process';

    const dir = await mkdtemp(join(tmpdir(), 'claude-session-sync-'));
    chdir(dir);

    process.env.BOT_TOKEN = 'test-token';
    process.env.ALLOWED_CHAT_ID = '123';

    const seeded = {
      "123:active": {
        "sessionId": "session-abc",
        "chatId": 123,
        "name": "기본",
        "createdAt": "2026-02-22T00:00:00.000Z",
        "messageCount": 1
      },
      "123:기본": {
        "sessionId": "session-abc",
        "chatId": 123,
        "name": "기본",
        "createdAt": "2026-02-22T00:00:00.000Z",
        "messageCount": 4
      }
    };

    await writeFile('sessions.json', JSON.stringify(seeded, null, 2), 'utf8');

    const claude = await import(${JSON.stringify(claudeModuleUrl)});
    await claude.loadSessions();
    await claude.incrementSessionMessageCount(123, 'session-abc');

    const saved = JSON.parse(await readFile('sessions.json', 'utf8'));
    console.log(JSON.stringify({
      active: saved['123:active']?.messageCount,
      named: saved['123:기본']?.messageCount
    }));
  `;

  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: process.env,
  });

  assert.equal(result.status, 0, result.stderr);

  const parsed = JSON.parse(result.stdout.trim());
  assert.equal(parsed.active, 5);
  assert.equal(parsed.named, 5);
});
