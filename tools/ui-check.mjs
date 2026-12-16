// Funktionstest der Oberflächen in einem echten Firefox: lädt Übersicht, Einstellungen und Seitenleiste als Tabs
// (moz-extension://…), bedient sie wie ein Nutzer und prüft Speicherwerte und Antworten des Hintergrunds.
// Aufruf: node tools/ui-check.mjs            (unsichtbar)      VISIBLE=1 node tools/ui-check.mjs   (sichtbar)
// Die Prüfung des Aussehens passiert über tools/real-shots.mjs; hier geht es nur um Verhalten und Konsolenfehler.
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
const ADDON_ID = JSON.parse(fs.readFileSync(path.join(root, 'addon', 'manifest.json'), 'utf8')).browser_specific_settings.gecko.id;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ram-optimizer-check-'));
execFileSync(process.execPath, [path.join(root, 'node_modules', 'web-ext', 'bin', 'web-ext.js'), 'build',
  '--source-dir', path.join(root, 'addon'), '--artifacts-dir', buildDir, '--overwrite-dest', '--filename', 'addon.zip'], { stdio: 'ignore' });

const server = http.createServer((req, res) => {
  if (req.url === '/boom') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><title>boom</title><script>throw new Error('ram-optimizer-probe-throw');</script>`);
    return;
  }
  const n = req.url.slice(1);
  res.writeHead(/^\d+$/.test(n) ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta charset="utf-8"><title>Seite ${n}</title><h1>Seite ${n}</h1>`);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

let results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, t: Date.now() });
  console.log(`${ok ? '✔' : '✖'} ${name}${ok || !detail ? '' : `  → ${detail}`}`);
}

const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ram-optimizer-downloads-'));
let options = new firefox.Options().addArguments('-no-remote', '-new-instance').setPreference('intl.locale.requested', 'de')
  .setPreference('extensions.webextOptionalPermissionPrompts', false)
  .setPreference('browser.download.folderList', 2).setPreference('browser.download.dir', downloadDir)
  .setPreference('browser.download.useDownloadDir', true).setPreference('browser.download.always_ask_before_handling_new_types', false);
if (!process.env.VISIBLE) options = options.addArguments('-headless');
const driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options)
  .setFirefoxService(new firefox.ServiceBuilder().addArguments('--allow-system-access')).build();
const chrome = async (script, ...args) => {
  await driver.setContext('chrome');
  try { return await driver.executeScript(script, ...args); } finally { await driver.setContext('content'); }
};
// Code im Kontext einer Addon-Seite ausführen (hat browser.*)
const ext = (source, ...args) => driver.executeAsyncScript(
  `const done = arguments[arguments.length - 1]; (async () => { ${source} })().then(done, (e) => done({ __error: String(e && e.stack || e) }));`, ...args);
const dom = (source, ...args) => driver.executeScript(source, ...args);
async function waitFor(fn, what, timeout = 6000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last; } catch (e) { last = e; }
    await sleep(150);
  }
  throw new Error(`Zeitüberschreitung: ${what} (${last && last.message ? last.message : JSON.stringify(last)})`);
}
const settingsNow = () => ext(`return (await browser.storage.local.get('settings')).settings;`);
// Text in der Zwischenablage (über Firefox selbst; Addon-Seiten dürfen sie ohne Berechtigung nicht lesen)
const clipboardText = () => chrome(`const trans = Cc['@mozilla.org/widget/transferable;1'].createInstance(Ci.nsITransferable);
  trans.init(null); trans.addDataFlavor('text/plain');
  Services.clipboard.getData(trans, Services.clipboard.kGlobalClipboard, window.browsingContext.currentWindowContext);
  const data = {}; trans.getTransferData('text/plain', data); return data.value.QueryInterface(Ci.nsISupportsString).data;`).catch((e) => `Fehler: ${e.message}`);
const setValue = (selector, value, events = ['input', 'change']) => dom(
  `const el = document.querySelector(arguments[0]); el.value = arguments[1]; for (const e of arguments[2]) el.dispatchEvent(new Event(e, { bubbles: true }));`, selector, value, events);

