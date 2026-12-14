import { Marked } from 'marked';
import { markedTerminal } from 'marked-terminal';
import wrapAnsi from 'wrap-ansi';
import chalk from 'chalk';

const cache = new Map<string, string[]>();
const MAX_CACHE = 400;

function makeRenderer(width: number) {
  return new Marked(
    markedTerminal({
      reflowText: false,
      width,
      showSectionPrefix: false,
      tab: 2,
      emoji: false,
      firstHeading: chalk.bold.cyan,
      heading: chalk.bold.cyan,
      codespan: chalk.yellow,
      code: chalk.gray,
      link: chalk.blue.underline,
      href: chalk.blue.underline,
    }) as any,
  );
}

const renderers = new Map<number, Marked>();

/** Renders markdown with terminal colors, wrapped to the given width. */
export function renderMarkdown(text: string, width: number): string[] {
  const key = `${width}\u0000${text}`;
  const hit = cache.get(key);
  if (hit) return hit;
  let r = renderers.get(width);
  if (!r) {
    r = makeRenderer(width);
    renderers.set(width, r);
  }
  let out: string;
  try {
    out = String(r.parse(text)).replace(/\n+$/, '');
  } catch {
    out = text;
  }
  const lines = wrapLines(out, width);
  if (cache.size > MAX_CACHE) cache.clear();
  cache.set(key, lines);
  return lines;
}

export function wrapLines(text: string, width: number): string[] {
  return wrapAnsi(text, Math.max(10, width), { hard: true, trim: false }).split('\n');
}
