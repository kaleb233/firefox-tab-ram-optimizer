// Übersicht: aktueller Tab, Zahlen, Tab-Liste und die wichtigsten Aktionen.

import { loadSettings, normalizeSettings, saveSettings, SETTINGS_KEY } from '../background/settings.js';
import { stripTitleMarkers } from '../background/policy.js';
import { localizePage, t } from '../shared/i18n.js';
import {
  applyAccent, el, every, icon, pauseText, resolveWindowId, send, setFavicon, stateText,
} from '../shared/page.js';
import { describeRow, isKept } from '../shared/rowstate.js';

const byId = (id) => document.getElementById(id);
const REFRESH_MS = 15000;

let windowId;
let settings;
let data = null;
let fetchedAt = 0;
let refreshToken = 0;
let refreshTimer = 0;

function titleOf(row) {
  return stripTitleMarkers(row.title) || row.url;
}

// --- Daten ---------------------------------------------------------------------------------------

async function refresh() {
  const token = ++refreshToken;
  let result;
  try {
    result = await send('overview', { windowId, allWindows: settings.overviewAllWindows });
  } catch {
    result = null;
  }
  if (token !== refreshToken) return;
  if (!result || !Array.isArray(result.rows)) {
    byId('app').hidden = true;
    byId('error').hidden = false;
    return;
  }
  byId('error').hidden = true;
  byId('app').hidden = false;
  data = result;
  fetchedAt = Date.now();
  render();
}

function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => refresh().catch(() => {}), 200);
}

// --- Darstellung ---------------------------------------------------------------------------------

function render() {
  renderCurrent();
  byId('notice').hidden = data.hostAccess;
  byId('n-loaded').textContent = data.counts.loaded;
  byId('n-unloaded').textContent = data.counts.unloaded;
  byId('n-kept').textContent = data.counts.kept;
  byId('all-windows').checked = settings.overviewAllWindows;
  renderList();
  renderFooter();
}

function renderCurrent() {
  const cur = data.current;
  byId('current').hidden = !cur;
  byId('btn-others').disabled = !cur;
  if (!cur) return;
  const kept = isKept(cur);
  byId('current').classList.toggle('kept', kept);
  setFavicon(byId('cur-fav'), cur.favIconUrl);
  byId('cur-title').textContent = titleOf(cur);

  const desc = describeRow(cur, 0);
  const state = byId('cur-state');
  state.className = `state tone-${desc.tone}`;
  byId('cur-state-text').textContent = stateText(desc);
  state.hidden = !desc.key;

  const button = byId('btn-protect');
  button.replaceChildren(
    icon(cur.manual ? 'shield-on' : 'shield'),
    el('span', { text: t(cur.manual ? 'popupAllowUnload' : 'menuKeepThisTab') }),
  );
  button.classList.toggle('primary', !cur.manual);
  button.classList.toggle('kept', cur.manual);
  button.setAttribute('aria-pressed', String(cur.manual));

  const domain = cur.siteDomain;
  byId('row-site').hidden = !domain;
  if (domain) {
    byId('site-label').textContent = t('menuSiteNever', [domain]);
    byId('site-never').checked = cur.siteNever;
  }
}

function rowElement(row, elapsed) {
  const kept = isKept(row);
  const desc = describeRow(row, elapsed);
  const title = titleOf(row);
  const image = el('img', { alt: '' });
  setFavicon(image, row.favIconUrl);

  const main = el(
    'button',
    { class: 'tab-main', type: 'button', title, dataset: { action: 'activate', id: row.id, key: `a${row.id}` } },
    el('span', { class: 'fav' }, image),
    el(
      'span',
      { class: 'tab-text' },
      el('span', { class: 'tab-title ellipsis', text: title }),
      el('span', { class: `tab-state ellipsis tone-${desc.tone}`, text: stateText(desc) }),
    ),
  );
  const protect = el(
    'button',
    {
      class: `icon-btn${row.manual ? ' on' : ''}`,
      type: 'button',
      dataset: { action: 'protect', id: row.id, key: `p${row.id}` },
      title: t(row.manual ? 'rowUnprotect' : 'rowProtect'),
      'aria-label': t(row.manual ? 'rowUnprotect' : 'rowProtect'),
      'aria-pressed': String(row.manual),
    },
    icon(kept ? 'shield-on' : 'shield'),
  );
  const unload = el(
    'button',
    {
      class: 'icon-btn unload',
      type: 'button',
      dataset: { action: 'unload', id: row.id, key: `u${row.id}` },
      title: t('rowUnload'),
      'aria-label': t('rowUnload'),
      disabled: row.active || row.discarded,
    },
    icon('unload'),
  );
  const classes = `tab${row.active ? ' active' : ''}${row.discarded ? ' unloaded' : ''}${kept ? ' kept' : ''}`;
  return el('li', { class: classes }, main, el('div', { class: 'tab-actions' }, protect, unload));
}

