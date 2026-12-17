// What changed in a git repository since the last commit: the files beside
// the changes in the selected one, one under the other or side by side.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DiffView } from '@diptych/client/files/changes.js';
import { CHANGE_MARK, CHANGE_WORD, splitRows, unifiedRows, type Change, type DiffLine, type Gap } from '@diptych/client/files/git.js';
import type { FilesAction, FilesState } from '../shared/api.js';
import { ChangesIcon, FolderIcon, RefreshIcon } from './icons.js';
import { safeText, shownLine } from './show.js';
import { Bar } from './titlebar.js';

type ChangesState = Extract<FilesState, { kind: 'changes' }>;

interface Props {
  state: ChangesState;
  diff: DiffView | null;
  onAct: (action: FilesAction) => void;
  onSelect: (path: string) => void;
  onClose: () => void;
}

/** The most diff rows drawn; the rest of a very long diff is left out. */
const MAX_ROWS = 5000;
/** A diff area at least this wide shows the two sides next to each other unless told otherwise. */
const SPLIT_WIDTH = 1000;

const KEYS: Record<string, FilesAction> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  Home: 'first',
  End: 'last',
  r: 'refresh',
  f: 'switch',
};

function Counts({ c }: { c: Change }) {
  if (c.binary) return <span className="counts muted">bytes</span>;
  if (c.added === undefined) return null;
  return (
    <span className="counts">
      <span className="plus">+{c.added}</span> <span className="minus">−{c.removed}</span>
    </span>
  );
}

function ChangeRow({ c, selected, onSelect }: { c: Change; selected: boolean; onSelect: () => void }) {
  const path = safeText(c.path);
  const cut = path.lastIndexOf('/');
  return (
    <div className={`row change${selected ? ' selected' : ''}`} onClick={onSelect} title={`${CHANGE_WORD[c.kind]}: ${c.from ? `${safeText(c.from)} → ` : ''}${path}`}>
      <span className={`kind k-${c.kind}`}>{CHANGE_MARK[c.kind]}</span>
      <span className="name">
        {cut >= 0 ? <span className="dir">{path.slice(0, cut + 1)}</span> : null}
        {path.slice(cut + 1)}
      </span>
      <Counts c={c} />
    </div>
  );
}

function GapRow({ gap, wide }: { gap: Gap; wide: number }) {
  return (
    <div className="d-gap" style={{ gridColumn: `1 / span ${wide}` }}>
      ⋯ line {gap.line}
      {gap.header ? <span className="d-gap-head">{safeText(gap.header)}</span> : null}
    </div>
  );
}

const SIGN = { add: '+', del: '−', context: ' ' } as const;

function Unified({ rows }: { rows: ReturnType<typeof unifiedRows> }) {
  return (
    <div className="diff unified">
      {rows.map((r, i) =>
        r.kind === 'gap' ? (
          <GapRow key={i} gap={r} wide={4} />
        ) : (
          <div key={i} className={`d-row ${r.line.kind}`}>
            <span className="d-no">{r.line.old ?? ''}</span>
            <span className="d-no">{r.line.new ?? ''}</span>
            <span className="d-sign">{SIGN[r.line.kind]}</span>
            <span className="d-text">{shownLine(r.line.text)}</span>
          </div>
        ),
      )}
    </div>
  );
}

function Side({ line, which }: { line: DiffLine | undefined; which: 'old' | 'new' }) {
  if (!line) {
    return (
      <>
        <span className="d-no empty" />
        <span className="d-text empty" />
      </>
    );
  }
  return (
    <>
      <span className={`d-no ${line.kind}`}>{(which === 'old' ? line.old : line.new) ?? ''}</span>
      <span className={`d-text ${line.kind}`}>{shownLine(line.text)}</span>
    </>
  );
}

function SideBySide({ rows }: { rows: ReturnType<typeof splitRows> }) {
  return (
    <div className="diff split">
      {rows.map((r, i) =>
        r.kind === 'gap' ? (
          <GapRow key={i} gap={r} wide={4} />
        ) : (
          <div key={i} className="d-row">
            <Side line={r.left} which="old" />
            <Side line={r.right} which="new" />
          </div>
        ),
      )}
    </div>
  );
}

