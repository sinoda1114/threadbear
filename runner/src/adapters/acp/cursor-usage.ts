// How much of its plan a Cursor login has used, from Cursor's dashboard
// service, as T3 Code and the Cursor CLI's own usage screen read it. The CLI
// doesn't offer that screen over ACP (its sessions list no usage command, 29
// Nov 2026), and its turns carry no reading, so this is the only way in.
//
// Threadbear never reads the CLI's own login. It reads a Cursor user API key
// the user made for it (cursor.com/dashboard/integrations, User API Keys),
// kept in the runner's secrets folder as `cursor-api-key`, or CURSOR_API_KEY
// in the runner's environment. secrets-guard.ts keeps Claude threads without
// Full access out of that folder; a Full access thread can read it. The key is traded for an access token, as `@cursor/sdk` does,
// and the token asks three RPCs. Without a key nothing is sent.
//
// GetCurrentPeriodUsage, as seen on 29 Nov 2026 (a Super plan; values are
// examples, int64s come as strings):
//   { billingCycleStart: "1795678962476", billingCycleEnd: "1796283762476",
//     planUsage: { totalPercentUsed: 3.17, autoPercentUsed: 3.17 },
//     spendLimitUsage: { limitType: "user" }, enabled: true, ... }
// GetPlanInfo:
//   { planInfo: { planName: "Super", includedUsagePeriod: "INCLUDED_USAGE_PERIOD_WEEKLY",
//                 includedUsageResetsAt: "1796283762476", billingCycleEnd: "1797092504134" } }
// GetMe: { email, ... }; only the email is read.
//
// The included usage is the window, its period from GetPlanInfo (or the
// cycle's length when that says nothing). Auto and API are shown as windows
// of their own only when Cursor reports both, and never decide the login's
// room. When included usage runs out (under MIN_ROOM_PERCENT) while on-demand
// spending or bonus credits still have room, the window holds MIN_ROOM_PERCENT
// with FUNDED_DETAIL (as grok-billing.ts does) and blocked: false so pools
// keep using the login instead of waiting until the next cycle reset. Without
// extra spend, remainingPercent drops to 0 so pools move off it; a turn that
// fails with a 402 or an out-of-usage message also marks the login through the
// existing ACP check (connection.ts, outOfUsage).
import fs from 'node:fs';
import path from 'node:path';
import type { UsageWindow, UsageWindowKind } from '../../protocol.ts';
import type { AdapterOutput } from '../types.ts';
import { MIN_ROOM_PERCENT } from '../../usage.ts';
import { FUNDED_DETAIL } from './grok-billing.ts';
import { isPlainObject } from './plain-object.ts';

type Limits = Extract<AdapterOutput, { kind: 'limits' }>;

export const CURSOR_API = 'https://api2.cursor.sh';
export const CURSOR_KEY_FILE = 'cursor-api-key';
// Each request's own limit; the whole read stays inside limit-recheck's.
export const CURSOR_REQUEST_MS = 10_000;

const DAY_MS = 24 * 60 * 60_000;

const PERIODS: Record<string, { kind: UsageWindowKind; title: string }> = {
  INCLUDED_USAGE_PERIOD_DAILY: { kind: 'daily', title: 'Daily' },
  INCLUDED_USAGE_PERIOD_WEEKLY: { kind: 'weekly', title: 'Weekly' },
  INCLUDED_USAGE_PERIOD_MONTHLY: { kind: 'monthly', title: 'Monthly' },
};