function renderList() {
  const list = byId('list');
  const focusKey = list.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const scrollTop = list.scrollTop;
  const elapsed = Date.now() - fetchedAt;
  const windows = [...new Set(data.rows.map((row) => row.windowId))];
  const frag = document.createDocumentFragment();
  let lastWindow = null;
  for (const row of data.rows) {
    if (windows.length > 1 && row.windowId !== lastWindow) {
      const label = t('popupWindowN', [String(windows.indexOf(row.windowId) + 1)]);
      frag.append(el('li', { class: 'win-sep', role: 'presentation', text: label }));
    }
    lastWindow = row.windowId;
    frag.append(rowElement(row, elapsed));
  }
  list.replaceChildren(frag);
  list.scrollTop = scrollTop;
  byId('empty').hidden = data.rows.length > 0;
  if (focusKey) list.querySelector(`[data-key="${focusKey}"]`)?.focus({ preventScroll: true });
}

function renderFooter() {
  const paused = data.paused;
  byId('pause-text').textContent = paused ? pauseText(data.pause) : t('pauseRunning');
  byId('btn-pause').hidden = paused;
  byId('btn-pause-restart').hidden = paused;
  byId('btn-resume').hidden = !paused;
}

// --- Aktionen ------------------------------------------------------------------------------------

async function act(task) {
  try {
    await task();
  } finally {
    await refresh();
  }
}

function flash(button, text) {
  const label = button.querySelector('span');
  const original = label.textContent;
  label.textContent = text;
  setTimeout(() => {
    label.textContent = original;
  }, 2200);
}

function bind() {
  byId('btn-options').append(icon('sliders'));
  byId('btn-pause').prepend(icon('pause'));
  byId('btn-resume').prepend(icon('play'));
  byId('btn-others').prepend(icon('unload'));

  byId('btn-options').addEventListener('click', () => {
    browser.runtime.openOptionsPage().finally(() => window.close());
  });
  byId('btn-retry').addEventListener('click', () => refresh());

  byId('btn-protect').addEventListener('click', () => {
    const cur = data.current;
    if (cur) act(() => send('setProtect', { tabId: cur.id, on: !cur.manual }));
  });
  byId('site-never').addEventListener('change', (event) => {
    const cur = data.current;
    if (cur) act(() => send('siteNever', { tabId: cur.id, on: event.target.checked }));
  });
  byId('all-windows').addEventListener('change', async (event) => {
    settings = await saveSettings({ overviewAllWindows: event.target.checked });
    await refresh();
  });

  // permissions.request verlangt eine Nutzergeste: als erste Anweisung im Klick-Handler, kein await davor.
  byId('btn-allow').addEventListener('click', () => {
    const request = browser.permissions.request({ origins: ['<all_urls>'] });
    request
      .then(async (granted) => {
        if (granted) await send('injectAll');
        await refresh();
      })
      .catch(() => {});
  });

  byId('btn-pause').addEventListener('click', () => act(() => send('pause', { minutes: 60 })));
  byId('btn-pause-restart').addEventListener('click', () => act(() => send('pause', { untilRestart: true })));
  byId('btn-resume').addEventListener('click', () => act(() => send('resume')));
  byId('btn-others').addEventListener('click', async () => {
    const cur = data.current;
    if (!cur) return;
    const count = await send('unloadOthers', { windowId: cur.windowId, keepTabId: cur.id });
    flash(byId('btn-others'), count > 0 ? t('popupUnloadedCount', [String(count)]) : t('popupNothingToUnload'));
    await refresh();
  });

  byId('list').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const tabId = Number(button.dataset.id);
    switch (button.dataset.action) {
      case 'activate':
        send('activateTab', { tabId }).finally(() => window.close());
        break;
      case 'protect':
        act(() => send('toggleProtect', { tabId }));
        break;
      case 'unload':
        act(() => send('unloadTab', { tabId }));
        break;
      default:
        break;
    }
  });
}

function onStorageChanged(changes, area) {
  if (area === 'local' && changes[SETTINGS_KEY]) {
    settings = normalizeSettings(changes[SETTINGS_KEY].newValue);
    applyAccent(settings.markColor);
  }
  if (area === 'local' || area === 'session') scheduleRefresh();
}

async function init() {
  // Als Erstes melden: stellt das Klick-Verhalten des Symbols nach dem Öffnen der Übersicht wieder her.
  send('popupOpened').catch(() => {});
  localizePage();
  if (new URLSearchParams(location.search).has('windowId')) document.documentElement.classList.add('as-window');
  [windowId, settings] = await Promise.all([resolveWindowId(), loadSettings()]);
  applyAccent(settings.markColor);
  bind();
  await refresh();
  every(REFRESH_MS, refresh);
  browser.storage.onChanged.addListener(onStorageChanged);
}

init().catch(() => {
  byId('error').hidden = false;
});
