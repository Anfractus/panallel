// The settings window's first page: usage at a glance, counted from the
// chats saved on this computer. The service sends numbers only, never text.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { providerLook } from '@diptych/protocol/extension.js';
import type { ExtensionInfo, UsageSummary } from '@diptych/protocol/types.js';
import type { AccountsState, SettingsPageId } from '../shared/api.js';
import { Card, StatBody, percent, toneFor } from './cards.js';
import { BarChart, HeatLegend, Heatmap, LineChart, MetricSwitch, RangePicker, heatRange, useWidth, weeksFor, type Point } from './charts.js';
import { BarsIcon, BoltIcon, ChevronLeftIcon, ChevronRightIcon, InfoIcon, KeyIcon, LineChartIcon, PlusIcon, PulseIcon, ReceiptIcon } from './icons.js';
import { settingsApi as api } from './settings-api.js';
import { MONTHS, addDays, between, byDay, byModel, compact, daysInMonth, localCost, monthIndex, nextMonth, previousMonth, shortDate, shown, usd, type Metric } from './usage.js';

export const ISSUES_URL = 'https://github.com/Anfractus/diptych/issues/new';

/** Usage from the service, read again when the window comes back to the front and every minute. */
export function useUsage(): { usage: UsageSummary | null; error: string | null } {
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      api.usage().then(
        (u) => {
          if (!live) return;
          setUsage(u);
          setError(null);
        },
        (err: Error) => live && setError(err.message),
      );
    void load();
    const timer = setInterval(load, 60_000);
    window.addEventListener('focus', load);
    return () => {
      live = false;
      clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, []);
  return { usage, error };
}

export type Go = (page: SettingsPageId, focus?: string) => void;

