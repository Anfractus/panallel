// A folder tree beside a preview of the selected file. Everything here is
// only read; names and contents come from disk and are shown as safe text.
import { useEffect, useMemo, useRef } from 'react';
import type { Preview } from '@diptych/client/files/browser.js';
import { formatSize } from '@diptych/client/files/text.js';
import { relativePath, type Row } from '@diptych/client/files/tree.js';
import type { FilesAction, FilesState } from '../shared/api.js';
import { ChangesIcon, ChevronRightIcon, FolderIcon, RefreshIcon, UpIcon } from './icons.js';
import { safeText, shownLine } from './show.js';
import { Bar } from './titlebar.js';

type TreeState = Extract<FilesState, { kind: 'tree' }>;

interface Props {
  state: TreeState;
  preview: Preview | null;
  onAct: (action: FilesAction) => void;
  onSelect: (path: string) => void;
  onToggle: (path: string) => void;
  onClose: () => void;
}

const KEYS: Record<string, FilesAction> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Enter: 'enter',
  PageUp: 'pageUp',
  PageDown: 'pageDown',
  Home: 'first',
  End: 'last',
  Backspace: 'parent',
  r: 'refresh',
  d: 'switch',
};

/** How many entries an open folder shows. */
function itemCount(rows: Row[], at: number): number {
  const row = rows[at];
  if (!row || row.kind !== 'entry' || !row.expanded) return -1;
  let n = 0;
  for (let i = at + 1; i < rows.length; i++) {
    const r = rows[i]!;
    if (r.depth <= row.depth) break;
    if (r.depth === row.depth + 1 && r.kind === 'entry') n++;
  }
  return n;
}

function PreviewBody({ row, preview }: { row: Extract<Row, { kind: 'entry' }>; preview: Preview | null }) {
  const p = preview?.path === row.path ? preview : null;
  const lines = p?.lines;
  // One block of numbers and one of text: quick to draw, even for long files.
  const numbers = useMemo(() => (lines ? lines.map((_, i) => i + 1).join('\n') : ''), [lines]);
  const text = useMemo(() => (lines ? lines.map(shownLine).join('\n') : ''), [lines]);
  if (row.folder) return <div className="pane-note">{row.expanded ? 'Enter or ← closes the folder.' : 'Enter or → opens the folder.'}</div>;
  if (!p || (p.loading && !p.lines)) return <div className="pane-note">Loading…</div>;
  if (p.error) return <div className="pane-note error">{p.error}</div>;
  if (p.binary) return <div className="pane-note">Not a text file.</div>;
  if (!lines) return null;
  return (
    <div className="code-view">
      <pre className="gutter" aria-hidden="true">
        {numbers}
      </pre>
      <pre className="code-text">{text}</pre>
    </div>
  );
}

export function FilesPane({ state, preview, onAct, onSelect, onToggle, onClose }: Props) {
  const treeRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const rows = state.rows;
  const at = rows.findIndex((r) => r.kind === 'entry' && r.path === state.selected);
  const row = at >= 0 ? (rows[at] as Extract<Row, { kind: 'entry' }>) : undefined;

  useEffect(() => {
    treeRef.current?.focus();
  }, [state.id]);

  // Keep the selection in view.
  useEffect(() => {
    treeRef.current?.querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' });
  }, [state.selected, state.id]);

  // A new file starts at its top.
  const shownPath = preview?.path;
  useEffect(() => {
    if (previewRef.current) previewRef.current.scrollTop = 0;
  }, [shownPath]);

  const facts: string[] = [];
  const p = row && preview?.path === row.path ? preview : null;
  if (p?.size !== undefined) facts.push(formatSize(p.size));
  if (p?.partial !== undefined) facts.push(`first ${formatSize(p.partial)} shown`);
  if (p?.lines) facts.push(`${p.lines.length} ${p.lines.length === 1 ? 'line' : 'lines'}`);
  const items = itemCount(rows, at);
  if (items >= 0) facts.push(`${items} ${items === 1 ? 'item' : 'items'}`);

  return (
    <main className="view files">
      <Bar>
        <div className="crumbs">
          <FolderIcon className="crumb-icon" />
          <span className="crumb">Files</span>
          <span className="slash">/</span>
          <h1 className="title" title={safeText(state.root)}>
            <span className="sub">
              {safeText(state.label)}
              {state.machine ? ` · on ${state.machine}` : ''}
            </span>
          </h1>
        </div>
        <div className="bar-right keep">
          {!state.watching ? <span className="status warn">Not watching for changes</span> : null}
          <button type="button" className="icon-btn" onClick={() => onAct('parent')} disabled={!state.parent} title="Up a folder (Backspace)" aria-label="Up a folder">
            <UpIcon />
          </button>
          <button type="button" className="icon-btn" onClick={() => onAct('refresh')} title="Read again (R)" aria-label="Refresh">
            <RefreshIcon />
          </button>
          <button type="button" className="secondary" onClick={() => onAct('switch')} title="What changed since the last commit (D)">
            <ChangesIcon size={15} /> Changes
          </button>
          <button type="button" className="secondary" onClick={onClose} title="Close (Esc)">
            Close
          </button>
        </div>
      </Bar>
      <div className="files-split">
        <div
          className="list tree"
          ref={treeRef}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
              return;
            }
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            // Shift with the arrows and page keys scrolls the preview.
            if (e.shiftKey && previewRef.current && (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'PageUp' || e.key === 'PageDown')) {
              e.preventDefault();
              const page = previewRef.current.clientHeight - 40;
              previewRef.current.scrollBy({ top: e.key === 'ArrowUp' ? -60 : e.key === 'ArrowDown' ? 60 : e.key === 'PageUp' ? -page : page });
              return;
            }
            const action = KEYS[e.key];
            if (!action) return;
            e.preventDefault();
            onAct(action);
          }}
        >
          {rows.map((r) =>
            r.kind === 'note' ? (
              <div key={r.key} className={`row note${r.error ? ' error' : ''}`} style={{ paddingLeft: 12 + r.depth * 14 + 16 }}>
                {safeText(r.text)}
              </div>
            ) : (
              <div
                key={r.path}
                className={`row${r.path === state.selected ? ' selected' : ''}${r.folder ? ' folder' : ''}${r.name.startsWith('.') || r.entry.kind === 'link' ? ' dim' : ''}`}
                style={{ paddingLeft: 12 + r.depth * 14 }}
                title={safeText(r.name)}
                onClick={() => (r.folder || r.entry.kind === 'link' ? onToggle(r.path) : onSelect(r.path))}
              >
                <span className="twisty">{r.folder ? <ChevronRightIcon size={13} className={r.expanded ? 'open' : undefined} /> : null}</span>
                <span className="name">{safeText(r.name)}</span>
                {r.entry.kind === 'link' ? <span className="row-note">link</span> : null}
                {r.loading ? <span className="row-note">…</span> : null}
              </div>
            ),
          )}
        </div>
        <div className="pane">
          {row ? (
            <>
              <div className="pane-head">
                <span className="pane-path">{safeText(relativePath(state.root, row.path, state.sep) || row.name)}</span>
                <span className="pane-facts">{facts.join(' · ')}</span>
              </div>
              <div className="pane-body" ref={previewRef}>
                <PreviewBody row={row} preview={preview} />
              </div>
            </>
          ) : (
            <div className="pane-note">Nothing selected.</div>
          )}
        </div>
      </div>
    </main>
  );
}
