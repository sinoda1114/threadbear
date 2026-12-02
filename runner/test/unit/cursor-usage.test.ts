// Cursor's plan usage, read from Cursor's dashboard service with a user API
// key (src/adapters/acp/cursor-usage.ts). A Cursor login showed
// "Cursor doesn't report its limit" in Usage (29 Nov 2026): its turns carry
// no reading and its ACP sessions offer no usage command.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CURSOR_API, cursorApiKey, cursorLimits, cursorPanelLimits, readCursorUsage } from '../../src/adapters/acp/cursor-usage.ts';
import { FUNDED_DETAIL } from '../../src/adapters/acp/grok-billing.ts';
import { loginOk, nextLogin, pickInPool } from '../../src/pools.ts';
import type { Account, Pool } from '../../src/protocol.ts';

// A Super plan's answers on 29 Nov 2026 (ids and email replaced).
const USAGE = {
  billingCycleStart: '1795678962476',
  billingCycleEnd: '1796283762476',
  planUsage: { remainingBonus: false, autoPercentUsed: 3.168512903026177, totalPercentUsed: 3.168512903026177 },
  spendLimitUsage: { limitType: 'user' },
  enabled: true,
  displayMessage: "You've used 3% of your included usage",
};
const PLAN = { planInfo: { planName: 'Super', price: '', billingCycleEnd: '1797092504134', includedUsagePeriod: 'INCLUDED_USAGE_PERIOD_WEEKLY', includedUsageResetsAt: '1796283762476' } };
const ME = { email: 'someone@example.com', userId: 'x' };
const RESET = new Date(1796283762476).toISOString();

test('the included usage is one window, on the period Cursor names, with the plan and the email', () => {
  assert.deepEqual(cursorLimits(USAGE, PLAN, ME), {
    kind: 'limits',
    windows: [{ kind: 'weekly', title: 'Weekly', remainingPercent: 100 - 3.168512903026177, resetsAt: RESET }],
    plan: 'Super',
    email: 'someone@example.com',
  });
});

test("with no plan answer the cycle's length gives the period", () => {
  assert.equal(cursorLimits(USAGE)?.windows[0]?.kind, 'weekly');
  const month = { ...USAGE, billingCycleStart: String(1796283762476 - 30 * 86_400_000) };
  assert.deepEqual(cursorLimits(month)?.windows[0], { kind: 'monthly', title: 'Monthly', remainingPercent: 100 - 3.168512903026177, resetsAt: RESET });
});

test('Auto and API show as windows of their own only when Cursor reports both, and never decide its room', () => {
  const split = { ...USAGE, planUsage: { totalPercentUsed: 40, autoPercentUsed: 10, apiPercentUsed: 90 } };
  const l = cursorLimits(split, PLAN);
  assert.deepEqual(l?.windows, [
    { kind: 'weekly', title: 'Weekly', remainingPercent: 60, resetsAt: RESET },
    { kind: 'weekly_model', title: 'Weekly Auto', remainingPercent: 90, resetsAt: RESET },
    { kind: 'weekly_model', title: 'Weekly API', remainingPercent: 10, resetsAt: RESET },
  ]);
  assert.deepEqual(l?.aside, ['Weekly Auto', 'Weekly API']);
});

test('no share used falls back to included spend over the limit, as the CLI does; neither is no reading', () => {
  assert.equal(cursorLimits({ ...USAGE, planUsage: { includedSpend: 500, limit: 2000 } })?.windows[0]?.remainingPercent, 75);
  assert.equal(cursorLimits({ ...USAGE, planUsage: {} }), undefined);
  assert.equal(cursorLimits({ billingCycleEnd: '1' }), undefined);
  assert.equal(cursorLimits(null), undefined);
});

test('over 100% used with no on-demand spend reads as 0% left, and blocked is not set', () => {
  const l = cursorLimits({ ...USAGE, planUsage: { totalPercentUsed: 130 } }, PLAN);
  assert.equal(l?.windows[0]?.remainingPercent, 0);
  assert.equal(l?.blocked, undefined);
});

