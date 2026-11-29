// Files in shared/ that an app's build can't take from there, so it keeps a
// copy of its own (shared/README.md): Pele, the diagram library, is in the
// iPhone app's synchronized Xcode folder, the Android app's assets and the
// frozen Swift Mac app's resources as real files. The Swift app's pictures
// are copies too: SwiftPM's native build copies a linked resource folder as
// a link, which then points outside the bundle. The desktop app builds them
// in from shared/. Each copy must be the same bytes, or the apps draw
// diagrams and pictures differently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../../..');

const COPIES: Record<string, string[]> = {
  'shared/rich/pele.js': [
    'ios/Threadbear/Rich/pele.js',
    'android-native/app/src/main/assets/pele.js',
    'app/Sources/Threadbear/Resources/Rich/pele.js',
  ],
  'shared/rich/pele-LICENSE.txt': [
    'ios/Threadbear/Rich/pele-LICENSE.txt',
    'android-native/app/src/main/assets/pele-LICENSE.txt',
    'app/Sources/Threadbear/Resources/Rich/pele-LICENSE.txt',
  ],
  'shared/art/gpui-app.png': ['app/Sources/Threadbear/Resources/Art/gpui-app.png'],
  'shared/art/librarian.png': ['app/Sources/Threadbear/Resources/Art/librarian.png'],
  'shared/art/scheduled.png': ['app/Sources/Threadbear/Resources/Art/scheduled.png'],
};

test("each app's copy of a shared file is the same as shared/'s", () => {
  for (const [source, copies] of Object.entries(COPIES)) {
    const want = fs.readFileSync(path.join(ROOT, source));
    for (const copy of copies) {
      const file = path.join(ROOT, copy);
      assert.ok(fs.lstatSync(file).isFile(), `${copy} must be a real file, not a link: SwiftPM copies a resource link as a link`);
      assert.ok(fs.readFileSync(file).equals(want), `${copy} differs from ${source}: copy it over (cp ${source} ${copy})`);
    }
  }
});
