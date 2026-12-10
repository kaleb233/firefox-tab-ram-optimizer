// Ende-zu-Ende-Test „Zustand über das Schlafen“ (unsichtbarer Firefox): Seiten werden schlafen gelegt und wieder
// geweckt; geprüft wird, dass Scrollposition (auch bei nachladenden Seiten und inneren Scrollbereichen) und
// Videostelle zurückkommen, YouTube die Stelle als t=… in der Adresse bekommt und das Addon loslässt, sobald man
// selbst scrollt. YouTube wird lokal nachgestellt (www.youtube.com zeigt per Firefox-Einstellung auf diesen Rechner).
// Aufruf: node tools/sleep-check.mjs   (VISIBLE=1 für sichtbaren Firefox)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Builder } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADDON_ID = JSON.parse(fs.readFileSync(path.join(root, 'addon', 'manifest.json'), 'utf8')).browser_specific_settings.gecko.id;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) passed += 1;
  else failed += 1;
  console.log(`${ok ? '✔' : '✖'} ${name}${ok || !detail ? '' : `  → ${detail}`}`);
}

// --- Testseiten ----------------------------------------------------------------------------------
function silentWav(seconds, rate = 8000) {
  const data = Buffer.alloc(seconds * rate, 0x80);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8); head.write('fmt ', 12);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate, 28); head.writeUInt16LE(1, 32); head.writeUInt16LE(8, 34); head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}
