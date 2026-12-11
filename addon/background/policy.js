// Reine Entscheidungslogik ohne Browser-APIs. Wird im Hintergrund, in den Seiten des Addons
// und in den Tests (Node) verwendet.

export const MIN_TIMEOUT_MIN = 1;
export const MAX_TIMEOUT_MIN = 7 * 24 * 60;
export const SPLIT_VIEW_NONE = -1;

export const REASONS = Object.freeze([
  'paused',
  'visible',
  'loading',
  'manual',
  'site', // Modus "Alle Tabs": Ausnahmeliste "immer aktiv halten"
  'notListed', // Modus "Nur Einschlussliste": Seite steht nicht auf der Einschlussliste
  'dirty',
  'sharing',
  'audible',
  'pinned',
]);

// Macht aus einer Eingabe wie "https://www.Example.com/pfad" einen Listen-Eintrag ("example.com").
// Ein führendes "www." fällt weg – ein Eintrag gilt ohnehin für alle Subdomains (wie beim Schnellschalter) –,
// aber nur, wenn danach noch eine Domain mit Punkt bleibt: aus "www.de" wird nie "de".
// Liefert '' für alles, was keine brauchbare Domain ist.
export function normalizeDomain(input) {
  if (typeof input !== 'string') return '';
  let s = input.trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  s = s.split(/[/?#\\]/)[0];
  s = s.replace(/^[^@]*@/, '');
  s = s.replace(/^\*\./, '');
  s = s.replace(/^\.+/, '');
  s = s.replace(/:\d*$/, '');
  s = s.replace(/\.+$/, '');
  if (!s || /\s/.test(s)) return '';
  let host;
  try {
    host = new URL(`http://${s}`).hostname;
  } catch {
    return '';
  }
  if (!host || host.startsWith('.') || host.includes('..') || !/^[a-z0-9.-]+$/.test(host)) return '';
  if (host.startsWith('www.') && host.slice(4).includes('.')) host = host.slice(4);
  return host;
}

export function hostnameOf(url) {
  if (typeof url !== 'string' || !url) return '';
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.hostname.toLowerCase() : '';
  } catch {
    return '';
  }
}

// Domain für "Diese Seite nie entladen": Hostname ohne führendes "www.".
export function siteDomainForUrl(url) {
  const host = hostnameOf(url);
  return host.startsWith('www.') ? host.slice(4) : host;
}

export function domainMatches(host, domain) {
  return !!host && !!domain && (host === domain || host.endsWith(`.${domain}`));
}

// Die spezifischste passende Regel gewinnt (längste Domain).
export function matchSiteRule(url, rules) {
  const host = hostnameOf(url);
  if (!host || !Array.isArray(rules)) return null;
  let best = null;
  for (const rule of rules) {
    if (rule && domainMatches(host, rule.domain) && (!best || rule.domain.length > best.domain.length)) {
      best = rule;
    }
  }
  return best;
}

export function isSiteNever(url, rules) {
  const rule = matchSiteRule(url, rules);
  return !!rule && rule.mode === 'never';
}

// Zwei Modi: "all" = alle Tabs schlafen ein, außer der Ausnahmeliste (siteRules); "listed" = nur Tabs von Seiten auf
// der Einschlussliste (includeRules). Jede Liste gilt nur in ihrem Modus, beide bleiben beim Umschalten erhalten.
export function isListedMode(settings) {
  return settings.sleepMode === 'listed';
}

// Ausnahmeliste "immer aktiv halten" – wirkt nur im Modus "Alle Tabs".
export function isSiteNeverFor(url, settings) {
  return !isListedMode(settings) && isSiteNever(url, settings.siteRules);
}

// Eintrag der Einschlussliste für diese Adresse – nur im Modus "Nur Einschlussliste", sonst null.
export function includeRuleFor(url, settings) {
  return isListedMode(settings) ? matchSiteRule(url, settings.includeRules) : null;
}

export function timeoutMinutesFor(tab, settings) {
  const rule = matchSiteRule(tab.url, isListedMode(settings) ? settings.includeRules : settings.siteRules);
  if (rule && rule.mode === 'timeout') return rule.timeoutMin;
  return settings.timeoutMin;
}

export function isSharing(tab) {
  const state = tab && tab.sharingState;
  return !!(state && (state.camera || state.microphone || state.screen));
}

export function isPaused(pause, now) {
  if (!pause) return false;
  if (pause.untilRestart) return true;
  return typeof pause.until === 'number' && pause.until > now;
}

function inSplitView(tab) {
  return typeof tab.splitViewId === 'number' && tab.splitViewId !== SPLIT_VIEW_NONE && tab.splitViewId >= 0;
}

// Split-View-Gruppen, in denen gerade ein Tab aktiv ist: beide Tabs sind dann sichtbar.
export function activeSplitViewIds(tabs) {
  const ids = new Set();
  for (const tab of tabs) {
    if (tab.active && inSplitView(tab)) ids.add(tab.splitViewId);
  }
  return ids;
}

// Zeitpunkt der letzten Nutzung: Firefox' lastAccessed oder unser eigener Wechsel-Zeitstempel.
export function lastUsed(tab, lastLeft) {
  const accessed = Number(tab.lastAccessed) || 0;
  const left = (lastLeft && Number(lastLeft[tab.id])) || 0;
  return Math.max(accessed, left);
}

// Warum ein geladener Tab gerade nicht entladen wird (erster zutreffender Grund) oder null.
export function protectionReason(tab, ctx) {
  const settings = ctx.settings;
  if (ctx.paused) return 'paused';
  if (tab.active) return 'visible';
  if (inSplitView(tab) && ctx.activeSplitViewIds && ctx.activeSplitViewIds.has(tab.splitViewId)) return 'visible';
  if (tab.status === 'loading') return 'loading';
  if (ctx.protectedIds && ctx.protectedIds.has(tab.id)) return 'manual';
  if (isListedMode(settings)) {
    if (!matchSiteRule(tab.url, settings.includeRules)) return 'notListed';
  } else if (isSiteNever(tab.url, settings.siteRules)) {
    return 'site';
  }
  if (settings.exceptDirty && ctx.dirtyIds && ctx.dirtyIds.has(tab.id)) return 'dirty';
  if (settings.exceptSharing && isSharing(tab)) return 'sharing';
  if (settings.exceptAudible && tab.audible) return 'audible';
  if (settings.exceptPinned && tab.pinned) return 'pinned';
  return null;
}

// Verbleibende Zeit bis zum Entladen in ms; Infinity, wenn es kein Zeitlimit gibt.
export function remainingMs(tab, ctx) {
  const minutes = timeoutMinutesFor(tab, ctx.settings);
  if (!minutes) return Infinity;
  const used = lastUsed(tab, ctx.lastLeft);
  if (!used) return minutes * 60000;
  return minutes * 60000 - Math.max(0, ctx.now - used);
}

export function describeTab(tab, ctx) {
  if (tab.discarded) return { reason: null, remaining: null };
  const reason = protectionReason(tab, ctx);
  return { reason, remaining: reason ? null : remainingMs(tab, ctx) };
}

// Was für den gerade angezeigten Tab gilt, sobald man ihn verlässt: der Schutzgrund ohne "sichtbar" bzw. die volle Zeit
// bis zum Entladen (Infinity ohne Zeitlimit). Für die Übersicht, denn beim aktiven Tab liefert describeTab immer "visible".
export function describeAfterLeaving(tab, ctx) {
  const reason = protectionReason({ ...tab, active: false }, { ...ctx, activeSplitViewIds: new Set() });
  if (reason) return { reason, remaining: null };
  const minutes = timeoutMinutesFor(tab, ctx.settings);
  return { reason: null, remaining: minutes ? minutes * 60000 : Infinity };
}

// Tabs, deren Zeit abgelaufen ist und die keinen Schutzgrund haben.
export function planUnloads(tabs, ctx) {
  if (ctx.paused) return [];
  const ids = [];
  for (const tab of tabs) {
    if (tab.discarded || protectionReason(tab, ctx)) continue;
    if (remainingMs(tab, ctx) <= 0) ids.push(tab.id);
  }
  return ids;
}

// "Alle anderen entladen": ohne Zeitlimit und auch während einer Pause, aber mit allen Schutzgründen – im Modus
// "Nur Einschlussliste" also nur Tabs von der Liste.
export function manualUnloadCandidates(tabs, ctx, keepTabId) {
  const unpaused = { ...ctx, paused: false };
  return tabs
    .filter((tab) => tab.id !== keepTabId && !tab.discarded && !protectionReason(tab, unpaused))
    .map((tab) => tab.id);
}

// Tabs, die auch Firefox' eigenes Entladen (bei Speichermangel) nicht treffen soll.
export function wantsNoAutoDiscard(tab, ctx) {
  const settings = ctx.settings;
  if (ctx.protectedIds && ctx.protectedIds.has(tab.id)) return true;
  if (isSiteNeverFor(tab.url, settings)) return true;
  return !!(settings.exceptDirty && ctx.dirtyIds && ctx.dirtyIds.has(tab.id));
}

export function splitDuration(ms) {
  const total = Math.max(0, Math.ceil((Number(ms) || 0) / 60000));
  return { hours: Math.floor(total / 60), minutes: total % 60 };
}

// --- Markierung geschützter Tabs -----------------------------------------------------------

export const TITLE_PREFIX = '\u25CF ';
export const FRAME_HOOK = '\u2060'; // unsichtbares Zeichen, an dem userChrome.css markierte Tabs erkennt
export const GROUP_COLORS = Object.freeze(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']);

// Markiert werden dauerhaft geschützte Tabs: von Hand geschützt oder Ausnahmeliste "immer aktiv halten"
// (nur im Modus "Alle Tabs" – im Modus "Nur Einschlussliste" bleiben ohnehin alle anderen Tabs aktiv).
export function isMarked(tab, settings, protectedIds) {
  return !!(protectedIds && protectedIds.has(tab.id)) || isSiteNeverFor(tab.url, settings);
}

// Was das Content-Script an einem markierten Tab tun soll; null, wenn nichts davon eingeschaltet ist.
export function markerConfig(settings) {
  const config = {
    ring: !!settings.markRing,
    dot: !!settings.markDot,
    prefix: !!settings.markPrefix,
    hook: !!settings.markFrame,
  };
  return config.ring || config.dot || config.prefix || config.hook ? config : null;
}

export function stripTitleMarkers(title) {
  let s = String(title ?? '');
  if (s.startsWith(FRAME_HOOK)) s = s.slice(FRAME_HOOK.length);
  if (s.startsWith(TITLE_PREFIX)) s = s.slice(TITLE_PREFIX.length);
  return s;
}

export function markedTitle(title, config) {
  const plain = stripTitleMarkers(title);
  if (!plain || !config) return plain;
  return (config.hook ? FRAME_HOOK : '') + (config.prefix ? TITLE_PREFIX : '') + plain;
}

function hexToRgb(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!match) return null;
  const n = parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Mischt zwei Farben; weightA = Anteil von a (0..1).
export function mixHex(a, b, weightA) {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  if (!x || !y) return a;
  const w = Math.min(1, Math.max(0, weightA));
  return `#${x.map((v, i) => Math.round(v * w + y[i] * (1 - w)).toString(16).padStart(2, '0')).join('')}`;
}

// Firefox-Tabgruppen kennen nur feste Farben: die zur Akzentfarbe passendste wählen.
export function nearestGroupColor(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 'green';
  const [r, g, b] = rgb.map((v) => v / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (max === 0 || d / max < 0.2) return 'grey';
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  if (h < 15 || h >= 345) return 'red';
  if (h < 45) return 'orange';
  if (h < 70) return 'yellow';
  if (h < 165) return 'green';
  if (h < 195) return 'cyan';
  if (h < 255) return 'blue';
  if (h < 290) return 'purple';
  return 'pink';
}

// Hosts, deren Bilder der Hintergrund für das Logo abrufen darf: keine lokalen/privaten Adressen,
// damit eine Webseite das Addon nicht als Umweg ins lokale Netz benutzen kann.
export function isPublicHost(host) {
  const h = String(host ?? '').toLowerCase();
  if (!h || !h.includes('.') || h.startsWith('[')) return false;
  if (/(^|\.)(localhost|local|internal|lan|home|corp|intranet)$/.test(h)) return false;
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ip) {
    const a = Number(ip[1]);
    const b = Number(ip[2]);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
  }
  return true;
}

export function isAllowedIconUrl(iconUrl, pageUrl) {
  if (typeof iconUrl !== 'string' || !iconUrl) return false;
  if (iconUrl.startsWith('data:image/')) return iconUrl.length < 2_000_000;
  let icon;
  try {
    icon = new URL(iconUrl);
  } catch {
    return false;
  }
  if (icon.protocol !== 'https:' && icon.protocol !== 'http:') return false;
  if (hostnameOf(pageUrl) === icon.hostname) return true; // Symbol vom selben Host wie die Seite
  return isPublicHost(icon.hostname);
}

// --- Zusatzfunktionen ----------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

// Höchstzahl geladener Tabs: zählt geladene, nicht geschützte Hintergrund-Tabs; über der Grenze werden
// die am längsten ungenutzten entladen. alreadyChosen: Tabs, die schon wegen Zeitablauf entladen werden.
export function planMaxLoaded(tabs, ctx, max, alreadyChosen = new Set()) {
  if (!max || max < 1 || ctx.paused) return [];
  const free = tabs.filter((tab) => !tab.discarded && !alreadyChosen.has(tab.id) && !protectionReason(tab, ctx));
  if (free.length <= max) return [];
  free.sort((a, b) => lastUsed(a, ctx.lastLeft) - lastUsed(b, ctx.lastLeft));
  return free.slice(0, free.length - max).map((tab) => tab.id);
}

// Leerlauf-Neuladen: dauerhaft geschützte, geladene Hintergrund-Tabs ohne Ton, Freigabe oder Eingaben,
// die seit mindestens minHours nicht mehr neu geladen wurden (ohne Eintrag zählt der Sitzungsbeginn).
export function idleReloadCandidates(tabs, ctx, lastReload, minHours, sessionStart = 0) {
  const minMs = minHours * 60 * 60 * 1000;
  return tabs
    .filter((tab) => {
      if (tab.discarded || tab.active || tab.status === 'loading') return false;
      if (inSplitView(tab) && ctx.activeSplitViewIds && ctx.activeSplitViewIds.has(tab.splitViewId)) return false;
      if (!isMarked(tab, ctx.settings, ctx.protectedIds)) return false;
      if (tab.audible || isSharing(tab) || (ctx.dirtyIds && ctx.dirtyIds.has(tab.id))) return false;
      const last = Number(lastReload && lastReload[tab.id]) || sessionStart || 0;
      return ctx.now - last >= minMs;
    })
    .map((tab) => tab.id);
}

export function uptimeDays(sessionStart, now) {
  return Math.max(0, Math.floor((now - sessionStart) / DAY_MS));
}

// Neustart-Erinnerung: nach "days" Tagen Laufzeit, höchstens einmal pro Tag.
export function restartReminderDue({ sessionStart, lastReminder, now, days }) {
  if (!sessionStart || !days) return false;
  if (now - sessionStart < days * DAY_MS) return false;
  return !lastReminder || now - lastReminder >= DAY_MS;
}

// Frühester Zeitpunkt, an dem restartReminderDue wahr wird (null ohne Sitzungsbeginn oder Tage).
export function nextReminderAt({ sessionStart, lastReminder, days }) {
  if (!sessionStart || !days) return null;
  const first = sessionStart + days * DAY_MS;
  return lastReminder ? Math.max(first, lastReminder + DAY_MS) : first;
}

// --- Takt: wann der nächste Durchlauf nötig ist --------------------------------------------------

export const TICK_SAFETY_MS = 60 * 60000; // spätestens stündlich nachsehen – falls Firefox ein Ereignis nicht meldet
export const TICK_MIN_GAP_MS = 60000; // höchstens ein Durchlauf pro Minute (wie früher der feste Takt)
export const TICK_MARGIN_MS = 1000; // knapp nach dem Fälligkeitszeitpunkt aufwachen, nicht knapp davor

// Statt jede Minute aufzuwachen, plant das Addon den nächsten Durchlauf genau dann, wenn etwas mit der Zeit
// fällig wird: die Zeit eines ungeschützten geladenen Tabs läuft ab, eine Pause endet, die Höchstzahl ist
// überschritten (sofort), die Neustart-Erinnerung steht an, oder einer der ersten Durchläufe nach dem Start
// (startupPending). Was einen Tab sonst entladbar macht – Tab verlassen, Ton aus, Freigabe beendet, Eingaben
// gespeichert, Schutz aufgehoben, Einstellungen geändert – meldet Firefox als Ereignis; dann wird neu geplant.
// Ergebnis: Zeitstempel (ms), spätestens now + TICK_SAFETY_MS.
export function nextTickAt(tabs, ctx, { reminderAt = null, startupPending = false, lastTickAt = 0 } = {}) {
  const now = ctx.now;
  const last = Number(lastTickAt) || 0;
  // War etwas schon beim letzten Durchlauf fällig und ist es immer noch (z. B. Entladen schlug fehl), dann frühestens
  // eine Minute danach erneut – kein Dauerfeuer. Erst nach dem letzten Durchlauf fällig Gewordenes läuft pünktlich.
  const at = (dueAt) => (dueAt <= last ? last + TICK_MIN_GAP_MS : Math.max(dueAt, now) + TICK_MARGIN_MS);
  const due = [];
  if (startupPending) due.push(now + TICK_MIN_GAP_MS);
  if (reminderAt) due.push(at(reminderAt));
  if (ctx.paused) {
    const until = ctx.pause && !ctx.pause.untilRestart ? Number(ctx.pause.until) || 0 : 0;
    if (until > now) due.push(until + TICK_MARGIN_MS);
  } else {
    for (const tab of tabs) {
      if (tab.discarded || protectionReason(tab, ctx)) continue;
      const remaining = remainingMs(tab, ctx);
      if (Number.isFinite(remaining)) due.push(at(now + remaining));
    }
    // Seit wann die Höchstzahl überschritten ist, ist unbekannt: sofort, aber höchstens einmal pro Minute.
    const { maxLoadedEnabled, maxLoaded } = ctx.settings;
    if (maxLoadedEnabled && planMaxLoaded(tabs, ctx, maxLoaded).length) due.push(Math.max(now, last + TICK_MIN_GAP_MS));
  }
  const latest = now + TICK_SAFETY_MS;
  const next = due.length ? Math.min(...due) : latest;
  return Math.min(Math.max(next, now + TICK_MARGIN_MS), latest);
}
