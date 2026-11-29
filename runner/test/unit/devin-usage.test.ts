// Devin's plan usage, read from its TUI's status line (src/adapters/acp/
// devin-usage.ts). The CLI's /usage is a REPL-side command: `devin acp`
// answers "Unknown command", so the status line under a pty is the only
// way in that doesn't read the login's credentials.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { devinLimits, parseDevinStatus } from '../../src/adapters/acp/devin-usage.ts';

// What devin's TUI printed under the pty helper on sinoda's Pro login,
// 29 Nov 2026 (the status line comes after "Starting session…", wrapped in
// a dim SGR, on a 1000-column screen full of padding).
const CAPTURED = `\x1b[38;5;244mStarting session…\x1b[0m\x1b[2A\r\x1b[2C\x1b[?25h\x1b[?2026l\x1b]7501;state=idle:app=devin\x1b\\\x1b[?2026h\r\x1b[10A\x1b[6B\r\x1b[1C\x1b[38;5;244mPro · 0% remaining (resets in 5h 50m)\x1b[0m\x1b[6B`;

const NOW = Date.parse('2026-11-29T02:00:00Z');

test('the TUI status line is the login\'s plan and quota window', () => {
  assert.deepEqual(parseDevinStatus(CAPTURED), { plan: 'Pro', remainingPercent: 0, resetInMs: 5 * 3_600_000 + 50 * 60_000 });
  assert.deepEqual(devinLimits(CAPTURED, NOW), {
    kind: 'limits',
    windows: [{ kind: 'other', title: 'Quota', remainingPercent: 1, resetsAt: '2026-11-29T07:50:00.000Z', detail: 'Plan used up; free or overage-billed models can still run' }],
    blocked: false,
    plan: 'Pro',
  });
});

test('a used-up quota is no block: free or overage-billed models can still run, so the window reads the floor with its detail', () => {
  const read = devinLimits('Pro · 0% remaining (resets in 2h 0m)', NOW);
  assert.equal(read?.blocked, false);
  assert.equal(read?.windows[0]?.remainingPercent, 1);
  assert.equal(read?.windows[0]?.detail, 'Plan used up; free or overage-billed models can still run');
  // Under the floor but not zero floors the same way.
  assert.equal(devinLimits('Pro · 0.5% remaining (resets in 2h 0m)', NOW)?.windows[0]?.remainingPercent, 1);
  // At the floor or over it the true share shows, with no detail.
  assert.deepEqual(devinLimits('Pro · 1% remaining (resets in 2h 0m)', NOW)?.windows[0]?.detail, undefined);
  assert.equal(devinLimits('Pro · 1% remaining (resets in 2h 0m)', NOW)?.windows[0]?.remainingPercent, 1);
});

test('a login with room is not blocked; the reset phrases it prints are read as spans', () => {
  assert.equal(devinLimits('Pro · 82% remaining (resets in 6h 18m)', NOW)?.blocked, false);
  assert.equal(devinLimits('Pro · 82% remaining (resets in 6h 18m)', NOW)?.windows[0]?.resetsAt, '2026-11-29T08:18:00.000Z');
  assert.equal(devinLimits('Free · 100% remaining (resets in 45m)', NOW)?.windows[0]?.resetsAt, '2026-11-29T02:45:00.000Z');
  assert.equal(devinLimits('Free · 100% remaining (resets in 2d 3h)', NOW)?.windows[0]?.resetsAt, '2026-12-01T05:00:00.000Z');
  assert.equal(devinLimits('Teams Max · 12.5% remaining (resets in 1h 5m 30s)', NOW)?.windows[0]?.resetsAt, '2026-11-29T03:05:30.000Z');
});

test('a reset it cannot place is left out, not guessed', () => {
  assert.deepEqual(devinLimits('Pro · 82% remaining (resets tomorrow)', NOW)?.windows[0], { kind: 'other', title: 'Quota', remainingPercent: 82 });
  assert.deepEqual(devinLimits('Pro · 82% remaining', NOW)?.windows[0], { kind: 'other', title: 'Quota', remainingPercent: 82 });
});

test('the last status line wins, as the TUI redraws it', () => {
  const text = 'Pro · 55% remaining (resets in 4h 0m)\nmore\x1b[38;5;244mPro · 82% remaining (resets in 3h 0m)\x1b[0m';
  assert.equal(parseDevinStatus(text)?.remainingPercent, 82);
});

test('anything that does not read is no reading, not an error', () => {
  assert.equal(parseDevinStatus(''), undefined);
  assert.equal(parseDevinStatus(undefined as unknown as string), undefined);
  assert.equal(devinLimits(''), undefined);
  // Signed out: the TUI asks to log in instead.
  assert.equal(devinLimits('Press any key to log in'), undefined);
  assert.equal(devinLimits('No remaining anywhere in sight'), undefined);
  // A percent out of range isn't a reading.
  assert.equal(devinLimits('Pro · 101% remaining (resets in 1h)', NOW), undefined);
});
