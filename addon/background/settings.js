// Einstellungen: Standardwerte, Prüfung und Speichern in storage.local.

import { MAX_TIMEOUT_MIN, MIN_TIMEOUT_MIN, normalizeDomain } from './policy.js';

export const SETTINGS_KEY = 'settings';
// Version 2: Klick auf das Symbol öffnet standardmäßig die Übersicht (vorher: Schutz umschalten).
export const SETTINGS_VERSION = 2;

export const DEFAULT_SETTINGS = Object.freeze({
  version: SETTINGS_VERSION,
  timeoutMin: 30,
  exceptPinned: true,
  exceptAudible: true,
  exceptSharing: true,
  exceptDirty: true,
  // Was schläft ein: 'listed' = nur Tabs von Seiten auf der Einschlussliste (includeRules; Standard, greift
  // weniger ein), 'all' = alle Tabs außer der Ausnahmeliste (siteRules)
  sleepMode: 'listed',
  siteRules: [],
  // Neu installiert steht youtube.com auf der Einschlussliste.
  includeRules: Object.freeze([Object.freeze({ domain: 'youtube.com', mode: 'default' })]),
  actionClick: 'overview',
  overviewAllWindows: false,
  // Markierung geschützter Tabs
  markRing: true,
  markDot: false,
  markPrefix: false,
  markGroup: false,
  markTheme: false,
  markFrame: false,
  markColor: '#1a7f37',
  // Zusatzfunktionen
  maxLoadedEnabled: false,
  maxLoaded: 10,
  idleReloadEnabled: false,
  idleReloadMin: 30,
  idleReloadHours: 12,
  restartReminderEnabled: false,
  restartReminderDays: 3,
  restoreScroll: true, // Scrollposition über das Schlafen merken (pagestate.js)
  restoreVideo: true, // Videostelle über das Schlafen merken, bei YouTube auch per t=… in der Adresse
});

const BOOLEAN_KEYS = [
  'exceptPinned',
  'exceptAudible',
  'exceptSharing',
  'exceptDirty',
  'overviewAllWindows',
  'markRing',
  'markDot',
  'markPrefix',
  'markGroup',
  'markTheme',
  'markFrame',
  'maxLoadedEnabled',
  'idleReloadEnabled',
  'restartReminderEnabled',
  'restoreScroll',
  'restoreVideo',
];

// Zahlen-Einstellungen: [kleinster Wert, größter Wert]
const NUMBER_RANGES = {
  maxLoaded: [1, 500],
  idleReloadMin: [1, 1440],
  idleReloadHours: [1, 168],
  restartReminderDays: [1, 30],
};

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

// Liste von Domain-Einträgen: je Domain höchstens einer, sortiert; "timeout" trägt ein eigenes Zeitlimit,
// alles andere wird zum Grundfall der Liste (fallbackMode).
function normalizeRuleList(list, fallbackMode) {
  if (!Array.isArray(list)) return [];
  const byDomain = new Map();
  for (const raw of list) {
    const domain = normalizeDomain(raw && raw.domain);
    if (!domain) continue;
    const mode = raw.mode === 'timeout' ? 'timeout' : fallbackMode;
    const rule = { domain, mode };
    if (mode === 'timeout') rule.timeoutMin = clampInt(raw.timeoutMin, MIN_TIMEOUT_MIN, MAX_TIMEOUT_MIN, 60);
    byDomain.set(domain, rule);
  }
  return [...byDomain.values()].sort((a, b) => a.domain.localeCompare(b.domain));
}

// Ausnahmeliste (Modus "Alle Tabs"): "never" = immer aktiv halten, "timeout" = eigenes Zeitlimit.
export function normalizeRules(list) {
  return normalizeRuleList(list, 'never');
}

// Einschlussliste (Modus "Nur Einschlussliste"): "default" = Standardzeit, "timeout" = eigenes Zeitlimit.
export function normalizeIncludeRules(list) {
  return normalizeRuleList(list, 'default');
}

const SLEEP_MODES = ['listed', 'all'];

// Liefert immer vollständige, gültige Einstellungen – auch aus alten oder kaputten Daten.
export function normalizeSettings(raw) {
  // stored: es gibt gespeicherte Einstellungen. Sonst (frisch installiert) gelten die Standardwerte.
  const stored = raw !== null && typeof raw === 'object';
  const src = stored ? raw : {};
  const out = { ...DEFAULT_SETTINGS, siteRules: [], includeRules: [] };
  out.timeoutMin =
    Number(src.timeoutMin) === 0
      ? 0
      : clampInt(src.timeoutMin, MIN_TIMEOUT_MIN, MAX_TIMEOUT_MIN, DEFAULT_SETTINGS.timeoutMin);
  for (const key of BOOLEAN_KEYS) {
    if (typeof src[key] === 'boolean') out[key] = src[key];
  }
  for (const [key, [min, max]] of Object.entries(NUMBER_RANGES)) {
    out[key] = clampInt(src[key], min, max, DEFAULT_SETTINGS[key]);
  }
  // Bis Version 1 war "toggle" der Standard; auf Wunsch öffnet der Klick jetzt die Übersicht.
  const fromVersion = Number(src.version) || 0;
  out.actionClick = fromVersion >= 2 && src.actionClick === 'toggle' ? 'toggle' : 'overview';
  // Gespeichert, aber ohne Modus: Einstellungen aus der Zeit vor den zwei Modi – die behalten „Alle Tabs“
  // und eine leere Einschlussliste, statt still auf „Nur Einschlussliste“ umzuspringen.
  out.sleepMode = SLEEP_MODES.includes(src.sleepMode) ? src.sleepMode : stored ? 'all' : DEFAULT_SETTINGS.sleepMode;
  out.siteRules = normalizeRules(src.siteRules);
  out.includeRules = normalizeIncludeRules(stored ? src.includeRules : DEFAULT_SETTINGS.includeRules);
  out.markColor = /^#[0-9a-f]{6}$/i.test(String(src.markColor ?? '')) ? src.markColor.toLowerCase() : DEFAULT_SETTINGS.markColor;
  return out;
}

export async function loadSettings() {
  const data = await browser.storage.local.get(SETTINGS_KEY);
  return normalizeSettings(data[SETTINGS_KEY]);
}

// Speichervorgänge laufen nacheinander, damit sich schnelle Änderungen nicht gegenseitig überschreiben.
let writeQueue = Promise.resolve();
function serialWrite(task) {
  const run = writeQueue.then(task, task);
  writeQueue = run.catch(() => {});
  return run;
}

export function saveSettings(patch) {
  return serialWrite(async () => {
    const next = normalizeSettings({ ...(await loadSettings()), ...patch });
    await browser.storage.local.set({ [SETTINGS_KEY]: next });
    return next;
  });
}

// Ändert die Einstellungen über eine Funktion, die eine Kopie bekommt und zurückgibt.
export function updateSettings(change) {
  return serialWrite(async () => {
    const current = await loadSettings();
    const next = normalizeSettings(change(structuredClone(current)));
    await browser.storage.local.set({ [SETTINGS_KEY]: next });
    return next;
  });
}
