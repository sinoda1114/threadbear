// How much of a Devin plan a login has left, read off the TUI's own status
// line: `Pro · 0% remaining (resets in 5h 50m)` (docs/protocol/settings.md,
// Accounts, "Devin's plan usage"). `devin acp` answers "Unknown command:
// /usage" — the command is the REPL's own — and `usage_update` is the
// session's running cost, not the account's. Threadbear never reads the
// login's credentials, so the status line under a pty (pty-watch.ts) is
// the only way in. What it draws is for people, not a contract: anything
// that doesn't read as expected is no reading at all. A Devin login shows
// one quota window, so it always decides the login's room and its block.
//
// A used-up quota is no block: a free model doesn't use it, and a paid one
// may go on overage billing (Mike, 29 Nov 2026: threads ran for hours with
// the status line at "0% remaining", and chose it stays schedulable). As
// with Grok's balance (usage.ts, FUNDED_DETAIL) nothing says how much
// overage buys, so the window reads the least room pools still use rather
// than 0%, and its detail says why without calling free models overage. A
// login whose plan truly stops at 0% fails its turns instead, and ranDry
// holds it out itself.
import type { UsageWindow } from '../../protocol.ts';
import type { AdapterOutput } from '../types.ts';
import { DEVIN_CONTINUATION_DETAIL, MIN_ROOM_PERCENT } from '../../usage.ts';

export type DevinStatus = { plan: string; remainingPercent: number; resetInMs?: number };

// The TUI draws the line in one write, wrapped in a dim SGR: take the escape
// codes out first, then the last status line in what it drew (it redraws).
function stripScreen(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g, '')
    .replace(/\x1b\[[0-9;:?! ]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[()][0-9A-B]/g, '')
    .replace(/\x1b[@-_]/g, '');
}

// "Pro · 0% remaining (resets in 5h 50m)" — the reset span optional, and
// only read when it's a relative one ("in 5h 50m", "in 2d 3h"); an absolute
// or unknown phrasing is left out rather than guessed.
const STATUS = /([^\n\r·]{1,40}?)\s*·\s*(\d+(?:\.\d+)?)\s*%\s*remaining(?:\s*\(\s*resets?\s+in\s+([^)]*?)\s*\))?/g;
const SPAN_PART = /(\d+)\s*([dhms])/g;

export function parseDevinStatus(text: string): DevinStatus | undefined {
  if (typeof text !== 'string' || !text) return undefined;
  const clean = stripScreen(text);
  let plan: string | undefined;
  let remaining: number | undefined;
  let span: string | undefined;
  for (const m of clean.matchAll(STATUS)) {
    plan = m[1];
    remaining = Number(m[2]);
    span = m[3];
  }
  if (plan === undefined || remaining === undefined || !Number.isFinite(remaining) || remaining < 0 || remaining > 100) return undefined;
  plan = plan.trim();
  if (!plan) return undefined;
  let resetInMs: number | undefined;
  if (span !== undefined) {
    let ms = 0;
    let parts = 0;
    SPAN_PART.lastIndex = 0;
    let whole = '';
    for (const p of span.matchAll(SPAN_PART)) {
      whole += p[0];
      parts++;
      ms += Number(p[1]) * { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 }[p[2] as 'd' | 'h' | 'm' | 's'];
    }
    // Only when the span was nothing but units: "in 5h 50m" yes, "tomorrow" no.
    if (parts && whole.replace(/\s/g, '') === span.replace(/\s/g, '')) resetInMs = ms;
  }
  return { plan: plan.slice(0, 80), remainingPercent: remaining, ...(resetInMs !== undefined ? { resetInMs } : {}) };
}

// The reading for AcpAgent.limits: the status line's window as a Quota one
// (kind 'other': its span isn't 5 hours or a week, so no pace is worked out
// for it). The relative reset becomes an absolute resetsAt against `now`.
export function devinLimits(text: string, now: number = Date.now()): Extract<AdapterOutput, { kind: 'limits' }> | undefined {
  const read = parseDevinStatus(text);
  if (!read) return undefined;
  const window: UsageWindow = { kind: 'other', title: 'Quota', remainingPercent: read.remainingPercent, ...(read.resetInMs !== undefined ? { resetsAt: new Date(now + read.resetInMs).toISOString() } : {}) };
  if (window.remainingPercent < MIN_ROOM_PERCENT) {
    window.remainingPercent = MIN_ROOM_PERCENT;
    window.detail = DEVIN_CONTINUATION_DETAIL;
  }
  return { kind: 'limits', windows: [window], blocked: window.remainingPercent < MIN_ROOM_PERCENT, plan: read.plan };
}
