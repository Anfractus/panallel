// Tests for the terminal app's own logic (no service needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from '../packages/tui/dist/commands.js';
import { formatCost } from '../packages/protocol/dist/index.js';

test('Commands are parsed', () => {
  assert.deepEqual(parseCommand('/think off'), { kind: 'thinking', value: false });
  assert.deepEqual(parseCommand('/Login ChatGPT'), { kind: 'login' });
  assert.deepEqual(parseCommand('/effort high'), { kind: 'effort', value: 'high' });
  assert.deepEqual(parseCommand('/key openai'), { kind: 'key', provider: 'openai' });
  assert.deepEqual(parseCommand('/key claude'), { kind: 'key', provider: 'claude' });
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
