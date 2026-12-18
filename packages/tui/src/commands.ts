export type Command =
  | { kind: 'new' }
  | { kind: 'model' }
  /** `name`: an extension, by its id or the name after the dot; the app finds it. */
  | { kind: 'key'; name: string }
  | { kind: 'login'; name?: string }
  | { kind: 'logout'; name?: string }
  | { kind: 'extensions'; action: 'list' }
  | { kind: 'extensions'; action: 'add'; path: string }
  | { kind: 'extensions'; action: 'remove'; name: string }
  | { kind: 'thinking'; value?: boolean }
  | { kind: 'effort'; value: 'low' | 'high' | 'max' }
  | { kind: 'system'; text: string }
  | { kind: 'currency'; value?: { code: string; rate: number } | null }
  | { kind: 'delete' }
  /** `machine` is undefined for this computer. */
  | { kind: 'terminal'; machine?: string }
  /** `args`: an optional machine name, then an optional path; the app tells which is which. */
  | { kind: 'files'; args: string }
  /** The same, for the changes in the git repository the folder is in. */
  | { kind: 'changes'; args: string }
  | { kind: 'help' }
  | { kind: 'quit' }
  | { kind: 'error'; message: string };

export const COMMAND_HELP: [string, string][] = [
  ['/new', 'start a new chat (ctrl+n)'],
  ['/model', 'pick a model (ctrl+p)'],
  ['/extensions', 'see the AI models you have added'],
  ['/extensions add <folder>', 'add an extension from a folder'],
  ['/extensions remove <name>', 'remove an extension'],
  ['/key <name>', 'set an API key, e.g. /key claude'],
  ['/login <name>', 'sign in, e.g. /login chatgpt'],
  ['/logout <name>', 'sign out'],
  ['/think [on|off]', 'toggle thinking mode (ctrl+t)'],
  ['/effort low|high|max', 'thinking effort'],
  ['/system <text>', 'set a system prompt (leave empty to clear)'],
  ['/currency <code> <rate>', 'also show costs in your currency, e.g. /currency EUR 0.92'],
  ['/delete', 'delete this chat'],
  ['/terminal [machine]', 'open a new terminal, here or on one of your machines'],
  ['/files [machine] [path]', 'browse files, here or on one of your machines'],
  ['/diff [machine] [path]', 'see what changed since the last git commit'],
  ['/help', 'show this screen'],
  ['/quit', 'exit (ctrl+c)'],
];

/** True if the runtime knows this ISO 4217 currency code. */
function isCurrency(code: string): boolean {
  try {
    new Intl.NumberFormat('en', { style: 'currency', currency: code });
    return true;
  } catch {
    return false;
  }
}

export function parseCommand(raw: string): Command | undefined {
  if (!raw.startsWith('/')) return undefined;
  const [head, ...rest] = raw.slice(1).trim().split(/\s+/);
  const cmd = (head ?? '').toLowerCase();
  const arg = (rest[0] ?? '').toLowerCase();
  const tail = raw.slice(1).trim().slice((head ?? '').length).trim();

  switch (cmd) {
    case 'new':
      return { kind: 'new' };
    case 'model':
    case 'models':
      return { kind: 'model' };
    case 'key':
      if (arg && rest.length === 1) return { kind: 'key', name: arg };
      return { kind: 'error', message: 'Usage: /key <name>, e.g. /key claude' };
    case 'login':
    case 'logout':
      if (rest.length <= 1) return { kind: cmd, name: arg || undefined };
      return { kind: 'error', message: `Usage: /${cmd} <name>, e.g. /${cmd} chatgpt` };
    case 'extensions':
    case 'extension':
    case 'ext': {
      if (!arg || arg === 'list') return { kind: 'extensions', action: 'list' };
      const rem = tail.slice(arg.length).trim();
      if (arg === 'add' && rem) return { kind: 'extensions', action: 'add', path: rem.replace(/^(["'])(.*)\1$/, '$2') };
      if ((arg === 'remove' || arg === 'rm') && rem && rest.length === 2) return { kind: 'extensions', action: 'remove', name: rem.toLowerCase() };
      return { kind: 'error', message: 'Usage: /extensions, /extensions add <folder> or /extensions remove <name>' };
    }
    case 'think':
    case 'thinking':
      if (arg === 'on') return { kind: 'thinking', value: true };
      if (arg === 'off') return { kind: 'thinking', value: false };
      if (!arg) return { kind: 'thinking' };
      return { kind: 'error', message: 'Usage: /think  or  /think on|off' };
    case 'effort': {
      const v = ({ low: 'low', high: 'high', max: 'max' } as const)[arg as 'low' | 'high' | 'max'];
      return v ? { kind: 'effort', value: v } : { kind: 'error', message: 'Usage: /effort low | high | max' };
    }
    case 'system':
      return { kind: 'system', text: tail };
    case 'currency': {
      if (!arg) return { kind: 'currency' };
      if (arg === 'off') return { kind: 'currency', value: null };
      const code = arg.toUpperCase();
      const rate = Number((rest[1] ?? '').replace(',', '.'));
      if (/^[A-Z]{3}$/.test(code) && isCurrency(code) && Number.isFinite(rate) && rate > 0) {
        return { kind: 'currency', value: { code, rate } };
      }
      return { kind: 'error', message: 'Usage: /currency EUR 0.92  (1 USD in your currency), or /currency off' };
    }
    case 'delete':
      return { kind: 'delete' };
    case 'terminal':
    case 'term':
      // 'local' is this computer; diptych-core keeps that name for it.
      if (!arg || arg === 'local') return { kind: 'terminal' };
      if (/^[a-z0-9][a-z0-9-]{0,31}$/.test(arg) && rest.length === 1) return { kind: 'terminal', machine: arg };
      return { kind: 'error', message: 'Usage: /terminal  or  /terminal <machine>' };
    case 'files':
    case 'file':
      return { kind: 'files', args: tail };
    case 'diff':
    case 'changes':
      return { kind: 'changes', args: tail };
    case 'help':
    case '?':
      return { kind: 'help' };
    case 'quit':
    case 'exit':
      return { kind: 'quit' };
    default:
      return { kind: 'error', message: `Unknown command: /${head}. Type /help to see all commands.` };
  }
}
