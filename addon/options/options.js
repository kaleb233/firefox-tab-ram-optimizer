// Einstellungsseite: jede Änderung wird sofort gespeichert (saveSettings/updateSettings aus settings.js).

import { MAX_TIMEOUT_MIN, MIN_TIMEOUT_MIN, normalizeDomain } from '../background/policy.js';
import { normalizeSettings, saveSettings, loadSettings, SETTINGS_KEY, updateSettings } from '../background/settings.js';
import { formatDuration, localizePage, t } from '../shared/i18n.js';
import { applyAccent, el, icon, send } from '../shared/page.js';
import { linkAboutPages } from './aboutlinks.js';
import { decodeCsv, parseRulesCsv, rulesToCsv } from './rulescsv.js';

const byId = (id) => document.getElementById(id);
const ALL_URLS = { origins: ['<all_urls>'] };
const TIMEOUT_PRESETS = [5, 15, 30, 60, 120, 240];
const UNIT_FACTOR = { min: 1, h: 60 }; // Minuten je Einheit beim eigenen Wert
const PRESET_COLORS = ['#1a7f37', '#0061e0', '#c2410c', '#7542e5'];

let settings;
let hostAccess = false;
let groupPermission = false;
let customTimeout = false; // Nutzer hat "Eigener Wert" gewählt (auch wenn der Wert zufällig ein Standardwert ist)
let timeoutUnit = null; // 'min' | 'h' beim eigenen Wert: beim ersten Anzeigen aus dem Wert abgeleitet, danach bleibt die Wahl
const renderedLists = {}; // letzte gezeichnete Fassung je Seitenliste

// --- Speichern -----------------------------------------------------------------------------------

async function save(patch) {
  settings = await saveSettings(patch);
  render();
}

async function change(fn) {
  settings = await updateSettings(fn);
  render();
}

// --- Zahlenfelder ---------------------------------------------------------------------------------

// Leer oder keine Zahl: null.
function readNumber(input) {
  const raw = input.value.trim();
  if (raw === '') return null;
  const n = Math.round(Number(raw));
  return Number.isFinite(n) ? n : null;
}

// Gespeichert wird erst beim Verlassen des Feldes oder mit Enter („change“), nicht bei jedem Tastendruck:
// Zeitlimit, Höchstzahl und Regeln wirken sofort – ein Zwischenwert wie „1“ beim Ändern von 10 auf 15
// würde sonst gleich Tabs entladen. Außerhalb von min/max wird geklemmt.
// current(): der gespeicherte Wert, der bei leerem Feld wieder angezeigt wird.
function bindNumber(input, commit, current) {
  input.addEventListener('change', () => {
    const n = readNumber(input);
    if (n === null) {
      input.value = current(); // leer gelassen: gespeicherten Wert wieder anzeigen
      return;
    }
    const clamped = Math.min(Number(input.max), Math.max(Number(input.min), n));
    input.value = clamped;
    commit(clamped);
  });
}

// --- Darstellung ----------------------------------------------------------------------------------

function render() {
  for (const input of document.querySelectorAll('input[type=checkbox][data-setting]')) {
    const key = input.dataset.setting;
    input.checked = input.dataset.permission === 'tabGroups' ? settings[key] && groupPermission : !!settings[key];
  }
  for (const input of document.querySelectorAll('input[type=number][data-setting]')) {
    if (document.activeElement !== input) input.value = settings[input.dataset.setting];
  }
  for (const row of document.querySelectorAll('[data-enabled-by]')) {
    const on = !!settings[row.dataset.enabledBy];
    row.dataset.disabled = String(!on);
    for (const input of row.querySelectorAll('input, select')) input.disabled = !on;
  }
  byId('group-missing').hidden = !(settings.markGroup && !groupPermission);
  renderTimeout();
  renderSleepMode();
  renderRules();
  renderColor();
  for (const radio of document.querySelectorAll('input[name=actionClick]')) radio.checked = radio.value === settings.actionClick;
  byId('frame-css').textContent = frameCss(settings.markColor);
  renderAccess();
}

