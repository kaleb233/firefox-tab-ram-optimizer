// Echte Bildschirmfotos aller drei Oberflächen (Übersicht, Seitenleiste, Einstellungen) in einem sichtbaren Test-Firefox.
// Aufruf: node tools/real-shots.mjs <ausgabeordner> [light|dark] [popup,sidebar,options]     (Umgebungsvariable TABS = Anzahl Tabs)
// Während des Laufs nicht ins Firefox-Fenster klicken und die Maus nicht bewegen (der Mauszeiger wird für den Hover gesetzt).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Builder } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const [outArg = 'out', mode = 'light', targetArg = 'popup,sidebar,options'] = process.argv.slice(2);
const targets = new Set(targetArg.split(','));
const outDir = path.resolve(outArg);
fs.mkdirSync(outDir, { recursive: true });
const tabCount = Number(process.env.TABS || 3);
const ADDON_ID = JSON.parse(fs.readFileSync(path.join(root, 'addon', 'manifest.json'), 'utf8')).browser_specific_settings.gecko.id;
const WIDGET = ADDON_ID.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ps = (script, ...args) => execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, script), ...args]);

// Addon bauen
const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ram-optimizer-build-'));
execFileSync(process.execPath, [path.join(root, 'node_modules', 'web-ext', 'bin', 'web-ext.js'), 'build',
  '--source-dir', path.join(root, 'addon'), '--artifacts-dir', buildDir, '--overwrite-dest', '--filename', 'addon.zip'], { stdio: 'ignore' });
const zip = path.join(buildDir, 'addon.zip');

