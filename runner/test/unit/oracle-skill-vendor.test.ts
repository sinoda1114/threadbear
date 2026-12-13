// The oracle skills are instructions, and instructions are code an agent
// follows. They are vendored in runner/vendor/oracles so a dependency
// install cannot change what a later run is told to do. The copies are
// byte-for-byte the installed package's, so an upgrade fails here until
// someone refreshes and reviews them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const RUNNER = path.resolve(import.meta.dirname, '..', '..');
const REPO = path.resolve(RUNNER, '..');
const SKILLS = ['oracles-design', 'oracles-evaluate-review', 'oracles-explore', 'oracles-review', 'oracles-setup'];

test('oracle skill text is vendored byte-for-byte from the reviewed package release', () => {
  for (const name of SKILLS) {
    const installed = fs.readFileSync(path.join(RUNNER, 'node_modules', '@tanstack', 'oracles', 'skills', name, 'SKILL.md'));
    const vendored = fs.readFileSync(path.join(RUNNER, 'vendor', 'oracles', 'skills', name, 'SKILL.md'));
    assert.deepEqual(vendored, installed, `${name}: refresh runner/vendor/oracles after reviewing the package update`);
  }
});

test('oracle skill pointers never send an agent into node_modules', () => {
  for (const name of SKILLS) {
    for (const root of ['.agents', '.claude']) {
      const pointer = fs.readFileSync(path.join(REPO, root, 'skills', name, 'SKILL.md'), 'utf8');
      assert.equal(pointer.includes('node_modules/@tanstack/oracles'), false, `${root}/${name} must not read instructions from a dependency install`);
      assert.ok(pointer.includes(`runner/vendor/oracles/skills/${name}/SKILL.md`), `${root}/${name} points at the vendored copy`);
    }
  }
  const agents = fs.readFileSync(path.join(RUNNER, 'AGENTS.md'), 'utf8');
  assert.equal(agents.includes('node_modules/@tanstack/oracles'), false, 'runner/AGENTS.md must not read instructions from a dependency install');
  for (const name of SKILLS) assert.ok(agents.includes(`vendor/oracles/skills/${name}/SKILL.md`), `runner/AGENTS.md points at vendored ${name}`);
});
