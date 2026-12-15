// What the programs in a terminal say they are doing, made ready to show.
import type { ProgramState, ProgramStatus, TerminalInfo } from './core.js';

/** How much a state asks for the user's attention. */
const URGENCY: Record<ProgramState, number> = { blocked: 4, error: 3, working: 2, done: 1, idle: 0 };

/** A one-character mark for the list of terminals. */
export const ACTIVITY_MARK: Record<ProgramState, string> = { working: '◌', blocked: '!', done: '✓', error: '✗', idle: ' ' };

/** States worth telling the user about when they start. */
export function needsAttention(state: ProgramState): boolean {
  return state === 'done' || state === 'blocked' || state === 'error';
}

/**
 * The record that says the most about a terminal: the one that needs the user
 * most, and of equals the program's main record, which comes first.
 */
export function activityOf(t: TerminalInfo): ProgramStatus | undefined {
  let best: ProgramStatus | undefined;
  for (const r of t.program_status ?? []) {
    if (!best || URGENCY[r.state] > URGENCY[best.state]) best = r;
  }
  return best;
}

// Characters that are invisible or turn text around, which a program could use to mislead.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f؜​-‏‪-‮⁠-⁩﻿]/g;

/** Text a program reported, safe to show on one line. */
export function cleanText(text: string): string {
  return text.replace(HIDDEN, '').replace(/\s+/g, ' ').trim();
}

/** A command to show on one line: hidden characters removed, arguments with spaces quoted. */
export function commandText(argv: string[]): string {
  return argv
    .map((arg) => {
      const s = arg.replace(/\s/g, ' ').replace(HIDDEN, '');
      return s === '' || s.includes(' ') ? `"${s.replace(/"/g, '\\"')}"` : s;
    })
    .join(' ');
}

/** The mark for a terminal waiting to run again after a restart. */
export const WAITING_MARK = '↻';

const WAITING: Record<NonNullable<ProgramStatus['kind']>, string> = {
  permission: 'waiting for approval',
  question: 'waiting for an answer',
  auth: 'waiting for sign-in',
};

/** A short description, such as `working 40%` or `waiting for approval: Deploy to production?`. */
export function describeActivity(s: ProgramStatus, withMessage = true): string {
  let text: string;
  switch (s.state) {
    case 'working':
      text = s.progress === undefined ? 'working' : `working ${s.progress}%`;
      break;
    case 'blocked':
      text = s.kind ? WAITING[s.kind] : 'waiting for you';
      if (s.progress !== undefined) text += ` (${s.progress}%)`;
      break;
    case 'done':
      text = 'done';
      break;
    case 'error':
      text = 'failed';
      break;
    default:
      text = 'idle';
  }
  const msg = withMessage && s.msg ? cleanText(s.msg) : '';
  return msg ? `${text}: ${msg}` : text;
}
