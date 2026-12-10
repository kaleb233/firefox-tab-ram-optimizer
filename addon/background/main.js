// Einstiegspunkt der Event-Page: verbindet Firefox-Events mit Logik, Zustand und Oberfläche.
// Alle Listener werden synchron auf oberster Ebene registriert, damit Firefox die schlafende Seite weckt.

import * as extras from './extras.js';
import * as markers from './markers.js';
import { describeAfterLeaving, describeTab, matchSiteRule, siteDomainForUrl } from './policy.js';
import { loadSettings, normalizeSettings, SETTINGS_KEY, updateSettings } from './settings.js';
import * as state from './state.js';
import { buildContext, discardTabs, syncNoAutoDiscard, tick, unloadOthers } from './unloader.js';
import * as ui from './ui.js';

const ALARM_TICK = 'tick';
const STARTUP_REBUILD_TICKS = 3;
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
  const protectedIds = await state.rebuildProtected(tabs);
  await ui.createMenus();
  await ui.applyActionMode(settings);
  await ensureAlarm();
  const ctx = await buildContext(tabs, settings);
  await syncNoAutoDiscard(tabs, ctx, { force: true });
  await Promise.all(tabs.map((tab) => ui.refreshAction(tab, settings, protectedIds)));
  await ui.refreshBadge(ctx.paused);
  await state.markInitialized();
  await markers.refreshAllMarkers().catch(logError);
}

async function ensureAlarm() {
  const existing = await browser.alarms.get(ALARM_TICK);
  if (!existing) browser.alarms.create(ALARM_TICK, { delayInMinutes: 1, periodInMinutes: 1 });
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
  return on;
}

async function toggleProtect(tabId) {
  const ids = await state.getProtectedIds();
  return setProtect(tabId, !ids.has(tabId));
}

async function unloadTab(tabId) {
  const tab = await browser.tabs.get(tabId);
  if (tab.active || tab.discarded) return false;
  return (await discardTabs([tabId])) === 1;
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

async function activateTab(tabId) {
  const tab = await browser.tabs.update(tabId, { active: true });
  await browser.windows.update(tab.windowId, { focused: true });
  return true;
}

async function getOverview({ windowId, allWindows }) {
  const [settings, all] = await Promise.all([loadSettings(), browser.tabs.query({})]);
  const ctx = await buildContext(all, settings);
  const scope = (allWindows ? all : all.filter((tab) => tab.windowId === windowId)).sort(
    (a, b) => a.windowId - b.windowId || a.index - b.index,
  );
  const rows = scope.map((tab) => {
    const { reason, remaining } = describeTab(tab, ctx);
    const rule = matchSiteRule(tab.url, settings.siteRules);
    const siteNever = !!rule && rule.mode === 'never';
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
      siteDomain: siteNever ? rule.domain : siteDomainForUrl(tab.url),
      reason,
      remainingMs: Number.isFinite(remaining) ? remaining : null,
      noLimit: remaining === Infinity,
      after,
    };
  });
  const currentTab = all.find((tab) => tab.active && tab.windowId === windowId);
  return {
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
      if (changed) await syncSingle(sender.tab);
    } else if (message.type === 'hello' && !sender.frameId) {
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
      return unloadOthers(message.windowId, message.keepTabId);
    case 'pause':
      await state.setPause({ minutes: message.minutes, untilRestart: message.untilRestart === true });
      await ui.refreshBadge();
      return true;
    case 'resume':
      await state.clearPause();
      await ui.refreshBadge();
      return true;
    case 'siteNever':
      return setSiteNever(message.tabId, message.on === true);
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
      if (tab) await unloadOthers(tab.windowId, tab.id);
      break;
    case 'tab-site':
      if (tab) await setSiteNever(tab.id, info.checked === true);
      break;
    case 'act-pause':
      await state.setPause({ minutes: 60 });
      await ui.refreshBadge();
      break;
    case 'act-pause-restart':
      await state.setPause({ untilRestart: true });
      await ui.refreshBadge();
      break;
    case 'act-resume':
      await state.clearPause();
      await ui.refreshBadge();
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
  else if (command === 'unload-others') await unloadOthers(target.windowId, target.id);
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
    await ui.refreshAction(tab);
    await markers.refreshMarkers(tab);
  }
}

async function adoptIfRestored(tabId) {
  if (!(await state.adoptRestoredTab(tabId))) return false;
  const tab = await browser.tabs.get(tabId);
  await syncSingle(tab);
  await ui.refreshAction(tab);
  await markers.refreshMarkers(tab);
  return true;
}

async function handleTabCreated(tab) {
  await ready();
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
    const rulesChanged = JSON.stringify(before.siteRules) !== JSON.stringify(settings.siteRules);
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
  }
  if (changes[state.PAUSE_KEY]) await ui.refreshBadge();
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
  { properties: ['status', 'url'] },
);

browser.tabs.onCreated.addListener((tab) => {
  handleTabCreated(tab).catch(logError);
});

browser.tabs.onRemoved.addListener((tabId) => {
  ready()
    .then(() => state.forgetTab(tabId))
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

browser.permissions.onAdded.addListener((permissions) => {
  if (permissions.origins && permissions.origins.length) injectIntoOpenTabs().catch(logError);
});
