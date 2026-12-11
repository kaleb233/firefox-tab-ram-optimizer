// Einstiegspunkt der Event-Page: verbindet Firefox-Events mit Logik, Zustand und Oberfläche.
// Alle Listener werden synchron auf oberster Ebene registriert, damit Firefox die schlafende Seite weckt.

import * as extras from './extras.js';
import * as markers from './markers.js';
import * as pagestate from './pagestate.js';
import { describeAfterLeaving, describeTab, isListedMode, matchSiteRule, nextTickAt, siteDomainForUrl } from './policy.js';
import { loadSettings, normalizeSettings, SETTINGS_KEY, updateSettings } from './settings.js';
import * as state from './state.js';
import { buildContext, discardTabs, syncNoAutoDiscard, tick, unloadOthers } from './unloader.js';
import * as ui from './ui.js';

const ALARM_TICK = 'tick';
const STARTUP_REBUILD_TICKS = 3;
const PLAN_DELAY_MS = 500; // Ereignisse kommen gebündelt (Tab wechseln, laden …): einmal kurz danach planen
const ALL_URLS = { origins: ['<all_urls>'] };

function logError(error) {
  console.error('[ram-optimizer]', error);
}

// --- Start ----------------------------------------------------------------------------------

let initPromise = null;

// Einmal pro Firefox-Sitzung (storage.session ist nach einem Neustart leer): Zustand aufbauen.
function ready() {
  if (!initPromise) {
    initPromise = init().catch((error) => {
      initPromise = null;
      throw error;
    });
  }
  return initPromise;
}

async function init() {
  if (await state.isInitialized()) return;
  await state.ensureSessionStart();
  const [tabs, settings] = await Promise.all([browser.tabs.query({}), loadSettings()]);
  await extras.applyIdleDetection(settings).catch(logError);
  await state.rebuildProtected(tabs);
  await ui.createMenus();
  await ui.applyActionMode(settings);
  const ctx = await buildContext(tabs, settings);
  await syncNoAutoDiscard(tabs, ctx, { force: true });
  await ui.refreshAllActions(); // auch das Grundsymbol, passend zu hell/dunkel
  await ui.refreshBadge(ctx.paused);
  await state.markInitialized();
  await markers.refreshAllMarkers().catch(logError);
  await scheduleTick().catch(logError);
}

// --- Takt -------------------------------------------------------------------------------------
// Kein fester Minutentakt: Firefox weckt das Addon genau dann, wenn etwas fällig wird (siehe nextTickAt).
// Nach jedem Durchlauf und nach jedem Ereignis, das daran etwas ändern kann, wird neu geplant.

async function scheduleTick() {
  const [tabs, settings] = await Promise.all([browser.tabs.query({}), loadSettings()]);
  const [ctx, startupTicks, lastTickAt, reminderAt] = await Promise.all([
    buildContext(tabs, settings),
    state.getStartupTicks(),
    state.getLastTickAt(),
    extras.nextReminderTime(settings),
  ]);
  const when = nextTickAt(tabs, ctx, { reminderAt, startupPending: startupTicks < STARTUP_REBUILD_TICKS, lastTickAt });
  await browser.alarms.create(ALARM_TICK, { when }); // ersetzt einen schon geplanten Wecker gleichen Namens
}

let planTimer = 0;
function planSoon() {
  clearTimeout(planTimer);
  planTimer = setTimeout(() => {
    planTimer = 0;
    scheduleTick().catch(logError);
  }, PLAN_DELAY_MS);
}

async function runTick() {
  await ready();
  // Nach dem Start stellt Firefox Tabs evtl. erst nach und nach wieder her: Schutz noch ein paarmal nachlesen.
  if ((await state.bumpStartupTicks()) <= STARTUP_REBUILD_TICKS) {
    await state.rebuildProtected(await browser.tabs.query({}), { merge: true });
    await ui.refreshAllActions();
  }
  const result = await tick();
  await ui.refreshBadge(result.ctx.paused);
  await extras.checkRestartReminder(result.ctx.settings).catch(logError);
  await state.setLastTickAt(Date.now());
  await scheduleTick();
  return result.unloaded;
}

