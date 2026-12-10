import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { nextReminderAt, nextTickAt, TICK_MARGIN_MS, TICK_MIN_GAP_MS, TICK_SAFETY_MS } from '../addon/background/policy.js';
import { normalizeSettings } from '../addon/background/settings.js';

const NOW = 1_700_000_000_000;
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const LONG_AGO = NOW - HOUR; // letzter Durchlauf lange her: der Mindestabstand spielt keine Rolle

function ctx(overrides = {}) {
  const { settings, ...rest } = overrides;
  return {
    settings: normalizeSettings({ ...settings }),
    now: NOW,
    protectedIds: new Set(),
    dirtyIds: new Set(),
    lastLeft: {},
    pause: { until: 0, untilRestart: false },
    paused: false,
    activeSplitViewIds: new Set(),
    ...rest,
  };
}

function tab(id, props = {}) {
  return {
    id,
    url: `https://site${id}.example.com/`,
    active: false,
    discarded: false,
    pinned: false,
    audible: false,
    status: 'complete',
    lastAccessed: NOW,
    ...props,
  };
}

describe('nextTickAt', () => {
  it('wakes when the next unprotected tab expires', () => {
    const tabs = [tab(1, { lastAccessed: NOW - 10 * MIN }), tab(2, { lastAccessed: NOW - 25 * MIN })];
    assert.equal(nextTickAt(tabs, ctx(), { lastTickAt: LONG_AGO }), NOW + 5 * MIN + TICK_MARGIN_MS);
  });

  it('uses the time the tab was left, not only lastAccessed', () => {
    const tabs = [tab(1, { lastAccessed: NOW - 50 * MIN })];
    const at = nextTickAt(tabs, ctx({ lastLeft: { 1: NOW - 2 * MIN } }), { lastTickAt: LONG_AGO });
    assert.equal(at, NOW + 28 * MIN + TICK_MARGIN_MS);
  });

  it('ignores visible, protected, unloaded and excepted tabs', () => {
    const old = NOW - 3 * HOUR;
    const tabs = [
      tab(1, { lastAccessed: old, active: true }),
      tab(2, { lastAccessed: old }),
      tab(3, { lastAccessed: old, discarded: true }),
      tab(4, { lastAccessed: old, audible: true }),
      tab(5, { lastAccessed: old, pinned: true }),
      tab(6, { lastAccessed: old, status: 'loading' }),
    ];
    const at = nextTickAt(tabs, ctx({ protectedIds: new Set([2]) }), { lastTickAt: LONG_AGO });
    assert.equal(at, NOW + TICK_SAFETY_MS);
  });

  it('only keeps the hourly safety check when nothing can become due', () => {
    const tabs = [tab(1, { lastAccessed: NOW - 5 * HOUR })];
    assert.equal(nextTickAt(tabs, ctx({ settings: { timeoutMin: 0 } }), { lastTickAt: LONG_AGO }), NOW + TICK_SAFETY_MS);
    assert.equal(nextTickAt([], ctx(), { lastTickAt: LONG_AGO }), NOW + TICK_SAFETY_MS);
  });

  it('never waits longer than the safety interval', () => {
    const tabs = [tab(1, { lastAccessed: NOW })];
    assert.equal(nextTickAt(tabs, ctx({ settings: { timeoutMin: 240 } }), { lastTickAt: LONG_AGO }), NOW + TICK_SAFETY_MS);
  });

  it('respects a site rule with its own time limit', () => {
    const tabs = [tab(1, { lastAccessed: NOW - MIN }), tab(2, { lastAccessed: NOW - MIN })];
    const rules = [{ domain: 'site1.example.com', mode: 'timeout', timeoutMin: 5 }];
    assert.equal(nextTickAt(tabs, ctx({ settings: { siteRules: rules } }), { lastTickAt: LONG_AGO }), NOW + 4 * MIN + TICK_MARGIN_MS);
  });

  it('runs an overdue tab right away, but retries a failed one at most once a minute', () => {
    const tabs = [tab(1, { lastAccessed: NOW - 2 * HOUR })];
    assert.equal(nextTickAt(tabs, ctx(), { lastTickAt: LONG_AGO }), NOW + TICK_MARGIN_MS);
    // Schon beim Durchlauf vor 20 s fällig und noch da (Entladen schlug fehl): kein Dauerfeuer.
    assert.equal(nextTickAt(tabs, ctx(), { lastTickAt: NOW - 20 * SEC }), NOW - 20 * SEC + TICK_MIN_GAP_MS);
  });

  it('a tab that becomes due shortly after a pass is still handled on time', () => {
    // Durchlauf vor 10 s, Tab wird in 5 s fällig: nicht bis eine Minute nach dem Durchlauf warten.
    const tabs = [tab(1, { lastAccessed: NOW - 30 * MIN + 5 * SEC })];
    assert.equal(nextTickAt(tabs, ctx(), { lastTickAt: NOW - 10 * SEC }), NOW + 5 * SEC + TICK_MARGIN_MS);
  });

  it('while paused: wakes when the pause ends, not for the tabs', () => {
    const tabs = [tab(1, { lastAccessed: NOW - 2 * HOUR })];
    const paused = ctx({ paused: true, pause: { until: NOW + 15 * MIN, untilRestart: false } });
    assert.equal(nextTickAt(tabs, paused, { lastTickAt: LONG_AGO }), NOW + 15 * MIN + TICK_MARGIN_MS);
    const untilRestart = ctx({ paused: true, pause: { until: 0, untilRestart: true } });
    assert.equal(nextTickAt(tabs, untilRestart, { lastTickAt: LONG_AGO }), NOW + TICK_SAFETY_MS);
  });

  it('acts at once when the maximum of loaded tabs is exceeded', () => {
    const tabs = [tab(1, { lastAccessed: NOW - MIN }), tab(2, { lastAccessed: NOW - 2 * MIN }), tab(3, { active: true })];
    const over = ctx({ settings: { maxLoadedEnabled: true, maxLoaded: 1 } });
    assert.equal(nextTickAt(tabs, over, { lastTickAt: LONG_AGO }), NOW + TICK_MARGIN_MS);
    assert.equal(nextTickAt(tabs, over, { lastTickAt: NOW - 20 * SEC }), NOW + 40 * SEC, 'höchstens einmal pro Minute');
    const within = ctx({ settings: { maxLoadedEnabled: true, maxLoaded: 2 } });
    assert.equal(nextTickAt(tabs, within, { lastTickAt: LONG_AGO }), NOW + 28 * MIN + TICK_MARGIN_MS);
  });

  it('includes the restart reminder', () => {
    assert.equal(nextTickAt([], ctx(), { lastTickAt: LONG_AGO, reminderAt: NOW + 10 * MIN }), NOW + 10 * MIN + TICK_MARGIN_MS);
    assert.equal(nextTickAt([], ctx(), { lastTickAt: LONG_AGO, reminderAt: NOW + 5 * HOUR }), NOW + TICK_SAFETY_MS);
  });

  it('runs the first passes after startup one minute apart', () => {
    const tabs = [tab(1, { lastAccessed: NOW })];
    assert.equal(nextTickAt(tabs, ctx(), { lastTickAt: 0, startupPending: true }), NOW + TICK_MIN_GAP_MS);
  });
});

