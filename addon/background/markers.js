// Markierung geschützter Tabs:
// - Ring/Punkt am Logo und Zeichen im Titel setzt das Content-Script; das Logo rendert der Hintergrund.
// - Firefox-Tabgruppe und Farbe des ausgewählten Tabs (Theme) setzt der Hintergrund direkt.

import { t } from '../shared/i18n.js';
import { isAllowedIconUrl, isMarked, markerConfig, mixHex, nearestGroupColor } from './policy.js';
import { loadSettings } from './settings.js';
import * as state from './state.js';

const GROUP_TAB_VALUE = 'markerGroup';
const ICON_SIZE = 32;
const MAX_ICON_BYTES = 512 * 1024;
const FALLBACK_ICON = '/icons/page.svg';
const iconCache = new Map();

// Grundfarben ähnlich Firefox' Standard-Theme, falls das Fenster kein eigenes Theme hat.
const LIGHT_THEME = {
  frame: '#f0f0f4',
  tab_background_text: '#15141a',
  tab_text: '#15141a',
  toolbar: '#f9f9fb',
  toolbar_text: '#15141a',
  toolbar_field: '#ffffff',
  toolbar_field_text: '#15141a',
  toolbar_field_border: '#cfcfd8',
  popup: '#ffffff',
  popup_text: '#15141a',
  icons: '#5b5b66',
};
const DARK_THEME = {
  frame: '#1c1b22',
  tab_background_text: '#fbfbfe',
  tab_text: '#fbfbfe',
  toolbar: '#2b2a33',
  toolbar_text: '#fbfbfe',
  toolbar_field: '#1c1b22',
  toolbar_field_text: '#fbfbfe',
  toolbar_field_border: '#52525e',
  popup: '#42414d',
  popup_text: '#fbfbfe',
  icons: '#fbfbfe',
};

function canCarryContentScript(tab) {
  return !tab.discarded && /^(https?|file):/.test(tab.url || '');
}

// Antwort auf "hello" des Content-Scripts: Markierungen für diesen Tab oder null.
export function contentConfigFor(tab, settings, protectedIds) {
  return isMarked(tab, settings, protectedIds) ? markerConfig(settings) : null;
}

async function sendContent(tab, config) {
  if (!canCarryContentScript(tab)) return;
  try {
    await browser.tabs.sendMessage(tab.id, { type: 'markers', config }, { frameId: 0 });
  } catch {
    // Kein Content-Script im Tab (interne Seite oder noch nicht geladen); es fragt beim Laden selbst nach.
  }
}

export async function refreshMarkers(tab, settings, protectedIds) {
  if (!tab) return;
  const s = settings || (await loadSettings());
  const ids = protectedIds || (await state.getProtectedIds());
  const marked = isMarked(tab, s, ids);
  await Promise.all([
    sendContent(tab, marked ? markerConfig(s) : null),
    syncGroup(tab, marked && s.markGroup, s).catch((error) => console.warn('[ram-optimizer] Tabgruppe', error)),
    tab.active
      ? syncTheme(tab.windowId, marked && s.markTheme, s).catch((error) => console.warn('[ram-optimizer] Theme', error))
      : null,
  ]);
}

export async function refreshAllMarkers() {
  const [tabs, settings, ids] = await Promise.all([browser.tabs.query({}), loadSettings(), state.getProtectedIds()]);
  await Promise.all(tabs.map((tab) => refreshMarkers(tab, settings, ids)));
}

export async function onTabActivated(tabId) {
  const [settings, themed] = await Promise.all([loadSettings(), state.getThemedWindows()]);
  const tab = await browser.tabs.get(tabId);
  if (!settings.markTheme && !(String(tab.windowId) in themed)) return;
  const ids = await state.getProtectedIds();
  await syncTheme(tab.windowId, settings.markTheme && isMarked(tab, settings, ids), settings);
}

export async function forgetWindow(windowId) {
  await state.setThemedWindow(windowId, null);
}

// --- Logo mit Ring oder Punkt ---------------------------------------------------------------