async function hasHostAccess() {
  try {
    return await browser.permissions.contains(ALL_URLS);
  } catch {
    return false;
  }
}

// Bereits offene Tabs bekommen das Content-Script nach Installation oder erteilter Berechtigung.
async function injectIntoOpenTabs() {
  if (!(await hasHostAccess())) return;
  const tabs = await browser.tabs.query({ discarded: false });
  await Promise.all(
    tabs
      .filter((tab) => /^(https?|file):/.test(tab.url || ''))
      .map((tab) =>
        browser.scripting
          .executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['/content/content.js'] })
          .catch(() => {}),
      ),
  );
}

// --- Aktionen -------------------------------------------------------------------------------

async function syncSingle(tab) {
  const settings = await loadSettings();
  const ctx = await buildContext([tab], settings);
  await syncNoAutoDiscard([tab], ctx);
}

async function setProtect(tabId, on) {
  await state.setProtected(tabId, on);
  const tab = await browser.tabs.get(tabId);
  await syncSingle(tab);
  await ui.refreshAction(tab);
  await markers.refreshMarkers(tab);
  planSoon();
  return on;
}

async function toggleProtect(tabId) {
  const ids = await state.getProtectedIds();
  return setProtect(tabId, !ids.has(tabId));
}

async function unloadTab(tabId) {
  const tab = await browser.tabs.get(tabId);
  if (tab.active || tab.discarded) return false;
  const done = (await discardTabs([tabId])) === 1;
  planSoon();
  return done;
}

async function unloadOthersNow(windowId, keepTabId) {
  const count = await unloadOthers(windowId, keepTabId);
  planSoon();
  return count;
}

async function startPause(options) {
  await state.setPause(options);
  await ui.refreshBadge();
  planSoon(); // nächster Durchlauf erst am Ende der Pause
}

async function endPause() {
  await state.clearPause();
  await ui.refreshBadge();
  planSoon();
}

// "Diese Seite nie entladen": Regel für die Domain des Tabs anlegen oder die passende Regel entfernen.
async function setSiteNever(tabId, on) {
  const tab = await browser.tabs.get(tabId);
  const domain = siteDomainForUrl(tab.url);
  if (!domain) return false;
  await updateSettings((settings) => {
    if (on) {
      settings.siteRules = settings.siteRules.filter((rule) => rule.domain !== domain).concat({ domain, mode: 'never' });
    } else {
      const rule = matchSiteRule(tab.url, settings.siteRules);
      if (rule && rule.mode === 'never') {
        settings.siteRules = settings.siteRules.filter((r) => r.domain !== rule.domain);
      }
    }
    return settings;
  });
  return on;
}

// Modus "Nur Einschlussliste": Seite des Tabs auf die Einschlussliste setzen (Standardzeit) oder herunternehmen.
async function setSiteInclude(tabId, on) {
  const tab = await browser.tabs.get(tabId);
  const domain = siteDomainForUrl(tab.url);
  if (!domain) return false;
  await updateSettings((settings) => {
    const rule = matchSiteRule(tab.url, settings.includeRules);
    if (on && !rule) settings.includeRules = settings.includeRules.concat({ domain, mode: 'default' });
    if (!on && rule) settings.includeRules = settings.includeRules.filter((r) => r.domain !== rule.domain);
    return settings;
  });
  return on;
}

// Rechtsklick auf einen Tab: je nach Modus Ausnahmeliste ("immer aktiv halten") oder Einschlussliste
async function setSiteOnList(tabId, on) {
  return isListedMode(await loadSettings()) ? setSiteInclude(tabId, on) : setSiteNever(tabId, on);
}

async function activateTab(tabId) {
  const tab = await browser.tabs.update(tabId, { active: true });
  await browser.windows.update(tab.windowId, { focused: true });
  return true;
}

