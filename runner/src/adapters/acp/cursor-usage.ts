// How much of a Cursor plan a login has left, read off the TUI's own /usage
// panel (docs/protocol/settings.md, Accounts, "Cursor's plan usage").
// `cursor-agent acp` lists no usage command, and one sent anyway goes to the
// model and costs a turn; its `usage_update` would be the session's running
// cost, not the account's. Threadbear never reads the login's token, so the
// panel under a pty (pty-watch.ts) is the only way in. The panel is drawn
// for people, not a contract: anything that doesn't read as expected is no
// reading at all. cursor-agent 2026.11.22 draws:
//
//   Usage • Pro+                                    Resets 12月6日
//   Monthly plan and on-demand usage
//    Category        Current             Usage
//    Included        5% used             ████░
//    On-Demand       $0 / $30            ░░░░░
//
// Included is the plan's monthly window, which decides the login's room and
// its block. On-Demand is its paid allowance, kept as an allowance window
// that never decides the block: spending it down doesn't stop the plan.
// Money still in it does the opposite for the monthly window — Cursor runs
// on it past the plan's share — so while it has room a used-up window reads
// the floor with the funded detail, as Grok's balance does (usage.ts,
// FUNDED_DETAIL). Only with the allowance spent or absent is a used-up
// monthly window a block.
import type { UsageWindow } from '../../protocol.ts';
import type { AdapterOutput } from '../types.ts';
import { FUNDED_DETAIL, MIN_ROOM_PERCENT } from '../../usage.ts';

export type CursorUsage = { windows: UsageWindow[]; blocked?: boolean; plan?: string };

// As devin-usage.ts: the panel comes in one draw wrapped in escape codes.
function stripScreen(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g, '')
    .replace(/\x1b\[[0-9;:?! ]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[()][0-9A-B]/g, '')
    .replace(/\x1b[@-_]/g, '');
}

// "Usage • Pro+            Resets 12月6日": the plan after the bullet, the
// reset text it shows verbatim — localized, so kept as the window's detail,
// never parsed into a date.
const HEADER = /Usage\s*[•·]\s*([^\n\r]*?)(?:\s{2,}|$)/gm;
const RESETS = /\bResets\s+([^\n\r]{1,40})/;
// Top-level table rows only ("Included", "On-Demand"): the model groups
// under them ("   Auto", "   API") are named differently and deeper, so a
// leading space or two of the panel's own indent is allowed.
const INCLUDED = /^ {0,2}(?:Included|Plan)\s+(\d+(?:\.\d+)?)\s*%\s*used/m;
const ON_DEMAND = /^ {0,2}On-Demand\s+\$(\d+(?:\.\d+)?)\s*\/\s*\$(\d+(?:\.\d+)?)/m;

export function parseCursorUsage(text: string): CursorUsage | undefined {
  if (typeof text !== 'string' || !text) return undefined;
  const clean = stripScreen(text);
  const included = INCLUDED.exec(clean);
  const onDemand = ON_DEMAND.exec(clean);
  if (!included && !onDemand) return undefined;
  const windows: UsageWindow[] = [];
  let monthly: UsageWindow | undefined;
  if (included) {
    const used = Number(included[1]);
    if (!Number.isFinite(used) || used < 0 || used > 100) return undefined;
    const remaining = 100 - used;
    const resets = RESETS.exec(clean)?.[1]?.trim();
    monthly = { kind: 'monthly', title: 'Monthly', remainingPercent: remaining, ...(resets ? { detail: `Resets ${resets}` } : {}) };
    windows.push(monthly);
  }
  let funded = false;
  if (onDemand) {
    const [used, limit] = [Number(onDemand[1]), Number(onDemand[2])];
    if (Number.isFinite(used) && Number.isFinite(limit) && limit > 0 && used >= 0 && used <= limit) {
      windows.push({ kind: 'allowance', title: 'On-demand', remainingPercent: Math.round(((limit - used) / limit) * 1000) / 10, detail: `$${onDemand[1]} / $${onDemand[2]}` });
      funded = used < limit;
    }
  }
  if (!windows.length) return undefined;
  let blocked: boolean | undefined;
  if (monthly) {
    // The funded detail takes the reset text's place: what money is keeping
    // it going matters more there, and the runner knows the window by it.
    if (funded && monthly.remainingPercent < MIN_ROOM_PERCENT) {
      monthly.remainingPercent = MIN_ROOM_PERCENT;
      monthly.detail = FUNDED_DETAIL;
    }
    blocked = monthly.remainingPercent < MIN_ROOM_PERCENT;
  }
  // The plan's name from the panel header, the last "Usage • …" it drew.
  let plan: string | undefined;
  for (const m of clean.matchAll(HEADER)) plan = m[1]?.trim() || plan;
  return { windows, ...(blocked !== undefined ? { blocked } : {}), ...(plan ? { plan: plan.slice(0, 80) } : {}) };
}

// The reading for AcpAgent.limits: the panel's windows, blocked and plan.
export function cursorLimits(text: string): Extract<AdapterOutput, { kind: 'limits' }> | undefined {
  const read = parseCursorUsage(text);
  if (!read) return undefined;
  return { kind: 'limits', windows: read.windows, ...(read.blocked !== undefined ? { blocked: read.blocked } : {}), ...(read.plan ? { plan: read.plan } : {}) };
}