async function loadImage(url) {
  let src = url;
  let objectUrl = null;
  if (/^https?:/i.test(url)) {
    const response = await fetch(url, { credentials: 'omit', cache: 'force-cache' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    if (blob.size > MAX_ICON_BYTES || (blob.type && !blob.type.startsWith('image/'))) throw new Error('kein Bild');
    objectUrl = URL.createObjectURL(blob);
    src = objectUrl;
  }
  const image = new Image();
  image.src = src;
  try {
    await image.decode();
    return image;
  } finally {
    if (objectUrl) setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
  }
}

// Zeichnet das Logo der Seite mit Ring (verkleinert) und/oder Punkt; liefert eine Daten-URL.
export async function renderIcon(url, tab, settings) {
  const config = markerConfig(settings);
  if (!config || (!config.ring && !config.dot)) return null;
  const source = isAllowedIconUrl(url, tab && tab.url) ? url : '';
  const key = `${source}|${config.ring}|${config.dot}|${settings.markColor}`;
  if (iconCache.has(key)) return iconCache.get(key);

  let image = source ? await loadImage(source).catch(() => null) : null;
  if (!image) image = await loadImage(browser.runtime.getURL(FALLBACK_ICON)).catch(() => null);

  const canvas = document.createElement('canvas');
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const g = canvas.getContext('2d');
  if (config.ring) {
    if (image) g.drawImage(image, 7, 7, 18, 18);
    g.beginPath();
    g.arc(16, 16, 14.2, 0, Math.PI * 2);
    g.lineWidth = 3.6;
    g.strokeStyle = settings.markColor;
    g.stroke();
  } else if (image) {
    g.drawImage(image, 0, 0, ICON_SIZE, ICON_SIZE);
  }
  if (config.dot) {
    g.beginPath();
    g.arc(24.5, 24.5, 6.5, 0, Math.PI * 2);
    g.fillStyle = settings.markColor;
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = '#ffffff';
    g.stroke();
  }
  const dataUrl = canvas.toDataURL('image/png');
  if (iconCache.size >= 200) iconCache.clear();
  iconCache.set(key, dataUrl);
  return dataUrl;
}

// --- Firefox-Tabgruppe ----------------------------------------------------------------------

async function hasTabGroupsPermission() {
  try {
    return await browser.permissions.contains({ permissions: ['tabGroups'] });
  } catch {
    return false;
  }
}

async function isOurGroupTab(tabId) {
  try {
    return (await browser.sessions.getTabValue(tabId, GROUP_TAB_VALUE)) === true;
  } catch {
    return false;
  }
}

export async function syncGroup(tab, want, settings) {
  const ours = await isOurGroupTab(tab.id);
  if (!want) {
    if (ours) {
      await browser.tabs.ungroup(tab.id).catch(() => {});
      await browser.sessions.removeTabValue(tab.id, GROUP_TAB_VALUE).catch(() => {});
    }
    return;
  }
  if (typeof browser.tabs.group !== 'function' || !(await hasTabGroupsPermission()) || !browser.tabGroups) return;
  const none = typeof browser.tabGroups.TAB_GROUP_ID_NONE === 'number' ? browser.tabGroups.TAB_GROUP_ID_NONE : -1;
  const props = { title: t('groupTitle'), color: nearestGroupColor(settings.markColor) };
  if (typeof tab.groupId === 'number' && tab.groupId !== none) {
    // Eigene Gruppe aktualisieren; Gruppen des Nutzers bleiben unangetastet.
    if (ours) await browser.tabGroups.update(tab.groupId, props).catch(() => {});
    return;
  }
  if (tab.pinned) return;
  const groupId = await browser.tabs.group({ tabIds: [tab.id] });
  await browser.tabGroups.update(groupId, props);
  await browser.sessions.setTabValue(tab.id, GROUP_TAB_VALUE, true);
}

// --- Farbe des ausgewählten Tabs (Theme pro Fenster) ----------------------------------------

function presentColors(colors) {
  const out = {};
  if (colors && typeof colors === 'object') {
    for (const [key, value] of Object.entries(colors)) if (value !== null && value !== undefined) out[key] = value;
  }
  return out;
}

export async function syncTheme(windowId, on, settings) {
  const themed = await state.getThemedWindows();
  const key = String(windowId);
  const has = key in themed;
  if (!on) {
    if (has) {
      await browser.theme.reset(windowId).catch(() => {});
      await state.setThemedWindow(windowId, null);
    }
    return;
  }
  let base = has ? themed[key] : null;
  if (!base) {
    const current = await browser.theme.getCurrent(windowId).catch(() => null);
    base = { colors: presentColors(current && current.colors), properties: (current && current.properties) || null };
    await state.setThemedWindow(windowId, base);
  }
  const dark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
  const colors = { ...(dark ? DARK_THEME : LIGHT_THEME), ...presentColors(base.colors) };
  colors.tab_selected = mixHex(settings.markColor, dark ? '#2b2a33' : '#ffffff', dark ? 0.45 : 0.2);
  colors.tab_line = settings.markColor;
  const theme = { colors };
  if (base.properties) theme.properties = base.properties;
  await browser.theme.update(windowId, theme);
}