async function getOverview({ windowId, allWindows }) {
  const [settings, all] = await Promise.all([loadSettings(), browser.tabs.query({})]);
  const ctx = await buildContext(all, settings);
  const listedMode = isListedMode(settings);
  const scope = (allWindows ? all : all.filter((tab) => tab.windowId === windowId)).sort(
    (a, b) => a.windowId - b.windowId || a.index - b.index,
  );
  const rows = scope.map((tab) => {
    const { reason, remaining } = describeTab(tab, ctx);
    // Modus "Alle Tabs": Ausnahmeliste; Modus "Nur Einschlussliste": Einschlussliste
    const rule = matchSiteRule(tab.url, listedMode ? settings.includeRules : settings.siteRules);
    const siteNever = !listedMode && !!rule && rule.mode === 'never';
    const listed = listedMode && !!rule;
    // Aktiver Tab: was gilt, sobald man ihn verlässt (describeTab meldet für ihn immer "visible").
    let after = null;
    if (tab.active && !tab.discarded) {
      const left = describeAfterLeaving(tab, ctx);
      after = {
        reason: left.reason,
        remainingMs: Number.isFinite(left.remaining) ? left.remaining : null,
        noLimit: left.remaining === Infinity,
      };
    }
    return {
      id: tab.id,
      windowId: tab.windowId,
      title: tab.title || tab.url || '',
      url: tab.url || '',
      favIconUrl: tab.favIconUrl || '',
      active: !!tab.active,
      discarded: !!tab.discarded,
      manual: ctx.protectedIds.has(tab.id),
      siteNever,
      listed,
      siteDomain: siteNever || listed ? rule.domain : siteDomainForUrl(tab.url),
      reason,
      remainingMs: Number.isFinite(remaining) ? remaining : null,
      noLimit: remaining === Infinity,
      after,
    };
  });
  const currentTab = all.find((tab) => tab.active && tab.windowId === windowId);
  return {
    sleepMode: settings.sleepMode,
    rows,
    current: currentTab ? rows.find((row) => row.id === currentTab.id) || null : null,
    counts: {
      loaded: rows.filter((row) => !row.discarded).length,
      unloaded: rows.filter((row) => row.discarded).length,
      kept: rows.filter((row) => row.manual || row.siteNever).length,
    },
    pause: ctx.pause,
    paused: ctx.paused,
    hostAccess: await hasHostAccess(),
  };
}

// --- Nachrichten von Übersicht, Einstellungen und Content-Script -------------------------------

async function handleMessage(message, sender) {
  if (!message || typeof message.type !== 'string') return undefined;
  await ready();
  const fromExtensionPage = typeof sender.url === 'string' && sender.url.startsWith(browser.runtime.getURL(''));
  if (!fromExtensionPage) {
    // Webseiten-Kontext: nur die Meldungen des Content-Scripts sind erlaubt.
    if (!sender.tab) return undefined;
    if (message.type === 'dirty') {
      const changed = await state.setDirty(sender.tab.id, sender.frameId || 0, message.dirty === true);
      if (changed) {
        await syncSingle(sender.tab);
        planSoon();
      }
    } else if (message.type === 'hello' && !sender.frameId) {
      // Neue Seite im Tab ist da (nicht Firefox' leeres Zwischendokument beim Aufwecken): war der Tab geweckt,
      // gemerkte Scrollposition und Videostelle wiederherstellen – ohne die Antwort aufzuhalten.
      pagestate.restorePageState(sender.tab.id).catch(logError);
      const [settings, ids] = await Promise.all([loadSettings(), state.getProtectedIds()]);
      return markers.contentConfigFor(sender.tab, settings, ids);
    } else if (message.type === 'renderIcon' && !sender.frameId) {
      const [settings, ids] = await Promise.all([loadSettings(), state.getProtectedIds()]);
      if (!markers.contentConfigFor(sender.tab, settings, ids)) return null;
      return markers.renderIcon(typeof message.url === 'string' ? message.url : '', sender.tab, settings);
    }
    return undefined;
  }
  switch (message.type) {
    case 'overview':
      return getOverview(message);
    case 'toggleProtect':
      return toggleProtect(message.tabId);
    case 'setProtect':
      return setProtect(message.tabId, message.on === true);
    case 'unloadTab':
      return unloadTab(message.tabId);
    case 'unloadOthers':
      return unloadOthersNow(message.windowId, message.keepTabId);
    case 'pause':
      await startPause({ minutes: message.minutes, untilRestart: message.untilRestart === true });
      return true;
    case 'resume':
      await endPause();
      return true;
    case 'siteNever':
      return setSiteNever(message.tabId, message.on === true);
    case 'siteInclude':
      return setSiteInclude(message.tabId, message.on === true);
    case 'activateTab':
      return activateTab(message.tabId);
    case 'popupOpened':
      await ui.restorePopupMode();
      return true;
    case 'injectAll':
      await injectIntoOpenTabs();
      return true;
    case 'tickNow':
      return runTick();
    case 'idleReloadNow':
      return extras.reloadProtectedTabs(await loadSettings(), { ignoreInterval: message.ignoreInterval === true });
    case 'checkReminder':
      return extras.checkRestartReminder(await loadSettings(), typeof message.now === 'number' ? message.now : Date.now());
    default:
      return undefined;
  }
}