test('weekly included usage at 100% with on-demand spending room stays usable in pools', () => {
  const funded = cursorLimits(
    {
      ...USAGE,
      planUsage: { totalPercentUsed: 100 },
      spendLimitUsage: { limitType: 'user', individualLimit: 5000, individualUsed: 1200, individualRemaining: 3800, pooledLimit: 0, pooledUsed: 0, pooledRemaining: 0 },
    },
    PLAN,
  );
  assert.equal(funded?.windows[0]?.remainingPercent, 1);
  assert.equal(funded?.windows[0]?.detail, FUNDED_DETAIL);
  assert.equal(funded?.blocked, false);

  const account: Account = {
    id: 'cursor-main',
    provider: 'cursor',
    title: 'Cursor',
    configDir: '/x',
    usage: { windows: funded!.windows, blocked: funded!.blocked, readAt: '2026-11-29T00:00:00Z', source: 'live' },
  };
  const pool: Pool = { id: 'p', title: 'Main', accountIds: ['cursor-main'] };
  assert.equal(loginOk(account), true);
  assert.equal(pickInPool(pool, [account], { provider: 'cursor', now: Date.parse('2026-11-29T00:00:00Z') }), 'cursor-main');
  const next = nextLogin(pool, [account], { provider: 'cursor', accountId: 'other', modelFallback: false } as never, Date.parse('2026-11-29T00:00:00Z'));
  assert.deepEqual(next, { accountId: 'cursor-main', provider: 'cursor' });

  // Team pooled room and remaining bonus credits also keep the account usable.
  const pooled = cursorLimits(
    { ...USAGE, planUsage: { totalPercentUsed: 100 }, spendLimitUsage: { limitType: 'team', pooledLimit: 20000, pooledUsed: 5000, pooledRemaining: 15000 } },
    PLAN,
  );
  assert.equal(pooled?.windows[0]?.remainingPercent, 1);
  assert.equal(pooled?.windows[0]?.detail, FUNDED_DETAIL);

  const bonus = cursorLimits({ ...USAGE, planUsage: { totalPercentUsed: 100, remainingBonus: true } }, PLAN);
  assert.equal(bonus?.windows[0]?.remainingPercent, 1);
  assert.equal(bonus?.windows[0]?.detail, FUNDED_DETAIL);

  // An exhausted on-demand cap drops to 0% and is excluded from pools.
  const exhausted = cursorLimits(
    { ...USAGE, planUsage: { totalPercentUsed: 100 }, spendLimitUsage: { limitType: 'user', individualLimit: 5000, individualUsed: 5000, individualRemaining: 0, totalSpend: 5000 } },
    PLAN,
  );
  assert.equal(exhausted?.windows[0]?.remainingPercent, 0);
  assert.equal(exhausted?.windows[0]?.detail, undefined);
  assert.equal(loginOk({ ...account, usage: { windows: exhausted!.windows, readAt: '2026-11-29T00:00:00Z', source: 'live' } }), false);
});

function tmpHome(key?: string): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-cursor-'));
  if (key !== undefined) {
    fs.mkdirSync(path.join(home, 'secrets'));
    fs.writeFileSync(path.join(home, 'secrets', 'cursor-api-key'), key);
  }
  return home;
}

test('the key comes from the secrets folder first, then CURSOR_API_KEY', () => {
  const home = tmpHome('  file-key\n');
  try {
    assert.equal(cursorApiKey(home, { CURSOR_API_KEY: 'env-key' }), 'file-key');
    assert.equal(cursorApiKey(tmpHome(), { CURSOR_API_KEY: ' env-key ' }), 'env-key');
    assert.equal(cursorApiKey(tmpHome(''), {}), undefined);
    assert.equal(cursorApiKey(undefined, {}), undefined);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

type Call = { url: string; auth: string | null };
function fakeFetch(answers: Record<string, { status?: number; body: unknown }>, calls: Call[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, auth: new Headers(init?.headers).get('authorization') });
    const name = url.slice(url.lastIndexOf('/') + 1);
    const a = answers[name] ?? { status: 404, body: {} };
    return new Response(JSON.stringify(a.body), { status: a.status ?? 200 });
  }) as typeof fetch;
}

test('a read trades the key for a token and asks the dashboard with the token, never the key', async () => {
  const calls: Call[] = [];
  const f = fakeFetch({ exchange_user_api_key: { body: { accessToken: 'tok', refreshToken: 'r' } }, GetCurrentPeriodUsage: { body: USAGE }, GetPlanInfo: { body: PLAN }, GetMe: { body: ME } }, calls);
  const l = await readCursorUsage({ env: { CURSOR_API_KEY: 'the-key' }, fetch: f });
  assert.equal(l?.plan, 'Super');
  assert.equal(calls[0]?.url, `${CURSOR_API}/auth/exchange_user_api_key`);
  assert.equal(calls[0]?.auth, 'Bearer the-key');
  assert.deepEqual(
    calls.slice(1).map((c) => [c.url.replace(`${CURSOR_API}/aiserver.v1.DashboardService/`, ''), c.auth]).sort(),
    [['GetCurrentPeriodUsage', 'Bearer tok'], ['GetMe', 'Bearer tok'], ['GetPlanInfo', 'Bearer tok']],
  );
});

