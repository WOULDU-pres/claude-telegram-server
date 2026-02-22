import assert from 'node:assert/strict';
import test from 'node:test';

function uniqueImport(modulePath) {
  const url = new URL(modulePath, import.meta.url);
  return import(`${url.href}?t=${Date.now()}-${Math.random()}`);
}

test('splitMessage preserves content while respecting max length', async () => {
  process.env.BOT_TOKEN = 'test-token';
  process.env.ALLOWED_CHAT_ID = '1';

  const { splitMessage } = await uniqueImport('../src/telegram.js');

  const input = 'line1\nline2\nline3\nline4';
  const parts = splitMessage(input, 10);

  assert.deepEqual(parts, ['line1', 'line2', 'line3', 'line4']);
  assert.equal(parts.join('\n'), input);
});

test('filterCodeBlocks removes fenced code blocks', async () => {
  process.env.BOT_TOKEN = 'test-token';
  process.env.ALLOWED_CHAT_ID = '1';

  const { filterCodeBlocks } = await uniqueImport('../src/telegram.js');

  const input = 'before\n```js\nconsole.log(1);\n```\nafter';
  assert.equal(filterCodeBlocks(input), 'before\n\nafter');
});

test('splitMessage hard-splits long text without newlines', async () => {
  process.env.BOT_TOKEN = 'test-token';
  process.env.ALLOWED_CHAT_ID = '1';

  const { splitMessage } = await uniqueImport('../src/telegram.js');

  const parts = splitMessage('abcdefghij', 4);
  assert.deepEqual(parts, ['abcd', 'efgh', 'ij']);
});
