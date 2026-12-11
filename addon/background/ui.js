// Symbol in der Symbolleiste, Rechtsklick-Menüs und Übersicht.

import { t } from '../shared/i18n.js';
import { isListedMode, isPaused, isSiteNeverFor, matchSiteRule, siteDomainForUrl } from './policy.js';
import { loadSettings } from './settings.js';
import * as state from './state.js';

export const POPUP_PATH = '/popup/popup.html';
// Symbol in Symbolleiste und Puzzleteil-Menü: der Mond; mit kleinem grünem Schild, wenn der Tab geschützt ist.
// Hell oder dunkel wählt der Hintergrund selbst nach dem Farbschema (helles Symbol auf dunkler Oberfläche):
// theme_icons aus dem Manifest wechselt Firefox nur in der Symbolleiste, im Puzzleteil-Menü bei dunklem
// Design ohne Theme nicht – und für Symbole aus setIcon (geschützte Tabs) gar nicht.
const ICON_PLAIN = { light: '/icons/sleep-light.svg', dark: '/icons/sleep-dark.svg' };
const ICON_PROTECTED = { light: '/icons/sleep-protected-light.svg', dark: '/icons/sleep-protected-dark.svg' };
const darkScheme = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
const currentScheme = () => (darkScheme && darkScheme.matches ? 'dark' : 'light');
const iconFor = (set) => (currentScheme() === 'dark' ? set.light : set.dark);
const SCHEME_KEY = 'iconScheme'; // storage.session: für welches Farbschema die Symbole zuletzt gesetzt wurden

// Hell/Dunkel gewechselt: geschützte Tabs bekommen die passende Fassung – auch wenn der Hintergrund
// beim Wechsel geschlafen hat (Aufruf bei Tabwechsel und wenn das Farbschema wechselt).
export async function syncColorScheme() {
  const { [SCHEME_KEY]: applied } = await browser.storage.session.get(SCHEME_KEY);
  if (applied !== currentScheme()) await refreshAllActions();
}

export function onColorSchemeChange(listener) {
  if (darkScheme) darkScheme.addEventListener('change', listener);
}

// Klick auf das Symbol: Schutz umschalten (kein Popup) oder Übersicht öffnen (Popup).
export async function applyActionMode(settings) {
  const overview = settings.actionClick === 'overview';
  await browser.action.setPopup({ popup: overview ? POPUP_PATH : '' });
  await browser.action.setTitle({ title: t(overview ? 'actionTitleOverview' : 'actionTitle') });
}

export async function restorePopupMode() {
  await applyActionMode(await loadSettings());
}

// Symbol und Tooltip zeigen, ob der Tab geschützt ist.
export async function refreshAction(tab, settings, protectedIds) {
  if (!tab || tab.id === browser.tabs.TAB_ID_NONE) return;
  const s = settings || (await loadSettings());
  const ids = protectedIds || (await state.getProtectedIds());
  const manual = ids.has(tab.id);
  const site = isSiteNeverFor(tab.url, s);
  try {
    if (manual || site) {
      await browser.action.setIcon({ tabId: tab.id, path: iconFor(ICON_PROTECTED) });
      await browser.action.setTitle({ tabId: tab.id, title: t(manual ? 'actionTitleProtected' : 'actionTitleSite') });
    } else {
      await browser.action.setIcon({ tabId: tab.id, path: null });
      await browser.action.setTitle({ tabId: tab.id, title: null });
    }
  } catch {
    // Tab wurde inzwischen geschlossen.
  }
}

export async function refreshAllActions() {
  const scheme = currentScheme();
  await browser.action.setIcon({ path: iconFor(ICON_PLAIN) }); // Grundsymbol für alle Tabs ohne eigenes
  const [tabs, settings, ids] = await Promise.all([browser.tabs.query({}), loadSettings(), state.getProtectedIds()]);
  await Promise.all(tabs.map((tab) => refreshAction(tab, settings, ids)));
  await browser.storage.session.set({ [SCHEME_KEY]: scheme });
}

export async function refreshBadge(paused) {
  const isOn = paused ?? isPaused(await state.getPause(), Date.now());
  await browser.action.setBadgeText({ text: isOn ? 'II' : '' });
  if (isOn) await browser.action.setBadgeBackgroundColor({ color: '#5b5b66' });
}

// --- Menüs ----------------------------------------------------------------------------------