// force: Zahl auch dann umschreiben, wenn das Feld den Fokus hat (nach einem Wechsel der Einheit).
function renderTimeout(force = false) {
  const select = byId('timeout-preset');
  const preset = TIMEOUT_PRESETS.includes(settings.timeoutMin) || settings.timeoutMin === 0;
  const custom = customTimeout || !preset;
  select.value = custom ? 'custom' : String(settings.timeoutMin);
  const input = byId('timeout-custom');
  const unit = byId('timeout-unit');
  input.hidden = !custom;
  unit.hidden = !custom;
  if (!custom) return;
  if (!timeoutUnit) timeoutUnit = settings.timeoutMin >= 60 && settings.timeoutMin % 60 === 0 ? 'h' : 'min';
  unit.value = timeoutUnit;
  const hours = timeoutUnit === 'h';
  input.min = hours ? '0.1' : String(MIN_TIMEOUT_MIN);
  input.max = String(MAX_TIMEOUT_MIN / UNIT_FACTOR[timeoutUnit]);
  input.step = hours ? 'any' : '1';
  if (force || document.activeElement !== input) input.value = timeoutAmount(settings.timeoutMin, timeoutUnit);
}

// Gespeicherte Minuten in der gewählten Einheit, z. B. 90 → "1.5" (Stunden); 0 ("nie") → leer.
function timeoutAmount(minutes, unit) {
  if (!minutes) return '';
  return String(Math.round((minutes / UNIT_FACTOR[unit]) * 100) / 100);
}

function renderAccess() {
  const status = byId('access-status');
  status.textContent = t(hostAccess ? 'accessOn' : 'accessOff');
  status.classList.toggle('missing', !hostAccess);
  byId('btn-access').hidden = hostAccess;
  byId('access-revoke').hidden = !hostAccess;
}

function renderColor() {
  const color = settings.markColor;
  applyAccent(color);
  let matched = false;
  for (const swatch of document.querySelectorAll('.swatch[data-color]')) {
    const on = swatch.dataset.color === color;
    swatch.setAttribute('aria-checked', String(on));
    matched ||= on;
  }
  byId('color-custom').value = color;
  byId('color-custom').parentElement.classList.toggle('selected', !matched);
  byId('color-custom').parentElement.style.background = matched
    ? ''
    : color;
}

function frameCss(color) {
  return `.tabbrowser-tab[label^="\\2060"] .tab-background {\n  outline: 1.5px solid ${color} !important;\n  outline-offset: -1.5px !important;\n}`;
}

// --- Seitenlisten ---------------------------------------------------------------------------------
// Zwei Listen mit gleicher Bedienung: die Ausnahmeliste (Modus "Alle Tabs": immer aktiv halten oder eigenes
// Zeitlimit) und die Einschlussliste (Modus "Nur Einschlussliste": Standardzeit oder eigenes Zeitlimit).
// Sichtbar ist jeweils die Liste des gewählten Modus; beide bleiben beim Umschalten erhalten.

const LISTS = [
  {
    key: 'siteRules',
    base: 'never',
    baseLabel: 'siteModeNever',
    fileName: 'csvFileSites',
    ids: {
      list: 'rules', empty: 'rules-empty', form: 'rule-add', domain: 'add-domain',
      mode: 'add-mode', minutes: 'add-minutes', minutesWrap: 'add-minutes-wrap', error: 'add-error',
      exportButton: 'sites-export', importButton: 'sites-import', file: 'sites-file', panel: 'sites-csv',
    },
  },
  {
    key: 'includeRules',
    base: 'default',
    baseLabel: 'includeModeDefault',
    fileName: 'csvFileInclude',
    ids: {
      list: 'inc-rules', empty: 'inc-rules-empty', form: 'inc-rule-add', domain: 'inc-add-domain',
      mode: 'inc-add-mode', minutes: 'inc-add-minutes', minutesWrap: 'inc-add-minutes-wrap', error: 'inc-add-error',
      exportButton: 'inc-export', importButton: 'inc-import', file: 'inc-file', panel: 'inc-csv',
    },
  },
];

