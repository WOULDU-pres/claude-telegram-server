import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

function uniqueImport(modulePath) {
  const url = new URL(modulePath, import.meta.url);
  return import(`${url.href}?t=${Date.now()}-${Math.random()}`);
}

test('readCreatedFile only reads files inside WORKING_DIR', async () => {
  const workingDir = await mkdtemp(join(tmpdir(), 'claude-telegram-filehandler-'));
  await writeFile(join(workingDir, 'safe.txt'), 'ok', 'utf8');

  process.env.BOT_TOKEN = 'test-token';
  process.env.ALLOWED_CHAT_ID = '123';
  process.env.WORKING_DIR = workingDir;

  const { readCreatedFile, resolveSafeWorkingPath } = await uniqueImport('../src/fileHandler.js');

  const safe = await readCreatedFile('safe.txt');
  assert.equal(safe?.toString('utf8'), 'ok');

  assert.equal(resolveSafeWorkingPath('../safe.txt'), null);
  assert.equal(resolveSafeWorkingPath('..\\safe.txt'), null);
  assert.equal(resolveSafeWorkingPath('/etc/passwd'), null);
  assert.equal(resolveSafeWorkingPath('C:\\Windows\\system.ini'), null);
  assert.equal(await readCreatedFile('../safe.txt'), null);
});
