// Bildschirmfotos für die Shop-Seite auf addons.mozilla.org: 1280 × 800 px, je Sprache.
//   1-uebersicht.png      Übersicht hell und dunkel nebeneinander (mit 200 % gerendert, verkleinert)
//   2-schlafen-legen.png  Einstellungen „Schlafen legen“: Modus, Zeit, Zustand beim Aufwachen
//   3-ausnahmeliste.png   Ausnahmeliste mit Einträgen und CSV-Knöpfen
//   4-markierung.png      Markierung geschützter Tabs
// Die Tabs sind Testseiten unter *.example.org: Firefox leitet die Namen per network.dns.localDomains auf
// einen lokalen Server um (nur 127.0.0.1/::1) – es geht nichts ins Netz.
// Aufruf: node tools/store-shots.mjs [de|en]   → store/screenshots/<sprache>/
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Builder } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const langs = process.argv[2] ? [process.argv[2]] : ['de', 'en'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const W = 1280;
const H = 800;
// Bildschirm des unsichtbaren Firefox groß genug für ein 1280 × 800-Fenster samt Leisten
process.env.MOZ_HEADLESS_WIDTH = '2400';
process.env.MOZ_HEADLESS_HEIGHT = '3000';

// [Name, Titel, Buchstabe, Farbe] – Reihenfolge = Tab-Reihenfolge, der letzte Tab ist der aktive
const PAGES = {
  de: [
    ['wiki', 'Arbeitsspeicher – Wiki', 'W', '#3366cc'],
    ['mail', 'Posteingang (3) – Mail', 'M', '#d93025'],
    ['news', 'Nachrichten – Startseite', 'N', '#e37400'],
    ['rezepte', 'Gemüsesuppe – Rezepte', 'R', '#188038'],
    ['video', 'Konzertmitschnitt – Video', 'V', '#8430ce'],
    ['docs', 'Projektplan – Dokumentation', 'D', '#1a73e8'],
  ],
  en: [
    ['wiki', 'Computer memory – Wiki', 'W', '#3366cc'],
    ['mail', 'Inbox (3) – Mail', 'M', '#d93025'],
    ['news', 'News – Front page', 'N', '#e37400'],
    ['recipes', 'Vegetable soup – Recipes', 'R', '#188038'],
    ['video', 'Concert recording – Video', 'V', '#8430ce'],
    ['docs', 'Project plan – Docs', 'D', '#1a73e8'],
  ],
};
const host = (key) => `${key}.example.org`;
const ALL = Object.values(PAGES).flat();
const RULES = [
  { domain: host('mail'), mode: 'never' },
  { domain: host('news'), mode: 'timeout', timeoutMin: 10 },
  { domain: host('video'), mode: 'never' },
];

const favicon = (letter, color) => `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="${color}"/>` +
  `<text x="16" y="22.5" font-family="Segoe UI, Arial, sans-serif" font-size="19" font-weight="700" text-anchor="middle" fill="#fff">${letter}</text></svg>`,
)}`;
// Sprache steht im Pfad (/de, /en): beide Sprachen nutzen teils dieselben Namen
const handler = (req, res) => {
  const name = String(req.headers.host || '').split(':')[0];
  const lang = req.url.startsWith('/en') ? 'en' : 'de';
  const page = PAGES[lang].find(([key]) => host(key) === name);
  res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
  res.end(page
    ? `<!doctype html><html><head><title>${page[1]}</title><link rel="icon" href="${favicon(page[2], page[3])}"></head><body><h1>${page[1]}</h1></body></html>`
    : 'nicht gefunden');
};
const server4 = http.createServer(handler);
await new Promise((resolve) => server4.listen(0, '127.0.0.1', resolve));
const port = server4.address().port;
const server6 = http.createServer(handler);
await new Promise((resolve) => { server6.once('error', resolve); server6.listen(port, '::1', resolve); });
const pageUrl = (lang, [key]) => `http://${host(key)}:${port}/${lang}`;