function ruleRow(list, rule) {
  const domain = el('input', {
    class: 'field domain', type: 'text', value: rule.domain, autocomplete: 'off', spellcheck: 'false',
    'aria-label': t('siteDomainLabel'), dataset: { role: 'domain' },
  });
  domain.value = rule.domain;
  const mode = el(
    'select',
    { class: 'field mode', 'aria-label': t('siteModeLabel'), dataset: { role: 'mode' } },
    el('option', { value: list.base, text: t(list.baseLabel) }),
    el('option', { value: 'timeout', text: t('siteModeTimeout') }),
  );
  mode.value = rule.mode;
  const minutes = el('input', {
    class: 'field minutes', type: 'number', min: MIN_TIMEOUT_MIN, max: MAX_TIMEOUT_MIN,
    'aria-label': t('siteMinutesLabel'), dataset: { role: 'minutes' },
  });
  minutes.value = rule.timeoutMin ?? 60;
  const unit = el('span', { class: 'unit', text: t('unitMinutes') });
  const wrap = el('span', { class: 'inline', hidden: rule.mode !== 'timeout' }, minutes, unit);
  const remove = el(
    'button',
    { class: 'icon-btn', type: 'button', title: t('siteDelete'), 'aria-label': t('siteDelete'), dataset: { role: 'delete' } },
    icon('trash'),
  );
  const item = el('li', { class: 'rule', dataset: { domain: rule.domain } }, domain, mode, wrap, remove);
  const rules = (s) => s[list.key];

  domain.addEventListener('change', () => {
    const next = normalizeDomain(domain.value);
    if (!next) {
      domain.setAttribute('aria-invalid', 'true');
      showRuleError(list, t('siteInvalid'));
      return;
    }
    domain.removeAttribute('aria-invalid');
    showRuleError(list, '');
    change((s) => {
      const old = rules(s).find((r) => r.domain === rule.domain);
      s[list.key] = rules(s).filter((r) => r.domain !== rule.domain);
      if (old) s[list.key].push({ ...old, domain: next });
      return s;
    });
  });
  mode.addEventListener('change', () => {
    change((s) => {
      const target = rules(s).find((r) => r.domain === rule.domain);
      if (!target) return s;
      target.mode = mode.value;
      if (mode.value === 'timeout') target.timeoutMin = target.timeoutMin || 60;
      else delete target.timeoutMin;
      return s;
    });
  });
  bindNumber(
    minutes,
    (n) => {
      change((s) => {
        const target = rules(s).find((r) => r.domain === rule.domain);
        if (target && target.mode === 'timeout') target.timeoutMin = n;
        return s;
      });
    },
    () => rule.timeoutMin ?? 60,
  );
  remove.addEventListener('click', () => {
    change((s) => {
      s[list.key] = rules(s).filter((r) => r.domain !== rule.domain);
      return s;
    });
  });
  return item;
}

function showRuleError(list, text) {
  const box = byId(list.ids.error);
  box.textContent = text;
  box.hidden = !text;
}

function renderRules() {
  for (const list of LISTS) {
    const entries = settings[list.key];
    const signature = JSON.stringify(entries);
    byId(list.ids.empty).hidden = entries.length > 0;
    if (signature === renderedLists[list.key]) continue;
    renderedLists[list.key] = signature;
    const ul = byId(list.ids.list);
    const active = document.activeElement;
    const focus = ul.contains(active) ? { domain: active.closest('.rule').dataset.domain, role: active.dataset.role } : null;
    ul.replaceChildren(...entries.map((rule) => ruleRow(list, rule)));
    if (focus) {
      const target = [...ul.children].find((li) => li.dataset.domain === focus.domain);
      target?.querySelector(`[data-role="${focus.role}"]`)?.focus();
    }
  }
}

