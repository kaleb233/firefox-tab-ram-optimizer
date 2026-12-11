import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { decodeCsv, minutesOf, modeOf, parseRulesCsv, rulesToCsv } from '../addon/options/rulescsv.js';

const TEXT = { never: 'Immer aktiv halten', default: 'Standardzeit', timeout: 'Eigenes Zeitlimit' };
const LABELS = { header: ['Domain', 'Verhalten', 'Minuten'], mode: (mode) => TEXT[mode] };
const SITES = [
  { domain: 'mail.beispiel.de', mode: 'never' },
  { domain: 'reddit.com', mode: 'timeout', timeoutMin: 10 },
];
const INCLUDES = [
  { domain: 'xn--mller-kva.de', mode: 'timeout', timeoutMin: 1440 },
  { domain: 'youtube.com', mode: 'default' },
];

describe('csv export', () => {
  it('writes BOM, semicolons, CRLF and minutes only for an own time limit', () => {
    assert.equal(
      rulesToCsv(SITES, LABELS),
      '﻿Domain;Verhalten;Minuten\r\nmail.beispiel.de;Immer aktiv halten;\r\nreddit.com;Eigenes Zeitlimit;10\r\n',
    );
  });

  it('writes only the header for an empty list', () => {
    assert.equal(rulesToCsv([], LABELS), '﻿Domain;Verhalten;Minuten\r\n');
  });

  it('quotes fields with separators or quotes', () => {
    const csv = rulesToCsv(SITES.slice(0, 1), { header: ['a;b', 'c"d', 'e'], mode: () => 'x' });
    assert.ok(csv.startsWith('﻿"a;b";"c""d";e\r\n'));
  });

  it('comes back unchanged through the import', () => {
    assert.deepEqual(parseRulesCsv(rulesToCsv(SITES, LABELS), 'never'), { rules: SITES, skipped: [] });
    assert.deepEqual(parseRulesCsv(rulesToCsv(INCLUDES, LABELS), 'default'), { rules: INCLUDES, skipped: [] });
  });
});

describe('csv import', () => {
  it('reads a plain column of domains, addresses and blank lines (without "www.")', () => {
    const { rules, skipped } = parseRulesCsv('youtube.com\r\nhttps://www.Example.com/pfad?x=1\r\n\r\n;;\r\n*.heise.de\nwww.youtube.com\n', 'default');
    assert.deepEqual(rules, [
      { domain: 'youtube.com', mode: 'default' },
      { domain: 'example.com', mode: 'default' },
      { domain: 'heise.de', mode: 'default' },
    ]);
    assert.deepEqual(skipped, []);
  });

  it('detects comma, tab and a sep= line', () => {
    const want = [{ domain: 'a.de', mode: 'timeout', timeoutMin: 5 }];
    assert.deepEqual(parseRulesCsv('Domain,Behavior,Minutes\na.de,Own time limit,5\n', 'never').rules, want);
    assert.deepEqual(parseRulesCsv('a.de\tEigenes Zeitlimit\t5\n', 'never').rules, want);
    assert.deepEqual(parseRulesCsv('sep=,\nDomain,Verhalten,Minuten\na.de,timeout,5\n', 'never').rules, want);
  });

  it('handles quoted fields', () => {
    const { rules } = parseRulesCsv('"Domain";"Verhalten";"Minuten"\r\n"a.de";"Eigenes Zeitlimit";"15"\r\n"b.de";"Immer ""aktiv"" halten";""\r\n', 'never');
    assert.deepEqual(rules, [{ domain: 'a.de', mode: 'timeout', timeoutMin: 15 }]);
  });

  it('skips invalid rows with line number and reason', () => {
    const csv = [
      'Domain;Verhalten;Minuten',
      'kein domain;;',
      'a.de;manchmal;',
      'b.de;Eigenes Zeitlimit;',
      'c.de;;abc',
      'd.de;Zeitlimit;0',
      'e.de;Standardzeit;',
    ].join('\r\n');
    assert.deepEqual(parseRulesCsv(csv, 'default'), {
      rules: [{ domain: 'e.de', mode: 'default' }],
      skipped: [
        { line: 2, reason: 'domain', value: 'kein domain' },
        { line: 3, reason: 'mode', value: 'manchmal' },
        { line: 4, reason: 'minutes', value: '' },
        { line: 5, reason: 'minutes', value: 'abc' },
        { line: 6, reason: 'minutes', value: '0' },
      ],
    });
  });

  it('rejects a behavior that belongs to the other list', () => {
    assert.deepEqual(parseRulesCsv('a.de;Immer aktiv halten;\n', 'default').skipped, [{ line: 1, reason: 'mode', value: 'Immer aktiv halten' }]);
    assert.deepEqual(parseRulesCsv('a.de;Default time;\n', 'never').skipped, [{ line: 1, reason: 'mode', value: 'Default time' }]);
  });

  it('takes minutes without behavior as an own time limit and keeps the base behavior without minutes', () => {
    const { rules } = parseRulesCsv('a.de;;20000\nb.de;;15 Min.\nc.de;;7,6\nd.de;Immer aktiv halten;30\n', 'never');
    assert.deepEqual(rules, [
      { domain: 'a.de', mode: 'timeout', timeoutMin: 10080 },
      { domain: 'b.de', mode: 'timeout', timeoutMin: 15 },
      { domain: 'c.de', mode: 'timeout', timeoutMin: 8 },
      { domain: 'd.de', mode: 'never' },
    ]);
  });

  it('keeps the last row of a domain that appears twice', () => {
    const { rules } = parseRulesCsv('a.de;Eigenes Zeitlimit;5\nb.de\nA.DE;Eigenes Zeitlimit;9\n', 'never');
    assert.deepEqual(rules, [
      { domain: 'a.de', mode: 'timeout', timeoutMin: 9 },
      { domain: 'b.de', mode: 'never' },
    ]);
  });

  it('decodes UTF-8 with BOM and Windows-1252 from Excel', () => {
    const utf8 = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('müller.de;Standardzeit;\r\n')]);
    const ansi = new Uint8Array([0x6d, 0xfc, 0x6c, 0x6c, 0x65, 0x72, 0x2e, 0x64, 0x65, 0x0d, 0x0a]);
    for (const bytes of [utf8, ansi]) {
      assert.deepEqual(parseRulesCsv(decodeCsv(bytes), 'default').rules, [{ domain: 'xn--mller-kva.de', mode: 'default' }]);
    }
  });

  it('understands minutes with unit words', () => {
    assert.equal(minutesOf('45 Minuten'), 45);
    assert.equal(minutesOf('2 minutes'), 2);
    assert.equal(minutesOf(''), null);
    assert.ok(Number.isNaN(minutesOf('1 h')));
  });

  it('recognizes the behavior texts of both languages', () => {
    for (const lang of ['de', 'en']) {
      const messages = JSON.parse(fs.readFileSync(new URL(`../addon/_locales/${lang}/messages.json`, import.meta.url), 'utf8'));
      assert.equal(modeOf(messages.siteModeNever.message), 'never', `${lang}: siteModeNever`);
      assert.equal(modeOf(messages.siteModeTimeout.message), 'timeout', `${lang}: siteModeTimeout`);
      assert.equal(modeOf(messages.includeModeDefault.message), 'default', `${lang}: includeModeDefault`);
    }
  });
});