// The user's key: the secrets folder's file first, then the environment.
export function cursorApiKey(dataDir: string | undefined, env: NodeJS.ProcessEnv): string | undefined {
  if (dataDir) {
    try {
      const key = fs.readFileSync(path.join(dataDir, 'secrets', CURSOR_KEY_FILE), 'utf8').trim();
      if (key) return key;
    } catch {
      // No file: try the environment.
    }
  }
  return env.CURSOR_API_KEY?.trim() || undefined;
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

function msIso(v: unknown): string | undefined {
  const n = num(v);
  return n !== undefined && n > 0 ? new Date(n).toISOString() : undefined;
}

const clamp = (n: number) => Math.max(0, Math.min(100, n));

// The period the included usage resets on: GetPlanInfo's word for it, or
// the billing cycle's length.
function period(plan: Record<string, unknown>, usage: Record<string, unknown>): { kind: UsageWindowKind; title: string } {
  const named = PERIODS[String(plan.includedUsagePeriod ?? '')];
  if (named) return named;
  const start = num(usage.billingCycleStart);
  const end = num(usage.billingCycleEnd);
  if (start !== undefined && end !== undefined && end > start) {
    const days = (end - start) / DAY_MS;
    if (days <= 1.5) return PERIODS.INCLUDED_USAGE_PERIOD_DAILY!;
    if (days <= 8) return PERIODS.INCLUDED_USAGE_PERIOD_WEEKLY!;
    return PERIODS.INCLUDED_USAGE_PERIOD_MONTHLY!;
  }
  return { kind: 'other', title: 'Included' };
}

// Whether Cursor still has spending room past its included plan usage
// (bonus credits, an individual or pooled on-demand spend limit with room
// left, or uncapped on-demand spending). Protobuf JSON can serialize inactive
// limits as 0, so a 0 pooled limit on a 'user' account does not mask remaining
// individual spend (and vice versa).
function hasExtraSpend(usage: Record<string, unknown>, pu: Record<string, unknown>): boolean {
  if (pu.remainingBonus === true) return true;
  const sl = isPlainObject(usage.spendLimitUsage) ? usage.spendLimitUsage : undefined;
  if (!sl) return usage.onDemandEnabled === true;

  const indLim = num(sl.individualLimit);
  const indUsed = num(sl.individualUsed) ?? 0;
  const indRem = num(sl.individualRemaining);
  const indHasRoom = indRem !== undefined ? indRem > 0 : indLim !== undefined && indLim > 0 && indUsed < indLim;
  const indExhausted =
    (indLim !== undefined && indLim > 0 && !indHasRoom) ||
    (indRem !== undefined && indRem <= 0 && (indLim === undefined || indLim > 0) && indUsed > 0);

  const poolLim = num(sl.pooledLimit);
  const poolUsed = num(sl.pooledUsed) ?? 0;
  const poolRem = num(sl.pooledRemaining);
  const poolHasRoom = poolRem !== undefined ? poolRem > 0 : poolLim !== undefined && poolLim > 0 && poolUsed < poolLim;
  const poolExhausted =
    (poolLim !== undefined && poolLim > 0 && !poolHasRoom) ||
    (poolRem !== undefined && poolRem <= 0 && (poolLim === undefined || poolLim > 0) && poolUsed > 0);

  if (indExhausted || poolExhausted) return false;
  const limitType = typeof sl.limitType === 'string' ? sl.limitType.toLowerCase() : '';
  if (limitType === 'user' || limitType === 'individual') {
    if (indHasRoom) return true;
  } else if (limitType === 'team') {
    if (poolHasRoom) return true;
  } else if (indHasRoom || poolHasRoom) {
    return true;
  }

  const totalSpend = num(sl.totalSpend);
  if (totalSpend !== undefined && totalSpend > 0) return true;
  return sl.enabled === true || usage.onDemandEnabled === true;
}

// The reading from the three answers, or undefined when the usage answer has
// no share used (an Enterprise team's spend, or a shape this doesn't know).
export function cursorLimits(usage: unknown, planAnswer?: unknown, me?: unknown): Limits | undefined {
  if (!isPlainObject(usage) || !isPlainObject(usage.planUsage)) return undefined;
  const pu = usage.planUsage;
  const included = num(pu.includedSpend);
  const limit = num(pu.limit);
  // As the CLI's usage screen works it out.
  const used = num(pu.totalPercentUsed) ?? (included !== undefined && limit !== undefined && limit > 0 ? (included / limit) * 100 : undefined);
  if (used === undefined) return undefined;
  const plan = isPlainObject(planAnswer) && isPlainObject(planAnswer.planInfo) ? planAnswer.planInfo : {};
  const shape = period(plan, usage);
  const resetsAt = msIso(plan.includedUsageResetsAt) ?? msIso(usage.billingCycleEnd);
  const at = (w: UsageWindow): UsageWindow => (resetsAt ? { ...w, resetsAt } : w);
  const main = at({ kind: shape.kind, title: shape.title, remainingPercent: clamp(100 - used) });
  const funded = main.remainingPercent < MIN_ROOM_PERCENT && hasExtraSpend(usage, pu);
  if (funded) {
    main.remainingPercent = MIN_ROOM_PERCENT;
    main.detail = FUNDED_DETAIL;
  }
  const windows: UsageWindow[] = [main];
  const aside: string[] = [];
  const auto = num(pu.autoPercentUsed);
  const api = num(pu.apiPercentUsed);
  if (auto !== undefined && api !== undefined) {
    const kind: UsageWindowKind = shape.kind === 'weekly' ? 'weekly_model' : 'other';
    for (const [name, share] of [['Auto', auto], ['API', api]] as const) {
      const title = `${shape.title} ${name}`;
      windows.push(at({ kind, title, remainingPercent: clamp(100 - share) }));
      aside.push(title);
    }
  }
  const out: Limits = { kind: 'limits', windows };
  if (funded) out.blocked = false;
  if (aside.length) out.aside = aside;
  if (typeof plan.planName === 'string' && plan.planName.trim()) out.plan = plan.planName.trim();
  if (isPlainObject(me) && typeof me.email === 'string' && me.email.includes('@')) out.email = me.email.trim();
  return out;
}

export type CursorReadOptions = { dataDir?: string; env: NodeJS.ProcessEnv; fetch?: typeof fetch; timeoutMs?: number };

async function post(f: typeof fetch, url: string, token: string, timeoutMs: number, headers: Record<string, string> = {}): Promise<unknown> {
  const res = await f(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'threadbear-runner', ...headers },
    body: '{}',
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`${new URL(url).pathname} answered HTTP ${res.status}`);
  return res.json();
}