function bindAddRule() {
  for (const list of LISTS) {
    const { ids } = list;
    const mode = byId(ids.mode);
    const minutes = byId(ids.minutes);
    const domainField = byId(ids.domain);
    mode.addEventListener('change', () => {
      byId(ids.minutesWrap).hidden = mode.value !== 'timeout';
    });
    byId(ids.form).addEventListener('submit', (event) => {
      event.preventDefault();
      const domain = normalizeDomain(domainField.value);
      if (!domain) {
        domainField.setAttribute('aria-invalid', 'true');
        showRuleError(list, t('siteInvalid'));
        domainField.focus();
        return;
      }
      domainField.removeAttribute('aria-invalid');
      showRuleError(list, '');
      const rule = { domain, mode: mode.value };
      if (mode.value === 'timeout') rule.timeoutMin = Math.min(MAX_TIMEOUT_MIN, Math.max(MIN_TIMEOUT_MIN, readNumber(minutes) ?? 60));
      change((s) => {
        s[list.key] = s[list.key].filter((r) => r.domain !== domain).concat(rule);
        return s;
      }).then(() => {
        domainField.value = '';
      });
    });
    domainField.addEventListener('input', () => {
      domainField.removeAttribute('aria-invalid');
      showRuleError(list, '');
    });
  }
}

// --- CSV: Export und Import je Liste (Format in rulescsv.js) ----------------------------------------