async function handleMenu(info, tab) {
  await ready();
  switch (info.menuItemId) {
    case 'tab-protect':
    case 'act-toggle':
      if (tab) await setProtect(tab.id, info.checked === true);
      break;
    case 'tab-unload':
      if (tab) await unloadTab(tab.id);
      break;
    case 'tab-unload-others':
    case 'act-unload-others':
      if (tab) await unloadOthersNow(tab.windowId, tab.id);
      break;
    case 'tab-site':
      if (tab) await setSiteOnList(tab.id, info.checked === true);
      break;
    case 'act-pause':
      await startPause({ minutes: 60 });
      break;
    case 'act-pause-restart':
      await startPause({ untilRestart: true });
      break;
    case 'act-resume':
      await endPause();
      break;
    case 'act-options':
      await browser.runtime.openOptionsPage();
      break;
    default:
      break;
  }
}

async function handleCommand(command, tab) {
  await ready();
  const target = tab || (await browser.tabs.query({ active: true, currentWindow: true }))[0];
  if (!target) return;
  if (command === 'toggle-protection') await toggleProtect(target.id);
  else if (command === 'unload-others') await unloadOthersNow(target.windowId, target.id);
}

async function handleInstalled(details) {
  await ready();
  await injectIntoOpenTabs();
  if (details.reason === 'install' && !(await hasHostAccess())) await browser.runtime.openOptionsPage();
}

async function handleTabUpdated(tabId, changeInfo, tab) {
  await ready();
  // Neues Dokument im Tab: alte Eingaben-Meldungen gelten nicht mehr.
  if (changeInfo.status === 'loading' && (await state.clearDirty(tabId))) await syncSingle(tab);
  if (changeInfo.url !== undefined) {
    await syncSingle(tab); // ein Eintrag der Ausnahmeliste ("immer aktiv") kann mit der Adresse kommen oder gehen
    await ui.refreshAction(tab);
    await markers.refreshMarkers(tab);
  }
  // Laden fertig, Adresse, Ton, Freigabe oder Anheften geändert: der Tab kann früher oder später fällig werden.
  planSoon();
}

async function adoptIfRestored(tabId) {
  if (!(await state.adoptRestoredTab(tabId))) return false;
  const tab = await browser.tabs.get(tabId);
  await syncSingle(tab);
  await ui.refreshAction(tab);
  await markers.refreshMarkers(tab);
  planSoon();
  return true;
}

async function handleTabCreated(tab) {
  await ready();
  planSoon(); // neuer Tab: bekommt eine eigene Zeit und zählt für die Höchstzahl
  if (await adoptIfRestored(tab.id)) return;
  // Firefox setzt die Session-Werte wiederhergestellter Tabs teils erst kurz nach onCreated.
  setTimeout(() => adoptIfRestored(tab.id).catch(() => {}), 2000);
}

