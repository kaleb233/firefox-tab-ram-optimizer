// CSV-Export und -Import der Ausnahme- und der Einschlussliste.
// Format für Excel: Semikolon als Trennzeichen (deutsches Excel öffnet die Datei per Doppelklick in Spalten),
// UTF-8 mit BOM (damit Excel Umlaute richtig liest), Zeilenende CRLF, Spalten Domain;Verhalten;Minuten.
// Bewusst KEINE Zeile „sep=;“: steht sie da, übergeht Excel die BOM.
// Der Import nimmt es großzügig: UTF-8 oder Windows-1252 (so speichert Excel „CSV (Trennzeichen-getrennt)“),
// Trennzeichen ; , oder Tab, Kopfzeile nach Belieben, Verhalten auf Deutsch, Englisch oder als Schlüssel,
// auch nur eine Spalte mit Domains. Ungültige Zeilen werden übersprungen und mit Zeilennummer gemeldet.

import { MAX_TIMEOUT_MIN, MIN_TIMEOUT_MIN, normalizeDomain } from '../background/policy.js';

const BOM = '﻿';
const SEP = ';';

// Verhalten: Texte der Auswahllisten in beiden Sprachen und die internen Schlüssel (klein geschrieben)
export const MODE_ALIASES = {
  never: ['never', 'immer aktiv halten', 'immer aktiv', 'always keep active', 'keep active', 'always active'],
  default: ['default', 'standardzeit', 'standard', 'default time'],
  timeout: ['timeout', 'eigenes zeitlimit', 'zeitlimit', 'own time limit', 'custom time limit', 'time limit'],
};
// Erste Zelle einer Kopfzeile
const HEADER_WORDS = new Set(['domain', 'domains', 'domäne', 'seite', 'seiten', 'website', 'webseite', 'site', 'host', 'adresse', 'url']);

const squash = (text) => String(text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

// '' = leer, null = unbekannt, sonst 'never' | 'default' | 'timeout'
export function modeOf(text) {
  const key = squash(text);
  if (!key) return '';
  for (const [mode, words] of Object.entries(MODE_ALIASES)) if (words.includes(key)) return mode;
  return null;
}

// null = leer, NaN = ungültig, sonst ganze Minuten (mindestens 1, höchstens 7 Tage)
export function minutesOf(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const match = /^(\d+(?:[.,]\d+)?)\s*(?:min\.?|minuten|minutes?)?$/i.exec(raw);
  if (!match) return NaN;
  const n = Math.round(Number(match[1].replace(',', '.')));
  return n < MIN_TIMEOUT_MIN ? NaN : Math.min(MAX_TIMEOUT_MIN, n);
}

function quote(value) {
  const text = String(value ?? '');
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// labels: { header: [Domain, Verhalten, Minuten], mode: (mode) => Text wie in der Auswahlliste }
export function rulesToCsv(rules, labels) {
  const rows = [
    labels.header,
    ...rules.map((rule) => [rule.domain, labels.mode(rule.mode), rule.mode === 'timeout' ? rule.timeoutMin : '']),
  ];
  return BOM + rows.map((cells) => cells.map(quote).join(SEP)).join('\r\n') + '\r\n';
}

// Dateiinhalt als Text: UTF-8 (eine BOM fällt dabei weg), sonst Windows-1252
export function decodeCsv(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

// Datensätze aus Feldern; line = Zeile der Datei, in der der Datensatz beginnt (wie Excels Zeilennummer)
export function splitCsv(text, sep) {
  const rows = [];
  let cells = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  const endRow = () => {
    cells.push(field);
    rows.push({ line: start, cells });
    cells = [];
    field = '';
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        if (c === '\n') line++;
        field += c;
      }
    } else if (c === '"' && field === '') {
      quoted = true;
    } else if (c === sep) {
      cells.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      endRow();
      line++;
      start = line;
    } else {
      field += c;
    }
  }
  if (field !== '' || cells.length) endRow();
  return rows;
}

// Trennzeichen: aus einer Zeile „sep=;“ oder das häufigste von ; , Tab in der ersten Zeile mit Inhalt
function detectSeparator(text) {
  const first = text.split(/\r\n|\n|\r/).find((line) => line.trim() !== '') ?? '';
  const declared = /^sep=(.)\s*$/i.exec(first);
  if (declared) return { sep: declared[1], declared: true };
  let sep = SEP;
  let most = 0;
  for (const candidate of [';', ',', '\t']) {
    const count = first.split(candidate).length - 1;
    if (count > most) {
      sep = candidate;
      most = count;
    }
  }
  return { sep, declared: false };
}

// base: Grundfall der Liste – 'never' (Ausnahmeliste) oder 'default' (Einschlussliste).
// Liefert { rules, skipped: [{ line, reason: 'domain' | 'mode' | 'minutes', value }] };
// steht eine Domain mehrfach in der Datei, gilt die letzte Zeile.
export function parseRulesCsv(text, base) {
  const clean = String(text ?? '').replace(/^﻿/, '');
  const { sep, declared } = detectSeparator(clean);
  const byDomain = new Map();
  const skipped = [];
  let index = 0; // laufende Nummer der Zeilen mit Inhalt
  for (const { line, cells } of splitCsv(clean, sep)) {
    const values = cells.map((cell) => cell.trim());
    if (!values.some(Boolean)) continue; // leer, auch „;;“ aus Excel
    index++;
    if (declared && index === 1) continue; // „sep=;“
    if (index === (declared ? 2 : 1) && HEADER_WORDS.has(squash(values[0]))) continue; // Kopfzeile
    const [rawDomain = '', rawMode = '', rawMinutes = ''] = values;
    const domain = normalizeDomain(rawDomain);
    if (!domain) {
      skipped.push({ line, reason: 'domain', value: rawDomain });
      continue;
    }
    const mode = modeOf(rawMode);
    if (mode === null || (mode && mode !== base && mode !== 'timeout')) {
      skipped.push({ line, reason: 'mode', value: rawMode });
      continue;
    }
    const minutes = minutesOf(rawMinutes);
    const ownLimit = mode === 'timeout' || (mode === '' && minutes !== null);
    if (ownLimit && !Number.isFinite(minutes)) {
      skipped.push({ line, reason: 'minutes', value: rawMinutes });
      continue;
    }
    byDomain.set(domain, ownLimit ? { domain, mode: 'timeout', timeoutMin: minutes } : { domain, mode: base });
  }
  return { rules: [...byDomain.values()], skipped };
}