const MAX_SKIPPED_SHOWN = 5;
const panelTimers = {};

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Datei wird über einen Download-Link gespeichert (braucht keine Berechtigung „downloads“)
function exportList(list) {
  const csv = rulesToCsv(settings[list.key], {
    header: [t('csvHeaderDomain'), t('siteModeLabel'), t('csvHeaderMinutes')],
    mode: (mode) => t(mode === 'timeout' ? 'siteModeTimeout' : list.baseLabel),
  });
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = el('a', { href: url, download: `ram-optimizer-${t(list.fileName)}-${today()}.csv`, hidden: true });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function hideCsvPanel(list) {
  clearTimeout(panelTimers[list.key]);
  const panel = byId(list.ids.panel);
  panel.hidden = true;
  panel.replaceChildren();
}

function showCsvPanel(list, content, actions) {
  clearTimeout(panelTimers[list.key]);
  const panel = byId(list.ids.panel);
  panel.replaceChildren(...content, el('div', { class: 'csv-actions' }, actions));
  panel.hidden = false;
}

function csvButton(textKey, titleKey, onclick, primary = false) {
  return el('button', {
    class: `btn small${primary ? ' primary' : ''}`, type: 'button', title: titleKey ? t(titleKey) : null, text: t(textKey), onclick,
  });
}

function skipText({ line, reason, value }) {
  const shown = value.length > 40 ? `${value.slice(0, 39)}…` : value || '–';
  if (reason === 'domain') return t('csvSkipDomain', [String(line), shown]);
  if (reason === 'mode') return t('csvSkipMode', [String(line), shown]);
  return t('csvSkipMinutes', [String(line)]);
}

// Nach dem Einlesen: Zusammenfassung und die Wahl zwischen Hinzufügen und Ersetzen
function offerImport(list, fileName, { rules, skipped }) {
  const content = [el('p', { class: 'csv-title', text: t('csvSummary', [fileName, String(rules.length)]) })];
  if (skipped.length) {
    const items = skipped.slice(0, MAX_SKIPPED_SHOWN).map((entry) => el('li', { text: skipText(entry) }));
    if (skipped.length > MAX_SKIPPED_SHOWN) items.push(el('li', { text: t('csvSkipMore', [String(skipped.length - MAX_SKIPPED_SHOWN)]) }));
    content.push(el('p', { class: 'csv-note', text: t('csvSkipped', [String(skipped.length)]) }), el('ul', { class: 'csv-skipped' }, items));
  }
  if (!rules.length) {
    showCsvPanel(list, content, [csvButton('csvClose', null, () => hideCsvPanel(list))]);
    return;
  }
  const incoming = new Set(rules.map((rule) => rule.domain));
  const dropped = settings[list.key].filter((rule) => !incoming.has(rule.domain)).length;
  if (dropped) content.push(el('p', { class: 'csv-note', text: t('csvReplaceHint', [String(dropped)]) }));
  showCsvPanel(list, content, [
    csvButton('csvMerge', 'csvMergeTitle', () => applyImport(list, rules, 'merge'), true),
    csvButton('csvReplace', 'csvReplaceTitle', () => applyImport(list, rules, 'replace')),
    csvButton('confirmCancel', null, () => hideCsvPanel(list)),
  ]);
  byId(list.ids.panel).querySelector('button').focus();
}

async function applyImport(list, rules, how) {
  const before = new Map(settings[list.key].map((rule) => [rule.domain, JSON.stringify(rule)]));
  const fresh = rules.filter((rule) => !before.has(rule.domain)).length;
  const changed = rules.filter((rule) => before.has(rule.domain) && before.get(rule.domain) !== JSON.stringify(rule)).length;
  const incoming = new Set(rules.map((rule) => rule.domain));
  await change((s) => {
    s[list.key] = how === 'replace' ? rules : s[list.key].filter((rule) => !incoming.has(rule.domain)).concat(rules);
    return s;
  });
  const text = how === 'replace' ? t('csvReplaced', [String(settings[list.key].length)]) : t('csvMerged', [String(fresh), String(changed)]);
  showCsvPanel(list, [el('p', { class: 'csv-title', text })], [csvButton('csvClose', null, () => hideCsvPanel(list))]);
  panelTimers[list.key] = setTimeout(() => hideCsvPanel(list), 8000);
}

async function readImport(list, file) {
  try {
    offerImport(list, file.name, parseRulesCsv(decodeCsv(new Uint8Array(await file.arrayBuffer())), list.base));
  } catch {
    showCsvPanel(list, [el('p', { class: 'csv-title', text: t('csvReadError') })], [csvButton('csvClose', null, () => hideCsvPanel(list))]);
  }
}

function bindCsv() {
  for (const list of LISTS) {
    const input = byId(list.ids.file);
    byId(list.ids.exportButton).addEventListener('click', () => exportList(list));
    byId(list.ids.importButton).addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const [file] = input.files;
      input.value = ''; // dieselbe Datei noch einmal wählen löst sonst kein „change“ aus
      if (file) readImport(list, file);
    });
  }
}

// Modus: welche Liste gilt – Karte und Navigationspunkt der anderen Liste ausblenden
function renderSleepMode() {
  const listed = settings.sleepMode === 'listed';
  for (const radio of document.querySelectorAll('input[name=sleepMode]')) radio.checked = radio.value === settings.sleepMode;
  byId('sites').hidden = listed;
  byId('include').hidden = !listed;
  document.querySelector('.nav a[href="#sites"]').hidden = listed;
  document.querySelector('.nav a[href="#include"]').hidden = !listed;
}

// --- Bindung der festen Felder ---------------------------------------------------------------------

