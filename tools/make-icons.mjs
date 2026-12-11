// Erzeugt die abgeleiteten Symbole des Addons:
//   addon/icons/app-16.png                  Logo in 16 px (Seitenleiste, Menüs, Add-on-Liste bei 100 %),
//                                           aus app-32.png verkleinert (Canvas in einem unsichtbaren Firefox)
//   addon/icons/sleep-{dark,light}.svg      Mond mit „zz“ für die Symbolleiste: dunkel für helle Leisten,
//                                           hell für dunkle Leisten (manifest theme_icons)
//   addon/icons/sleep-protected-*.svg       derselbe Mond mit kleinem grünem Schild unten rechts: Tab geschützt
// Der Mond stammt aus der Vorlage schlaf-icon-klein-c.svg (24er-Raster, Strich 1,5) und steht genauso als
// Symbol „sleep“ in addon/shared/page.js – bei einer neuen Vorlage beide Stellen anpassen.
// Aufruf:  node tools/make-icons.mjs           → nur Vorschau out/icons-preview.png
//          node tools/make-icons.mjs --write   → Dateien in addon/icons/ schreiben
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Builder } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const icons = path.join(root, 'addon', 'icons');
const outDir = path.join(root, 'out');
const write = process.argv.includes('--write');

// --- Mond (Vorlage, unverändert) ---
export const MOON_PATHS = [
  'M8.43 6.17A8 8 0 1 0 18.23 15.97A7.62 7.62 0 0 1 8.43 6.17Z',
  'M13.6 7.2h2.6l-2.6 2.6h2.6',
  'M18 2.4h3.4L18 5.8h3.4',
];
const COLORS = { dark: '#3a3944', light: '#fbfbfe' }; // dunkles Symbol für helle Leisten und umgekehrt
// Schild und Haken wie im Schutz-Symbol der Übersicht (16er-Raster)
const SHIELD = 'M8 1 14 3.4v4.1c0 3.6-2.5 6.3-6 7.6-3.5-1.3-6-4-6-7.6V3.4z';
const CHECK = 'M5.1 8.2 7 10.1l3.9-4.2';
const BADGE = 0.5; // Schildhöhe im Verhältnis zur Kantenlänge
const GAP = 1.5; // durchsichtige Lücke ums Schild (24er-Einheiten, = 1 px bei 16 px)

const moonGroup = (color, extra = '') =>
  `<g${extra} fill="none" stroke="${color}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">` +
  MOON_PATHS.map((d) => `<path d="${d}"/>`).join('') + '</g>';

function moonSvg(color) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">${moonGroup(color)}</svg>\n`;
}

function protectedSvg(color) {
  const k = (24 * BADGE) / 14.1;
  const r = (n) => Math.round(n * 1000) / 1000;
  const place = `translate(${r(24 - 14 * k)} ${r(24 - 15.1 * k)}) scale(${r(k)})`;
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
    '<defs><mask id="cut" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">' +
    '<rect width="24" height="24" fill="#fff"/>' +
    `<path transform="${place}" d="${SHIELD}" fill="#000" stroke="#000" stroke-width="${r((2 * GAP) / k)}" stroke-linejoin="round"/>` +
    '</mask></defs>' +
    moonGroup(color, ' mask="url(#cut)"') +
    `<g transform="${place}"><path d="${SHIELD}" fill="#1a7f37"/>` +
    `<path d="${CHECK}" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></g>` +
    '</svg>\n';
}

const svgFiles = {
  'sleep-dark.svg': moonSvg(COLORS.dark),
  'sleep-light.svg': moonSvg(COLORS.light),
  'sleep-protected-dark.svg': protectedSvg(COLORS.dark),
  'sleep-protected-light.svg': protectedSvg(COLORS.light),
};

// --- Logo in 16 px und Vorschau (Firefox) ---
const b64 = (name) => `data:image/png;base64,${fs.readFileSync(path.join(icons, name)).toString('base64')}`;
const svgUrl = (text) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
const options = new firefox.Options().addArguments('-headless', '-no-remote', '-new-instance')
  .setPreference('layout.css.devPixelsPerPx', '1.0');
const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options).build();
try {
  await driver.manage().window().setRect({ width: 900, height: 700 });
  await driver.get('about:blank');
  const result = await driver.executeAsyncScript(`
    const [logo32, moons, done] = arguments;
    const load = (src) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
    (async () => {
      const c = Object.assign(document.createElement('canvas'), { width: 16, height: 16 });
      const x = c.getContext('2d');
      x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
      x.drawImage(await load(logo32), 0, 0, 16, 16);
      // Vorschau: Symbolleiste hell/dunkel, echte Größe (16 px) und vergrößert (1x und 2x gerastert)
      document.body.style.cssText = 'margin:0;padding:12px;font:12px Segoe UI,sans-serif;background:#fff';
      const sheet = Object.assign(document.createElement('div'), { id: 'sheet' });
      sheet.style.cssText = 'display:grid;grid-template-columns:repeat(2,auto);gap:12px;width:max-content';
      const raster = async (src, px) => {
        const cv = Object.assign(document.createElement('canvas'), { width: px, height: px });
        cv.getContext('2d').drawImage(await load(src), 0, 0, px, px);
        cv.style.cssText = 'width:96px;height:96px;image-rendering:pixelated';
        return cv;
      };
      for (const [bg, fg, kind] of [['#f9f9fb', '#15141a', 'dark'], ['#2b2a33', '#fbfbfe', 'light']]) {
        const box = document.createElement('div');
        box.style.cssText = 'background:' + bg + ';color:' + fg + ';padding:10px;border-radius:8px;display:flex;flex-direction:column;gap:8px';
        const real = document.createElement('div');
        real.style.cssText = 'display:flex;gap:14px;align-items:center';
        real.append('echt:');
        for (const name of ['sleep-' + kind + '.svg', 'sleep-protected-' + kind + '.svg']) real.append(Object.assign(new Image(), { src: moons[name], width: 16, height: 16 }));
        const big = document.createElement('div');
        big.style.cssText = 'display:flex;gap:10px;align-items:center';
        big.append(await raster(moons['sleep-' + kind + '.svg'], 16), await raster(moons['sleep-protected-' + kind + '.svg'], 16),
          await raster(moons['sleep-protected-' + kind + '.svg'], 32));
        box.append(real, big);
        sheet.append(box);
      }
      document.body.append(sheet);
      await new Promise((r) => setTimeout(r, 300));
      done({ 'app-16.png': c.toDataURL('image/png') });
    })().catch((e) => done({ error: String(e) }));
  `, b64('app-32.png'), Object.fromEntries(Object.entries(svgFiles).map(([name, text]) => [name, svgUrl(text)])));
  if (result.error) throw new Error(result.error);
  fs.mkdirSync(outDir, { recursive: true });
  const sheet = await driver.findElement({ id: 'sheet' });
  fs.writeFileSync(path.join(outDir, 'icons-preview.png'), Buffer.from(await sheet.takeScreenshot(), 'base64'));
  console.log('Vorschau: out/icons-preview.png');
  if (write) {
    fs.writeFileSync(path.join(icons, 'app-16.png'), Buffer.from(result['app-16.png'].split(',')[1], 'base64'));
    for (const [name, text] of Object.entries(svgFiles)) fs.writeFileSync(path.join(icons, name), text);
    console.log(`geschrieben: addon/icons/app-16.png, ${Object.keys(svgFiles).join(', ')}`);
  }
} finally {
  await driver.quit();
}
