# Vendored oracle skills

These are byte-for-byte copies of `@tanstack/oracles` 0.0.1's skill files.
They are committed because skill files are instructions an agent follows:
reading them out of `node_modules` would let a dependency install change
those instructions after the fact.

When the package is upgraded, read the upstream skill diff, copy the files
here in the same change, and keep `runner/test/unit/oracle-skill-vendor.test.ts`
passing. Never repoint the skills at `node_modules`.