function bindSettings() {
  for (const input of document.querySelectorAll('input[type=checkbox][data-setting]')) {
    if (input.dataset.permission) continue;
    input.addEventListener('change', () => save({ [input.dataset.setting]: input.checked }));
  }
  for (const input of document.querySelectorAll('input[type=number][data-setting]')) {
    bindNumber(input, (n) => save({ [input.dataset.setting]: n }), () => settings[input.dataset.setting]);
  }

  // Entladen: Auswahl + eigener Wert
  const select = byId('timeout-preset');
  select.append(
    ...TIMEOUT_PRESETS.map((min) => el('option', { value: String(min), text: formatDuration(min * 60000) })),
    el('option', { value: '0', text: t('timeoutNever') }),
    el('option', { value: 'custom', text: t('timeoutCustom') }),
  );
  select.addEventListener('change', () => {
    if (select.value === 'custom') {
      customTimeout = true;
      render();
      byId('timeout-custom').focus();
      return;
    }
    customTimeout = false;
    save({ timeoutMin: Number(select.value) });
  });

  // Eigener Wert in Minuten oder Stunden; gespeichert wird in Minuten, erst beim Verlassen des Feldes / Enter.
  const customInput = byId('timeout-custom');
  customInput.addEventListener('change', () => {
    const raw = customInput.value.trim().replace(',', '.');
    const amount = raw === '' ? NaN : Number(raw);
    if (!Number.isFinite(amount)) {
      customInput.value = timeoutAmount(settings.timeoutMin, timeoutUnit); // leer gelassen: gespeicherten Wert zeigen
      return;
    }
    const minutes = Math.min(MAX_TIMEOUT_MIN, Math.max(MIN_TIMEOUT_MIN, Math.round(amount * UNIT_FACTOR[timeoutUnit])));
    customInput.value = timeoutAmount(minutes, timeoutUnit);
    save({ timeoutMin: minutes });
  });
  // Einheit wechseln rechnet nur die Anzeige um (3 Std. ↔ 180 Min.) und speichert nichts: sonst würde aus
  // "3 Stunden" kurz "3 Minuten" und Tabs würden sofort entladen.
  const unitSelect = byId('timeout-unit');
  unitSelect.addEventListener('change', () => {
    timeoutUnit = unitSelect.value;
    renderTimeout(true);
  });

  // Tabgruppe: die Berechtigung wird beim Einschalten angefragt (als erste Anweisung im Klick-Handler).
  const group = byId('s-markGroup');
  group.addEventListener('click', () => {
    if (!group.checked) {
      save({ markGroup: false });
      return;
    }
    const request = browser.permissions.request({ permissions: ['tabGroups'] });
    request
      .then((granted) => {
        groupPermission = granted;
        return save({ markGroup: granted });
      })
      .catch(() => {
        group.checked = false;
      });
  });

  for (const swatch of document.querySelectorAll('.swatch[data-color]')) {
    swatch.addEventListener('click', () => save({ markColor: swatch.dataset.color }));
  }
  byId('color-custom').addEventListener('change', (event) => save({ markColor: event.target.value }));

  for (const radio of document.querySelectorAll('input[name=sleepMode]')) {
    radio.addEventListener('change', () => {
      if (radio.checked) save({ sleepMode: radio.value });
    });
  }
  for (const radio of document.querySelectorAll('input[name=actionClick]')) {
    radio.addEventListener('change', () => {
      if (radio.checked) save({ actionClick: radio.value });
    });
  }

  // Zugriff auf Webseiten: Nutzergeste, deshalb request als erste Anweisung
  byId('btn-access').addEventListener('click', () => {
    const request = browser.permissions.request(ALL_URLS);
    request
      .then(async (granted) => {
        if (granted) await send('injectAll');
        await refreshPermissions();
      })
      .catch(() => {});
  });

  byId('btn-sidebar').addEventListener('click', () => {
    const opened = browser.sidebarAction.open();
    opened.then(() => showSidebarError('')).catch(() => showSidebarError(t('sidebarOpenFailed')));
  });

  byId('btn-copy').addEventListener('click', copyCss);
}

function showSidebarError(text) {
  const box = byId('sidebar-error');
  box.textContent = text;
  box.hidden = !text;
}

async function copyCss() {
  const text = byId('frame-css').textContent;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const range = document.createRange();
    range.selectNodeContents(byId('frame-css'));
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand('copy');
  }
  const label = byId('copy-label');
  label.textContent = t('frameCopied');
  setTimeout(() => {
    label.textContent = t('frameCopy');
  }, 1800);
}