const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ram-store-'));
execFileSync(process.execPath, [path.join(root, 'node_modules', 'web-ext', 'bin', 'web-ext.js'), 'build', '--source-dir', path.join(root, 'addon'),
  '--artifacts-dir', buildDir, '--overwrite-dest', '--filename', 'addon.zip'], { stdio: 'ignore' });
const zip = path.join(buildDir, 'addon.zip');

async function startFirefox({ lang, dark, dpr }) {
  let options = new firefox.Options().addArguments('-headless', '-no-remote', '-new-instance')
    .setPreference('intl.locale.requested', lang === 'de' ? 'de' : 'en-US')
    .setPreference('layout.css.devPixelsPerPx', dpr)
    .setPreference('network.dns.localDomains', [...new Set(ALL.map(([key]) => host(key)))].join(','))
    .setPreference('network.stricttransportsecurity.preloadlist', false)
    .setPreference('dom.security.https_first', false);
  if (dark) options = options.setPreference('ui.systemUsesDarkTheme', 1);
  const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options)
    .setFirefoxService(new firefox.ServiceBuilder().addArguments('--allow-system-access')).build();
  const ext = (body, ...args) => driver.executeAsyncScript(`const done = arguments[arguments.length - 1];
    const browser = window.wrappedJSObject ? window.wrappedJSObject.browser : window.browser;
    (async () => { ${body} })().then((r) => done(JSON.stringify(r ?? null)), (e) => done(JSON.stringify({ error: String(e) })));`, ...args)
    .then((text) => { const value = JSON.parse(text); if (value && value.error) throw new Error(value.error); return value; });
  return { driver, ext };
}

// Sechs Tabs im ersten Fenster; die Erweiterungsseiten laufen in einem zweiten Fenster
async function prepare({ driver, ext }, lang) {
  await driver.installAddon(zip, true);
  await sleep(1500);
  await driver.setContext('chrome');
  const extHost = await driver.executeScript('return WebExtensionPolicy.getByID("ram-optimizer@kaleb233").mozExtensionHostname;');
  await driver.setContext('content');
  const pages = PAGES[lang];
  await driver.get(pageUrl(lang, pages[0]));
  for (const page of pages.slice(1)) {
    await driver.switchTo().newWindow('tab');
    await driver.get(pageUrl(lang, page));
  }
  await sleep(800);
  await driver.switchTo().newWindow('window');
  await driver.get(`moz-extension://${extHost}/popup/popup.html`);
  await sleep(500);
  const ids = await ext(`
    const windows = await browser.windows.getAll({ populate: true });
    const main = windows.find((w) => w.tabs.some((t) => t.url.includes('docs.example.org')));
    const id = (key) => main.tabs.find((t) => t.url.includes(key + '.example.org')).id;
    return { windowId: main.id, mail: id('mail'), sleeper: id(arguments[0]) };`, lang === 'de' ? 'rezepte' : 'recipes');
  await ext(`
    const { settings } = await browser.storage.local.get('settings');
    await browser.storage.local.set({ settings: { ...(settings || {}), sleepMode: 'all', siteRules: arguments[0] } });
    await browser.runtime.sendMessage({ type: 'setProtect', tabId: arguments[1], on: true });
    await browser.tabs.discard(arguments[2]);
    return true;`, RULES, ids.mail, ids.sleeper);
  await sleep(800);
  return { extHost, windowId: ids.windowId };
}

