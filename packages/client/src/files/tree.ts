// The folder tree as plain data: paths of a machine, sorting, and the rows
// that show the open folders.
import type { FileEntry, FolderList } from '../terminal/core.js';

/** The path separator of a machine. */
export type Sep = '/' | '\\';

/** The separator a machine uses, told by an absolute path from it. */
export function sepOf(absolute: string): Sep {
  return /^[A-Za-z]:[\\/]/.test(absolute) || absolute.startsWith('\\\\') ? '\\' : '/';
}

export function joinPath(dir: string, name: string, sep: Sep): string {
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

/** The folder a path is in; undefined at the top, as for `/` or `C:\`. */
export function parentPath(p: string, sep: Sep): string | undefined {
  if (sep === '/') {
    const trimmed = p.length > 1 ? p.replace(/\/+$/, '') : p;
    if (trimmed === '/' || !trimmed.startsWith('/')) return undefined;
    const i = trimmed.lastIndexOf('/');
    return i === 0 ? '/' : trimmed.slice(0, i);
  }
  if (/^[A-Za-z]:\\?$/.test(p)) return undefined;
  const trimmed = p.replace(/\\+$/, '');
  const i = trimmed.lastIndexOf('\\');
  if (i < 0) return undefined;
  const head = trimmed.slice(0, i);
  if (/^[A-Za-z]:$/.test(head)) return `${head}\\`;
  // A network share, `\\server\share`, is as high as one goes.
  if (head.startsWith('\\\\') && head.slice(2).split('\\').filter(Boolean).length < 2) return undefined;
  return head || undefined;
}

/** `p` from `root`: '' for the root itself, the path as given when outside it. */
export function relativePath(root: string, p: string, sep: Sep): string {
  if (p === root) return '';
  const prefix = root.endsWith(sep) ? root : root + sep;
  return p.startsWith(prefix) ? p.slice(prefix.length) : p;
}

/** True when `p` is inside `dir`, at any depth. */
export function isInside(p: string, dir: string, sep: Sep): boolean {
  return p !== dir && p.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Folders first, then by name as people sort them. */
export function sortEntries(entries: FileEntry[]): FileEntry[] {
  return [...entries].sort(
    (a, b) =>
      Number(b.kind === 'folder') - Number(a.kind === 'folder') ||
      collator.compare(a.name, b.name) ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
}

/** What is known of a folder's contents. */
export interface Folder {
  entries?: FileEntry[];
  truncated?: boolean;
  error?: string;
  loading?: boolean;
}

export function folderOf(list: FolderList): Folder {
  return { entries: sortEntries(list.entries), truncated: list.truncated };
}

export type Row =
  | {
      kind: 'entry';
      path: string;
      name: string;
      depth: number;
      entry: FileEntry;
      /** It can be opened as a folder. */
      folder: boolean;
      expanded: boolean;
      loading: boolean;
    }
  | { kind: 'note'; key: string; depth: number; text: string; error?: boolean };

/** The rows that show `root` and the open folders inside it. */
export function buildRows(root: string, sep: Sep, folders: Map<string, Folder>, expanded: Set<string>): Row[] {
  const out: Row[] = [];
  const walk = (dir: string, depth: number) => {
    const f = folders.get(dir);
    if (f?.error) {
      out.push({ kind: 'note', key: `${dir}\0error`, depth, text: f.error, error: true });
      return;
    }
    if (!f?.entries) {
      out.push({ kind: 'note', key: `${dir}\0loading`, depth, text: 'Loading…' });
      return;
    }
    if (!f.entries.length) out.push({ kind: 'note', key: `${dir}\0empty`, depth, text: 'Empty folder' });
    for (const entry of f.entries) {
      const path = joinPath(dir, entry.name, sep);
      // A link opens as a folder once it was found to be one.
      const folder = entry.kind === 'folder' || (entry.kind === 'link' && Boolean(folders.get(path)?.entries));
      const open = folder && expanded.has(path);
      out.push({ kind: 'entry', path, name: entry.name, depth, entry, folder, expanded: open, loading: Boolean(folders.get(path)?.loading) });
      if (open) walk(path, depth + 1);
    }
    if (f.truncated) out.push({ kind: 'note', key: `${dir}\0more`, depth, text: 'More entries are not shown' });
  };
  walk(root, 0);
  return out;
}