// --- about:-Seiten: Kopier-Links (Firefox lässt Addons sie nicht öffnen, siehe aboutlinks.js) ---------

const noteTimers = new WeakMap();

// Kopiert kurzen Text; ohne Clipboard-API über ein unsichtbares Textfeld. Der Fokus bleibt, wo er war.
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const focused = document.activeElement;
    const area = el('textarea', { class: 'copy-buffer', readonly: true, 'aria-hidden': 'true', tabindex: '-1' });
    area.value = text;
    document.body.append(area);
    area.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    area.remove();
    focused?.focus();
    return copied;
  }
}

function aboutLink(page) {
  return el(
    'button',
    { class: 'about-link', type: 'button', title: t('aboutCopyTitle'), onclick: (event) => copyAboutPage(page, event.currentTarget) },
    page,
    icon('copy', 12),
  );
}

// Rückmeldung am Ende des Absatzes, verschwindet nach ein paar Sekunden.
async function copyAboutPage(page, link) {
  const copied = await copyText(page);
  const box = link.closest('p, li') || link.parentElement;
  let note = box.querySelector('.copy-note');
  if (!note) {
    note = el('span', { class: 'copy-note', role: 'status' });
    box.append(note);
  }
  note.textContent = t(copied ? 'aboutCopied' : 'aboutCopyFailed');
  note.classList.toggle('failed', !copied);
  clearTimeout(noteTimers.get(note));
  noteTimers.set(note, setTimeout(() => note.remove(), 4000));
}

// --- Berechtigungen, Tastenkürzel, Navigation --------------------------------------------------------

async function refreshPermissions() {
  [hostAccess, groupPermission] = await Promise.all([
    browser.permissions.contains(ALL_URLS).catch(() => false),
    browser.permissions.contains({ permissions: ['tabGroups'] }).catch(() => false),
  ]);
  render();
}

async function renderShortcuts() {
  const list = byId('shortcuts');
  let commands = [];
  try {
    commands = await browser.commands.getAll();
  } catch {
    commands = [];
  }
  list.replaceChildren(
    ...commands
      .filter((command) => command.description)
      .map((command) => {
        const keys = command.shortcut
          ? el('span', { class: 'keys' }, command.shortcut.split('+').map((key) => el('kbd', { text: key })))
          : el('span', { class: 'muted', text: t('shortcutNone') });
        return el('li', {}, el('span', { text: command.description }), keys);
      }),
  );
  const canOpen = typeof browser.commands.openShortcutSettings === 'function';
  const button = byId('btn-shortcuts');
  button.hidden = !canOpen;
  byId('shortcuts-howto').hidden = canOpen;
  if (canOpen && !button.dataset.bound) {
    button.dataset.bound = '1';
    // Nutzergeste: Aufruf als erste Anweisung im Klick-Handler
    button.addEventListener('click', () => {
      browser.commands.openShortcutSettings().catch(() => {});
    });
  }
}

function bindNav() {
  const links = [...document.querySelectorAll('.nav a')];
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        for (const link of links) link.classList.toggle('current', link.getAttribute('href') === `#${entry.target.id}`);
      }
    },
    { rootMargin: '-20% 0px -70% 0px' },
  );
  for (const section of document.querySelectorAll('.content > section')) observer.observe(section);
}

async function init() {
  localizePage();
  linkAboutPages(document.querySelector('.content'), aboutLink);
  settings = await loadSettings();
  bindSettings();
  bindAddRule();
  bindCsv();
  bindNav();
  render();
  await Promise.all([refreshPermissions(), renderShortcuts()]);

  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[SETTINGS_KEY]) {
      settings = normalizeSettings(changes[SETTINGS_KEY].newValue);
      render();
    }
  });
  browser.permissions.onAdded.addListener(() => refreshPermissions());
  browser.permissions.onRemoved.addListener(() => refreshPermissions());
}

init();