function scrollTo(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function Activity({ usage }: { usage: UsageSummary }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [back, setBack] = useState(0);
  const days = useMemo(() => byDay(usage), [usage]);
  const weeks = weeksFor(width);
  const end = addDays(usage.today, -back * weeks * 7);
  const { start, end: last } = heatRange(end, weeks);
  const shownEnd = last > usage.today ? usage.today : last;
  let peak: { day: string; tokens: number } | null = null;
  for (let i = 0; i < weeks * 7; i++) {
    const day = addDays(start, i);
    const t = days.get(day)?.tokens ?? 0;
    if (t > 0 && (!peak || t > peak.tokens)) peak = { day, tokens: t };
  }
  const first = usage.rows[0]?.day;
  const range = `${MONTHS[monthIndex(start)]}${start.slice(0, 4) !== shownEnd.slice(0, 4) ? ` ${start.slice(0, 4)}` : ''} – ${MONTHS[monthIndex(shownEnd)]} ${shownEnd.slice(0, 4)}`;
  return (
    <Card
      icon={<PulseIcon />}
      title="Activity"
      className="ov-wide"
      extra={
        <div className="pager">
          <button type="button" className="icon" aria-label="Earlier" disabled={!first || first >= start} onClick={() => setBack(back + 1)}>
            <ChevronLeftIcon size={14} />
          </button>
          <span className="pager-range">{range}</span>
          <button type="button" className="icon" aria-label="Later" disabled={back === 0} onClick={() => setBack(Math.max(0, back - 1))}>
            <ChevronRightIcon size={14} />
          </button>
        </div>
      }
    >
      <div ref={ref}>{width ? <Heatmap days={days} start={start} weeks={weeks} today={usage.today} /> : null}</div>
      <footer className="ov-foot">
        <span className="ov-peak">
          {peak ? `Peak: ${compact(peak.tokens)} tokens (${shortDate(peak.day)})` : 'No replies in these months'}
          <span className="ov-info" title="The day with the most tokens in the months shown. Each square is a day; the darker, the more tokens.">
            <InfoIcon size={13} />
          </span>
        </span>
        <HeatLegend />
      </footer>
    </Card>
  );
}

function DailyUsage({ usage, budget }: { usage: UsageSummary; budget?: number }) {
  const [metric, setMetric] = useState<Metric>('tokens');
  const [range, setRange] = useState(7);
  const days = useMemo(() => byDay(usage), [usage]);
  const points: Point[] = [];
  for (let i = range - 1; i >= 0; i--) {
    const day = addDays(usage.today, -i);
    points.push({ day, value: days.get(day)?.[metric] ?? 0 });
  }
  const total = points.reduce((s, p) => s + p.value, 0);
  const guide =
    metric === 'cost' && budget
      ? { value: budget / daysInMonth(usage.today), label: `Budget per day ${usd(budget / daysInMonth(usage.today))}` }
      : total > 0
        ? { value: total / range, label: `Average ${shown(metric, total / range)}` }
        : undefined;
  return (
    <Card
      icon={<LineChartIcon />}
      title="Daily usage"
      id="daily"
      extra={
        <>
          <MetricSwitch value={metric} onChange={setMetric} />
          <RangePicker value={range} onChange={setRange} />
        </>
      }
    >
      <LineChart points={points} metric={metric} guide={guide} />
      <p className="ov-note">
        {total > 0 ? `${shown(metric, total)}${metric === 'tokens' ? ' tokens' : ''} in the last ${range} days` : `No replies in the last ${range} days`}
      </p>
    </Card>
  );
}

function ByModel({ usage, extensions }: { usage: UsageSummary; extensions: ExtensionInfo[] }) {
  const [metric, setMetric] = useState<Metric>('tokens');
  const [range, setRange] = useState(7);
  const items = byModel(usage, addDays(usage.today, -(range - 1)), usage.today, metric);
  const total = items.reduce((s, m) => s + m[metric], 0);
  const top = items[0];
  return (
    <Card
      icon={<BarsIcon />}
      title="Usage by model"
      id="models"
      extra={
        <>
          <MetricSwitch value={metric} onChange={setMetric} />
          <RangePicker value={range} onChange={setRange} />
        </>
      }
    >
      {items.length ? <BarChart items={items} metric={metric} markOf={(id) => providerLook(id, extensions).mark} /> : <div className="ov-empty">No replies in the last {range} days</div>}
      <p className="ov-note">
        {top && total > 0 ? (
          <>
            <span className="ov-strong">{top.model}</span>: {shown(metric, top[metric])}
            {metric === 'tokens' ? ' tokens' : ''} ({percent(top[metric] / total)} of the total)
          </>
        ) : (
          'Each bar is one model; the letter on it is its provider.'
        )}
      </p>
    </Card>
  );
}

function QuickActions({ go }: { go: Go }) {
  const actions: [string, () => void][] = [
    ['Add an API key', () => go('accounts')],
    ['Set a monthly budget', () => go('costs', 'budget')],
    ['Edit the system prompt', () => go('chats', 'prompt')],
    ['Report a problem', () => api.openLink(ISSUES_URL)],
  ];
  return (
    <Card
      icon={<BoltIcon />}
      title="Quick actions"
      className="ov-wide"
      extra={
        <button type="button" className="secondary small" onClick={() => go('accounts')}>
          <PlusIcon size={14} />
          Add API key
        </button>
      }
    >
      <div className="quick">
        {actions.map(([label, act]) => (
          <button key={label} type="button" className="quick-item" onClick={act}>
            <span>{label}</span>
            <ChevronRightIcon size={14} />
          </button>
        ))}
      </div>
    </Card>
  );
}

/** How an extension is paid for and set up, in a line. */
function blurbOf(ext: ExtensionInfo): string {
  if (ext.billing === 'plan') return 'Use the plan you already pay for. You sign in in your browser.';
  if (ext.billing === 'local') return 'Runs on your own computer.';
  if (ext.auth.type === 'apiKey') return 'Pay as you go, with an API key.';
  return ext.description;
}

function ProviderCard({ ext, state, go }: { ext: ExtensionInfo; state: AccountsState; go: Go }) {
  const on = ext.status.configured;
  const kind = ext.auth.type;
  const value =
    kind === 'signin'
      ? on
        ? (ext.status.account ?? 'Signed in')
        : state.signingIn === ext.id
          ? 'Signing in…'
          : 'Not connected'
      : kind === 'apiKey'
        ? on
          ? 'Saved'
          : 'Not added'
        : on
          ? 'Ready'
          : 'Not ready';
  return (
    <section className="ov-card provider" aria-label={ext.name}>
      <header className="ov-head">
        <span className="provider-mark">{ext.mark}</span>
        <h3>{ext.name}</h3>
        <span className={`pill${on ? ' on' : ''}`}>{on ? (kind === 'signin' ? 'Signed in' : kind === 'apiKey' ? 'Key saved' : 'Ready') : 'Not set up'}</span>
      </header>
      <p className="ov-text">{blurbOf(ext)}</p>
      <div className="provider-row">
        <span className="provider-label">{kind === 'signin' ? 'Account' : kind === 'apiKey' ? 'Key' : 'Status'}</span>
        <span className="provider-value">{value}</span>
        <button type="button" className="secondary small" onClick={() => go('accounts')}>
          {kind === 'signin' ? (on ? 'Manage' : 'Sign in') : kind === 'apiKey' ? (on ? 'Replace' : 'Add key') : 'Details'}
        </button>
      </div>
    </section>
  );
}

export function Overview({ state, go }: { state: AccountsState; go: Go }) {
  const { usage, error } = useUsage();
  const settings = state.settings;
  const added = state.extensions;
  const connected = added.filter((e) => e.status.configured);

  const summary = useMemo(() => {
    if (!usage) return null;
    const monthStart = `${usage.today.slice(0, 7)}-01`;
    const month = between(usage, monthStart, usage.today);
    const prev = previousMonth(usage.today);
    const last = between(usage, `${prev}-01`, addDays(monthStart, -1));
    return { month, last, prevName: MONTHS[Number(prev.slice(5, 7)) - 1], resets: shortDate(nextMonth(usage.today)) };
  }, [usage]);

  return (
    <>
      {error ? <p className="set-note error">{error}</p> : null}
      <div className="ov-grid three">
        <Card icon={<BoltIcon />} title="Tokens this month">
          {summary ? (
            <StatBody
              value={compact(summary.month.tokens)}
              of=" tokens"
              pct={summary.last.tokens > 0 ? `(${percent(summary.month.tokens / summary.last.tokens)} of ${summary.prevName})` : undefined}
              tone="ok"
              fill={summary.last.tokens > 0 ? summary.month.tokens / summary.last.tokens : 0}
              sub={`${summary.month.replies} ${summary.month.replies === 1 ? 'reply' : 'replies'} · Resets ${summary.resets}`}
              actions={
                <>
                  <button type="button" className="ghost small" onClick={() => go('costs', 'months')}>
                    By month
                  </button>
                  <button type="button" className="secondary small" onClick={() => scrollTo('daily')}>
                    Daily usage
                  </button>
                </>
              }
            />
          ) : (
            <p className="ov-wait">Counting…</p>
          )}
        </Card>
        <Card icon={<ReceiptIcon />} title="Cost this month">
          {summary ? (
            <StatBody
              value={usd(summary.month.cost)}
              of={settings.budget ? ` / ${usd(settings.budget)}` : undefined}
              pct={settings.budget ? `(${percent(summary.month.cost / settings.budget)})` : undefined}
              tone={settings.budget ? toneFor(summary.month.cost / settings.budget) : 'none'}
              fill={settings.budget ? summary.month.cost / settings.budget : 0}
              sub={[settings.budget ? `Resets ${summary.resets}` : 'No monthly budget', localCost(summary.month.cost, settings.currency)].filter(Boolean).join(' · ')}
              actions={
                <>
                  <button type="button" className="ghost small" onClick={() => go('costs', 'currency')}>
                    Currency
                  </button>
                  <button type="button" className="secondary small" onClick={() => go('costs', 'budget')}>
                    {settings.budget ? 'Change budget' : 'Set budget'}
                  </button>
                </>
              }
            />
          ) : (
            <p className="ov-wait">Counting…</p>
          )}
        </Card>
        <Card icon={<KeyIcon />} title="Accounts">
          <StatBody
            value={String(connected.length)}
            of={` / ${added.length} connected`}
            pct={added.length ? `(${percent(connected.length / added.length)})` : ''}
            tone={connected.length ? 'ok' : 'none'}
            fill={added.length ? connected.length / added.length : 0}
            sub={connected.length ? connected.map((e) => e.name).join(' · ') : added.length ? 'Nothing connected yet' : 'No AI models added yet'}
            actions={
              <>
                <button type="button" className="ghost small" onClick={() => go('accounts')}>
                  Manage
                </button>
                <button type="button" className="secondary small" onClick={() => go('accounts')}>
                  Connect
                </button>
              </>
            }
          />
        </Card>
      </div>

      {usage ? (
        <>
          <Activity usage={usage} />
          <div className="ov-grid two">
            <DailyUsage usage={usage} budget={settings.budget} />
            <ByModel usage={usage} extensions={state.extensions} />
          </div>
        </>
      ) : null}

      <QuickActions go={go} />

      {added.length ? (
        <div className="ov-grid three">
          {added.map((ext) => (
            <ProviderCard key={ext.id} ext={ext} state={state} go={go} />
          ))}
        </div>
      ) : null}
    </>
  );
}
