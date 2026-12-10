import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { idleReloadCandidates, planMaxLoaded, restartReminderDue, uptimeDays } from '../addon/background/policy.js';
import { normalizeSettings } from '../addon/background/settings.js';

const NOW = 1_700_000_000_000;
const MIN = 60000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function ctx(overrides = {}) {
  return {
    settings: normalizeSettings({}),
    now: NOW,
    protectedIds: new Set(),
    dirtyIds: new Set(),
    lastLeft: {},
    paused: false,
    activeSplitViewIds: new Set(),
    ...overrides,
  };
}

const tab = (id, minutesAgo, props = {}) => ({
  id,
  url: `https://s${id}.example.com/`,
  active: false,
  discarded: false,
  status: 'complete',
  lastAccessed: NOW - minutesAgo * MIN,
  ...props,
});

describe('planMaxLoaded', () => {
  const tabs = [tab(1, 50), tab(2, 40), tab(3, 30), tab(4, 20), tab(5, 10), tab(6, 0, { active: true })];

  it('unloads the least recently used tabs above the limit', () => {
    assert.deepEqual(planMaxLoaded(tabs, ctx(), 2), [1, 2, 3]);
    assert.deepEqual(planMaxLoaded(tabs, ctx(), 5), []);
  });

  it('does not count protected, visible or already chosen tabs', () => {
    assert.deepEqual(planMaxLoaded(tabs, ctx({ protectedIds: new Set([1]) }), 2), [2, 3]);
    assert.deepEqual(planMaxLoaded(tabs, ctx(), 2, new Set([1])), [2, 3]);
  });

  it('does nothing while paused or without a limit', () => {
    assert.deepEqual(planMaxLoaded(tabs, ctx({ paused: true }), 1), []);
    assert.deepEqual(planMaxLoaded(tabs, ctx(), 0), []);
  });
});

describe('idleReloadCandidates', () => {
  const tabs = [
    tab(1, 5),
    tab(2, 5, { audible: true }),
    tab(3, 5),
    tab(4, 5, { active: true }),
    tab(5, 5, { discarded: true }),
    tab(6, 5, { sharingState: { camera: true } }),
    tab(7, 5),
  ];
  const c = ctx({ protectedIds: new Set([1, 2, 3, 4, 5, 6]), dirtyIds: new Set([3]) });

  it('reloads only kept, loaded background tabs without audio, sharing or unsaved input', () => {
    assert.deepEqual(idleReloadCandidates(tabs, c, {}, 12, NOW - 13 * HOUR), [1]);
  });

  it('respects the minimum interval per tab and since the session start', () => {
    assert.deepEqual(idleReloadCandidates(tabs, c, { 1: NOW - 2 * HOUR }, 12, 0), []);
    assert.deepEqual(idleReloadCandidates(tabs, c, {}, 12, NOW - 2 * HOUR), []);
    assert.deepEqual(idleReloadCandidates(tabs, c, { 1: NOW - 13 * HOUR }, 12, NOW - 1 * HOUR), [1]);
  });

  it('includes never-unload sites', () => {
    const settings = normalizeSettings({ siteRules: [{ domain: 's7.example.com', mode: 'never' }] });
    assert.deepEqual(idleReloadCandidates([tabs[6]], ctx({ settings }), {}, 1, 0), [7]);
  });
});

describe('restart reminder', () => {
  it('fires after the given days, at most once a day', () => {
    const start = NOW - 3 * DAY - HOUR;
    assert.equal(restartReminderDue({ sessionStart: start, lastReminder: 0, now: NOW, days: 3 }), true);
    assert.equal(restartReminderDue({ sessionStart: start, lastReminder: NOW - HOUR, now: NOW, days: 3 }), false);
    assert.equal(restartReminderDue({ sessionStart: start, lastReminder: NOW - DAY, now: NOW, days: 3 }), true);
    assert.equal(restartReminderDue({ sessionStart: NOW - 2 * DAY, lastReminder: 0, now: NOW, days: 3 }), false);
    assert.equal(restartReminderDue({ sessionStart: 0, lastReminder: 0, now: NOW, days: 3 }), false);
  });

  it('counts full days of uptime', () => {
    assert.equal(uptimeDays(NOW - 3 * DAY - HOUR, NOW), 3);
    assert.equal(uptimeDays(NOW, NOW), 0);
  });
});

describe('extra settings', () => {
  it('has safe defaults and clamps numbers', () => {
    const s = normalizeSettings({});
    assert.equal(s.maxLoadedEnabled, false);
    assert.equal(s.idleReloadEnabled, false);
    assert.equal(s.restartReminderEnabled, false);
    assert.equal(s.restartReminderDays, 3);
    assert.equal(s.restoreScroll, true);
    assert.equal(s.restoreVideo, true);
    assert.equal(normalizeSettings({ restoreVideo: false }).restoreVideo, false);
    assert.equal(normalizeSettings({ restoreScroll: 'nein' }).restoreScroll, true);
    const c = normalizeSettings({ maxLoaded: 0, idleReloadHours: 1000, restartReminderDays: '7' });
    assert.equal(c.maxLoaded, 1);
    assert.equal(c.idleReloadHours, 168);
    assert.equal(c.restartReminderDays, 7);
  });
});
