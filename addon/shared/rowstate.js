// Was die Oberfläche zu einem Tab in Worten sagt: rein (ohne Browser-APIs), wird von Übersicht und Seitenleiste
// gemeinsam genutzt und in Node getestet. Die Texte selbst setzt page.js (stateText) über _locales zusammen.

import { REASONS } from '../background/policy.js';

const cap = (word) => word[0].toUpperCase() + word.slice(1);

// Alle Schlüssel dieses Moduls – der Locale-Test prüft, dass jeder in de und en existiert.
export const STATE_KEYS = Object.freeze({
  unloaded: 'stateUnloaded',
  countdown: 'stateCountdown',
  soon: 'stateSoon',
  noLimit: 'stateNoLimit',
  afterPrefix: 'stateAfterPrefix',
  ...Object.fromEntries(REASONS.map((reason) => [reason, `reason${cap(reason)}`])),
});

// Gründe, die einen Tab wirklich schützen (grün/Schild); die übrigen sind vorübergehend (grau).
const PROTECTING = new Set(['manual', 'site', 'pinned', 'dirty', 'sharing', 'audible']);

function outcome(reason, remainingMs, noLimit, elapsedMs) {
  if (reason) return { tone: PROTECTING.has(reason) ? 'protected' : 'info', kind: reason, key: STATE_KEYS[reason] };
  if (noLimit) return { tone: 'timer', kind: 'noLimit', key: STATE_KEYS.noLimit };
  if (typeof remainingMs !== 'number') return { tone: 'timer', kind: 'none', key: null };
  const left = remainingMs - elapsedMs;
  if (left <= 0) return { tone: 'timer', kind: 'soon', key: STATE_KEYS.soon };
  return { tone: 'timer', kind: 'countdown', key: STATE_KEYS.countdown, ms: left };
}

// row = Zeile aus der Antwort auf "overview"; elapsedMs = Zeit seit dem Abruf (lässt den Countdown weiterlaufen).
// Ergebnis: { tone: 'unloaded'|'protected'|'info'|'timer', kind, key, ms?, afterLeaving }
export function describeRow(row, elapsedMs = 0) {
  if (row.discarded) return { tone: 'unloaded', kind: 'unloaded', key: STATE_KEYS.unloaded, afterLeaving: false };
  // Aktiver Tab: "sichtbar" sagt wenig – wichtiger ist, was nach dem Verlassen gilt.
  if (row.active && row.after) {
    return { ...outcome(row.after.reason, row.after.remainingMs, row.after.noLimit, 0), afterLeaving: true };
  }
  return { ...outcome(row.reason, row.remainingMs, row.noLimit, elapsedMs), afterLeaving: false };
}

// Dauerhaft geschützt (von Hand oder per Ausnahmeliste): bestimmt Schild und Rahmen.
export function isKept(row) {
  return !!(row.manual || row.siteNever);
}