export function ChangesPane({ state, diff, onAct, onSelect, onClose }: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  /** Side by side when chosen; when not chosen, when there is room. */
  const [chosenSplit, setChosenSplit] = useState<boolean | null>(null);
  const [roomy, setRoomy] = useState(false);
  const split = chosenSplit ?? roomy;

  useEffect(() => {
    listRef.current?.focus();
  }, [state.id]);

  useEffect(() => {
    listRef.current?.querySelector('.row.selected')?.scrollIntoView({ block: 'nearest' });
  }, [state.selected, state.id]);

  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setRoomy(el.clientWidth >= SPLIT_WIDTH));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const c = state.changes.find((x) => x.path === state.selected);
  const d = diff && diff.path === state.selected ? diff : null;
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [d?.path]);

  const oneRows = useMemo(() => (d?.diff && !split ? unifiedRows(d.diff) : []), [d?.diff, split]);
  const sideRows = useMemo(() => (d?.diff && split ? splitRows(d.diff) : []), [d?.diff, split]);
  const drawn = split ? sideRows.length : oneRows.length;

  let added = 0;
  let removed = 0;
  for (const x of state.changes) {
    added += x.added ?? 0;
    removed += x.removed ?? 0;
  }
  const branch = state.branch ?? (state.head ? `detached at ${state.head.slice(0, 7)}` : state.loaded && !state.error ? 'no commits yet' : '');
  const count = state.changes.length;

  const toggleSplit = () => {
    const next = !split;
    // Back to what the room suggests: follow the room again.
    setChosenSplit(next === roomy ? null : next);
  };

  let body: React.ReactNode;
  if (!c) body = <div className="pane-note">{state.loaded ? (count ? 'Nothing selected.' : '') : 'Loading…'}</div>;
  else if (!d || (d.loading && !d.diff && !d.binary && !d.error && !d.note)) body = <div className="pane-note">Loading…</div>;
  else if (d.error) body = <div className="pane-note error">{d.error}</div>;
  else if (d.binary) body = <div className="pane-note">Not a text file.</div>;
  else if (d.note) body = <div className="pane-note">{safeText(d.note)}</div>;
  else if (!drawn) body = <div className="pane-note">{c.kind === 'untracked' || c.kind === 'added' ? 'An empty file.' : 'No line changed.'}</div>;
  else {
    body = (
      <>
        {split ? <SideBySide rows={sideRows.slice(0, MAX_ROWS)} /> : <Unified rows={oneRows.slice(0, MAX_ROWS)} />}
        {drawn > MAX_ROWS ? <div className="pane-note">The rest of this diff, {drawn - MAX_ROWS} more lines, is not shown.</div> : null}
      </>
    );
  }

  return (
    <main className="view files changes">
      <Bar>
        <div className="crumbs">
          <ChangesIcon className="crumb-icon" />
          <span className="crumb">Changes</span>
          <span className="slash">/</span>
          <h1 className="title" title={safeText(state.root)}>
            <span className="sub">
              {branch ? `${safeText(branch)} · ` : ''}
              {safeText(state.label)}
              {state.machine ? ` · on ${state.machine}` : ''}
            </span>
          </h1>
        </div>
        <div className="bar-right keep">
          {count ? (
            <span className="status totals">
              {count} {count === 1 ? 'file' : 'files'}
              {state.truncated ? '+' : ''} <span className="plus">+{added}</span> <span className="minus">−{removed}</span>
            </span>
          ) : null}
          {!state.watching ? <span className="status warn">Not watching for changes</span> : null}
          <div className="segmented" role="group" aria-label="Diff layout">
            <button type="button" className={!split ? 'on' : ''} onClick={() => split && toggleSplit()} title="One under the other (S)">
              Unified
            </button>
            <button type="button" className={split ? 'on' : ''} onClick={() => !split && toggleSplit()} title="Side by side (S)">
              Side by side
            </button>
          </div>
          <button type="button" className="icon-btn" onClick={() => onAct('refresh')} title="Ask git again (R)" aria-label="Refresh">
            <RefreshIcon />
          </button>
          <button type="button" className="secondary" onClick={() => onAct('switch')} title="The file in the folder tree (F)">
            <FolderIcon size={15} /> Files
          </button>
          <button type="button" className="secondary" onClick={onClose} title="Close (Esc)">
            Close
          </button>
        </div>
      </Bar>
      <div className="files-split">
        <div
          className="list"
          ref={listRef}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
              return;
            }
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            const body = bodyRef.current;
            if (body && (e.key === 'PageUp' || e.key === 'PageDown' || (e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')))) {
              e.preventDefault();
              const page = body.clientHeight - 40;
              body.scrollBy({ top: e.key === 'ArrowUp' ? -60 : e.key === 'ArrowDown' ? 60 : e.key === 'PageUp' ? -page : page });
              return;
            }
            if (e.key === 's') {
              e.preventDefault();
              toggleSplit();
              return;
            }
            const action = KEYS[e.key];
            if (!action) return;
            e.preventDefault();
            onAct(action);
          }}
        >
          {!state.loaded ? <div className="row note">Loading…</div> : null}
          {state.error ? <div className="row note error">{state.error}</div> : null}
          {state.loaded && !state.error && !count ? (
            <div className="empty-list">
              <div className="empty-title">No changes</div>
              <div>Nothing differs from the last commit.</div>
            </div>
          ) : null}
          {state.changes.map((x) => (
            <ChangeRow key={x.path} c={x} selected={x.path === state.selected} onSelect={() => onSelect(x.path)} />
          ))}
        </div>
        <div className="pane" ref={paneRef}>
          {c ? (
            <div className="pane-head">
              <span className="pane-path">{safeText(c.from ? `${c.from} → ${c.path}` : c.path)}</span>
              <span className="pane-facts">
                {CHANGE_WORD[c.kind]}
                {c.added !== undefined && (c.added || c.removed) ? (
                  <>
                    {' · '}
                    <span className="plus">+{c.added}</span> <span className="minus">−{c.removed}</span>
                  </>
                ) : null}
                {d?.truncated ? ' · only the start shown' : ''}
              </span>
            </div>
          ) : null}
          <div className="pane-body" ref={bodyRef}>
            {body}
          </div>
        </div>
      </div>
    </main>
  );
}