// The login's reading, or undefined with no key. Throws, with why for the
// log, when Cursor can't be read.
export async function readCursorUsage(o: CursorReadOptions): Promise<Limits | undefined> {
  const key = cursorApiKey(o.dataDir, o.env);
  if (!key) return undefined;
  const f = o.fetch ?? fetch;
  const ms = o.timeoutMs ?? CURSOR_REQUEST_MS;
  const exchanged = await post(f, `${CURSOR_API}/auth/exchange_user_api_key`, key, ms);
  const token = isPlainObject(exchanged) && typeof exchanged.accessToken === 'string' ? exchanged.accessToken : '';
  if (!token) throw new Error('the key exchange gave no access token');
  const rpc = (name: string) => post(f, `${CURSOR_API}/aiserver.v1.DashboardService/${name}`, token, ms, { 'connect-protocol-version': '1', 'x-cursor-client-type': 'cli' });
  // The plan and the email only add to the reading, so either may fail.
  const [usage, plan, me] = await Promise.all([rpc('GetCurrentPeriodUsage'), rpc('GetPlanInfo').catch(() => undefined), rpc('GetMe').catch(() => undefined)]);
  const limits = cursorLimits(usage, plan, me);
  if (!limits) throw new Error("Cursor's usage answer had no share used");
  return limits;
}

// ——— The pty read, when no API key is saved ———
// The same plan usage off the TUI's own /usage panel, for a login with no
// key saved (adapter.ts serviceNow's fallback): the panel is drawn for
// people, not a contract, so anything that doesn't read is no reading.
// cursor-agent 2026.11.22 draws:
//
//   Usage • Pro+                                    Resets 12月6日
//   Monthly plan and on-demand usage
//    Category        Current             Usage
//    Included        5% used             ████░
//    On-Demand       $0 / $30            ░░░░░
//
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
export function cursorPanelLimits(text: string): Extract<AdapterOutput, { kind: 'limits' }> | undefined {
  const read = parseCursorUsage(text);
  if (!read) return undefined;
  return { kind: 'limits', windows: read.windows, ...(read.blocked !== undefined ? { blocked: read.blocked } : {}), ...(read.plan ? { plan: read.plan } : {}) };
}
