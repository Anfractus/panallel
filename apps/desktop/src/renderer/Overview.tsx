// The settings window's first page: usage at a glance, counted from the
// chats saved on this computer. The service sends numbers only, never text.
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { PROVIDERS, PROVIDER_ORDER } from '@diptych/protocol/providers.js';
import type { ProviderId, UsageSummary } from '@diptych/protocol/types.js';
import type { AccountsState, SettingsPageId } from '../shared/api.js';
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

function Card({ icon, title, extra, className, children, id }: { icon: ReactNode; title: string; extra?: ReactNode; className?: string; children: ReactNode; id?: string }) {
  return (
    <section className={`ov-card${className ? ` ${className}` : ''}`} aria-label={title} id={id}>
      <header className="ov-head">
        <span className="ov-icon">{icon}</span>
        <h3>{title}</h3>
        {extra ? <div className="ov-extra">{extra}</div> : null}
      </header>
      {children}
    </section>
  );
}

type Tone = 'ok' | 'warn' | 'err' | 'none';

/** A number, how far it is along, a line about it and what to do. */
function StatBody({ value, of, pct, tone, fill, sub, actions }: { value: string; of?: string; pct?: string; tone: Tone; fill: number; sub: string; actions: ReactNode }) {
  return (
    <>
      <p className="ov-stat">
        <span className="ov-num">{value}</span>
        {of ? <span className="ov-of">{of}</span> : null}
        {pct ? <span className="ov-pct">{pct}</span> : null}
      </p>
      <div className="meter" role="presentation">
        <span className={`meter-fill ${tone}`} style={{ width: `${Math.round(Math.max(0, Math.min(1, fill)) * 100)}%` }} />
      </div>
      <p className="ov-sub">{sub}</p>
      <div className="ov-actions">{actions}</div>
    </>
  );
}

const percent = (n: number) => `${Math.round(n * 100)}%`;
const toneFor = (r: number): Tone => (r >= 0.9 ? 'err' : r >= 0.6 ? 'warn' : 'ok');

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

function ByModel({ usage }: { usage: UsageSummary }) {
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
      {items.length ? <BarChart items={items} metric={metric} /> : <div className="ov-empty">No replies in the last {range} days</div>}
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

const BLURBS: Record<ProviderId, string> = {
  deepseek: 'Pay as you go, with an API key.',
  chatgpt: 'Use your ChatGPT Plus or Pro plan. You sign in in your browser.',
  openai: 'Pay as you go, with an OpenAI API key.',
};

function ProviderCard({ id, state, go }: { id: ProviderId; state: AccountsState; go: Go }) {
  const status = state.providers.find((p) => p.id === id);
  const on = Boolean(status?.configured);
  const name = PROVIDERS[id].name;
  const signIn = id === 'chatgpt';
  const value = signIn ? (on ? (status?.email ?? 'Signed in') : state.signingIn ? 'Signing in…' : 'Not connected') : on ? 'Saved' : 'Not added';
  return (
    <section className="ov-card provider" aria-label={name}>
      <header className="ov-head">
        <span className="provider-mark">{name.slice(0, 1)}</span>
        <h3>{name}</h3>
        <span className={`pill${on ? ' on' : ''}`}>{on ? (signIn ? 'Signed in' : 'Key saved') : 'Not set up'}</span>
      </header>
      <p className="ov-text">{BLURBS[id]}</p>
      <div className="provider-row">
        <span className="provider-label">{signIn ? 'Account' : 'Key'}</span>
        <span className="provider-value">{value}</span>
        <button type="button" className="secondary small" onClick={() => go('accounts')}>
          {signIn ? (on ? 'Manage' : 'Sign in') : on ? 'Replace' : 'Add key'}
        </button>
      </div>
    </section>
  );
}

export function Overview({ state, go }: { state: AccountsState; go: Go }) {
  const { usage, error } = useUsage();
  const settings = state.settings;
  const connected = PROVIDER_ORDER.filter((id) => state.providers.find((p) => p.id === id)?.configured);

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
            of={` / ${PROVIDER_ORDER.length} connected`}
            pct={`(${percent(connected.length / PROVIDER_ORDER.length)})`}
            tone={connected.length ? 'ok' : 'none'}
            fill={connected.length / PROVIDER_ORDER.length}
            sub={connected.length ? connected.map((id) => PROVIDERS[id].name).join(' · ') : 'Nothing connected yet'}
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
            <ByModel usage={usage} />
          </div>
        </>
      ) : null}

      <QuickActions go={go} />

      <div className="ov-grid three">
        {PROVIDER_ORDER.map((id) => (
          <ProviderCard key={id} id={id} state={state} go={go} />
        ))}
      </div>
    </>
  );
}
