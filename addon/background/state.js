// Zustand, der das Schlafen der Event-Page übersteht:
// - Schutz pro Tab: dauerhaft als Session-Wert des Tabs (überlebt Neustarts), gespiegelt in storage.session
// - ungespeicherte Eingaben je Tab und Frame, letzter Tabwechsel, Pause

const TAB_VALUE_PROTECTED = 'protected';

const KEY_PROTECTED = 'protectedIds';
const KEY_NO_AUTO = 'noAutoDiscardIds';
const KEY_DIRTY = 'dirtyFrames';
const KEY_LAST_LEFT = 'lastLeft';
const KEY_PAUSE_RESTART = 'pauseUntilRestart';
const KEY_INIT = 'initialized';
const KEY_STARTUP_TICKS = 'startupTicks';
const KEY_LAST_TICK = 'lastTickAt';
const KEY_PAGE_STATE = 'pageStates'; // tabId -> gemerkter Zustand (Scrollen, Videos) bis zum Aufwachen

export const PAUSE_KEY = 'pausedUntil'; // storage.local

// Alle Lese-Ändern-Schreiben-Vorgänge laufen nacheinander, damit sich gleichzeitige Events nicht überschreiben.
let queue = Promise.resolve();
function serial(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

async function sessionGet(key, fallback) {
  const data = await browser.storage.session.get(key);
  return data[key] === undefined ? fallback : data[key];
}

function sessionSet(key, value) {
  return browser.storage.session.set({ [key]: value });
}

export async function isInitialized() {
  return (await sessionGet(KEY_INIT, false)) === true;
}

export function markInitialized() {
  return sessionSet(KEY_INIT, true);
}

export function bumpStartupTicks() {
  return serial(async () => {
    const count = (await sessionGet(KEY_STARTUP_TICKS, 0)) + 1;
    await sessionSet(KEY_STARTUP_TICKS, count);
    return count;
  });
}

export function getStartupTicks() {
  return sessionGet(KEY_STARTUP_TICKS, 0);
}

// Zeitpunkt des letzten Entlade-Durchlaufs (für den Mindestabstand beim Planen des nächsten).
export function getLastTickAt() {
  return sessionGet(KEY_LAST_TICK, 0);
}

export function setLastTickAt(time) {
  return sessionSet(KEY_LAST_TICK, time);
}

// --- Schutz pro Tab -------------------------------------------------------------------------

export async function getProtectedIds() {
  return new Set(await sessionGet(KEY_PROTECTED, []));
}

async function readTabProtected(tabId) {
  try {
    return (await browser.sessions.getTabValue(tabId, TAB_VALUE_PROTECTED)) === true;
  } catch {
    return false;
  }
}

// Liest den Schutz aller Tabs aus den Session-Werten. merge: bisherige Einträge offener Tabs behalten.
export function rebuildProtected(tabs, { merge = false } = {}) {
  return serial(async () => {
    const flags = await Promise.all(tabs.map((tab) => readTabProtected(tab.id)));
    const open = new Set(tabs.map((tab) => tab.id));
    const ids = new Set(tabs.filter((_, i) => flags[i]).map((tab) => tab.id));
    if (merge) {
      for (const id of await getProtectedIds()) if (open.has(id)) ids.add(id);
    }
    await sessionSet(KEY_PROTECTED, [...ids]);
    return ids;
  });
}

export function setProtected(tabId, on) {
  return serial(async () => {
    try {
      if (on) await browser.sessions.setTabValue(tabId, TAB_VALUE_PROTECTED, true);
      else await browser.sessions.removeTabValue(tabId, TAB_VALUE_PROTECTED);
    } catch (error) {
      console.warn('[ram-optimizer] Session-Wert nicht gespeichert', tabId, error);
    }
    const ids = await getProtectedIds();
    if (on) ids.add(tabId);
    else ids.delete(tabId);
    await sessionSet(KEY_PROTECTED, [...ids]);
  });
}

// Für wiederhergestellte Tabs (z. B. "Geschlossenen Tab wieder öffnen"): Schutz übernehmen.
export function adoptRestoredTab(tabId) {
  return serial(async () => {
    if (!(await readTabProtected(tabId))) return false;
    const ids = await getProtectedIds();
    if (ids.has(tabId)) return false;
    ids.add(tabId);
    await sessionSet(KEY_PROTECTED, [...ids]);
    return true;
  });
}

// --- Ungespeicherte Eingaben ----------------------------------------------------------------

export async function getDirtyIds() {
  const map = await sessionGet(KEY_DIRTY, {});
  return new Set(Object.keys(map).map(Number));
}

// Gibt zurück, ob sich der Zustand des ganzen Tabs geändert hat.
export function setDirty(tabId, frameId, dirty) {
  return serial(async () => {
    const map = await sessionGet(KEY_DIRTY, {});
    const key = String(tabId);
    const frames = new Set(map[key] || []);
    const before = frames.size > 0;
    if (dirty) frames.add(frameId);
    else frames.delete(frameId);
    if (frames.size) map[key] = [...frames];
    else delete map[key];
    await sessionSet(KEY_DIRTY, map);
    return before !== frames.size > 0;
  });
}

export function clearDirty(tabId) {
  return serial(async () => {
    const map = await sessionGet(KEY_DIRTY, {});
    const key = String(tabId);
    if (!(key in map)) return false;
    delete map[key];
    await sessionSet(KEY_DIRTY, map);
    return true;
  });
}

// --- Letzte Nutzung ------------------------------------------------------------------------

export async function getLastLeft() {
  return sessionGet(KEY_LAST_LEFT, {});
}

export function setLastLeft(tabId, time) {
  return serial(async () => {
    const map = await sessionGet(KEY_LAST_LEFT, {});
    map[String(tabId)] = time;
    await sessionSet(KEY_LAST_LEFT, map);
  });
}

export function forgetTab(tabId) {
  return serial(async () => {
    const key = String(tabId);
    const [ids, noAuto, dirty, lastLeft, pageStates] = await Promise.all([
      getProtectedIds(),
      sessionGet(KEY_NO_AUTO, []),
      sessionGet(KEY_DIRTY, {}),
      sessionGet(KEY_LAST_LEFT, {}),
      sessionGet(KEY_PAGE_STATE, {}),
    ]);
    ids.delete(tabId);
    delete dirty[key];
    delete lastLeft[key];
    delete pageStates[key];
    await browser.storage.session.set({
      [KEY_PROTECTED]: [...ids],
      [KEY_NO_AUTO]: noAuto.filter((id) => id !== tabId),
      [KEY_DIRTY]: dirty,
      [KEY_LAST_LEFT]: lastLeft,
      [KEY_PAGE_STATE]: pageStates,
    });
  });
}

// --- Zustand der Seite über das Schlafen (siehe pagestate.js) --------------------------------

export function setPageState(tabId, saved) {
  return serial(async () => {
    const all = await sessionGet(KEY_PAGE_STATE, {});
    all[String(tabId)] = saved;
    await sessionSet(KEY_PAGE_STATE, all);
  });
}

// Holt den gemerkten Zustand und vergisst ihn: er wird genau einmal wiederhergestellt.
export async function takePageState(tabId) {
  const key = String(tabId);
  if (!(await sessionGet(KEY_PAGE_STATE, {}))[key]) return null; // der Normalfall, ohne Warteschlange
  return serial(async () => {
    const all = await sessionGet(KEY_PAGE_STATE, {});
    const saved = all[key] || null;
    delete all[key];
    await sessionSet(KEY_PAGE_STATE, all);
    return saved;
  });
}

// --- Schutz vor Firefox' eigenem Entladen (autoDiscardable) --------------------------------

// Setzt autoDiscardable nur dort, wo sich der gewünschte Zustand gegenüber dem zuletzt gesetzten ändert.
// force: alle übergebenen Tabs neu setzen (beim Start, wenn der alte Stand unbekannt ist).
export function syncAutoDiscardable(tabs, wantNoAuto, { force = false } = {}) {
  return serial(async () => {
    const current = new Set(await sessionGet(KEY_NO_AUTO, []));
    const listed = new Set(tabs.map((tab) => tab.id));
    const next = new Set([...current].filter((id) => !listed.has(id)));
    const updates = [];
    for (const tab of tabs) {
      const want = wantNoAuto.has(tab.id);
      if (want) next.add(tab.id);
      if (force || want !== current.has(tab.id)) {
        updates.push(browser.tabs.update(tab.id, { autoDiscardable: !want }).catch(() => {}));
      }
    }
    await Promise.all(updates);
    await sessionSet(KEY_NO_AUTO, [...next]);
  });
}

// --- Pause ----------------------------------------------------------------------------------

export async function getPause() {
  const [local, untilRestart] = await Promise.all([
    browser.storage.local.get(PAUSE_KEY),
    sessionGet(KEY_PAUSE_RESTART, false),
  ]);
  const until = local[PAUSE_KEY];
  return { until: typeof until === 'number' ? until : 0, untilRestart: untilRestart === true };
}

export async function setPause({ minutes, untilRestart }) {
  if (untilRestart) {
    await sessionSet(KEY_PAUSE_RESTART, true);
    return;
  }
  const ms = Math.max(1, Number(minutes) || 60) * 60000;
  await browser.storage.local.set({ [PAUSE_KEY]: Date.now() + ms });
}

export async function clearPause() {
  await Promise.all([browser.storage.local.remove(PAUSE_KEY), sessionSet(KEY_PAUSE_RESTART, false)]);
}

// --- Theme pro Fenster (Markierung "Farbe des ausgewählten Tabs") ---------------------------

const KEY_THEMED = 'themedWindows'; // windowId -> ursprüngliches Theme des Fensters

export async function getThemedWindows() {
  return sessionGet(KEY_THEMED, {});
}

// base = null: Fenster hat wieder sein eigenes Theme.
export function setThemedWindow(windowId, base) {
  return serial(async () => {
    const map = await sessionGet(KEY_THEMED, {});
    if (base === null) delete map[String(windowId)];
    else map[String(windowId)] = base;
    await sessionSet(KEY_THEMED, map);
  });
}

// --- Sitzungsbeginn und Neustart-Erinnerung -----------------------------------------------

const KEY_SESSION_START = 'sessionStart';
const KEY_LAST_REMINDER = 'lastReminder';

export async function ensureSessionStart() {
  if (!(await sessionGet(KEY_SESSION_START, 0))) await sessionSet(KEY_SESSION_START, Date.now());
}

export function getSessionStart() {
  return sessionGet(KEY_SESSION_START, 0);
}

export function getLastReminder() {
  return sessionGet(KEY_LAST_REMINDER, 0);
}

export function setLastReminder(time) {
  return sessionSet(KEY_LAST_REMINDER, time);
}