async function overviewShot(lang, dark) {
  const session = await startFirefox({ lang, dark, dpr: '2.0' });
  try {
    await session.driver.manage().window().setRect({ width: 900, height: 1200 });
    const { extHost, windowId } = await prepare(session, lang);
    const { driver } = session;
    await driver.get(`moz-extension://${extHost}/popup/popup.html?windowId=${windowId}`);
    await driver.wait(() => driver.executeScript("return !document.getElementById('app').hidden && document.querySelectorAll('#list .tab').length === 6"), 8000);
    // Wie das Popup, aber ohne die 600-px-Grenze: alle sechs Tabs ganz sichtbar, nichts verrutscht
    await driver.executeScript(`document.documentElement.classList.remove('as-window');
      const style = document.createElement('style');
      style.textContent = 'html, body { max-height: none !important; height: auto !important; }';
      document.head.append(style);
      document.scrollingElement.scrollTop = 0;`);
    await sleep(600);
    return await driver.findElement({ id: 'app' }).takeScreenshot();
  } finally {
    await session.driver.quit();
  }
}

async function fitViewport(driver) {
  await driver.manage().window().setRect({ width: W, height: H + 120 });
  for (let i = 0; i < 4; i++) {
    const [w, h] = await driver.executeScript('return [window.innerWidth, window.innerHeight]');
    if (w === W && h === H) return;
    const rect = await driver.manage().window().getRect();
    await driver.manage().window().setRect({ width: rect.width + W - w, height: rect.height + H - h });
  }
  throw new Error('Fenster lässt sich nicht auf 1280 × 800 bringen');
}

async function settingsAndCompose(lang, overviews, outDir) {
  const session = await startFirefox({ lang, dark: false, dpr: '1.0' });
  const { driver } = session;
  try {
    const { extHost } = await prepare(session, lang);
    await fitViewport(driver);
    await driver.get(`moz-extension://${extHost}/options/options.html`);
    await sleep(1000);
    const shots = [['unload', '2-schlafen-legen.png'], ['sites', '3-ausnahmeliste.png'], ['markers', '4-markierung.png']];
    for (const [section, file] of shots) {
      // Karte 14 px unter dem Rand: Zwischen zwei Karten liegen 16 px, von der vorigen ist nichts zu sehen
      await driver.executeScript('window.scrollTo(0, document.getElementById(arguments[0]).getBoundingClientRect().top + window.scrollY - 14);', section);
      await sleep(400);
      fs.writeFileSync(path.join(outDir, file), Buffer.from(await driver.takeScreenshot(), 'base64'));
    }
    // Übersicht hell + dunkel auf ruhigem Hintergrund, genau 1280 × 800
    await driver.get('about:blank');
    await driver.executeAsyncScript(`const [light, dark, done] = arguments;
      document.body.style.margin = '0';
      const stage = document.createElement('div');
      stage.id = 'stage';
      stage.style.cssText = 'width:${W}px;height:${H}px;display:flex;align-items:center;justify-content:center;gap:64px;' +
        'background:linear-gradient(135deg,#eef0f6 0%,#d9deea 100%)';
      const add = (src) => new Promise((resolve) => {
        const img = new Image();
        img.onload = resolve;
        img.src = 'data:image/png;base64,' + src;
        img.style.cssText = 'height:700px;width:auto;border-radius:14px;box-shadow:0 18px 50px rgba(20,24,40,.28),0 2px 8px rgba(20,24,40,.12)';
        stage.append(img);
      });
      document.body.append(stage);
      Promise.all([add(light), add(dark)]).then(() => setTimeout(done, 200));`, overviews.light, overviews.dark);
    fs.writeFileSync(path.join(outDir, '1-uebersicht.png'), Buffer.from(await driver.findElement({ id: 'stage' }).takeScreenshot(), 'base64'));
  } finally {
    await driver.quit();
  }
}

try {
  for (const lang of langs) {
    const outDir = path.join(root, 'store', 'screenshots', lang);
    fs.mkdirSync(outDir, { recursive: true });
    const overviews = { light: await overviewShot(lang, false), dark: await overviewShot(lang, true) };
    await settingsAndCompose(lang, overviews, outDir);
    console.log(`${lang}: ${fs.readdirSync(outDir).filter((f) => f.endsWith('.png')).join(', ')}`);
  }
} finally {
  server4.close();
  server6.close();
  fs.rmSync(buildDir, { recursive: true, force: true });
}