describe('nextReminderAt', () => {
  it('is the first moment restartReminderDue becomes true', () => {
    const sessionStart = NOW - DAY;
    assert.equal(nextReminderAt({ sessionStart, lastReminder: 0, days: 3 }), sessionStart + 3 * DAY);
    assert.equal(nextReminderAt({ sessionStart, lastReminder: NOW + 3 * DAY, days: 3 }), NOW + 4 * DAY);
    assert.equal(nextReminderAt({ sessionStart, lastReminder: sessionStart, days: 3 }), sessionStart + 3 * DAY);
  });

  it('is null without a session start or days', () => {
    assert.equal(nextReminderAt({ sessionStart: 0, lastReminder: 0, days: 3 }), null);
    assert.equal(nextReminderAt({ sessionStart: NOW, lastReminder: 0, days: 0 }), null);
  });
});

describe('nextTickAt in mode "only the inclusion list"', () => {
  it('plans only for tabs on the list', () => {
    const tabs = [tab(1, { lastAccessed: NOW - 25 * MIN }), tab(2, { lastAccessed: NOW - 10 * MIN })];
    const c = ctx({ settings: { sleepMode: 'listed', includeRules: [{ domain: 'site2.example.com', mode: 'default' }] } });
    assert.equal(nextTickAt(tabs, c, { lastTickAt: LONG_AGO }), NOW + 20 * MIN + TICK_MARGIN_MS);
  });
});