try {
  await driver.installAddon(path.join(buildDir, 'addon.zip'), true);
  await sleep(1500);
  const host = await chrome('return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname;', ADDON_ID);
  const url = (page) => `moz-extension://${host}/${page}`;

  // Webtabs
  await driver.get(`${base}/1`);
  const web = [await driver.getWindowHandle()];
  for (let i = 2; i <= 4; i++) {
    await driver.switchTo().newWindow('tab');
    await driver.get(`${base}/${i}`);
    web.push(await driver.getWindowHandle());
  }
  await driver.switchTo().newWindow('tab');
  const ui = await driver.getWindowHandle();

  // --- Einstellungsseite ----------------------------------------------------------------------
  console.log('\nEinstellungsseite');
  await driver.get(url('options/options.html'));
  // console.error der Hintergrundseite mitschreiben (erreicht die Konsole des Elternprozesses nicht)
  await ext(`const bg = await browser.runtime.getBackgroundPage(); bg.__errs = []; const orig = bg.console.error; bg.console.error = (...a) => { bg.__errs.push({ t: Date.now(), text: a.map(String).join(' ') }); return orig.apply(bg.console, a); }; return true;`);
  await waitFor(() => dom(`return document.querySelectorAll('select#timeout-preset option').length > 0`), 'Optionen geladen');
  check('Sprache: deutsche Texte', (await dom(`return document.querySelector('h1').textContent`)) === 'Einstellungen');
  check('Zugriff auf Webseiten erteilt (Selenium-Installation)', (await dom(`return document.getElementById('access-status').textContent`)).includes('erteilt'));
  check('Neu installiert: Modus „Nur Tabs von der Einschlussliste“ mit youtube.com ist voreingestellt',
    (await dom(`return document.querySelector('input[name=sleepMode][value=listed]').checked && !document.getElementById('include').hidden
      && document.getElementById('sites').hidden && [...document.querySelectorAll('#inc-rules .rule')].map((li) => li.dataset.domain).join() === 'youtube.com'`)) === true);

  // about:-Seiten: Firefox lässt Addons sie nicht öffnen – deshalb Kopier-Links statt echter Links
  check('Zugriff-Karte: about:addons und about:processes als Kopier-Links',
    (await dom(`return [...document.querySelectorAll('#access .about-link')].map((b) => b.textContent).join()`)) === 'about:addons,about:processes');
  const refused = await ext(`try { const tab = await browser.tabs.create({ url: 'about:processes', active: false }); await browser.tabs.remove(tab.id); return 'geöffnet'; } catch (e) { return String(e && e.message); }`);
  check('Firefox verweigert Addons das Öffnen von about:processes (sonst ginge ein echter Link)', /Illegal URL/.test(refused), refused);
  await (await driver.findElement({ css: '#memory-hint .about-link' })).click(); // echter Klick: Kopieren braucht eine Nutzergeste
  await waitFor(() => dom(`return document.querySelector('#memory-hint .copy-note')?.textContent`), 'Rückmeldung nach dem Kopieren');
  check('Klick auf about:processes kopiert und sagt, wohin damit',
    (await dom(`return document.querySelector('#memory-hint .copy-note').textContent`)) === 'Kopiert – in die Adresszeile einfügen.');
  check('Zwischenablage enthält about:processes', (await clipboardText()) === 'about:processes', await clipboardText());
  await waitFor(() => dom(`return !document.querySelector('#memory-hint .copy-note')`), 'Rückmeldung verschwindet', 6000);
  check('Rückmeldung verschwindet nach ein paar Sekunden', true);

  // Die folgenden Prüfungen laufen im Modus „Alle Tabs“ (Ausnahmeliste); die Einschlussliste kommt weiter unten.
  await dom(`document.querySelector('input[name=sleepMode][value=all]').click()`);
  await waitFor(async () => (await settingsNow())?.sleepMode === 'all', 'Modus „Alle Tabs“');

  await setValue('#timeout-preset', '60', ['change']);
  await waitFor(async () => (await settingsNow()).timeoutMin === 60, 'timeoutMin = 60');
  check('Zeitlimit „1 Std.“ gespeichert', true);
  await setValue('#timeout-preset', 'custom', ['change']);
  check('„Eigener Wert“ zeigt Zahlenfeld und Einheit',
    await dom(`return !document.getElementById('timeout-custom').hidden && !document.getElementById('timeout-unit').hidden`));
  check('Volle Stunden werden in Stunden angezeigt (60 Min. → 1 Std.)',
    (await dom(`return document.getElementById('timeout-unit').value + ':' + document.getElementById('timeout-custom').value`)) === 'h:1');
  await setValue('#timeout-unit', 'min', ['change']);
  await sleep(300);
  check('Einheit wechseln rechnet nur die Anzeige um und speichert nichts',
    (await dom(`return document.getElementById('timeout-custom').value`)) === '60' && (await settingsNow()).timeoutMin === 60);
  await setValue('#timeout-custom', '', ['input']);
  await sleep(500);
  check('Leeres Zahlenfeld wird nicht gespeichert', (await settingsNow()).timeoutMin === 60);
  await setValue('#timeout-custom', '99999', ['input', 'change']);
  await waitFor(async () => (await settingsNow()).timeoutMin === 10080, 'auf 10080 geklemmt');
  check('Zu großer Wert wird auf 10080 Minuten geklemmt', (await dom(`return document.getElementById('timeout-custom').value`)) === '10080');
  await setValue('#timeout-custom', '4', ['input']);
  await sleep(500);
  check('Zwischenwert beim Tippen wird nicht gespeichert (würde sonst sofort Tabs schlafen legen)', (await settingsNow()).timeoutMin === 10080);
  await setValue('#timeout-custom', '45', ['input', 'change']);
  await waitFor(async () => (await settingsNow()).timeoutMin === 45, 'timeoutMin = 45');
  check('Eigener Wert 45 Minuten beim Verlassen des Feldes gespeichert', true);
  await setValue('#timeout-unit', 'h', ['change']);
  await sleep(300);
  check('In Stunden: 45 Min. erscheinen als 0,75 Std., Einstellung unverändert',
    (await dom(`return document.getElementById('timeout-custom').value`)) === '0.75' && (await settingsNow()).timeoutMin === 45);
  await setValue('#timeout-custom', '3', ['input', 'change']);
  await waitFor(async () => (await settingsNow()).timeoutMin === 180, 'timeoutMin = 180');
  check('Eigener Wert 3 Stunden = 180 Minuten gespeichert', true);
  await setValue('#timeout-custom', '1.5', ['input', 'change']);
  await waitFor(async () => (await settingsNow()).timeoutMin === 90, 'timeoutMin = 90');
  check('Halbe Stunden möglich: 1,5 Std. = 90 Min.', true);
  await setValue('#timeout-custom', '500', ['input', 'change']);
  await waitFor(async () => (await settingsNow()).timeoutMin === 10080, 'auf 168 Std. geklemmt');
  check('Zu großer Wert in Stunden wird auf 168 Std. (7 Tage) geklemmt',
    (await dom(`return document.getElementById('timeout-custom').value`)) === '168');
  await setValue('#timeout-preset', '0', ['change']);
  await waitFor(async () => (await settingsNow()).timeoutMin === 0, 'timeoutMin = 0');
  check('„Nie automatisch“ speichert 0', true);
  await setValue('#timeout-preset', '30', ['change']);

  check('„Scrollposition merken“ und „Videostelle merken“ sind standardmäßig an',
    (await dom(`return document.getElementById('s-restoreScroll').checked && document.getElementById('s-restoreVideo').checked`)) === true);
  await dom(`document.getElementById('s-restoreVideo').click()`);
  await waitFor(async () => (await settingsNow()).restoreVideo === false, 'restoreVideo aus');
  await dom(`document.getElementById('s-restoreScroll').click()`);
  await waitFor(async () => (await settingsNow()).restoreScroll === false, 'restoreScroll aus');
  check('Beide Schalter lassen sich ausschalten und werden gespeichert', true);
  await dom(`document.getElementById('s-restoreVideo').click()`);
  await dom(`document.getElementById('s-restoreScroll').click()`);
  await waitFor(async () => { const s = await settingsNow(); return s.restoreVideo && s.restoreScroll; }, 'beide wieder an');

  await dom(`document.getElementById('s-exceptPinned').click()`);
  await waitFor(async () => (await settingsNow()).exceptPinned === false, 'exceptPinned aus');
  check('Ausnahme „Angepinnte Tabs“ ausschaltbar', true);
  await dom(`document.getElementById('s-exceptPinned').click()`);

  // Ausnahmeliste
  await setValue('#add-domain', 'https://www.Example.com/pfad?x=1', ['input']);
  await dom(`document.getElementById('rule-add').requestSubmit()`);
  await waitFor(async () => (await settingsNow()).siteRules.some((r) => r.domain === 'example.com' && r.mode === 'never'), 'Regel angelegt');
  check('Regel anlegen: Adresse wird zur Domain ohne „www.“', true);
  check('Regel erscheint in der Liste', (await dom(`return document.querySelectorAll('#rules .rule').length`)) === 1);
  await setValue('#add-domain', '???', ['input']);
  await dom(`document.getElementById('rule-add').requestSubmit()`);
  check('Ungültige Domain: Fehlermeldung, nichts gespeichert',
    (await dom(`return !document.getElementById('add-error').hidden`)) && (await settingsNow()).siteRules.length === 1);
  await setValue('#add-domain', '', ['input']);
  await setValue('#rules .rule .mode', 'timeout', ['change']);
  await waitFor(async () => (await settingsNow()).siteRules[0].mode === 'timeout', 'Regel auf Zeitlimit');
  check('Regel auf „Eigenes Zeitlimit“ umstellen (Standard 60 Min.)', (await settingsNow()).siteRules[0].timeoutMin === 60);
  await setValue('#rules .rule .minutes', '15', ['input', 'change']);
  await waitFor(async () => (await settingsNow()).siteRules[0].timeoutMin === 15, 'Regel 15 Min.');
  check('Zeitlimit der Regel ändern', true);
  await setValue('#rules .rule .domain', 'beispiel.de', ['change']);
  await waitFor(async () => (await settingsNow()).siteRules[0].domain === 'beispiel.de', 'Domain umbenannt');
  check('Domain einer Regel ändern', (await settingsNow()).siteRules.length === 1);
  await dom(`document.querySelector('#rules .rule [data-role=delete]').click()`);
  await waitFor(async () => (await settingsNow()).siteRules.length === 0, 'Regel gelöscht');
  check('Regel löschen', (await dom(`return document.querySelectorAll('#rules .rule').length`)) === 0);

  // Modus: alle Tabs außer der Ausnahmeliste / nur Tabs von der Einschlussliste
  check('Modus „Alle Tabs – außer der Ausnahmeliste“: Ausnahmeliste sichtbar, Einschlussliste nicht',
    (await dom(`return document.querySelector('input[name=sleepMode][value=all]').checked && !document.getElementById('sites').hidden && document.getElementById('include').hidden`)) === true);
  await setValue('#add-domain', 'mail.beispiel.de', ['input']);
  await dom(`document.getElementById('rule-add').requestSubmit()`);
  await waitFor(async () => (await settingsNow()).siteRules.length === 1, 'Ausnahme angelegt');
  await dom(`document.querySelector('input[name=sleepMode][value=listed]').click()`);
  await waitFor(async () => (await settingsNow()).sleepMode === 'listed', 'Modus Einschlussliste');
  await waitFor(() => dom(`return !document.getElementById('include').hidden`), 'Einschlussliste sichtbar');
  check('Modus „Nur Einschlussliste“: Einschlussliste statt Ausnahmeliste, auch in der Navigation',
    (await dom(`return document.getElementById('sites').hidden && !document.querySelector('.nav a[href="#include"]').hidden && document.querySelector('.nav a[href="#sites"]').hidden`)) === true);
  check('Voreingestellter Eintrag youtube.com mit Standardzeit ist beim Umschalten erhalten geblieben',
    JSON.stringify((await settingsNow()).includeRules) === JSON.stringify([{ domain: 'youtube.com', mode: 'default' }]), JSON.stringify((await settingsNow()).includeRules));
  await dom(`document.querySelector('#inc-rules .rule [data-role=delete]').click()`);
  await waitFor(async () => (await settingsNow()).includeRules.length === 0, 'voreingestellten Eintrag gelöscht');
  check('Leere Einschlussliste sagt, dass dann nichts von selbst einschläft', (await dom(`return !document.getElementById('inc-rules-empty').hidden`)) === true);
  await setValue('#inc-add-domain', 'https://www.YouTube.com/watch?v=1', ['input']);
  await dom(`document.getElementById('inc-rule-add').requestSubmit()`);
  await waitFor(async () => (await settingsNow()).includeRules.some((r) => r.domain === 'youtube.com' && r.mode === 'default'), 'Eintrag angelegt');
  check('Einschlussliste: Eintrag mit Standardzeit anlegen (Adresse wird zur Domain ohne „www.“)', true);
  await setValue('#inc-rules .rule .mode', 'timeout', ['change']);
  await waitFor(async () => (await settingsNow()).includeRules[0].mode === 'timeout', 'Eintrag auf Zeitlimit');
  await setValue('#inc-rules .rule .minutes', '10', ['input', 'change']);
  await waitFor(async () => (await settingsNow()).includeRules[0].timeoutMin === 10, 'Eintrag 10 Min.');
  check('Einschlussliste: eigenes Zeitlimit setzen', true);
  await dom(`document.querySelector('#inc-rules .rule [data-role=delete]').click()`);
  await waitFor(async () => (await settingsNow()).includeRules.length === 0, 'Eintrag gelöscht');
  check('Einschlussliste: Eintrag löschen', true);
  await dom(`document.querySelector('input[name=sleepMode][value=all]').click()`);
  await waitFor(async () => (await settingsNow()).sleepMode === 'all', 'Modus zurück');
  await waitFor(() => dom(`return !document.getElementById('sites').hidden`), 'Ausnahmeliste sichtbar');
  check('Zurück auf „Alle Tabs“: Ausnahmeliste wieder da und unverändert', (await dom(`return document.querySelectorAll('#rules .rule').length`)) === 1);
  await dom(`document.querySelector('#rules .rule [data-role=delete]').click()`);
  await waitFor(async () => (await settingsNow()).siteRules.length === 0, 'Ausnahme wieder gelöscht');

  // CSV-Export und -Import (Ausnahmeliste; die Einschlussliste nutzt denselben Code)
  const setLists = (patch) => ext(`const { settings } = await browser.storage.local.get('settings'); await browser.storage.local.set({ settings: { ...settings, ...arguments[0] } }); return true;`, patch);
  const downloaded = async (prefix) => {
    const name = await waitFor(() => fs.readdirSync(downloadDir).find((f) => f.startsWith(prefix) && f.endsWith('.csv')), `Download ${prefix}`, 10000);
    await sleep(300);
    return { name, text: fs.readFileSync(path.join(downloadDir, name), 'utf8') };
  };
  const csvFile = (name, content) => { const p = path.join(downloadDir, name); fs.writeFileSync(p, content); return p; };
  const importCsv = (p) => driver.findElement({ css: '#sites-file' }).sendKeys(p);
  const panelText = () => dom(`const p = document.getElementById('sites-csv'); return p.hidden ? '' : p.textContent;`);
  const panelClick = (label) => dom(`[...document.querySelectorAll('#sites-csv button')].find((b) => b.textContent === arguments[0]).click();`, label);
  const TWO = [{ domain: 'mail.beispiel.de', mode: 'never' }, { domain: 'reddit.com', mode: 'timeout', timeoutMin: 10 }];
  await setLists({ siteRules: TWO });
  await waitFor(() => dom(`return document.querySelectorAll('#rules .rule').length === 2`), 'Ausnahmeliste mit zwei Einträgen');
  await dom(`document.getElementById('sites-export').click()`);
  const exported = await downloaded('ram-optimizer-ausnahmeliste-');
  check('CSV-Export: Dateiname mit Liste und Datum', /^ram-optimizer-ausnahmeliste-\d{4}-\d{2}-\d{2}\.csv$/.test(exported.name), exported.name);
  check('CSV-Export: UTF-8 mit BOM, Semikolon, Zeilenende CRLF, Minuten nur beim eigenen Zeitlimit',
    exported.text === '\uFEFFDomain;Verhalten;Minuten\r\nmail.beispiel.de;Immer aktiv halten;\r\nreddit.com;Eigenes Zeitlimit;10\r\n', JSON.stringify(exported.text));

  await importCsv(csvFile('fehler.csv', 'Domain;Verhalten;Minuten\r\nkein domain;;\r\nheise.de;Eigenes Zeitlimit;\r\ngolem.de;;\r\n'));
  await waitFor(async () => (await panelText()).includes('fehler.csv'), 'Import-Abfrage');
  const shown = await panelText();
  check('CSV-Import: Abfrage nennt gültige Einträge und übersprungene Zeilen mit Grund',
    shown.includes('„fehler.csv“ – gültige Einträge: 1') && shown.includes('Übersprungene Zeilen: 2')
      && shown.includes('Zeile 2: „kein domain“ ist keine gültige Domain') && shown.includes('Zeile 3: Minuten fehlen oder sind ungültig'), shown);
  await panelClick('Abbrechen');
  await sleep(300);
  check('CSV-Import „Abbrechen“: Abfrage zu, Liste unverändert',
    (await panelText()) === '' && JSON.stringify((await settingsNow()).siteRules) === JSON.stringify(TWO));

  // Excel speichert „CSV (Trennzeichen-getrennt)“ in Windows-1252: ü = 0xFC
  const ansi = Buffer.concat([Buffer.from('Domain;Verhalten;Minuten\r\nreddit.com;Eigenes Zeitlimit;25\r\ngolem.de;;\r\nm'),
    Buffer.from([0xfc]), Buffer.from('ller.de;Immer aktiv halten;\r\n')]);
  await importCsv(csvFile('excel-ansi.csv', ansi));
  await waitFor(async () => (await panelText()).includes('excel-ansi.csv'), 'Abfrage zur Excel-Datei');
  check('CSV-Import: Abfrage sagt, was „Liste ersetzen“ löschen würde',
    (await panelText()).includes('„Liste ersetzen“ löscht Einträge, die nicht in der Datei stehen: 1'), await panelText());
  await panelClick('Zur Liste hinzufügen');
  await waitFor(async () => (await settingsNow()).siteRules.length === 4, 'vier Einträge nach dem Hinzufügen');
  const merged = (await settingsNow()).siteRules;
  check('CSV-Import „Zur Liste hinzufügen“: Vorhandene bleiben, gleiche Domain nimmt den Wert der Datei, Umlaut aus Windows-1252',
    JSON.stringify(merged) === JSON.stringify([
      { domain: 'golem.de', mode: 'never' },
      { domain: 'mail.beispiel.de', mode: 'never' },
      { domain: 'reddit.com', mode: 'timeout', timeoutMin: 25 },
      { domain: 'xn--mller-kva.de', mode: 'never' },
    ]), JSON.stringify(merged));
  check('CSV-Import: Rückmeldung „neu: 2, geändert: 1“', (await panelText()).includes('Hinzugefügt – neu: 2, geändert: 1'), await panelText());

  await importCsv(path.join(downloadDir, exported.name));
  await waitFor(async () => (await panelText()).includes(exported.name), 'Abfrage zur exportierten Datei');
  await panelClick('Liste ersetzen');
  await waitFor(async () => (await settingsNow()).siteRules.length === 2, 'Liste ersetzt');
  check('CSV-Rundreise: Export, dann „Liste ersetzen“ ergibt genau die exportierte Liste',
    JSON.stringify((await settingsNow()).siteRules) === JSON.stringify(TWO), JSON.stringify((await settingsNow()).siteRules));
  check('CSV-Import: Rückmeldung „Liste ersetzt – Einträge: 2“', (await panelText()).includes('Liste ersetzt – Einträge: 2'), await panelText());
  await waitFor(() => dom(`return document.querySelectorAll('#rules .rule').length === 2`), 'Liste neu gezeichnet');

  await setLists({ includeRules: [{ domain: 'www.youtube.com', mode: 'default' }, { domain: 'reddit.com', mode: 'timeout', timeoutMin: 5 }] });
  await sleep(300);
  await dom(`document.getElementById('inc-export').click()`);
  const included = await downloaded('ram-optimizer-einschlussliste-');
  check('CSV-Export der Einschlussliste: eigener Dateiname, „Standardzeit“, gespeichertes „www.“ fällt weg',
    included.text === '\uFEFFDomain;Verhalten;Minuten\r\nreddit.com;Eigenes Zeitlimit;5\r\nyoutube.com;Standardzeit;\r\n', JSON.stringify(included.text));
  await setLists({ siteRules: [], includeRules: [] });
  await waitFor(async () => (await settingsNow()).siteRules.length === 0, 'Listen wieder leer');

  // Tab-Symbol der Einstellungsseite: das Logo – in Firefox' Tableiste und in der Übersicht
  const optionsTab = await ext(`const tab = await browser.tabs.create({ url: browser.runtime.getURL('options/options.html'), active: false }); return tab.id;`);
  const favicon = await waitFor(() => ext(`return (await browser.tabs.get(arguments[0])).favIconUrl || '';`, optionsTab), 'Tab-Symbol gesetzt');
  // Firefox meldet das Tab-Symbol einer Addon-Seite als data:-Adresse mit den Bytes der Bilddatei
  const logoData = ['app-16.png', 'app-32.png'].map((name) => `data:image/png;base64,${fs.readFileSync(path.join(root, 'addon', 'icons', name)).toString('base64')}`);
  check('Einstellungsseite: Tab-Symbol ist das Logo', logoData.includes(favicon), favicon.slice(0, 60));
  const optionsWindow = await ext(`return (await browser.tabs.get(arguments[0])).windowId;`, optionsTab);
  const returnTo = await driver.getCurrentUrl();
  await driver.get(`${url('popup/popup.html')}?windowId=${optionsWindow}`);
  const rowIcon = await waitFor(() => dom(`const row = [...document.querySelectorAll('#list .tab')].find((r) => r.querySelector('.tab-title').textContent === 'Einstellungen');
    return row ? row.querySelector('img').getAttribute('src') : '';`), 'Zeile der Einstellungsseite');
  check('Übersicht: Zeile der Einstellungsseite zeigt das Logo', rowIcon === favicon, rowIcon.slice(0, 60));
  await ext('await browser.tabs.remove(arguments[0]); return true;', optionsTab);
  await driver.get(returnTo);
  await sleep(500);

  // Markierung
  await dom(`document.querySelector('.swatch[data-color="#0061e0"]').click()`);
  await waitFor(async () => (await settingsNow()).markColor === '#0061e0', 'Akzentfarbe');
  check('Akzentfarbe aus den Vorschlägen wählen', true);
  check('Anleitungs-CSS übernimmt die Akzentfarbe', (await dom(`return document.getElementById('frame-css').textContent`)).includes('#0061e0'));
  check('Anleitungs-CSS enthält das unsichtbare Zeichen \\2060', (await dom(`return document.getElementById('frame-css').textContent`)).includes('"\\2060"'));
  await setValue('#color-custom', '#123456', ['input', 'change']);
  await waitFor(async () => (await settingsNow()).markColor === '#123456', 'freie Farbe');
  check('Freie Akzentfarbe wählen', true);
  await dom(`document.querySelector('.swatch[data-color="#1a7f37"]').click()`);
  check('Tabgruppe ist standardmäßig aus', (await dom(`return document.getElementById('s-markGroup').checked`)) === false);
  await dom(`document.getElementById('s-markDot').click()`);
  await waitFor(async () => (await settingsNow()).markDot === true, 'markDot');
  await dom(`document.getElementById('s-markDot').click()`);
  check('Markierung „Punkt am Tab-Logo“ schaltbar', true);

  // Zusatzfunktionen + Bedienung
  check('Zahlenfelder der Zusatzfunktionen sind bei ausgeschaltetem Schalter gesperrt', await dom(`return document.getElementById('s-maxLoaded').disabled`));
  await dom(`document.getElementById('s-maxLoadedEnabled').click()`);
  await waitFor(() => dom(`return !document.getElementById('s-maxLoaded').disabled`), 'Feld freigegeben');
  await setValue('#s-maxLoaded', '', ['input']);
  await setValue('#s-maxLoaded', '', ['change']);
  check('Leeres Feld wird beim Verlassen auf den gespeicherten Wert zurückgesetzt', (await dom(`return document.getElementById('s-maxLoaded').value`)) === '10');
  await setValue('#s-maxLoaded', '1', ['input']);
  await sleep(500);
  check('Höchstzahl: Zwischenwert „1“ beim Tippen wird nicht gespeichert', (await settingsNow()).maxLoaded === 10);
  await setValue('#s-maxLoaded', '7', ['input', 'change']);
  await waitFor(async () => (await settingsNow()).maxLoaded === 7, 'maxLoaded = 7');
  check('Höchstzahl aktiver Tabs speichern', (await settingsNow()).maxLoadedEnabled === true);
  await dom(`document.getElementById('s-maxLoadedEnabled').click()`);
  await dom(`document.querySelector('input[name=actionClick][value=toggle]').click()`);
  await waitFor(async () => (await settingsNow()).actionClick === 'toggle', 'actionClick toggle');
  check('Klick auf das Symbol: „Tab sofort schützen“ wählen', true);
  await dom(`document.querySelector('input[name=actionClick][value=overview]').click()`);
  await waitFor(async () => (await settingsNow()).actionClick === 'overview', 'actionClick overview');
  const shortcuts = await dom(`return [...document.querySelectorAll('#shortcuts li')].map((li) => li.textContent.trim())`);
  check('Tastenkürzel werden angezeigt', shortcuts.length === 2 && shortcuts[0].includes('Alt'), JSON.stringify(shortcuts));

  // --- Übersicht ---------------------------------------------------------------------------------
  console.log('\nÜbersicht (Popup)');
  const windowId = await ext(`return (await browser.windows.getCurrent()).id;`);
  const tabTotal = await ext(`return (await browser.tabs.query({ windowId: (await browser.windows.getCurrent()).id })).length;`);
  await driver.get(`${url('popup/popup.html')}?windowId=${windowId}`);
  await waitFor(() => dom(`return !document.getElementById('app').hidden && document.querySelectorAll('#list .tab').length > 0`), 'Übersicht geladen');
  check('Liste zeigt alle Tabs des Fensters', (await dom(`return document.querySelectorAll('#list .tab').length`)) === tabTotal, `${await dom(`return document.querySelectorAll('#list .tab').length`)} statt ${tabTotal}`);
  check('Zahlen oben stimmen mit der Liste überein',
    (await dom(`return Number(document.getElementById('n-loaded').textContent) + Number(document.getElementById('n-unloaded').textContent)`)) === tabTotal);
  const rowCount = () => dom(`return document.querySelectorAll('#list .tab').length`);
  const firstProtect = `#list .tab:nth-child(1) [data-action=protect]`;
  check('Schild-Knopf der ersten Zeile ist nicht gedrückt', (await dom(`return document.querySelector(arguments[0]).getAttribute('aria-pressed')`, firstProtect)) === 'false');
  await dom(`document.querySelector(arguments[0]).click()`, firstProtect);
  await waitFor(() => dom(`return document.querySelector(arguments[0]).getAttribute('aria-pressed') === 'true'`, firstProtect), 'Schutz gesetzt');
  check('Tab in der Liste schützen', true);
  check('Zeile zeigt „Von dir geschützt“', (await dom(`return document.querySelector('#list .tab:nth-child(1) .tab-state').textContent`)) === 'Von dir geschützt');
  check('Zahl „Geschützt“ steigt auf 1', (await dom(`return document.getElementById('n-kept').textContent`)) === '1');
  await dom(`document.querySelector(arguments[0]).click()`, firstProtect);
  await waitFor(() => dom(`return document.querySelector(arguments[0]).getAttribute('aria-pressed') === 'false'`, firstProtect), 'Schutz aufgehoben');
  check('Schutz in der Liste aufheben', true);

  await dom(`document.querySelector('#list .tab:nth-child(2) [data-action=unload]').click()`);
  await waitFor(() => dom(`return document.querySelector('#list .tab:nth-child(2)').classList.contains('unloaded')`), 'Tab entladen');
  check('„Jetzt schlafen legen“ legt den Tab schlafen (Zeile wird gedimmt, Zustand „Schläft“)',
    (await dom(`return document.querySelector('#list .tab:nth-child(2) .tab-state').textContent`)) === 'Schläft');

  await dom(`document.getElementById('btn-pause').click()`);
  await waitFor(() => dom(`return !document.getElementById('btn-resume').hidden`), 'Pause aktiv');
  check('„1 Std. pausieren“ zeigt „Pausiert bis …“ und „Fortsetzen“', /^Pausiert bis \d\d:\d\d$/.test(await dom(`return document.getElementById('pause-text').textContent`)));
  await dom(`document.getElementById('btn-resume').click()`);
  await waitFor(() => dom(`return document.getElementById('btn-resume').hidden`), 'Pause beendet');
  await dom(`document.getElementById('btn-pause-restart').click()`);
  await waitFor(() => dom(`return !document.getElementById('btn-resume').hidden`), 'Pause bis Neustart');
  check('„Bis Neustart“ pausiert', (await dom(`return document.getElementById('pause-text').textContent`)) === 'Pausiert bis zum Neustart');
  await dom(`document.getElementById('btn-resume').click()`);
  await waitFor(() => dom(`return document.getElementById('btn-resume').hidden`), 'Fortgesetzt');
  check('„Fortsetzen“ beendet die Pause', true);

  await dom(`document.getElementById('btn-others').click()`);
  await waitFor(() => dom(`return document.querySelectorAll('#list .tab.unloaded').length >= 3`), 'andere Tabs entladen');
  check('„Andere Tabs schlafen legen“ legt die übrigen Tabs schlafen', (await dom(`return document.getElementById('others-label').textContent`)).includes('schlafen gelegt'));
  check('Aktiver Tab (die Übersicht selbst) schläft nicht', (await dom(`return !document.querySelector('#list .tab.active').classList.contains('unloaded')`)));
  check('Aktiver Tab zeigt, was nach dem Verlassen gilt', (await dom(`return document.querySelector('#list .tab.active .tab-state').textContent`)).startsWith('Danach:'));

  // Zahlen oben als Filter (bis zu zwei zugleich: "Geschützt" plus "Aktiv" oder "Schlafend")
  const stat = (f) => `.stat[data-filter="${f}"]`;
  const clickStat = (f) => dom(`document.querySelector(arguments[0]).click()`, stat(f));
  const pressed = (f) => dom(`return document.querySelector(arguments[0]).getAttribute('aria-pressed')`, stat(f));
  const rowsAll = (cond) => dom(`const rows = [...document.querySelectorAll('#list .tab')]; return rows.length > 0 && rows.every((r) => ${cond});`);
  const emptyText = () => dom(`const e = document.getElementById('empty'); return e.hidden ? '' : e.textContent`);
  await clickStat('unloaded');
  check('Klick auf „Schlafend“ zeigt nur schlafende Tabs',
    (await rowsAll(`r.classList.contains('unloaded')`)) && (await rowCount()) === Number(await dom(`return document.getElementById('n-unloaded').textContent`)) && (await pressed('unloaded')) === 'true');
  await clickStat('loaded');
  check('„Aktiv“ und „Schlafend“ schließen sich aus: Klick wechselt den Filter',
    (await rowsAll(`!r.classList.contains('unloaded')`)) && (await pressed('loaded')) === 'true' && (await pressed('unloaded')) === 'false');
  await clickStat('kept');
  check('„Geschützt“ lässt sich zu „Aktiv“ dazuwählen (beide gedrückt)', (await pressed('kept')) === 'true' && (await pressed('loaded')) === 'true');
  check('Beide Filter ohne Treffer: leere Liste mit Hinweis', (await rowCount()) === 0 && (await emptyText()) === 'Keine Tabs mit dieser Filterauswahl.');
  await clickStat('kept');
  check('„Geschützt“ wieder herausnehmen: „Aktiv“ bleibt gewählt',
    (await pressed('kept')) === 'false' && (await pressed('loaded')) === 'true' && (await rowsAll(`!r.classList.contains('unloaded')`)));
  await clickStat('loaded');
  check('Letzten Filter herausnehmen: wieder alle Tabs', (await rowCount()) === tabTotal && (await pressed('loaded')) === 'false');
  await clickStat('kept');
  check('„Geschützt“ allein ohne geschützte Tabs: leere Liste mit Hinweis', (await rowCount()) === 0 && (await emptyText()) === 'Keine geschützten Tabs.');
  await clickStat('kept');
  await dom(`document.querySelector('#list .tab.active [data-action=protect]').click()`);
  await waitFor(() => dom(`return document.getElementById('n-kept').textContent === '1'`), 'aktiver Tab geschützt');
  await clickStat('kept');
  check('„Geschützt“ zeigt nur geschützte Tabs', (await rowCount()) === 1 && (await rowsAll(`r.classList.contains('kept')`)));
  await clickStat('loaded');
  check('Geschützt + Aktiv: der geschützte, aktive Tab bleibt', (await rowCount()) === 1 && (await rowsAll(`r.classList.contains('kept') && !r.classList.contains('unloaded')`)));
  await clickStat('unloaded');
  check('Geschützt + Schlafend: „Schlafend“ ersetzt „Aktiv“, kein geschützter Tab schläft',
    (await pressed('unloaded')) === 'true' && (await pressed('loaded')) === 'false' && (await pressed('kept')) === 'true' && (await rowCount()) === 0);
  await clickStat('unloaded');
  await dom(`document.querySelector('#list .tab [data-action=protect]').click()`);
  await waitFor(() => dom(`return document.getElementById('n-kept').textContent === '0'`), 'Schutz wieder aufgehoben');
  check('Filter bleibt beim Aktualisieren der Liste erhalten', (await rowCount()) === 0 && (await pressed('kept')) === 'true');
  await clickStat('kept');

  await dom(`document.getElementById('all-windows').click()`);
  await waitFor(async () => (await settingsNow()).overviewAllWindows === true, 'alle Fenster');
  check('Schalter „Alle Fenster“ speichert overviewAllWindows', true);
  await dom(`document.getElementById('all-windows').click()`);
  await waitFor(async () => (await settingsNow()).overviewAllWindows === false, 'alle Fenster aus');
  check('Liste hat nach dem Umschalten wieder alle Zeilen des Fensters', (await rowCount()) === tabTotal);

  // Modus „Nur Einschlussliste“ in der Übersicht
  const webTabs = () => ext(`return (await browser.tabs.query({ windowId: arguments[0] })).filter((t) => !t.url.startsWith('moz-extension:'))
    .map((t) => ({ id: t.id, url: t.url, title: t.title, discarded: t.discarded, status: t.status }));`, windowId);
  const setModeSettings = (patch) => ext(`const { settings } = await browser.storage.local.get('settings'); await browser.storage.local.set({ settings: { ...settings, ...arguments[0] } }); return true;`, patch);
  // Zeile einer Testseite über ihren Titel ("Seite 1" …)
  const rowJs = "const r = [...document.querySelectorAll('#list .tab')].find((x) => x.querySelector('.tab-title').textContent === arguments[0]);";
  const rowState = (title) => dom(`${rowJs} return r ? r.querySelector('.tab-state').textContent : null;`, title);
  const rowClick = (title, action) => dom(`${rowJs} r.querySelector('[data-action=' + arguments[1] + ']').click();`, title, action);
  const rowHas = (title, selector) => dom(`${rowJs} return !!(r && r.querySelector(arguments[1]));`, title, selector);
  const rowAsleep = (title) => dom(`${rowJs} return !!(r && r.classList.contains('unloaded'));`, title);
  // Schlafende Testseiten wecken: Adresse neu aufrufen (tabs.reload lädt bei schlafenden Tabs nur about:blank)
  await ext("for (const t of await browser.tabs.query({})) if (t.discarded) await browser.tabs.update(t.id, { url: t.url }); return true;");
  await waitFor(async () => (await webTabs()).every((t) => !t.discarded && t.status === 'complete' && t.url.startsWith(base)), 'Testseiten fertig geladen', 15000);
  const titles = (await webTabs()).map((t) => t.title);
  await setModeSettings({ sleepMode: 'listed', includeRules: [] });
  await driver.get(`${url('popup/popup.html')}?windowId=${windowId}`);
  await waitFor(() => dom(`return !document.getElementById('app').hidden && document.querySelectorAll('#list .tab').length > 0`), 'Übersicht im Modus Einschlussliste');
  const [first, second] = titles;
  check('Tab außerhalb der Einschlussliste: Zustand „Nicht auf der Einschlussliste“', (await rowState(first)) === 'Nicht auf der Einschlussliste', String(await rowState(first)));
  await rowClick(first, 'unload');
  await waitFor(() => rowHas(first, '.confirm'), 'Nachfrage offen');
  check('Mond-Knopf außerhalb der Liste fragt erst nach',
    (await dom(`${rowJs} return r.querySelector('.confirm-text').textContent;`, first)) === 'Nicht auf der Einschlussliste – trotzdem schlafen legen?');
  await rowClick(first, 'cancel-unload');
  await sleep(500);
  check('„Abbrechen“: Tab bleibt aktiv, Nachfrage zu', !(await rowHas(first, '.confirm')) && !(await rowAsleep(first)));
  await rowClick(first, 'unload');
  await waitFor(() => rowHas(first, '[data-action=confirm-unload]'), 'Nachfrage erneut');
  await rowClick(first, 'confirm-unload');
  await waitFor(() => rowAsleep(first), 'nach Bestätigung schlafen gelegt');
  check('„Schlafen legen“ in der Nachfrage legt den Tab schlafen', true);
  await dom(`document.getElementById('btn-others').click()`);
  await sleep(1000);
  check('Ohne Einträge legt „Andere Tabs schlafen legen“ nichts schlafen', (await webTabs()).filter((t) => t.discarded).length === 1);
  await setModeSettings({ includeRules: [{ domain: '127.0.0.1', mode: 'default' }] });
  await waitFor(async () => (await rowState(second)) !== 'Nicht auf der Einschlussliste', 'Liste aktualisiert');
  await rowClick(second, 'unload');
  await waitFor(() => rowAsleep(second), 'ohne Nachfrage schlafen gelegt');
  check('Tab von der Einschlussliste: Mond-Knopf legt ihn ohne Nachfrage schlafen', true);
  await dom(`document.getElementById('btn-others').click()`);
  await waitFor(async () => (await webTabs()).every((t) => t.discarded), 'alle Testseiten schlafen');
  check('„Andere Tabs schlafen legen“ legt die Tabs von der Einschlussliste schlafen', true);
  await setModeSettings({ sleepMode: 'all', includeRules: [] });

  // --- Seitenleiste ------------------------------------------------------------------------------
  console.log('\nSeitenleiste');
  await driver.get(url('sidebar/sidebar.html'));
  await waitFor(() => dom(`return document.querySelectorAll('#list .tab').length > 0`), 'Seitenleiste geladen');
  check('Seitenleiste listet die Tabs', (await dom(`return document.querySelectorAll('#list .tab').length`)) >= 5);
  check('Zusammenfassung zeigt aktiv/schlafend/geschützt', /aktiv · \d+ schlafend · \d+ geschützt/.test(await dom(`return document.getElementById('summary').textContent`)));
  const sideShield = '#list .tab:nth-child(1) .logo';
  await dom(`document.querySelector(arguments[0]).click()`, sideShield);
  await waitFor(() => dom(`return document.querySelector('#list .tab:nth-child(1)').classList.contains('kept')`), 'Rahmen durch Schutz');
  check('Klick auf das Schild schützt den Tab (Rahmen erscheint)', true);
  await dom(`document.querySelector(arguments[0]).click()`, sideShield);
  await waitFor(() => dom(`return !document.querySelector('#list .tab:nth-child(1)').classList.contains('kept')`), 'Schutz aufgehoben');
  check('Erneuter Klick hebt den Schutz auf', true);
  check('Schlafende Tabs sind gedimmt markiert', (await dom(`return document.querySelectorAll('#list .tab.unloaded').length`)) >= 3);
  const before = await dom(`return document.querySelectorAll('#list .tab').length`);
  await driver.switchTo().newWindow('tab');
  const extra = await driver.getWindowHandle();
  await driver.get(`${base}/9`);
  await sleep(1500); // dem Hintergrund Zeit lassen (öffnen+sofort schließen löst eine bekannte Wettlaufsituation in der Logik aus)
  await driver.switchTo().window(ui);
  await waitFor(async () => (await dom(`return document.querySelectorAll('#list .tab').length`)) === before + 1, 'neuer Tab erscheint');
  check('Seitenleiste aktualisiert sich bei neuen Tabs', true);
  await driver.switchTo().window(extra);
  await sleep(1000);
  await driver.close();
  await driver.switchTo().window(ui);
  await waitFor(async () => (await dom(`return document.querySelectorAll('#list .tab').length`)) === before, 'Tab verschwindet');
  check('… und beim Schließen von Tabs', true);

  // --- Berechtigungen (echte Klicks = Nutzergeste) -------------------------------------------------
  console.log('\nBerechtigungen');
  await driver.get(url('options/options.html'));
  await waitFor(() => dom(`return document.querySelectorAll('select#timeout-preset option').length > 0`), 'Optionen neu geladen');
  const click = async (selector) => (await driver.findElement({ css: selector })).click();
  await click('#s-markGroup');
  await waitFor(async () => (await settingsNow()).markGroup === true, 'markGroup an');
  check('Tabgruppe einschalten fragt die Berechtigung an und speichert', await ext(`return await browser.permissions.contains({ permissions: ['tabGroups'] });`));
  check('Schalter bleibt nach dem Neuzeichnen an', await dom(`return document.getElementById('s-markGroup').checked`));
  await click('#s-markGroup');
  await waitFor(async () => (await settingsNow()).markGroup === false, 'markGroup aus');
  check('Tabgruppe ausschalten', true);

  await ext(`await browser.permissions.remove({ origins: ['<all_urls>'] });`);
  await driver.get(url('options/options.html'));
  await waitFor(() => dom(`return document.getElementById('access-status').textContent.length > 0`), 'Zugriffsstatus');
  check('Ohne Zugriff: Status „Zugriff fehlt“ und Knopf sichtbar',
    (await dom(`return document.getElementById('access-status').textContent`)).includes('fehlt') && (await dom(`return !document.getElementById('btn-access').hidden`)));
  await driver.get(`${url('popup/popup.html')}?windowId=${windowId}`);
  await waitFor(() => dom(`return !document.getElementById('app').hidden`), 'Übersicht ohne Zugriff');
  check('Ohne Zugriff: Übersicht zeigt den Hinweis', await dom(`return !document.getElementById('notice').hidden`));
  await click('#btn-allow');
  await waitFor(() => dom(`return document.getElementById('notice').hidden`), 'Hinweis verschwindet');
  check('„Erlauben“ in der Übersicht erteilt den Zugriff', await ext(`return await browser.permissions.contains({ origins: ['<all_urls>'] });`));
  await ext(`await browser.permissions.remove({ origins: ['<all_urls>'] });`);
  await driver.get(url('options/options.html'));
  await waitFor(() => dom(`return !document.getElementById('btn-access').hidden`), 'Knopf sichtbar');
  await click('#btn-access');
  await waitFor(() => dom(`return document.getElementById('access-status').textContent.includes('erteilt')`), 'Zugriff erteilt');
  check('„Zugriff erlauben“ in den Einstellungen erteilt den Zugriff und der Status wechselt', true);

  if (process.env.VISIBLE) {
    await click('#btn-sidebar');
    const open = await waitFor(() => chrome(`return !document.getElementById('sidebar-box').hidden && SidebarController.currentID;`), 'Seitenleiste offen').catch(() => false);
    check('„Seitenleiste öffnen“ öffnet die Seitenleiste', !!open, String(open));
  }

  // --- Konsolenfehler -----------------------------------------------------------------------------
  console.log('\nKonsole');
  // Probe: eine Seite wirft absichtlich einen Fehler – der Detektor muss ihn sehen, sonst beweist "keine Fehler" nichts.
  await driver.switchTo().newWindow('tab');
  await driver.get(`${base}/boom`);
  await sleep(800);
  const problems = await chrome(`
    const out = [];
    try {
      for (const m of Services.console.getMessageArray() || []) {
        const text = String(m.message || m.errorMessage || '');
        if (/^\\[JavaScript Error:/.test(text) && /moz-extension|ram-optimizer/.test(text)) out.push(text.replace(/\\s+/g, ' ').slice(0, 300));
      }
    } catch (e) { out.push('Konsolendienst nicht lesbar: ' + e); }
    return out;`);
  const warnings = await chrome(`
    return (Services.console.getMessageArray() || []).map((m) => String(m.message || m.errorMessage || ''))
      .filter((t) => /^\\[JavaScript Warning:/.test(t) && /moz-extension/.test(t)).map((t) => t.replace(/\\s+/g, ' ').slice(0, 300));`);
  if (warnings.length) console.log('  Hinweis, Warnungen von Addon-Seiten:\n   ' + warnings.join('\n   '));
  await driver.switchTo().window(ui);
  const bgErrors = await ext(`const bg = await browser.runtime.getBackgroundPage(); return bg.__errs === undefined ? null : bg.__errs;`);
  check('Konsolen-Detektor sieht einen absichtlich geworfenen Fehler', problems.some((p) => p.includes('ram-optimizer-probe-throw')), problems.join(' | '));
  const real = problems.filter((p) => !p.includes('ram-optimizer-probe'));
  check('Keine Fehler in der Konsole der Addon-Seiten', real.length === 0, real.join(' | '));
  const where = (Array.isArray(bgErrors) ? bgErrors : []).map((e) => `${e.text} – nach „${[...results].reverse().find((r) => r.t <= e.t)?.name ?? 'Start'}“`);
  check('Hintergrund hat kein console.error geschrieben', Array.isArray(bgErrors) && bgErrors.length === 0, bgErrors === null ? 'Hintergrundseite wurde neu gestartet (Hook weg)' : where.join(' | '));
} catch (error) {
  check('Test lief durch', false, error.stack || error.message);
} finally {
  await driver.quit();
  server.close();
  fs.rmSync(buildDir, { recursive: true, force: true });
  fs.rmSync(downloadDir, { recursive: true, force: true });
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed} von ${results.length} Prüfungen bestanden${failed ? `, ${failed} FEHLGESCHLAGEN` : ''}`);
  process.exitCode = failed ? 1 : 0;
}
