// Cards with a number and how far along it is, in the overview and on the home page.
import type { ReactNode } from 'react';

export function Card({ icon, title, extra, className, children, id }: { icon: ReactNode; title: string; extra?: ReactNode; className?: string; children: ReactNode; id?: string }) {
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

export type Tone = 'ok' | 'warn' | 'err' | 'none';

/** A number, how far it is along, a line about it and what to do. */
export function StatBody({ value, of, pct, tone, fill, sub, actions }: { value: string; of?: string; pct?: string; tone: Tone; fill: number; sub: string; actions: ReactNode }) {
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

export const percent = (n: number) => `${Math.round(n * 100)}%`;
export const toneFor = (r: number): Tone => (r >= 0.9 ? 'err' : r >= 0.6 ? 'warn' : 'ok');