async function handleStorageChanged(changes, area) {
  if (area !== 'local') return;
  await ready();
  if (changes[SETTINGS_KEY]) {
    const before = normalizeSettings(changes[SETTINGS_KEY].oldValue);
    const settings = normalizeSettings(changes[SETTINGS_KEY].newValue);
    if (before.actionClick !== settings.actionClick) await ui.applyActionMode(settings);
    const rulesChanged =
      before.sleepMode !== settings.sleepMode ||
      JSON.stringify(before.siteRules) !== JSON.stringify(settings.siteRules) ||
      JSON.stringify(before.includeRules) !== JSON.stringify(settings.includeRules);
    if (rulesChanged) await ui.refreshAllActions();
    // Nur entladen-relevante Änderungen lösen sofort einen Durchlauf aus (nicht z. B. "Alle Fenster").
    if (before.idleReloadMin !== settings.idleReloadMin) await extras.applyIdleDetection(settings);
    const unloadChanged =
      rulesChanged ||
      before.timeoutMin !== settings.timeoutMin ||
      before.maxLoadedEnabled !== settings.maxLoadedEnabled ||
      before.maxLoaded !== settings.maxLoaded ||
      ['exceptPinned', 'exceptAudible', 'exceptSharing', 'exceptDirty'].some((key) => before[key] !== settings[key]);
    if (unloadChanged) await tick();
    const markerKeys = ['markRing', 'markDot', 'markPrefix', 'markGroup', 'markTheme', 'markFrame', 'markColor'];
    if (rulesChanged || markerKeys.some((key) => before[key] !== settings[key])) await markers.refreshAllMarkers();
    planSoon(); // Zeitlimit, Regeln, Ausnahmen, Höchstzahl oder Erinnerung können den nächsten Termin verschieben
  }
  if (changes[state.PAUSE_KEY]) {
    await ui.refreshBadge();
    planSoon();
  }
}

// --- Listener -------------------------------------------------------------------------------

browser.runtime.onInstalled.addListener((details) => {
  handleInstalled(details).catch(logError);
});

browser.runtime.onStartup.addListener(() => {
  ready().catch(logError);
});

browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_TICK) runTick().catch(logError);
});

browser.tabs.onActivated.addListener(({ tabId, previousTabId }) => {
  ready()
    .then(async () => {
      if (previousTabId !== undefined) await state.setLastLeft(previousTabId, Date.now());
      await markers.onTabActivated(tabId);
      planSoon(); // der verlassene Tab bekommt jetzt seine Zeit
      await ui.syncColorScheme(); // Symbolleisten-Mond passend zu hell/dunkel
    })
    .catch(logError);
});

browser.windows.onRemoved.addListener((windowId) => {
  ready()
    .then(() => markers.forgetWindow(windowId))
    .catch(logError);
});

browser.tabs.onUpdated.addListener(
  (tabId, changeInfo, tab) => {
    handleTabUpdated(tabId, changeInfo, tab).catch(logError);
  },
  // Nur diese Änderungen wecken das Addon (nicht Titel oder Logo, die sich auf manchen Seiten ständig ändern).
  { properties: ['status', 'url', 'audible', 'sharingState', 'pinned'] },
);

browser.tabs.onCreated.addListener((tab) => {
  handleTabCreated(tab).catch(logError);
});

browser.tabs.onRemoved.addListener((tabId) => {
  ready()
    .then(async () => {
      await state.forgetTab(tabId);
      planSoon();
    })
    .catch(logError);
});

// Feuert nur, wenn kein Popup gesetzt ist, also im Modus "Klick schützt den Tab".
browser.action.onClicked.addListener((tab) => {
  ready()
    .then(() => toggleProtect(tab.id))
    .catch(logError);
});

browser.commands.onCommand.addListener((command, tab) => {
  handleCommand(command, tab).catch(logError);
});

browser.menus.onShown.addListener((info, tab) => {
  ui.onMenuShown(info, tab).catch(logError);
});

browser.menus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'act-overview') {
    ui.openOverview(tab ? tab.windowId : undefined);
    return;
  }
  handleMenu(info, tab).catch(logError);
});

browser.runtime.onMessage.addListener((message, sender) => handleMessage(message, sender));

browser.idle.onStateChanged.addListener((newState) => {
  ready()
    .then(() => extras.onIdleStateChanged(newState))
    .catch(logError);
});

browser.notifications.onClicked.addListener((notificationId) => {
  if (notificationId === extras.REMINDER_ID) browser.notifications.clear(notificationId).catch(() => {});
});

browser.storage.onChanged.addListener((changes, area) => {
  handleStorageChanged(changes, area).catch(logError);
});

ui.onColorSchemeChange(() => {
  ready()
    .then(() => ui.syncColorScheme())
    .catch(logError);
});

browser.permissions.onAdded.addListener((permissions) => {
  if (permissions.origins && permissions.origins.length) injectIntoOpenTabs().catch(logError);
});