// Testseiten mit unterschiedlichen Titeln und eigenen Logos
const TITLES = [
  'Arbeitsspeicher – Wikipedia', 'Posteingang (3) – Mail', 'Quartalsbericht 2026 – Tabelle', 'Wetter heute – Würzburg',
  'ram-optimizer: Pull Request #42', 'Rezept: Gemüsesuppe', 'Fahrplanauskunft – Bahn', 'Stack Overflow – Fragen',
  'Kalender – Dezember', 'Nachrichten – Politik', 'Übersetzer – Deutsch–Englisch', 'Notizen – Projektideen',
  'Karten – Route planen', 'Musik – Wiedergabeliste', 'Online-Banking – Umsätze', 'Dokumentation – Firefox WebExtensions',
  'Video – Vortrag über Speicherverwaltung', 'Shop – Warenkorb', 'Forum – Neue Beiträge', 'Lexikon – Stichwort',
];
const COLORS = ['#e22850', '#0061e0', '#1a7f37', '#c2410c', '#7542e5', '#0a84ff', '#d7a500', '#008ea4'];
const server = http.createServer((req, res) => {
  const icon = /^\/icon\/(\d+)\.svg$/.exec(req.url);
  if (icon) {
    const n = Number(icon[1]);
    res.writeHead(200, { 'content-type': 'image/svg+xml' });
    res.end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${COLORS[n % COLORS.length]}"/><text x="8" y="12" font-size="10" font-family="sans-serif" font-weight="700" text-anchor="middle" fill="#fff">${String.fromCharCode(65 + (n % 26))}</text></svg>`);
    return;
  }
  const n = req.url.slice(1);
  if (!/^\d+$/.test(n)) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta charset="utf-8"><title>${TITLES[(Number(n) - 1) % TITLES.length]}</title><link rel="icon" href="/icon/${n}.svg"><h1>Seite ${n}</h1>`);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

function capture(rect, file) {
  ps('capture.ps1', '-X', String(rect.x), '-Y', String(rect.y), '-W', String(rect.w), '-H', String(rect.h), '-Out', file);
}

let options = new firefox.Options()
  .addArguments('-no-remote', '-new-instance')
  .setPreference('intl.locale.requested', process.env.LOCALE || 'de')
  .setPreference('browser.aboutwelcome.enabled', false);
if (mode === 'dark') options = options.setPreference('ui.systemUsesDarkTheme', 1);
const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options)
  .setFirefoxService(new firefox.ServiceBuilder().addArguments('--allow-system-access')).build();
const inChrome = async (fn) => {
  await driver.setContext('chrome');
  try { return await fn(); } finally { await driver.setContext('content'); }
};
const chromeScript = (script, ...args) => inChrome(() => driver.executeScript(script, ...args));
const click = (id) => inChrome(async () => {
  const el = await driver.executeScript('return document.getElementById(arguments[0]);', id);
  await driver.actions({ async: true }).click(el).perform();
});
const closePanels = () => chromeScript('for (const p of document.querySelectorAll("panel")) if (p.state === "open") p.hidePopup();');
// Fensterbereich in physischen Pixeln (für Sidebar-/Optionsfotos)
const windowRect = () => chromeScript(`
  const dpr = window.devicePixelRatio;
  return { x: Math.round(window.screenX * dpr), y: Math.round(window.screenY * dpr), w: Math.round(window.outerWidth * dpr), h: Math.round(window.outerHeight * dpr), dpr,
           inner: { x: window.mozInnerScreenX, y: window.mozInnerScreenY } };`);
const extScript = (source, ...args) => driver.executeAsyncScript(`const done = arguments[arguments.length - 1]; (async () => { ${source} })().then(done, (e) => done({ error: String(e) }));`, ...args);

try {
  await driver.manage().window().setRect({ x: 0, y: 0, width: 1600, height: 900 });
  const pid = (await driver.getCapabilities()).get('moz:processID');
  if (pid) ps('topmost.ps1', '-ProcessId', String(pid));
  await driver.installAddon(zip, true);
  await sleep(1500);

  const webHandles = [];
  await driver.get(`${base}/1`);
  webHandles.push(await driver.getWindowHandle());
  for (let i = 2; i <= tabCount; i++) {
    await driver.switchTo().newWindow('tab');
    await driver.get(`${base}/${i}`);
    webHandles.push(await driver.getWindowHandle());
  }

  // Hilfs-Tab auf einer Addon-Seite: Zustand vorbereiten (einige Tabs schützen, einige entladen) und später die Einstellungen zeigen
  const host = await chromeScript('return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname;', ADDON_ID);
  const extUrl = (page) => `moz-extension://${host}/${page}`;
  await driver.switchTo().newWindow('tab');
  await driver.get(extUrl('options/options.html'));
  const helper = await driver.getWindowHandle();
  await sleep(800);
  const prepared = await extScript(`
    const tabs = (await browser.tabs.query({ currentWindow: true })).filter((t) => t.url.startsWith('http'));
    const protect = tabs.filter((_, i) => i % 5 === 1);
    for (const t of protect) await browser.runtime.sendMessage({ type: 'setProtect', tabId: t.id, on: true });
    const discard = tabs.filter((t, i) => i % 4 === 2 && !protect.some((p) => p.id === t.id));
    let discarded = 0;
    for (const t of discard.slice(0, 8)) { try { await browser.tabs.discard(t.id); discarded++; } catch (e) {} }
    return { tabs: tabs.length, protectedCount: protect.length, discarded };`);
  console.log('Vorbereitet:', JSON.stringify(prepared));

  // zurück auf einen normalen Tab (aktiver Tab der Übersicht), dann Symbol in die Symbolleiste legen
  await driver.switchTo().window(webHandles[0]);
  await chromeScript('CustomizableUI.addWidgetToArea(arguments[0], CustomizableUI.AREA_NAVBAR); window.focus();', `${WIDGET}-browser-action`);
  await sleep(800);

  if (targets.has('popup')) {
    const RECT = `
      const panel = [...document.querySelectorAll('browser')].find((b) => b.currentURI && b.currentURI.spec.includes('/popup/'))?.closest('panel');
      if (!panel || panel.state !== 'open') return null;
      const r = panel.getOuterScreenRect();
      const dpr = window.devicePixelRatio;
      const pad = 24;
      return { x: Math.round((r.x - pad) * dpr), y: Math.round((r.y - pad) * dpr), w: Math.round((r.width + 2 * pad) * dpr), h: Math.round((r.height + 2 * pad) * dpr), cssH: r.height };`;
    await click(`${WIDGET}-browser-action`);
    await sleep(2200);
    const rect = await chromeScript(RECT);
    if (rect) {
      capture(rect, path.join(outDir, `${mode}-popup.png`));
      console.log(`Übersicht: ${rect.w}x${rect.h}px (Panel ${rect.cssH} CSS-px hoch)`);
    } else console.log('Übersicht hat sich nicht geöffnet');
    await closePanels();
    await sleep(500);
  }

  if (targets.has('sidebar')) {
    await chromeScript('SidebarController.show(arguments[0]);', `${WIDGET}-sidebar-action`);
    await sleep(2000);
    const info = await chromeScript(`
      const page = document.getElementById('webext-panels-browser') || document.getElementById('sidebar');
      const r = page.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height, ix: window.mozInnerScreenX, iy: window.mozInnerScreenY, dpr: window.devicePixelRatio };`);
    console.log('Seitenleiste:', JSON.stringify(info));
    const win = await windowRect();
    // Maus über das Logo der zweiten Zeile: Leiste (~40) + 1 Zeile à 46 + halbe Zeile; Logo: 8 Rand + 4 + 18
    const hoverX = Math.round((info.ix + info.left + 8 + 4 + 18) * info.dpr);
    const hoverY = Math.round((info.iy + info.top + 40 + 46 + 23) * info.dpr);
    ps('mouse.ps1', '-PosX', String(hoverX), '-PosY', String(hoverY));
    await sleep(700);
    capture(win, path.join(outDir, `${mode}-sidebar.png`));
    await chromeScript('SidebarController.hide();');
    ps('mouse.ps1', '-PosX', '800', '-PosY', '880');
    await sleep(500);
  }

  if (targets.has('options')) {
    await driver.switchTo().window(helper);
    await driver.get(extUrl('options/options.html'));
    await sleep(1200);
    const win = await windowRect();
    const height = await driver.executeScript('return document.documentElement.scrollHeight;');
    const viewport = await driver.executeScript('return window.innerHeight;');
    const shots = Math.min(6, Math.ceil(height / (viewport - 80)));
    for (let i = 0; i < shots; i++) {
      await driver.executeScript('window.scrollTo(0, arguments[0]);', i * (viewport - 80));
      await sleep(400);
      capture(win, path.join(outDir, `${mode}-options-${i + 1}.png`));
    }
    console.log(`Einstellungen: ${shots} Fotos (Seitenhöhe ${height}px)`);
  }
  console.log(`Gespeichert in ${outDir} (${mode}, ${tabCount} Tabs)`);
} finally {
  await driver.quit();
  server.close();
  fs.rmSync(buildDir, { recursive: true, force: true });
}
