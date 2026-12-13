---
name: oracles-setup
description: Finish setting up a repository for oracles with @tanstack/oracles. Install the latest releases, add the lint preset and the Vitest config, write the agent instructions, make the oracle skills findable by coding agents, and run the oracle through the gap check. Use when the developer wants to keep the work of a first session (a commit, or a pull request), when a repository adopts @tanstack/oracles, or when it upgrades the installed release. Its install and file-placement sections also cover the minimal setup that a first session needs.
---

Read `runner/vendor/oracles/skills/oracles-setup/SKILL.md` in full, and follow it.
That copy is vendored in the repository so a dependency install cannot change
the instructions an agent follows. If it is missing, stop and say so; do not
read the package's copy under `node_modules`.
