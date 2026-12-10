// Prüft die Übersetzungen: de und en haben dieselben Schlüssel und Platzhalter, und jeder Schlüssel, den
// HTML oder JavaScript der Addon-Seiten verwenden, existiert.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { STATE_KEYS } from '../addon/shared/rowstate.js';

const addon = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'addon');
const load = (lang) => JSON.parse(fs.readFileSync(path.join(addon, '_locales', lang, 'messages.json'), 'utf8'));
const de = load('de');
const en = load('en');

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === '_locales' ? [] : walk(full);
    return /\.(html|js)$/.test(entry.name) ? [full] : [];
  });
}

// Schlüssel, die im Quelltext vorkommen: data-i18n*="…", t('…'), t("…"), __MSG_…__.
function usedKeys() {
  const keys = new Map();
  const note = (key, file) => keys.set(key, [...(keys.get(key) || []), path.relative(addon, file)]);
  for (const file of [...walk(addon), path.join(addon, 'manifest.json')]) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/data-i18n(?:-[a-z-]+)?="([A-Za-z0-9_]+)"/g)) note(m[1], file);
    for (const m of text.matchAll(/\bt\(\s*['"]([A-Za-z0-9_]+)['"]/g)) note(m[1], file);
    for (const m of text.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) note(m[1], file);
  }
  return keys;
}

const placeholdersOf = (entry) => Object.keys(entry.placeholders || {}).sort().join(',');
const usedPlaceholders = (entry) => [...entry.message.matchAll(/\$([A-Za-z0-9_@]+)\$/g)].map((m) => m[1].toLowerCase()).sort().join(',');

describe('locales', () => {
  it('de and en define the same keys', () => {
    assert.deepEqual(Object.keys(de).sort(), Object.keys(en).sort());
  });

  it('declares the same placeholders in both languages and uses only declared ones', () => {
    for (const key of Object.keys(de)) {
      assert.equal(placeholdersOf(de[key]), placeholdersOf(en[key]), `Platzhalter von ${key}`);
      for (const lang of [de, en]) {
        const declared = Object.keys(lang[key].placeholders || {}).sort().join(',');
        assert.equal(usedPlaceholders(lang[key]), declared, `Platzhalter im Text von ${key}`);
      }
    }
  });

  it('has a non-empty message for every key', () => {
    for (const lang of [de, en]) for (const [key, entry] of Object.entries(lang)) assert.ok(entry.message, key);
  });

  it('defines every key used by the pages, the manifest and rowstate.js', () => {
    const missing = [];
    for (const [key, files] of usedKeys()) if (!(key in de) || !(key in en)) missing.push(`${key} (${files.join(', ')})`);
    for (const key of Object.values(STATE_KEYS)) if (!(key in de) || !(key in en)) missing.push(`${key} (rowstate.js)`);
    assert.deepEqual(missing, []);
  });
});
