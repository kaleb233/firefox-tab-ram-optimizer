// Seitenleiste: Tabs des Fensters; Schild über dem Logo schützt den Tab bzw. hebt den Schutz auf.

import { stripTitleMarkers } from '../background/policy.js';
import { loadSettings, normalizeSettings, SETTINGS_KEY } from '../background/settings.js';
import { localizePage, t } from '../shared/i18n.js';
import { applyAccent, el, every, icon, pauseText, resolveWindowId, send, setFavicon, stateText } from '../shared/page.js';
import { describeRow, isKept } from '../shared/rowstate.js';

const byId = (id) => document.getElementById(id);
const REFRESH_MS = 15000;

let windowId;
let data = null;
let fetchedAt = 0;
let refreshToken = 0;
let timer = 0;

function titleOf(row) {
  return stripTitleMarkers(row.title) || row.url;
}

async function refresh() {
  const token = ++refreshToken;
  let result;
  try {
    result = await send('overview', { windowId, allWindows: false });
  } catch {
    return;
  }
  if (token !== refreshToken || !result || !Array.isArray(result.rows)) return;
  data = result;
  fetchedAt = Date.now();
  render();
}

// Viele Ereignisse hintereinander (Tab öffnen, Titel, Logo, Status …) werden zu einer Aktualisierung gebündelt.
function schedule() {
  clearTimeout(timer);
  timer = setTimeout(() => refresh().catch(() => {}), 150);
}

function rowElement(row, elapsed) {
  const kept = isKept(row);
  const desc = describeRow(row, elapsed);
  const title = titleOf(row);
  const label = t(row.manual ? 'rowUnprotect' : 'rowProtect');

  const image = el('img', { alt: '' });
  setFavicon(image, row.favIconUrl);
  const shield = el('button', {
    class: 'logo',
    type: 'button',
    title: label,
    'aria-label': label,
    'aria-pressed': String(row.manual),
    dataset: { action: 'protect', id: row.id, key: `p${row.id}` },
  }, image, el('span', { class: 'shield' }, icon(kept ? 'shield-on' : 'shield', 18)));

  const main = el(
    'button',
    { class: 'title-btn', type: 'button', title, dataset: { action: 'activate', id: row.id, key: `a${row.id}` } },
    el('span', { class: 'title ellipsis', text: title }),
    el('span', { class: `state ellipsis tone-${desc.tone}`, text: stateText(desc) }),
  );
  const classes = `tab${row.active ? ' active' : ''}${row.discarded ? ' unloaded' : ''}${kept ? ' kept' : ''}`;
  return el('li', { class: classes }, shield, main);
}

function render() {
  const { counts } = data;
  byId('summary').textContent = t('sidebarSummary', [String(counts.loaded), String(counts.unloaded), String(counts.kept)]);
  byId('btn-resume').hidden = !data.paused;
  if (data.paused) byId('pause-text').textContent = pauseText(data.pause);

  const list = byId('list');
  const focusKey = list.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  const scrollTop = list.scrollTop;
  const elapsed = Date.now() - fetchedAt;
  list.replaceChildren(...data.rows.map((row) => rowElement(row, elapsed)));
  list.scrollTop = scrollTop;
  byId('empty').hidden = data.rows.length > 0;
  if (focusKey) list.querySelector(`[data-key="${focusKey}"]`)?.focus({ preventScroll: true });
}

function bind() {
  byId('btn-options').append(icon('sliders'));
  byId('btn-options').addEventListener('click', () => browser.runtime.openOptionsPage());
  byId('btn-resume').addEventListener('click', async () => {
    await send('resume');
    await refresh();
  });
  byId('list').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const tabId = Number(button.dataset.id);
    if (button.dataset.action === 'activate') {
      await send('activateTab', { tabId });
    } else if (button.dataset.action === 'protect') {
      await send('toggleProtect', { tabId });
      await refresh();
    }
  });
}

function listen() {
  const tabs = browser.tabs;
  for (const event of [tabs.onCreated, tabs.onRemoved, tabs.onActivated, tabs.onMoved, tabs.onAttached, tabs.onDetached]) {
    event.addListener(schedule);
  }
  tabs.onUpdated.addListener(schedule, { properties: ['title', 'favIconUrl', 'status', 'discarded', 'audible', 'pinned', 'url'] });
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[SETTINGS_KEY]) applyAccent(normalizeSettings(changes[SETTINGS_KEY].newValue).markColor);
    if (area === 'local' || area === 'session') schedule();
  });
}

async function init() {
  localizePage();
  [windowId] = await Promise.all([resolveWindowId(), loadSettings().then((s) => applyAccent(s.markColor))]);
  bind();
  listen();
  await refresh();
  every(REFRESH_MS, refresh);
}

init();