test('no key sends nothing and is no reading', async () => {
  const calls: Call[] = [];
  assert.equal(await readCursorUsage({ env: {}, fetch: fakeFetch({}, calls) }), undefined);
  assert.deepEqual(calls, []);
});

test('a refused key or usage answer throws; a failed plan or email answer only leaves them out', async () => {
  await assert.rejects(readCursorUsage({ env: { CURSOR_API_KEY: 'k' }, fetch: fakeFetch({ exchange_user_api_key: { status: 401, body: {} } }, []) }), /HTTP 401/);
  await assert.rejects(readCursorUsage({ env: { CURSOR_API_KEY: 'k' }, fetch: fakeFetch({ exchange_user_api_key: { body: { accessToken: 't' } }, GetCurrentPeriodUsage: { status: 500, body: {} } }, []) }), /HTTP 500/);
  const l = await readCursorUsage({ env: { CURSOR_API_KEY: 'k' }, fetch: fakeFetch({ exchange_user_api_key: { body: { accessToken: 't' } }, GetCurrentPeriodUsage: { body: USAGE } }, []) });
  assert.equal(l?.windows[0]?.kind, 'weekly');
  assert.equal(l?.plan, undefined);
  assert.equal(l?.email, undefined);
});

// What cursor-agent's TUI drew on sinoda's Pro+ login, 29 Nov 2026, once
// /usage's panel loaded (escape codes stripped: the parser takes them out).
const PANEL = `  Auto
  /private/tmp/cursor-pty-probe
  → /usage
────────────────────────────────────────────────────────────────────────
 Usage • Pro+                                        Resets 12月6日
 Monthly plan and on-demand usage

 Category        Current             Usage
 Included        5% used             ████████████████████████████████████░░░░░░░
   Auto          5% used             ████████████████████████████████████░░░░░░░
   API           8% used             ██████████████████████████████████████░░░░░░
 On-Demand       $0 / $30            ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░

 $30 remaining

 View in dashboard: cursor.com/dashboard?tab=usage

 Esc to close`;

test("the TUI's /usage panel is the login's monthly window and on-demand allowance", () => {
  assert.deepEqual(cursorPanelLimits(PANEL), {
    kind: 'limits',
    windows: [
      { kind: 'monthly', title: 'Monthly', remainingPercent: 95, detail: 'Resets 12月6日' },
      { kind: 'allowance', title: 'On-demand', remainingPercent: 100, detail: '$0 / $30' },
    ],
    blocked: false,
    plan: 'Pro+',
  });
});

test('an exhausted monthly window is blocked only when the on-demand allowance is spent or absent', () => {
  // Included out but on-demand money left: Cursor runs on it, so the window
  // reads the floor with the funded detail, as Grok's balance does.
  const out = PANEL.replace('Included        5% used', 'Included        100% used');
  const funded = cursorPanelLimits(out);
  assert.equal(funded?.blocked, false);
  assert.equal(funded?.windows[0]?.remainingPercent, 1);
  assert.equal(funded?.windows[0]?.detail, 'Plan used up, running on prepaid or on-demand balance');
  // Both spent: a real block.
  const both = out.replace('On-Demand       $0 / $30', 'On-Demand       $30 / $30');
  assert.equal(cursorPanelLimits(both)?.blocked, true);
  assert.equal(cursorPanelLimits(both)?.windows[0]?.remainingPercent, 0);
  // A spent allowance alone, with the monthly window fine, is no block.
  const spent = PANEL.replace('On-Demand       $0 / $30', 'On-Demand       $30 / $30');
  assert.equal(cursorPanelLimits(spent)?.blocked, false);
  assert.equal(cursorPanelLimits(spent)?.windows[0]?.detail, 'Resets 12月6日');
  assert.equal(cursorPanelLimits(spent)?.windows[1]?.remainingPercent, 0);
});

test('the panel without a reset line still reads; what it cannot place is left out', () => {
  const noReset = PANEL.replace('                                        Resets 12月6日', '');
  const read = cursorPanelLimits(noReset);
  assert.equal(read?.plan, 'Pro+');
  assert.deepEqual(read?.windows[0], { kind: 'monthly', title: 'Monthly', remainingPercent: 95 });
});

test('anything that does not read is no reading, not an error', () => {
  assert.equal(cursorPanelLimits(''), undefined);
  assert.equal(cursorPanelLimits(undefined as unknown as string), undefined);
  // Signed out: the TUI asks to log in instead.
  assert.equal(cursorPanelLimits('Press any key to log in'), undefined);
  // The menu open, before its panel loads.
  assert.equal(cursorPanelLimits('  → /usage                    Show plan and on-demand usage'), undefined);
});
