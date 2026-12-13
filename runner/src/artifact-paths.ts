// The path key a hosted HTML page is known by. The backend only ever gets
// its SHA-256; locally the same real path must produce that key whether the
// user opened the file itself or a link to it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const pageSource = (realPath: string): string => crypto.createHash('sha256').update(realPath).digest('hex');

// The file a path leads to. When the file itself isn't there, its parent is
// still followed when it can be, so /tmp/missing.html and
// /private/tmp/missing.html don't become two pages on a Mac.
export function realPagePath(file: string): string {
  const abs = path.resolve(file);
  try {
    return fs.realpathSync(abs);
  } catch {
    try {
      const parent = fs.realpathSync(path.dirname(abs));
      return path.join(parent, path.basename(abs));
    } catch {
      return abs;
    }
  }
}

// Paths whose hash a runner from before canonical keys may have used for
// this file. The exact spelling is first; on macOS the public /tmp, /var and
// /etc links are the useful inverse when the app already canonicalized the
// path it sent. At most these few, never a guess at every possible link.
export function legacyPathHints(given: string, real: string): string[] {
  const out: string[] = [];
  if (given !== real) out.push(given);
  for (const [canonical, legacy] of [
    ['/private/tmp/', '/tmp/'],
    ['/private/var/', '/var/'],
    ['/private/etc/', '/etc/'],
  ] as const) {
    if (real.startsWith(canonical)) out.push(legacy + real.slice(canonical.length));
  }
  return [...new Set(out)].filter((p) => p !== real).slice(0, 4);
}

export type ArtifactPath = { path: string; source: string; migrateFrom: string[] };

export function artifactPath(file: string): ArtifactPath {
  const real = realPagePath(file);
  return { path: real, source: pageSource(real), migrateFrom: legacyPathHints(file, real).map(pageSource) };
}
