// Which model answers: a chip in the message box, and the menu it opens
// upward, with a search, the options and the models of every extension added.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKey } from 'react';
import { providerLook } from '@diptych/protocol/extension.js';
import type { ExtensionInfo, ModelInfo, ProviderId, Settings } from '@diptych/protocol/types.js';
import { api } from './api.js';
import { BulbIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, SearchIcon, TempChatIcon } from './icons.js';

type Notice = (text: string, tone: 'info' | 'ok' | 'error') => void;

/** A provider's models, or why there are none. */
interface ProviderModels {
  models: ModelInfo[];
  /** Not set up, or the list could not be read. */
  note?: string;
  setup?: boolean;
}

/** A provider's mark: its letter on a small round tile. */
export function ProviderMark({ mark }: { mark: string }) {
  return (
    <span className="pmark" aria-hidden="true">
      {mark}
    </span>
  );
}

/** What an extension that is not set up needs, in a few words. */
export function setupNote(ext: ExtensionInfo): string {
  if (ext.auth.type === 'apiKey') return 'Not set up yet. Add a key in Settings.';
  if (ext.auth.type === 'signin') return 'Not set up yet. Sign in from Settings.';
  return ext.status.detail ?? 'Not ready yet.';
}

/** The first part of a model's note, as a small tag: "newest · low cost" → "newest". */
const tagOf = (note?: string) => note?.split('·')[0]?.trim() || undefined;

function ModelRow({ m, mark, current, onPick }: { m: ModelInfo; mark: string; current: boolean; onPick: (m: ModelInfo) => void }) {
  const tag = tagOf(m.note);
  return (
    <button type="button" role="option" aria-selected={current} data-row className={`menu-item mm-row${current ? ' current' : ''}`} title={m.note} onClick={() => onPick(m)}>
      <ProviderMark mark={mark} />
      <span className="menu-label">{m.label}</span>
      {tag ? <span className="mm-tag">{tag}</span> : null}
      {current ? <CheckIcon size={15} className="menu-check" /> : null}
    </button>
  );
}

/** Moves the keyboard to the next or previous row of a panel. */
function step(panel: HTMLElement | null, by: 1 | -1) {
  if (!panel) return;
  const rows = [...panel.querySelectorAll<HTMLElement>('[data-row]:not([disabled])')];
  if (!rows.length) return;
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next = at < 0 ? (by > 0 ? 0 : rows.length - 1) : (at + by + rows.length) % rows.length;
  rows[next].focus();
}

