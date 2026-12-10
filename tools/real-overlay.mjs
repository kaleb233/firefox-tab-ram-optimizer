// Echte Bildschirmfotos der Übersicht (Popup der Symbolleiste) und von Firefox' eigenem Menü ☰ zum Vergleich.
// Baut das Addon, startet einen SICHTBAREN Firefox mit eigenem Profil, öffnet beides per echtem Klick
// und fotografiert es über Windows (wie es auf dem Monitor erscheint).
// Aufruf: node tools/real-overlay.mjs <ausgabeordner> [light|dark]     (Umgebungsvariable TABS = Anzahl Tabs)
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
const [outArg = 'out', mode = 'light'] = process.argv.slice(2);
const outDir = path.resolve(outArg);
fs.mkdirSync(outDir, { recursive: true });
const tabCount = Number(process.env.TABS || 3);
const ADDON_ID = JSON.parse(fs.readFileSync(path.join(root, 'addon', 'manifest.json'), 'utf8')).browser_specific_settings.gecko.id;
const WIDGET = ADDON_ID.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Addon bauen
const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ram-optimizer-build-'));
execFileSync(process.execPath, [path.join(root, 'node_modules', 'web-ext', 'bin', 'web-ext.js'), 'build',
  '--source-dir', path.join(root, 'addon'), '--artifacts-dir', buildDir, '--overwrite-dest', '--filename', 'addon.zip'], { stdio: 'ignore' });
const zip = path.join(buildDir, 'addon.zip');

// Testseiten
const server = http.createServer((req, res) => {
  const n = req.url.slice(1);
  res.writeHead(/^\d+$/.test(n) ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><title>Beispielseite ${n} – Artikel über Arbeitsspeicher</title><h1>Seite ${n}</h1>`);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

function capture(rect, file) {
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'capture.ps1'),
    '-X', String(rect.x), '-Y', String(rect.y), '-W', String(rect.w), '-H', String(rect.h), '-Out', file]);
}

const RECT = `
  const panel = arguments[0] === 'menu'
    ? document.getElementById('appMenu-popup')
    : [...document.querySelectorAll('browser')].find((b) => b.currentURI && b.currentURI.spec.includes('/popup/'))?.closest('panel');
  if (!panel || panel.state !== 'open') return null;
  const r = panel.getOuterScreenRect();
  const dpr = window.devicePixelRatio;
  const pad = 24;
  return { x: Math.round((r.x - pad) * dpr), y: Math.round((r.y - pad) * dpr), w: Math.round((r.width + 2 * pad) * dpr), h: Math.round((r.height + 2 * pad) * dpr), dpr, padPx: Math.round(pad * dpr), panelCss: { w: r.width, h: r.height } };`;

let options = new firefox.Options()
  .addArguments('-no-remote', '-new-instance')
  .setPreference('intl.locale.requested', 'de')
  .setPreference('browser.aboutwelcome.enabled', false);
if (mode === 'dark') options = options.setPreference('ui.systemUsesDarkTheme', 1);
const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options)
  .setFirefoxService(new firefox.ServiceBuilder().addArguments('--allow-system-access')).build();
const inChrome = async (fn) => {
  await driver.setContext('chrome');
  try { return await fn(); } finally { await driver.setContext('content'); }
};
const click = (id) => inChrome(async () => {
  const el = await driver.executeScript('return document.getElementById(arguments[0]);', id);
  await driver.actions({ async: true }).click(el).perform();
});
const closePanels = () => inChrome(() => driver.executeScript('for (const p of document.querySelectorAll("panel")) if (p.state === "open") p.hidePopup();'));

try {
  await driver.manage().window().setRect({ x: 0, y: 0, width: 1600, height: 900 });
  // Test-Firefox nach ganz vorn (sonst verdeckt z. B. ein Terminal das Popup im Bildschirmfoto).
  const pid = (await driver.getCapabilities()).get('moz:processID');
  if (pid) execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'topmost.ps1'), '-ProcessId', String(pid)]);
  await driver.installAddon(zip, true);
  await sleep(1500);
  await driver.get(`${base}/1`);
  for (let i = 2; i <= tabCount; i++) {
    await driver.switchTo().newWindow('tab');
    await driver.get(`${base}/${i}`);
  }
  await inChrome(() => driver.executeScript('CustomizableUI.addWidgetToArea(arguments[0], CustomizableUI.AREA_NAVBAR); window.focus();', `${WIDGET}-browser-action`));
  await sleep(800);

  await click(`${WIDGET}-browser-action`);
  await sleep(2000);
  const rect = await inChrome(() => driver.executeScript(RECT, 'popup'));
  if (rect) { capture(rect, path.join(outDir, `${mode}-overlay.png`)); console.log(`Übersicht: dpr=${rect.dpr} Rand=${rect.padPx}px Panel=${rect.panelCss.w}x${rect.panelCss.h} CSS-px`); }
  else console.log('Übersicht hat sich nicht geöffnet (Popup unter addon/popup/ vorhanden?)');
  await closePanels();
  await sleep(600);

  await click('PanelUI-menu-button');
  await sleep(1500);
  const menu = await inChrome(() => driver.executeScript(RECT, 'menu'));
  if (menu) { capture(menu, path.join(outDir, `${mode}-menu.png`)); console.log(`Menü ☰: dpr=${menu.dpr} Rand=${menu.padPx}px Panel=${menu.panelCss.w}x${menu.panelCss.h} CSS-px`); }
  await closePanels();
  console.log(`Gespeichert in ${outDir}: ${mode}-overlay.png, ${mode}-menu.png (${tabCount} Tabs)`);
} finally {
  await driver.quit();
  server.close();
  fs.rmSync(buildDir, { recursive: true, force: true });
}