const WAV = silentWav(60);
const paragraphs = (n) => Array.from({ length: n }, (_, i) => `<p id="p${i + 1}" style="height:60px;margin:0">Absatz ${i + 1} mit eindeutigem Text Nummer ${i + 1}</p>`).join('');
const hits = {};
const PAGES = {
  '/long': () => `<title>Lang</title>${paragraphs(200)}`,
  // Inhalt kommt erst 1,5 s nach dem Laden; ab dem zweiten Aufruf steht oben ein 400 px hoher Banner
  '/dynamic': (n) => `<title>Dynamisch</title><div style="height:${n > 1 ? 400 : 0}px;background:#eee"></div><div id="feed"></div>
    <script>setTimeout(() => { document.getElementById('feed').innerHTML = ${JSON.stringify(paragraphs(200))}; }, 1500);</script>`,
  '/user': (n) => PAGES['/dynamic'](n).replace('Dynamisch', 'Selbst gescrollt'),
  '/box': () => `<title>App</title><style>body{margin:0}#main{height:90vh;overflow:auto}</style><div id="main">${paragraphs(200)}</div>`,
  '/video': () => '<title>Video</title><video src="/silence.wav" preload="auto" width="640" height="360"></video>',
  '/short': () => '<title>Kurz geschaut</title><video src="/silence.wav" preload="auto" width="640" height="360"></video>',
  '/watch': () => '<title>YouTube (nachgestellt)</title><video src="/silence.wav" preload="auto" width="640" height="360"></video>',
};
function handler(req, res) {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname === '/silence.wav') {
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Number(range[2]) : WAV.length - 1;
      res.writeHead(206, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${WAV.length}`, 'content-length': end - start + 1 });
      res.end(WAV.subarray(start, end + 1));
    } else {
      res.writeHead(200, { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'content-length': WAV.length });
      res.end(WAV);
    }
    return;
  }
  const page = PAGES[pathname];
  if (!page) { res.writeHead(404); res.end(); return; }
  hits[pathname] = (hits[pathname] || 0) + 1;
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(`<!doctype html><meta charset="utf-8">${page(hits[pathname])}`);
}
// Nur auf den Loopback-Adressen lauschen (kein Firewall-Dialog); IPv4 und IPv6, weil www.youtube.com auf beide zeigen kann
const server4 = http.createServer(handler);
await new Promise((resolve) => server4.listen(0, '127.0.0.1', resolve));
const port = server4.address().port;
const server6 = http.createServer(handler);
await new Promise((resolve) => { server6.once('error', resolve); server6.listen(port, '::1', resolve); });
const base = `http://127.0.0.1:${port}`;
const youtube = `http://www.youtube.com:${port}/watch?v=test`;

// --- Firefox ----------------------------------------------------------------------------------------
const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ram-sleep-check-'));
execFileSync(process.execPath, [path.join(root, 'node_modules', 'web-ext', 'bin', 'web-ext.js'), 'build', '--source-dir', path.join(root, 'addon'),
  '--artifacts-dir', buildDir, '--overwrite-dest', '--filename', 'addon.zip'], { stdio: 'ignore' });
let options = new firefox.Options().addArguments('-no-remote', '-new-instance')
  .setPreference('network.dns.localDomains', 'www.youtube.com')
  .setPreference('network.stricttransportsecurity.preloadlist', false)
  .setPreference('dom.security.https_first', false);
if (!process.env.VISIBLE) options = options.addArguments('-headless');
const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options)
  .setFirefoxService(new firefox.ServiceBuilder().addArguments('--allow-system-access')).build();
const ext = (body, ...args) => driver.executeAsyncScript(`const done = arguments[arguments.length - 1];
  const browser = window.wrappedJSObject ? window.wrappedJSObject.browser : window.browser; const args = Array.from(arguments).slice(0, -1);
  (async () => { ${body} })().then((r) => done(JSON.stringify(r ?? null)), (e) => done(JSON.stringify({ error: String(e) })));`, ...args)
  .then((text) => JSON.parse(text));
// Im Tab ausführen (über das Addon, funktioniert auch nach dem Aufwachen)
const inTab = (tabId, code) => ext(`const [r] = await browser.scripting.executeScript({ target: { tabId: args[0] }, func: new Function(args[1]) }); return r.result;`, tabId, code);

try {
  await driver.manage().window().setRect({ width: 1200, height: 900 });
  await driver.installAddon(path.join(buildDir, 'addon.zip'), true);
  await sleep(1500);
  await driver.setContext('chrome');
  const host = await driver.executeScript('return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname;', ADDON_ID);
  await driver.setContext('content');

  // Seiten öffnen und in einen Zustand bringen
  const setups = {
    long: [`${base}/long`, 'window.scrollTo(0, 3000);'],
    dynamic: [`${base}/dynamic`, "document.getElementById('p120').scrollIntoView({ block: 'start' });", "return !!document.getElementById('p120')"],
    user: [`${base}/user`, "document.getElementById('p120').scrollIntoView({ block: 'start' });", "return !!document.getElementById('p120')"],
    box: [`${base}/box`, "document.getElementById('main').scrollTop = 2000;"],
    video: [`${base}/video`, "document.querySelector('video').currentTime = 25;", "return document.querySelector('video').readyState >= 1"],
    youtube: [youtube, "document.querySelector('video').currentTime = 40;", "return document.querySelector('video').readyState >= 1"],
    short: [`${base}/short`, "document.querySelector('video').currentTime = 2;", "return document.querySelector('video').readyState >= 1"],
  };
  let first = true;
  const before = {};
  for (const [name, [url, setup, ready]] of Object.entries(setups)) {
    if (!first) await driver.switchTo().newWindow('tab');
    first = false;
    await driver.get(url);
    if (ready) await driver.wait(() => driver.executeScript(ready), 8000, `${name} bereit`);
    await driver.executeScript(setup);
    await sleep(300);
    if (name === 'dynamic') before.dynamic = await driver.executeScript("return document.getElementById('p120').getBoundingClientRect().top");
  }
  await driver.switchTo().newWindow('tab');
  await driver.get(`moz-extension://${host}/options/options.html`);
  await sleep(1000);
  const ids = await ext(`const tabs = await browser.tabs.query({}); const out = {};
    for (const t of tabs) { const u = new URL(t.url); if (u.port === String(args[0])) out[u.hostname === 'www.youtube.com' ? 'youtube' : u.pathname.slice(1)] = t.id; }
    return out;`, port);
  check('Alle Testseiten offen', Object.keys(setups).every((name) => typeof ids[name] === 'number'), JSON.stringify(ids));

  // Schlafen legen (wie „Jetzt schlafen legen“)
  for (const name of Object.keys(setups)) await ext(`return await browser.runtime.sendMessage({ type: 'unloadTab', tabId: args[0] });`, ids[name]);
  await sleep(1000);
  const asleep = await ext(`return Promise.all(args[0].map(async (id) => (await browser.tabs.get(id)).discarded));`, Object.values(ids));
  check('Alle Testseiten schlafen', asleep.every(Boolean), JSON.stringify(asleep));
  const ytUrl = await ext(`return (await browser.tabs.get(args[0])).url;`, ids.youtube);
  check('YouTube: Stelle steht vor dem Schlafen als t=40s in der Adresse', /[?&]t=40s/.test(ytUrl), ytUrl);
  const saved = await ext(`return (await browser.storage.session.get('pageStates')).pageStates || {};`);
  check('Zustand gemerkt für Scroll-, App- und Videoseiten', ['long', 'dynamic', 'user', 'box', 'video', 'youtube'].every((n) => saved[ids[n]]), Object.keys(saved).join(','));
  check('Video ganz am Anfang: nichts gemerkt', !saved[ids.short]);

  // Aufwecken und nachsehen
  const optionsTab = await ext('return (await browser.tabs.getCurrent()).id;');
  const wake = async (name, waitMs, during) => {
    await ext('await browser.tabs.update(args[0], { active: true }); return true;', ids[name]);
    await driver.wait(async () => (await ext('return (await browser.tabs.get(args[0])).status;', ids[name])) === 'complete', 10000, `${name} geladen`);
    if (during) await during();
    await sleep(waitMs);
  };
  const back = () => ext('await browser.tabs.update(args[0], { active: true }); return true;', optionsTab);

  await wake('long', 2500);
  const longY = await inTab(ids.long, 'return window.scrollY;');
  check('Lange Seite: Scrollposition zurück (3000 px)', Math.abs(longY - 3000) <= 5, `scrollY ${longY}`);
  await back();

  await wake('dynamic', 4500);
  const dyn = await inTab(ids.dynamic, "const p = document.getElementById('p120'); return { top: p ? p.getBoundingClientRect().top : null, y: window.scrollY };");
  check('Nachladende Seite mit anderem Aufbau: dieselbe Stelle oben (Textanker)',
    dyn.top !== null && Math.abs(dyn.top - before.dynamic) <= 40, `Absatz 120 bei ${dyn.top} statt ${Math.round(before.dynamic)} (scrollY ${dyn.y})`);
  await back();

  await wake('box', 2500);
  const boxTop = await inTab(ids.box, "return document.getElementById('main').scrollTop;");
  check('App mit innerem Scrollbereich: Position zurück (2000 px)', Math.abs(boxTop - 2000) <= 5, `scrollTop ${boxTop}`);
  await back();

  await wake('video', 1500);
  await driver.wait(async () => (await inTab(ids.video, "return document.querySelector('video').readyState;")) >= 1, 8000, 'Video bereit');
  await sleep(1000);
  const vTime = await inTab(ids.video, "return document.querySelector('video').currentTime;");
  check('Video: läuft an der gemerkten Stelle weiter (25 s)', Math.abs(vTime - 25) <= 1.5, `currentTime ${vTime}`);
  await back();

  await wake('youtube', 1500);
  await driver.wait(async () => (await inTab(ids.youtube, "return document.querySelector('video').readyState;")) >= 1, 8000, 'YouTube-Video bereit');
  await sleep(1000);
  const yt = await inTab(ids.youtube, "return { time: document.querySelector('video').currentTime, href: location.href };");
  check('YouTube: Video an der gemerkten Stelle (40 s)', Math.abs(yt.time - 40) <= 1.5, `currentTime ${yt.time}`);
  check('YouTube: t=… nach dem Aufwachen wieder aus der Adresse', !/[?&]t=/.test(yt.href), yt.href);
  await back();

  // Nutzer scrollt selbst, solange die Seite noch nachlädt: das Addon muss loslassen
  await wake('user', 3500, async () => {
    for (let i = 0; i < 6; i++) {
      await sleep(200);
      await inTab(ids.user, "window.dispatchEvent(new WheelEvent('wheel', { deltaY: 10 })); return true;");
    }
  });
  const userY = await inTab(ids.user, 'return window.scrollY;');
  check('Selbst gescrollt: Addon springt nicht mehr an die alte Stelle', userY < 200, `scrollY ${userY}`);
  await back();

  const left = await ext(`return Object.keys((await browser.storage.session.get('pageStates')).pageStates || {});`);

  // Schalter „Scrollposition merken“ / „Videostelle merken“
  const extHandle = await driver.getWindowHandle();
  const setSettings = (patch) => ext(`const { settings } = await browser.storage.local.get('settings');
    await browser.storage.local.set({ settings: { ...(settings || {}), ...args[0] } }); return true;`, patch);
  const openSet = async (url, ready, setup) => {
    await driver.switchTo().newWindow('tab');
    await driver.get(url);
    if (ready) await driver.wait(() => driver.executeScript(ready), 8000, url);
    await driver.executeScript(setup);
    await sleep(300);
    await driver.switchTo().window(extHandle);
    return ext('return (await browser.tabs.query({})).find((t) => t.url === args[0]).id;', url);
  };
  const videoReady = "return document.querySelector('video').readyState >= 1";
  const sleepTab = (id) => ext("return await browser.runtime.sendMessage({ type: 'unloadTab', tabId: args[0] });", id);
  const savedFor = (id) => ext("return ((await browser.storage.session.get('pageStates')).pageStates || {})[args[0]] || null;", id);
  const urlOf = (id) => ext('return (await browser.tabs.get(args[0])).url;', id);

  await setSettings({ restoreScroll: false, restoreVideo: false });
  const off1 = await openSet(`${base}/long?n=2`, null, 'window.scrollTo(0, 3000);');
  const off2 = await openSet(`http://www.youtube.com:${port}/watch?v=test2`, videoReady, "document.querySelector('video').currentTime = 40;");
  await sleepTab(off1);
  await sleepTab(off2);
  await sleep(500);
  check('Beide Schalter aus: nichts gemerkt', !(await savedFor(off1)) && !(await savedFor(off2)));
  check('Beide Schalter aus: kein t=… in der YouTube-Adresse', !/[?&]t=/.test(await urlOf(off2)), await urlOf(off2));

  await setSettings({ restoreScroll: false, restoreVideo: true });
  const vid1 = await openSet(`${base}/long?n=3`, null, 'window.scrollTo(0, 3000);');
  const vid2 = await openSet(`http://www.youtube.com:${port}/watch?v=test3`, videoReady, "document.querySelector('video').currentTime = 40;");
  await sleepTab(vid1);
  await sleepTab(vid2);
  await sleep(500);
  const onlyVideo = await savedFor(vid2);
  check('Nur „Videostelle“ an: Scrollseite nicht gemerkt', !(await savedFor(vid1)));
  check('Nur „Videostelle“ an: Video gemerkt, Scrollen nicht',
    !!onlyVideo && onlyVideo.videos.length === 1 && !onlyVideo.scroll && !onlyVideo.box, JSON.stringify(onlyVideo));
  check('Nur „Videostelle“ an: YouTube bekommt t=40s', /[?&]t=40s/.test(await urlOf(vid2)), await urlOf(vid2));

  // Nach dem Einschlafen ausgeschaltet: gilt auch beim Aufwachen (die nachgestellte Seite wertet t= selbst nicht aus)
  await setSettings({ restoreVideo: false });
  await ext('await browser.tabs.update(args[0], { active: true }); return true;', vid2);
  await driver.wait(async () => (await ext('return (await browser.tabs.get(args[0])).status;', vid2)) === 'complete', 10000, 'vid2 geladen');
  await driver.wait(async () => (await inTab(vid2, "return document.querySelector('video').readyState;")) >= 1, 8000, 'vid2 Video bereit');
  await sleep(1500);
  const lateTime = await inTab(vid2, "return document.querySelector('video').currentTime;");
  check('„Videostelle“ ausgeschaltet, während der Tab schläft: beim Aufwachen kein Sprung', lateTime < 3, `currentTime ${lateTime}`);
  await back();
  await setSettings({ restoreScroll: true, restoreVideo: true });
  check('Gemerkter Zustand nach dem Aufwachen aufgeräumt', left.length === 0, left.join(','));
} catch (error) {
  check('Unerwarteter Fehler', false, error && error.stack ? error.stack.split('\n').slice(0, 3).join(' | ') : String(error));
} finally {
  await driver.quit();
  server4.close();
  server6.close();
  fs.rmSync(buildDir, { recursive: true, force: true });
  console.log(`\n${passed} von ${passed + failed} Prüfungen bestanden${failed ? `, ${failed} FEHLGESCHLAGEN` : ''}`);
  process.exitCode = failed ? 1 : 0;
}
