// Devin's CLI over ACP (adapters/acp/agents.ts, `devin acp`). What's checked
// is only what Threadbear decides: which Devin session mode each thread mode
// gets, how the program is found and recognised, and when it counts as a login.
// Devin's own behaviour (Code mode writes files unasked, Ask mode is
// read-only, Bypass runs everything) was tried by hand on 3000.15.14.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ACP_AGENTS, acpAccounts } from '../../src/adapters/acp/agents.ts';
import { PROVIDER_INFO } from '../../src/providers.ts';

const devin = ACP_AGENTS.devin;

function home(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tb-devin-')));
}

function program(dir: string): string {
  const file = path.join(dir, 'devin');
  fs.writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });
  return file;
}

test('only Full access gets Devin\'s bypass mode, and a thread that must ask runs read-only', () => {
  assert.equal(devin.modeFor('full'), 'bypass');
  assert.equal(devin.modeFor('plan'), 'plan');
  assert.equal(devin.modeFor('ask'), 'ask');
  assert.equal(devin.modeFor('auto'), 'ask');
});

test('Devin starts as `devin acp`', () => {
  assert.deepEqual(devin.args(), ['acp']);
});

test('it is recognised by its login method or its name, not by the command name alone', () => {
  assert.equal(devin.identifies({ authMethods: [{ id: 'devin-browser' }] }), true);
  assert.equal(devin.identifies({ agentInfo: { name: 'affogato' } }), true);
  assert.equal(devin.identifies({ authMethods: [{ id: 'cursor_login' }], agentInfo: { name: 'cursor' } }), false);
  assert.equal(devin.identifies({}), false);
});

test('it is found from runner.json, a known folder or the PATH, and only as a whole path', () => {
  const h = home();
  const bin = path.join(h, 'bin');
  fs.mkdirSync(bin);
  const file = program(bin);
  // A copy at a system path (Homebrew's) may exist on the machine running this test, so it can come first.
  assert.ok([file, '/opt/homebrew/bin/devin', '/usr/local/bin/devin'].includes(devin.findBinary({ home: h, pathEnv: bin })!));
  assert.equal(devin.findBinary({ explicit: file, home: h, pathEnv: '' }), file);
  assert.equal(devin.findBinary({ explicit: 'devin', home: h, pathEnv: bin }), undefined, 'a relative path is never run');
  const local = path.join(h, '.local', 'bin');
  fs.mkdirSync(local, { recursive: true });
  const own = program(local);
  assert.equal(devin.findBinary({ home: h, pathEnv: '' }), own, 'the user\'s own folder comes first');
});

test('it is a login only once installed and signed in', () => {
  const h = home();
  const bin = path.join(h, 'bin');
  fs.mkdirSync(bin);
  program(bin);
  assert.deepEqual(acpAccounts({ home: h, pathEnv: bin }).map((a) => a.id), [], 'not signed in');
  fs.mkdirSync(path.join(h, '.local', 'share', 'devin'), { recursive: true });
  fs.writeFileSync(path.join(h, '.local', 'share', 'devin', 'credentials.toml'), '');
  const accounts = acpAccounts({ home: h, pathEnv: bin });
  assert.deepEqual(accounts.map((a) => [a.id, a.provider, a.title]), [['devin-main', 'devin', 'Devin']]);
});

test('what Devin can do', () => {
  const d = PROVIDER_INFO.devin;
  assert.equal(d.name, 'Devin');
  assert.equal(d.loginCommand, 'devin auth login');
  // Each model lists its own levels (thought_level), which narrow this.
  assert.equal(d.effort, 'claude');
  assert.equal(d.autoMode, 'asks');
  assert.equal(d.rewind, false);
  assert.equal(d.smallJobs, false);
});
