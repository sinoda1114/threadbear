// Claude Code's get_usage control reply as a limits reading. The reply is
// experimental and its rows are server-shaped, so this parses it loosely:
// rows the server sends win, the older top-level windows are the fallback.
import type { AdapterOutput } from '../types.ts';
import type { UsageWindow, UsageWindowKind } from '../../protocol.ts';

type Limits = Extract<AdapterOutput, { kind: 'limits' }>;
type AnyMsg = Record<string, unknown>;

function isObject(v: unknown): v is AnyMsg {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function iso(v: unknown): string | undefined {
  const s = str(v);
  return s && !Number.isNaN(Date.parse(s)) ? s : undefined;
}

const clamp = (n: number) => Math.max(0, Math.min(100, n));
// get_usage reports a percent used, 0-100 (rate_limit_event reports a
// fraction instead). Two decimals keeps 57.5% used as 42.5% left.
const left = (used: number) => Math.round((100 - clamp(used)) * 100) / 100;

function windowOf(kind: UsageWindowKind, title: string, used: unknown, resetsAt: unknown): UsageWindow | undefined {
  const n = num(used);
  if (n === undefined) return undefined;
  const w: UsageWindow = { kind, title, remainingPercent: left(n) };
  const reset = iso(resetsAt);
  if (reset) w.resetsAt = reset;
  return w;
}

function scopeName(scope: unknown): string | undefined {
  if (!isObject(scope)) return undefined;
  const model = isObject(scope.model) ? str(scope.model.display_name) : undefined;
  if (model) return model;
  const surface = isObject(scope.surface) ? str(scope.surface.display_name) : undefined;
  return surface;
}

function cap(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

// One of the server's limits[] rows. Its kind and group say what it is,
// never its wording: weekly_all is the login's week, weekly_scoped a
// model's or surface's own week, session the 5-hour window.
function rowWindow(row: unknown): UsageWindow | undefined {
  if (!isObject(row)) return undefined;
  const used = num(row.percent_precise) ?? num(row.percent);
  if (used === undefined) return undefined;
  const kind = str(row.kind) ?? '';
  const group = str(row.group) ?? '';
  const scoped = scopeName(row.scope);
  let shape: { kind: UsageWindowKind; title: string };
  if (kind === 'session' || group === 'session') shape = { kind: 'five_hour', title: '5-hour' };
  else if (kind === 'weekly_all' || (group === 'weekly' && !scoped)) shape = { kind: 'weekly', title: 'Weekly' };
  else if (kind === 'weekly_scoped' || group === 'weekly') shape = { kind: 'weekly_model', title: `Weekly ${scoped ?? 'scoped'}` };
  else {
    const base = group || kind || 'other';
    const protoKind: UsageWindowKind = base === 'daily' ? 'daily' : base === 'monthly' ? 'monthly' : 'other';
    shape = { kind: protoKind, title: scoped ? `${cap(base)} ${scoped}` : cap(base.replaceAll('_', ' ')) };
  }
  return windowOf(shape.kind, shape.title, used, row.resets_at);
}

const LEGACY_WINDOWS: Record<string, { kind: UsageWindowKind; title: string }> = {
  five_hour: { kind: 'five_hour', title: '5-hour' },
  seven_day: { kind: 'weekly', title: 'Weekly' },
  seven_day_opus: { kind: 'weekly_model', title: 'Weekly Opus' },
  seven_day_sonnet: { kind: 'weekly_model', title: 'Weekly Sonnet' },
};

function legacyWindows(rateLimits: AnyMsg): UsageWindow[] {
  const out: UsageWindow[] = [];
  for (const [field, shape] of Object.entries(LEGACY_WINDOWS)) {
    const row = rateLimits[field];
    if (!isObject(row)) continue;
    const w = windowOf(shape.kind, shape.title, row.utilization, row.resets_at);
    if (w) out.push(w);
  }
  if (Array.isArray(rateLimits.model_scoped)) {
    for (const row of rateLimits.model_scoped) {
      if (!isObject(row)) continue;
      const name = str(row.display_name);
      if (!name) continue;
      const w = windowOf('weekly_model', `Weekly ${name}`, row.utilization, row.resets_at);
      if (w && !out.some((x) => x.kind === w.kind && x.title === w.title)) out.push(w);
    }
  }
  return out;
}

// Whether billed extra usage can carry a turn after the plan window is at
// zero. The endpoint's field meanings are loose across CLI versions, so any
// explicit exhaustion or refusal counts as not carrying it.
function extraUsageActive(extra: unknown): boolean {
  if (!isObject(extra) || extra.is_enabled !== true) return false;
  if (extra.spend_limit_reached === true || extra.user_disabled === true) return false;
  if (extra.credits_can_pay === 'no') return false;
  const limit = num(extra.monthly_limit);
  const used = num(extra.used_credits);
  if (limit !== undefined && used !== undefined && limit >= 0 && used >= limit) return false;
  const utilization = num(extra.utilization);
  if (utilization !== undefined && utilization >= 100) return false;
  return true;
}

function planTitle(subscription: string | undefined): string | undefined {
  if (!subscription) return undefined;
  const lower = subscription.toLowerCase();
  if (lower === 'pro') return 'Pro';
  if (lower === 'max') return 'Max';
  if (lower === 'team') return 'Team';
  if (lower === 'enterprise') return 'Enterprise';
  return cap(subscription);
}

// The control reply and initialization account as a reading. null when the
// CLI says plan limits don't apply (an API-key or third-party login) or the
// answer carries no rate-limit body; that's no reading, not zero usage.
export function limitsFromUsage(answer: unknown, account?: { email?: string; subscriptionType?: string }): Limits | null {
  if (!isObject(answer) || answer.rate_limits_available !== true || !isObject(answer.rate_limits)) return null;
  const rateLimits = answer.rate_limits;
  let windows: UsageWindow[] = [];
  if (Array.isArray(rateLimits.limits)) {
    windows = rateLimits.limits.map(rowWindow).filter((w): w is UsageWindow => Boolean(w));
  }
  if (!windows.length) windows = legacyWindows(rateLimits);

  const atLimit = windows.some((w) => (w.kind === 'five_hour' || w.kind === 'weekly') && w.remainingPercent < 1);
  const out: Limits = { kind: 'limits', windows, blocked: atLimit && !extraUsageActive(rateLimits.extra_usage) };
  const email = str(account?.email);
  if (email && email.includes('@')) out.email = email;
  const plan = planTitle(str(answer.subscription_type) ?? str(account?.subscriptionType));
  if (plan) out.plan = plan;
  return out;
}
