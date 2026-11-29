// Cursor's plan usage, read from its TUI's own /usage panel
// (src/adapters/acp/cursor-usage.ts). `cursor-agent acp` lists no usage
// command — an unlisted /usage would go to the model and cost a turn — so
// the TUI's panel under a pty is the only way in that doesn't read the
// login's token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cursorLimits } from '../../src/adapters/acp/cursor-usage.ts';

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
  assert.deepEqual(cursorLimits(PANEL), {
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
  const funded = cursorLimits(out);
  assert.equal(funded?.blocked, false);
  assert.equal(funded?.windows[0]?.remainingPercent, 1);
  assert.equal(funded?.windows[0]?.detail, 'Plan used up, running on prepaid or on-demand balance');
  // Both spent: a real block.
  const both = out.replace('On-Demand       $0 / $30', 'On-Demand       $30 / $30');
  assert.equal(cursorLimits(both)?.blocked, true);
  assert.equal(cursorLimits(both)?.windows[0]?.remainingPercent, 0);
  // A spent allowance alone, with the monthly window fine, is no block.
  const spent = PANEL.replace('On-Demand       $0 / $30', 'On-Demand       $30 / $30');
  assert.equal(cursorLimits(spent)?.blocked, false);
  assert.equal(cursorLimits(spent)?.windows[0]?.detail, 'Resets 12月6日');
  assert.equal(cursorLimits(spent)?.windows[1]?.remainingPercent, 0);
});

test('the panel without a reset line still reads; what it cannot place is left out', () => {
  const noReset = PANEL.replace('                                        Resets 12月6日', '');
  const read = cursorLimits(noReset);
  assert.equal(read?.plan, 'Pro+');
  assert.deepEqual(read?.windows[0], { kind: 'monthly', title: 'Monthly', remainingPercent: 95 });
});

test('anything that does not read is no reading, not an error', () => {
  assert.equal(cursorLimits(''), undefined);
  assert.equal(cursorLimits(undefined as unknown as string), undefined);
  // Signed out: the TUI asks to log in instead.
  assert.equal(cursorLimits('Press any key to log in'), undefined);
  // The menu open, before its panel loads.
  assert.equal(cursorLimits('  → /usage                    Show plan and on-demand usage'), undefined);
});
