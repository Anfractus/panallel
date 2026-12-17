// Tests for finding math in a reply before its markdown is read: which
// delimiters count, what is left alone (code, prices, escapes), and that the
// result reads back as code spans, inside a table too. Formulas are also run
// through KaTeX, which draws them in the desktop window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import katex from 'katex';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { DISPLAY_MATH, INLINE_MATH, markMath, mathOf } from '../packages/client/dist/chat/math.js';

/** The formulas markdown finds in a reply, in order. */
function formulas(reply) {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markMath(reply));
  const found = [];
  const walk = (node) => {
    if (node.type === 'inlineCode') {
      const math = mathOf(node.value);
      if (math) found.push(math);
    }
    for (const child of node.children ?? []) walk(child);
  };
  walk(tree);
  return found;
}

const inline = (tex) => ({ tex, display: false });
const display = (tex) => ({ tex, display: true });

test('finds math between each kind of delimiter', () => {
  const reply = [
    'A power series:',
    '',
    '\\[ \\sum_{n=0}^{+\\infty} a_n x^n \\]',
    '',
    'where \\(a_n\\) are numbers and $x$ is real.',
    '',
    '$$',
    'e^{i\\pi} + 1 = 0',
    '$$',
  ].join('\n');
  assert.deepEqual(formulas(reply), [
    display('\\sum_{n=0}^{+\\infty} a_n x^n'),
    inline('a_n'),
    inline('x'),
    display('e^{i\\pi} + 1 = 0'),
  ]);
});

test('keeps the rest of the reply as it was', () => {
  const marked = markMath('Before \\(x\\) after, and **bold**.');
  assert.equal(marked, `Before \`${INLINE_MATH}x${INLINE_MATH}\` after, and **bold**.`);
  assert.equal(markMath('No math here.\n\n- one\n- two'), 'No math here.\n\n- one\n- two');
});

test('leaves prices alone', () => {
  for (const text of [
    'It costs $5 and $10.',
    'Between $5 and $10 a month.',
    'A $ sign on its own, and another $ here.',
    'Pay $3.50 now',
    '$100',
  ]) {
    assert.equal(markMath(text), text, text);
  }
  // A digit right after the closing $ means it was a price.
  assert.equal(markMath('from $a to $5'), 'from $a to $5');
});

test('leaves code alone', () => {
  const reply = [
    'Run `echo $HOME and $PATH` first.',
    '',
    '```sh',
    'echo "$x$" \\[ y \\]',
    '```',
    '',
    '~~~',
    '$$ not math $$',
    '~~~',
    '',
    '````md',
    '```',
    '$z$',
    '```',
    '````',
    '',
    'Then ``a ` $b$`` and $c$.',
  ].join('\n');
  const marked = markMath(reply);
  assert.equal(marked.split('\n').slice(0, 16).join('\n'), reply.split('\n').slice(0, 16).join('\n'));
  assert.deepEqual(formulas(reply), [inline('c')]);
});

test('leaves escapes and brackets that are not math alone', () => {
  assert.equal(markMath('A \\$5 fee and \\$x\\$.'), 'A \\$5 fee and \\$x\\$.');
  assert.equal(markMath('As shown in \\[1\\] and \\[2\\].'), 'As shown in \\[1\\] and \\[2\\].');
  // Brackets with nothing else on their lines hold math, even a single letter.
  assert.deepEqual(formulas('\\[\nx\n\\]'), [display('x')]);
  assert.deepEqual(formulas('See \\[ a = b \\] here.'), [display('a = b')]);
});

test('waits for the closing delimiter while a reply streams in', () => {
  for (const text of ['\\[ \\sum_{n=0}', 'so \\(a', '$$\nx^2', 'where $x']) {
    assert.equal(markMath(text), text, text);
  }
});

test('does not join formulas across paragraphs', () => {
  const text = '$$ a\n\nb $$';
  assert.equal(markMath(text), text);
  assert.equal(markMath('\\( a\n\n b \\)'), '\\( a\n\n b \\)');
});

test('puts a formula on one line and drops TeX comments', () => {
  const reply = '$$\n\\begin{aligned}\na &= b \\\\ % first\nc &= 50\\% d\n\\end{aligned}\n$$';
  assert.deepEqual(formulas(reply), [display('\\begin{aligned} a &= b \\\\  c &= 50\\% d \\end{aligned}')]);
  assert.ok(!markMath(reply).slice(1).includes('\n'));
});

test('keeps formulas whole inside a table', () => {
  const reply = [
    '| Name | Formula |',
    '| --- | --- |',
    '| norm | $\\|x\\| + |y|$ |',
    'row | \\(a|b\\)',
  ].join('\n');
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markMath(reply));
  const table = tree.children[0];
  assert.equal(table.type, 'table');
  const cells = table.children.slice(1).map((row) => row.children.length);
  assert.deepEqual(cells, [2, 2]);
  assert.deepEqual(formulas(reply), [inline('\\Vert{}x\\Vert{} + \\vert{}y\\vert{}'), inline('a\\vert{}b')]);
  // Outside a table the bars stay as they were.
  assert.deepEqual(formulas('So $|x|$.'), [inline('|x|')]);
});

test('a reply cannot make its own marks', () => {
  const text = `\`${INLINE_MATH}x${INLINE_MATH}\` and \`${DISPLAY_MATH}y${DISPLAY_MATH}\``;
  assert.deepEqual(formulas(text), []);
  assert.ok(!/[\uE000\uE001]/.test(markMath(text)));
  assert.equal(mathOf('plain code'), undefined);
  assert.equal(mathOf(INLINE_MATH), undefined);
});

test('a formula with backticks gets a longer code span', () => {
  assert.deepEqual(formulas('$a`b$'), [inline('a`b')]);
});

test('stays quick on text with many openings and no closings', () => {
  const started = Date.now();
  markMath('\\( '.repeat(20000));
  markMath('$$ '.repeat(20000));
  markMath('` '.repeat(20000));
  markMath('\\[ x '.repeat(20000));
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test('KaTeX draws the formulas and refuses links in them', () => {
  const html = katex.renderToString('\\sum_{n=0}^{+\\infty} a_n x^n', { displayMode: true, throwOnError: false, trust: false });
  assert.match(html, /katex-display/);
  const link = katex.renderToString('\\href{https://example.com}{x}', { throwOnError: false, trust: false });
  assert.doesNotMatch(link, /<a /);
  const broken = katex.renderToString('\\frac{1', { throwOnError: false, errorColor: 'var(--err)' });
  assert.match(broken, /katex-error/);
});
