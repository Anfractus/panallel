// Tests for the terminal app's own logic (no service needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from '../packages/tui/dist/commands.js';
import { findExtension, formatCost, providerLook } from '../packages/protocol/dist/index.js';

test('Commands are parsed', () => {
  assert.deepEqual(parseCommand('/think off'), { kind: 'thinking', value: false });
  assert.deepEqual(parseCommand('/Login ChatGPT'), { kind: 'login', name: 'chatgpt' });
  assert.deepEqual(parseCommand('/login'), { kind: 'login', name: undefined });
  assert.deepEqual(parseCommand('/logout chatgpt'), { kind: 'logout', name: 'chatgpt' });
  assert.equal(parseCommand('/login chatgpt now').kind, 'error');
  assert.deepEqual(parseCommand('/effort high'), { kind: 'effort', value: 'high' });
  assert.deepEqual(parseCommand('/key openai'), { kind: 'key', name: 'openai' });
  assert.deepEqual(parseCommand('/key Anfractus.Claude'), { kind: 'key', name: 'anfractus.claude' });
  assert.equal(parseCommand('/key').kind, 'error');
  assert.deepEqual(parseCommand('/extensions'), { kind: 'extensions', action: 'list' });
  assert.deepEqual(parseCommand('/ext list'), { kind: 'extensions', action: 'list' });
  assert.deepEqual(parseCommand('/extensions add "C:\\My Extensions\\echo"'), { kind: 'extensions', action: 'add', path: 'C:\\My Extensions\\echo' });
  assert.deepEqual(parseCommand('/extensions add ~/ext/Echo'), { kind: 'extensions', action: 'add', path: '~/ext/Echo' });
  assert.deepEqual(parseCommand('/extensions remove Echo'), { kind: 'extensions', action: 'remove', name: 'echo' });
  assert.equal(parseCommand('/extensions remove').kind, 'error');
  assert.equal(parseCommand('/extensions add').kind, 'error');
  assert.equal(parseCommand('/extensions update').kind, 'error');
  assert.deepEqual(parseCommand('/system Be brief.  Use lists.'), { kind: 'system', text: 'Be brief.  Use lists.' });
  assert.deepEqual(parseCommand('/currency eur 0,92'), { kind: 'currency', value: { code: 'EUR', rate: 0.92 } });
  assert.deepEqual(parseCommand('/currency off'), { kind: 'currency', value: null });
  assert.equal(parseCommand('/currency XYZ1 2').kind, 'error');
  assert.equal(parseCommand('/effort extreme').kind, 'error');
  assert.deepEqual(parseCommand('/terminal'), { kind: 'terminal' });
  assert.deepEqual(parseCommand('/term'), { kind: 'terminal' });
  assert.deepEqual(parseCommand('/terminal VPS'), { kind: 'terminal', machine: 'vps' });
  assert.deepEqual(parseCommand('/terminal local'), { kind: 'terminal' });
  assert.equal(parseCommand('/terminal -oProxyCommand=x').kind, 'error');
  assert.equal(parseCommand('/terminal vps extra').kind, 'error');
  assert.equal(parseCommand('hello'), undefined);
  assert.equal(parseCommand('/unknown').kind, 'error');
});

test('Costs can also be shown in a local currency', () => {
  assert.equal(formatCost(0.5), '$0.500');
  assert.equal(formatCost(0.5, { code: 'EUR', rate: 0.9 }), '$0.500 (€0.45)');
  assert.equal(formatCost(0.0002, { code: 'EUR', rate: 0.92 }), '$0.0002 (€0.0002)');
});

test('Commands find an extension by its id, its short name or the name it shows', () => {
  const look = (id, name, mark) => ({ id, name, mark, status: { configured: false } });
  const list = [look('anfractus.openai', 'OpenAI', 'O'), look('someone.openai-proxy', 'My Proxy', 'P')];
  assert.equal(findExtension(list, 'anfractus.openai')?.id, 'anfractus.openai');
  assert.equal(findExtension(list, 'OpenAI')?.id, 'anfractus.openai');
  assert.equal(findExtension(list, ' openai-proxy ')?.id, 'someone.openai-proxy');
  assert.equal(findExtension(list, 'my proxy')?.id, 'someone.openai-proxy');
  assert.equal(findExtension(list, 'claude'), undefined);
  // Chats from before extensions still show their provider's name.
  assert.deepEqual(providerLook('anfractus.deepseek', []), { name: 'DeepSeek', mark: 'D' });
  assert.equal(providerLook('someone.gone', []).name, 'gone');
});