export async function createMenus() {
  await browser.menus.removeAll();
  const items = [
    { id: 'tab-protect', contexts: ['tab'], type: 'checkbox', title: t('menuKeepLoaded') },
    { id: 'tab-unload', contexts: ['tab'], title: t('menuUnloadNow') },
    { id: 'tab-unload-others', contexts: ['tab'], title: t('menuUnloadOthers') },
    { id: 'tab-site', contexts: ['tab'], type: 'checkbox', title: t('menuSiteNeverGeneric') },
    { id: 'act-toggle', contexts: ['action'], type: 'checkbox', title: t('menuKeepThisTab'), visible: false },
    { id: 'act-overview', contexts: ['action'], title: t('menuOverview') },
    { id: 'act-unload-others', contexts: ['action'], title: t('menuUnloadOthers') },
    { id: 'act-pause', contexts: ['action'], title: t('menuPause1h') },
    { id: 'act-pause-restart', contexts: ['action'], title: t('menuPauseRestart') },
    { id: 'act-resume', contexts: ['action'], title: t('menuResume'), visible: false },
    { id: 'act-options', contexts: ['action'], title: t('menuOptions') },
  ];
  for (const item of items) browser.menus.create(item);
}

// Häkchen, Titel und Sichtbarkeit passend zum angeklickten Tab bzw. zum Pausenzustand.
export async function onMenuShown(info, tab) {
  const updates = [];
  if (info.contexts.includes('tab') && tab) {
    const [settings, ids] = await Promise.all([loadSettings(), state.getProtectedIds()]);
    // Modus "Alle Tabs": Seite auf die Ausnahmeliste ("immer aktiv halten");
    // Modus "Nur Einschlussliste": Seite auf die Einschlussliste ("schlafen legen lassen")
    const listedMode = isListedMode(settings);
    const rule = matchSiteRule(tab.url, listedMode ? settings.includeRules : settings.siteRules);
    const onList = listedMode ? !!rule : !!rule && rule.mode === 'never';
    const domain = onList ? rule.domain : siteDomainForUrl(tab.url);
    updates.push(
      browser.menus.update('tab-protect', { checked: ids.has(tab.id) }),
      browser.menus.update('tab-unload', { enabled: !tab.active && !tab.discarded }),
      browser.menus.update(
        'tab-site',
        domain
          ? { visible: true, checked: onList, title: t(listedMode ? 'menuSiteInclude' : 'menuSiteNever', [domain]) }
          : { visible: false },
      ),
    );
  }
  if (info.contexts.includes('action')) {
    const [settings, ids, pause] = await Promise.all([loadSettings(), state.getProtectedIds(), state.getPause()]);
    const paused = isPaused(pause, Date.now());
    // Öffnet der Klick die Übersicht, bietet das Menü den Schutz an – und umgekehrt.
    const overviewOnClick = settings.actionClick === 'overview';
    updates.push(
      browser.menus.update('act-toggle', { visible: overviewOnClick && !!tab, checked: !!tab && ids.has(tab.id) }),
      browser.menus.update('act-overview', { visible: !overviewOnClick }),
      browser.menus.update('act-pause', { visible: !paused }),
      browser.menus.update('act-pause-restart', { visible: !paused }),
      browser.menus.update('act-resume', { visible: paused }),
    );
  }
  if (updates.length) {
    await Promise.all(updates.map((update) => update.catch(() => {})));
    browser.menus.refresh();
  }
}

// --- Übersicht ------------------------------------------------------------------------------

// Muss direkt im Klick-Handler laufen (ohne vorheriges await), sonst verweigert Firefox openPopup().
export function openOverview(windowId) {
  browser.action.setPopup({ popup: POPUP_PATH }).catch(() => {});
  browser.action.openPopup().catch(() => openOverviewWindow(windowId).catch(() => {}));
  // Absicherung, falls die Übersicht nicht lädt und "popupOpened" nie meldet.
  setTimeout(() => restorePopupMode().catch(() => {}), 3000);
}

export async function openOverviewWindow(windowId) {
  const query = windowId === undefined ? '' : `?windowId=${encodeURIComponent(windowId)}`;
  await browser.windows.create({
    type: 'popup',
    url: browser.runtime.getURL(`${POPUP_PATH}${query}`),
    width: 420,
    height: 640,
  });
  await restorePopupMode();
}