export function ModelPicker({ settings, extensions, onNotice }: { settings: Settings; extensions: ExtensionInfo[]; onNotice: Notice }) {
  const [open, setOpen] = useState(false);
  const [lists, setLists] = useState<Partial<Record<ProviderId, ProviderModels>>>({});
  const [query, setQuery] = useState('');
  /** The provider whose models are shown beside the menu. */
  const [fly, setFly] = useState<ProviderId | null>(null);
  const [flyTop, setFlyTop] = useState(0);
  /** Model names by provider and id, for the chip. */
  const [labels, setLabels] = useState<Record<string, string>>({});
  const box = useRef<HTMLDivElement>(null);
  const chip = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const flyPanel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const configured = (id: ProviderId) => extensions.find((e) => e.id === id)?.status.configured ?? false;
  const markOf = (id: ProviderId) => providerLook(id, extensions).mark;

  const remember = (models: ModelInfo[]) =>
    setLabels((old) => {
      const next = { ...old };
      for (const m of models) next[`${m.provider}/${m.id}`] = m.label;
      return next;
    });

  // The current model's name, for the chip.
  useEffect(() => {
    if (!configured(settings.provider) || labels[`${settings.provider}/${settings.model}`]) return;
    let live = true;
    api.chat.call('models.list', { extension: settings.provider }).then(
      (models) => live && remember(models),
      () => undefined,
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extensions, settings.provider, settings.model]);

  // Every provider's models, read each time the menu opens.
  useEffect(() => {
    if (!open) return;
    let live = true;
    setLists({});
    setQuery('');
    setFly(null);
    for (const ext of extensions) {
      const id = ext.id;
      if (!ext.status.configured) {
        setLists((l) => ({ ...l, [id]: { models: [], setup: ext.auth.type !== 'none', note: setupNote(ext) } }));
        continue;
      }
      api.chat.call('models.list', { extension: id }).then(
        (models) => {
          if (!live) return;
          remember(models);
          setLists((l) => ({ ...l, [id]: { models, note: models.length ? undefined : 'No models found.' } }));
        },
        (err: Error) => live && setLists((l) => ({ ...l, [id]: { models: [], note: err.message } })),
      );
    }
    search.current?.focus();
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', away);
    return () => {
      live = false;
      window.removeEventListener('mousedown', away);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, extensions]);

  // The side panel starts at its row, and stays beside the menu.
  useLayoutEffect(() => {
    if (!fly || !menu.current || !flyPanel.current) return;
    const row = menu.current.querySelector<HTMLElement>(`[data-provider="${fly}"]`);
    const rowTop = row ? row.getBoundingClientRect().top - menu.current.getBoundingClientRect().top : 0;
    setFlyTop(Math.min(rowTop - 6, menu.current.offsetHeight - flyPanel.current.offsetHeight));
  }, [fly, lists]);

  const close = () => {
    setOpen(false);
    chip.current?.focus();
  };
  const save = (patch: Partial<Settings>) => api.chat.call('settings.set', { patch }).catch((err: Error) => onNotice(`Could not save the settings: ${err.message}`, 'error'));
  const choose = (m: ModelInfo) => {
    close();
    void save({ provider: m.provider, model: m.id });
  };
  const openSetup = () => {
    setOpen(false);
    api.openSettings('accounts');
  };
  const openFly = (id: ProviderId, focus: boolean) => {
    setFly(id);
    if (focus) requestAnimationFrame(() => step(flyPanel.current, 1));
  };

  const onKey = (e: ReactKey) => {
    const inFly = flyPanel.current?.contains(document.activeElement) ?? false;
    const provider = (document.activeElement as HTMLElement | null)?.dataset.provider as ProviderId | undefined;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (fly) {
        setFly(null);
        if (inFly) menu.current?.querySelector<HTMLElement>(`[data-provider="${fly}"]`)?.focus();
      } else close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      step(inFly ? flyPanel.current : list.current, e.key === 'ArrowDown' ? 1 : -1);
    } else if (e.key === 'ArrowRight' && provider) {
      e.preventDefault();
      openFly(provider, true);
    } else if (e.key === 'ArrowLeft' && inFly && fly) {
      e.preventDefault();
      const back = fly;
      setFly(null);
      menu.current?.querySelector<HTMLElement>(`[data-provider="${back}"]`)?.focus();
    }
  };

  const cur = extensions.find((e) => e.id === settings.provider);
  const look = settings.provider ? providerLook(settings.provider, extensions) : undefined;
  const thinks = Boolean(cur?.thinking);
  const chipLabel = settings.provider ? (labels[`${settings.provider}/${settings.model}`] ?? (settings.model || 'Pick a model')) : 'No model';
  const q = query.trim().toLowerCase();
  const found = q
    ? extensions.flatMap((e) => lists[e.id]?.models ?? []).filter((m) => `${m.label} ${m.id} ${providerLook(m.provider, extensions).name}`.toLowerCase().includes(q))
    : [];
  // The models of the extension in use, or a note when it is no longer there.
  const own: ProviderModels | undefined = cur ? lists[cur.id] : look ? { models: [], note: `${look.name} is not installed.` } : extensions.length ? { models: [], note: 'Pick a model below.' } : { models: [], note: 'No AI models yet.' };
  const others = extensions.filter((e) => e.id !== settings.provider).map((e) => e.id);
  const isCurrent = (m: ModelInfo) => m.provider === settings.provider && m.id === settings.model;
  const flyList = fly ? lists[fly] : undefined;

  return (
    <div className="picker" ref={box} onKeyDown={open ? onKey : undefined}>
      <button
        type="button"
        ref={chip}
        className="chip model"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={look ? `${look.name} · ${chipLabel}` : chipLabel}
      >
        <ProviderMark mark={look?.mark ?? '+'} />
        <span className="chip-model">{chipLabel}</span>
        <ChevronDownIcon size={14} className="caret" />
      </button>
      {open ? (
        <div className="menu model-menu" ref={menu}>
          <label className="mm-search">
            <SearchIcon size={15} />
            <input
              ref={search}
              value={query}
              placeholder="Search models…"
              aria-label="Search models"
              onChange={(e) => {
                setQuery(e.target.value);
                setFly(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && found[0]) {
                  e.preventDefault();
                  choose(found[0]);
                }
              }}
            />
          </label>
          <div className="mm-list" ref={list} role="listbox" aria-label="Models">
            {q ? (
              <>
                <div className="menu-head">Models</div>
                {found.map((m) => (
                  <ModelRow key={`${m.provider}/${m.id}`} m={m} mark={markOf(m.provider)} current={isCurrent(m)} onPick={choose} />
                ))}
                {found.length === 0 ? <div className="menu-note">No models match.</div> : null}
              </>
            ) : (
              <>
                <div className="menu-head">Options</div>
                <button
                  type="button"
                  role="switch"
                  data-row
                  aria-checked={thinks && settings.thinking}
                  disabled={!thinks}
                  className="menu-item mm-option"
                  onMouseEnter={() => setFly(null)}
                  onClick={() => void save({ thinking: !settings.thinking })}
                  title={thinks ? 'Let the model think before it answers' : `${look?.name ?? 'This model'} does not think before it answers`}
                >
                  <BulbIcon size={15} />
                  <span className="menu-label">Thinking</span>
                  <span className="switch small" aria-hidden="true" />
                </button>
                <button type="button" className="menu-item mm-option soon" aria-disabled="true" title="Coming soon" onMouseEnter={() => setFly(null)}>
                  <TempChatIcon size={15} />
                  <span className="menu-label">Temporary chat</span>
                  <span className="mm-soon">Soon</span>
                  <span className="switch small" aria-hidden="true" />
                </button>
                <div className="menu-sep" />
                <div className="menu-head">Models</div>
                {!own ? <div className="menu-note">Loading models…</div> : null}
                {own?.note ? (
                  <div className="menu-note">
                    {own.note}
                    {own.setup ? (
                      <button type="button" className="menu-link" onClick={openSetup}>
                        Open Settings
                      </button>
                    ) : null}
                  </div>
                ) : null}
                <div onMouseEnter={() => setFly(null)}>
                  {own?.models.map((m) => (
                    <ModelRow key={m.id} m={m} mark={markOf(m.provider)} current={isCurrent(m)} onPick={choose} />
                  ))}
                </div>
                {others.map((id) => (
                  <button
                    type="button"
                    key={id}
                    data-row
                    data-provider={id}
                    className={`menu-item mm-row mm-more${fly === id ? ' open' : ''}`}
                    aria-haspopup="listbox"
                    aria-expanded={fly === id}
                    onMouseEnter={() => openFly(id, false)}
                    onClick={() => openFly(id, true)}
                  >
                    <ProviderMark mark={markOf(id)} />
                    <span className="menu-label">{providerLook(id, extensions).name}</span>
                    {configured(id) ? null : <span className="mm-soon">Set up</span>}
                    <ChevronRightIcon size={14} className="mm-chev" />
                  </button>
                ))}
              </>
            )}
          </div>
          {fly ? (
            <div className="menu mm-fly" ref={flyPanel} style={{ top: flyTop }} role="listbox" aria-label={`${providerLook(fly, extensions).name} models`}>
              {!flyList ? <div className="menu-note">Loading models…</div> : null}
              {flyList?.note ? (
                <div className="menu-note">
                  {flyList.note}
                  {flyList.setup ? (
                    <button type="button" className="menu-link" data-row onClick={openSetup}>
                      Open Settings
                    </button>
                  ) : null}
                </div>
              ) : null}
              {flyList?.models.map((m) => (
                <ModelRow key={m.id} m={m} mark={markOf(m.provider)} current={isCurrent(m)} onPick={choose} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
