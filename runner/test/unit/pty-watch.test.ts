// The pty a small job watches (src/adapters/acp/pty-watch.ts), for an agent
// whose TUI is the only place a login's limits show (devin-usage.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { capturePtyScreen } from '../../src/adapters/acp/pty-watch.ts';

const hasPython3 = fs.existsSync('/usr/bin/python3') || (() => { try { execFileSync('python3', ['-c', '1'], { stdio: 'ignore' }); return true; } catch { return false; } })();

test('what a program prints in the pty is relayed, then its own end closes it', { skip: !hasPython3 }, async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-watch-'));
  try {
    const text = await capturePtyScreen({ binary: '/bin/echo', args: ['it', 'drew', 'this'], cwd, env: { PATH: '/usr/bin:/bin' }, deadlineMs: 10_000 });
    assert.match(text, /it drew this/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('a program still running at the deadline is killed, and the read ends', { skip: !hasPython3 }, async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-watch-'));
  try {
    const started = Date.now();
    const text = await capturePtyScreen({ binary: '/bin/sleep', args: ['60'], cwd, env: { PATH: '/usr/bin:/bin' }, deadlineMs: 800 });
    assert.equal(text, '');
    assert.ok(Date.now() - started < 10_000);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("a step's key goes in once its marker shows, and not before `at`", { skip: !hasPython3 }, async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-watch-'));
  try {
    // `read` waits for a line only once it's printed its marker.
    const text = await capturePtyScreen({
      binary: '/bin/sh',
      args: ['-c', 'echo READY-MARKER; read line; echo "got: $line"; sleep 1'],
      type: [{ when: 'READY-MARKER', at: 200, text: 'the typed line\r' }],
      cwd,
      env: { PATH: '/usr/bin:/bin' },
      deadlineMs: 10_000,
    });
    assert.match(text, /got: the typed line/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('a step whose marker never shows never types its key', { skip: !hasPython3 }, async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-watch-'));
  try {
    const text = await capturePtyScreen({
      binary: '/bin/sh',
      args: ['-c', 'echo only this; sleep 60'],
      type: [{ when: 'NEVER-DRAWN', text: 'should not appear\r' }],
      cwd,
      env: { PATH: '/usr/bin:/bin' },
      deadlineMs: 800,
    });
    assert.match(text, /only this/);
    assert.doesNotMatch(text, /should not appear/);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test('enough stops the watch early: stdin closed kills what it runs', { skip: !hasPython3 }, async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-watch-'));
  try {
    const started = Date.now();
    const text = await capturePtyScreen({ binary: '/bin/sh', args: ['-c', 'echo first line; sleep 60; echo never'], cwd, env: { PATH: '/usr/bin:/bin' }, deadlineMs: 60_000, enough: (t) => t.includes('first line') });
    assert.match(text, /first line/);
    assert.ok(Date.now() - started < 20_000);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
