import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MAX_TIMEOUT_MIN } from '../addon/background/policy.js';
import { DEFAULT_SETTINGS, normalizeRules, normalizeSettings } from '../addon/background/settings.js';

describe('normalizeSettings', () => {
  it('fills in defaults for missing or broken data', () => {
    assert.deepEqual(normalizeSettings(undefined), { ...DEFAULT_SETTINGS, siteRules: [] });
    assert.deepEqual(normalizeSettings('kaputt'), { ...DEFAULT_SETTINGS, siteRules: [] });
  });

  it('keeps 0 as "never automatically" and clamps other time limits', () => {
    assert.equal(normalizeSettings({ timeoutMin: 0 }).timeoutMin, 0);
    assert.equal(normalizeSettings({ timeoutMin: '0' }).timeoutMin, 0);
    assert.equal(normalizeSettings({ timeoutMin: -5 }).timeoutMin, 1);
    assert.equal(normalizeSettings({ timeoutMin: 10 ** 9 }).timeoutMin, MAX_TIMEOUT_MIN);
    assert.equal(normalizeSettings({ timeoutMin: 'abc' }).timeoutMin, DEFAULT_SETTINGS.timeoutMin);
    assert.equal(normalizeSettings({ timeoutMin: 44.6 }).timeoutMin, 45);
  });

  it('accepts only booleans for switches', () => {
    const s = normalizeSettings({ exceptPinned: false, exceptAudible: 'nein' });
    assert.equal(s.exceptPinned, false);
    assert.equal(s.exceptAudible, true);
  });

  it('opens the overview on click by default and migrates old settings once', () => {
    assert.equal(normalizeSettings({}).actionClick, 'overview');
    assert.equal(normalizeSettings({ version: 1, actionClick: 'toggle' }).actionClick, 'overview');
    assert.equal(normalizeSettings({ version: 2, actionClick: 'toggle' }).actionClick, 'toggle');
    assert.equal(normalizeSettings({ version: 2, actionClick: 'irgendwas' }).actionClick, 'overview');
    assert.equal(normalizeSettings({ version: 1 }).version, 2);
  });
});

describe('normalizeRules', () => {
  it('cleans, de-duplicates and sorts rules', () => {
    const rules = normalizeRules([
      { domain: 'https://www.B.com/x', mode: 'never' },
      { domain: 'a.com', mode: 'timeout', timeoutMin: 90 },
      { domain: 'a.com', mode: 'timeout', timeoutMin: 15 },
      { domain: 'kein domain', mode: 'never' },
      { domain: 'c.com', mode: 'irgendwas' },
      null,
    ]);
    assert.deepEqual(rules, [
      { domain: 'a.com', mode: 'timeout', timeoutMin: 15 },
      { domain: 'b.com', mode: 'never' },
      { domain: 'c.com', mode: 'never' },
    ]);
  });

  it('defaults a missing site time limit to 60 minutes', () => {
    assert.deepEqual(normalizeRules([{ domain: 'a.com', mode: 'timeout' }]), [
      { domain: 'a.com', mode: 'timeout', timeoutMin: 60 },
    ]);
  });
});

describe('sleep mode and inclusion list', () => {
  it('starts a fresh install with "only the inclusion list" and youtube.com on it', () => {
    const s = normalizeSettings(undefined);
    assert.equal(s.sleepMode, 'listed');
    assert.deepEqual(s.includeRules, [{ domain: 'youtube.com', mode: 'default' }]);
    assert.deepEqual(s.siteRules, []);
  });

  it('keeps the defaults of a fresh install once they are saved', () => {
    assert.deepEqual(normalizeSettings(normalizeSettings(undefined)), normalizeSettings(undefined));
  });

  it('hands out a copy of the preset list, never the defaults themselves', () => {
    const s = normalizeSettings(undefined);
    s.includeRules.push({ domain: 'reddit.com', mode: 'default' });
    s.includeRules[0].mode = 'timeout';
    assert.deepEqual(normalizeSettings(undefined).includeRules, [{ domain: 'youtube.com', mode: 'default' }]);
  });

  it('keeps "all tabs" and an empty inclusion list for settings saved before there were two modes', () => {
    const s = normalizeSettings({ version: 2, timeoutMin: 45 });
    assert.equal(s.sleepMode, 'all');
    assert.deepEqual(s.includeRules, []);
  });

  it('accepts only known modes', () => {
    assert.equal(normalizeSettings({ sleepMode: 'listed' }).sleepMode, 'listed');
    assert.equal(normalizeSettings({ sleepMode: 'all' }).sleepMode, 'all');
    assert.equal(normalizeSettings({ sleepMode: 'irgendwas' }).sleepMode, 'all');
  });

  it('keeps an emptied inclusion list empty', () => {
    assert.deepEqual(normalizeSettings({ sleepMode: 'listed', includeRules: [] }).includeRules, []);
  });

  it('normalizes inclusion entries: domain, standard time or own time limit', () => {
    const s = normalizeSettings({
      includeRules: [
        { domain: 'https://www.YouTube.com/watch?v=1', mode: 'x' },
        { domain: 'reddit.com', mode: 'timeout', timeoutMin: 99999 },
        { domain: '???' },
      ],
    });
    assert.deepEqual(s.includeRules, [
      { domain: 'reddit.com', mode: 'timeout', timeoutMin: MAX_TIMEOUT_MIN },
      { domain: 'youtube.com', mode: 'default' },
    ]);
  });

  it('turns stored "www." entries into the domain and merges duplicates', () => {
    assert.deepEqual(normalizeRules([{ domain: 'www.a.de', mode: 'never' }, { domain: 'a.de', mode: 'timeout', timeoutMin: 5 }]), [
      { domain: 'a.de', mode: 'timeout', timeoutMin: 5 },
    ]);
  });

  it('keeps both lists independently', () => {
    const s = normalizeSettings({ siteRules: [{ domain: 'a.de', mode: 'never' }], includeRules: [{ domain: 'b.de' }] });
    assert.deepEqual(s.siteRules, [{ domain: 'a.de', mode: 'never' }]);
    assert.deepEqual(s.includeRules, [{ domain: 'b.de', mode: 'default' }]);
  });
});
