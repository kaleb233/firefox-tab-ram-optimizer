import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');
const exists = (relative) => fs.existsSync(new URL(`../${relative}`, import.meta.url));

describe('icons', () => {
  it('uses the same moon template in the toolbar icons and the overview', () => {
    const page = read('addon/shared/page.js');
    for (const file of ['sleep-dark.svg', 'sleep-light.svg', 'sleep-protected-dark.svg', 'sleep-protected-light.svg']) {
      const moon = [...read(`addon/icons/${file}`).matchAll(/<path d="([^"]+)"\/>/g)].map((match) => match[1]);
      assert.equal(moon.length, 3, `${file}: Mond aus drei Pfaden`);
      for (const d of moon) assert.ok(page.includes(`'${d}'`), `${file}: Pfad ${d} fehlt im Symbol „sleep“ in page.js`);
    }
  });

  it('references only icon files that exist', () => {
    const manifest = JSON.parse(read('addon/manifest.json'));
    const files = [
      ...Object.values(manifest.icons),
      manifest.action.default_icon,
      ...manifest.action.theme_icons.flatMap((entry) => [entry.light, entry.dark]),
      ...Object.values(manifest.sidebar_action.default_icon),
    ];
    for (const match of read('addon/background/ui.js').matchAll(/'\/(icons\/[^']+)'/g)) files.push(match[1]);
    assert.ok(files.length > 10);
    for (const file of files) assert.ok(exists(`addon/${file}`), `fehlt: addon/${file}`);
  });
});
