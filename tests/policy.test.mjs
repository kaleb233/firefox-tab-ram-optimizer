import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  describeAfterLeaving,
  describeTab,
  isMarked,
  isPaused,
  lastUsed,
  manualUnloadCandidates,
  matchSiteRule,
  normalizeDomain,
  planUnloads,
  protectionReason,
  remainingMs,
  siteDomainForUrl,
  splitDuration,
  timeoutMinutesFor,
  wantsNoAutoDiscard,
} from '../addon/background/policy.js';

const NOW = 1_700_000_000_000;
const MIN = 60000;

const baseSettings = {
  timeoutMin: 30,
  exceptPinned: true,
  exceptAudible: true,
  exceptSharing: true,
  exceptDirty: true,
  siteRules: [],
};

function ctx(overrides = {}) {
  return {
    settings: { ...baseSettings, ...(overrides.settings || {}) },
    now: NOW,
    protectedIds: new Set(),
    dirtyIds: new Set(),
    lastLeft: {},
    paused: false,
    activeSplitViewIds: new Set(),
    ...overrides,
    ...(overrides.settings ? { settings: { ...baseSettings, ...overrides.settings } } : {}),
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
    lastAccessed: NOW - 60 * MIN,
    ...props,
  };
}

describe('normalizeDomain', () => {
  it('extracts the host from URLs and input variants', () => {
    assert.equal(normalizeDomain('https://www.Example.com/path?q=1'), 'example.com');
    assert.equal(normalizeDomain('WWW.Mail.Example.com'), 'mail.example.com');
    assert.equal(normalizeDomain('www.de'), 'www.de'); // nie nur die Endung
    assert.equal(normalizeDomain('www2.example.com'), 'www2.example.com');
    assert.equal(normalizeDomain('  Mail.Google.com '), 'mail.google.com');
    assert.equal(normalizeDomain('example.com:8080'), 'example.com');
    assert.equal(normalizeDomain('*.example.com'), 'example.com');
    assert.equal(normalizeDomain('.example.com'), 'example.com');
    assert.equal(normalizeDomain('user@example.com'), 'example.com');
    assert.equal(normalizeDomain('localhost'), 'localhost');
    assert.equal(normalizeDomain('192.168.0.10'), '192.168.0.10');
  });

  it('converts international domains to punycode', () => {
    assert.equal(normalizeDomain('bücher.de'), 'xn--bcher-kva.de');
  });

  it('rejects invalid input', () => {
    for (const input of ['', '   ', 'not a domain', 'exa..mple.com', 'http://', null, undefined, 42]) {
      assert.equal(normalizeDomain(input), '', String(input));
    }
  });
});

describe('site rules', () => {
  const rules = [
    { domain: 'example.com', mode: 'timeout', timeoutMin: 120 },
    { domain: 'mail.example.com', mode: 'never' },
  ];

  it('matches the domain and its subdomains, but not lookalikes', () => {
    assert.equal(matchSiteRule('https://example.com/', rules).domain, 'example.com');
    assert.equal(matchSiteRule('https://news.example.com/', rules).domain, 'example.com');
    assert.equal(matchSiteRule('https://notexample.com/', rules), null);
    assert.equal(matchSiteRule('https://example.com.evil.org/', rules), null);
  });

  it('prefers the most specific rule', () => {
    assert.equal(matchSiteRule('https://a.mail.example.com/', rules).domain, 'mail.example.com');
  });

  it('ignores non-web URLs', () => {
    assert.equal(matchSiteRule('about:preferences', rules), null);
    assert.equal(matchSiteRule('file:///C:/x.html', rules), null);
  });

  it('uses a site time limit before the global one', () => {
    const settings = { ...baseSettings, siteRules: rules };
    assert.equal(timeoutMinutesFor({ url: 'https://example.com/' }, settings), 120);
    assert.equal(timeoutMinutesFor({ url: 'https://other.org/' }, settings), 30);
  });

  it('builds the quick-action domain without www', () => {
    assert.equal(siteDomainForUrl('https://www.example.com/x'), 'example.com');
    assert.equal(siteDomainForUrl('https://mail.example.com/x'), 'mail.example.com');
    assert.equal(siteDomainForUrl('about:blank'), '');
  });
});

describe('protectionReason', () => {
  it('returns reasons in priority order', () => {
    const c = ctx({ protectedIds: new Set([1]), dirtyIds: new Set([1]) });
    assert.equal(protectionReason(tab(1, { active: true }), c), 'visible');
    assert.equal(protectionReason(tab(1), c), 'manual');
    assert.equal(protectionReason(tab(1), { ...c, paused: true }), 'paused');
  });

  it('protects loading, dirty, sharing, audible and pinned tabs', () => {
    const c = ctx({ dirtyIds: new Set([3]) });
    assert.equal(protectionReason(tab(2, { status: 'loading' }), c), 'loading');
    assert.equal(protectionReason(tab(3), c), 'dirty');
    assert.equal(protectionReason(tab(4, { sharingState: { camera: true } }), c), 'sharing');
    assert.equal(protectionReason(tab(5, { sharingState: { screen: 'Window' } }), c), 'sharing');
    assert.equal(protectionReason(tab(6, { audible: true }), c), 'audible');
    assert.equal(protectionReason(tab(7, { pinned: true }), c), 'pinned');
    assert.equal(protectionReason(tab(8), c), null);
  });

  it('respects switched-off exceptions', () => {
    const c = ctx({
      dirtyIds: new Set([3]),
      settings: { exceptDirty: false, exceptSharing: false, exceptAudible: false, exceptPinned: false },
    });
    assert.equal(protectionReason(tab(3), c), null);
    assert.equal(protectionReason(tab(4, { sharingState: { microphone: true } }), c), null);
    assert.equal(protectionReason(tab(6, { audible: true }), c), null);
    assert.equal(protectionReason(tab(7, { pinned: true }), c), null);
  });

  it('protects never-unload sites', () => {
    const c = ctx({ settings: { siteRules: [{ domain: 'example.com', mode: 'never' }] } });
    assert.equal(protectionReason(tab(9, { url: 'https://www.example.com/' }), c), 'site');
  });

  it('treats the split-view partner of the active tab as visible', () => {
    const c = ctx({ activeSplitViewIds: new Set([5]) });
    assert.equal(protectionReason(tab(10, { splitViewId: 5 }), c), 'visible');
    assert.equal(protectionReason(tab(11, { splitViewId: 6 }), c), null);
    assert.equal(protectionReason(tab(12, { splitViewId: -1 }), c), null);
  });
});

describe('timing', () => {
  it('uses the later of lastAccessed and our own switch time', () => {
    assert.equal(lastUsed({ id: 1, lastAccessed: 100 }, { 1: 200 }), 200);
    assert.equal(lastUsed({ id: 1, lastAccessed: 300 }, { 1: 200 }), 300);
    assert.equal(lastUsed({ id: 1 }, {}), 0);
  });

  it('computes the remaining time', () => {
    const c = ctx();
    assert.equal(remainingMs(tab(1, { lastAccessed: NOW - 10 * MIN }), c), 20 * MIN);
    assert.equal(remainingMs(tab(1, { lastAccessed: NOW - 40 * MIN }), c), -10 * MIN);
    assert.equal(remainingMs(tab(1, { lastAccessed: 0 }), c), 30 * MIN);
    assert.equal(remainingMs(tab(1), ctx({ settings: { timeoutMin: 0 } })), Infinity);
  });

  it('splits durations into hours and minutes, rounding up', () => {
    assert.deepEqual(splitDuration(0), { hours: 0, minutes: 0 });
    assert.deepEqual(splitDuration(61000), { hours: 0, minutes: 2 });
    assert.deepEqual(splitDuration(90 * MIN), { hours: 1, minutes: 30 });
    assert.deepEqual(splitDuration(120 * MIN), { hours: 2, minutes: 0 });
  });

  it('knows when a pause is active', () => {
    assert.equal(isPaused(null, NOW), false);
    assert.equal(isPaused({ until: NOW + 1000 }, NOW), true);
    assert.equal(isPaused({ until: NOW - 1000 }, NOW), false);
    assert.equal(isPaused({ until: 0, untilRestart: true }, NOW), true);
  });
});

describe('planning', () => {
  const tabs = [
    tab(1, { lastAccessed: NOW - 45 * MIN }),
    tab(2, { lastAccessed: NOW - 10 * MIN }),
    tab(3, { lastAccessed: NOW - 45 * MIN, discarded: true }),
    tab(4, { lastAccessed: NOW - 45 * MIN, active: true }),
    tab(5, { lastAccessed: NOW - 45 * MIN }),
    tab(6, { lastAccessed: NOW - 45 * MIN, audible: true }),
  ];

  it('unloads only expired, unprotected, loaded tabs', () => {
    assert.deepEqual(planUnloads(tabs, ctx({ protectedIds: new Set([5]) })), [1]);
  });

  it('unloads nothing while paused or without a time limit', () => {
    assert.deepEqual(planUnloads(tabs, ctx({ paused: true })), []);
    assert.deepEqual(planUnloads(tabs, ctx({ settings: { timeoutMin: 0 } })), []);
  });

  it('describes tabs for the overview', () => {
    const c = ctx();
    assert.deepEqual(describeTab(tabs[2], c), { reason: null, remaining: null });
    assert.deepEqual(describeTab(tabs[3], c), { reason: 'visible', remaining: null });
    assert.deepEqual(describeTab(tabs[1], c), { reason: null, remaining: 20 * MIN });
  });

  it('"unload others" ignores time and pause but keeps protections and the kept tab', () => {
    const c = ctx({ paused: true, protectedIds: new Set([5]) });
    assert.deepEqual(manualUnloadCandidates(tabs, c, 2), [1]);
    assert.deepEqual(manualUnloadCandidates(tabs, c, undefined), [1, 2]);
  });

  it('shields kept, never-unload and dirty tabs from Firefox own unloading', () => {
    const c = ctx({
      protectedIds: new Set([1]),
      dirtyIds: new Set([2]),
      settings: { siteRules: [{ domain: 'site3.example.com', mode: 'never' }] },
    });
    assert.equal(wantsNoAutoDiscard(tab(1), c), true);
    assert.equal(wantsNoAutoDiscard(tab(2), c), true);
    assert.equal(wantsNoAutoDiscard(tab(3), c), true);
    assert.equal(wantsNoAutoDiscard(tab(4), c), false);
  });
});

describe('describeAfterLeaving', () => {
  it('reports the full time limit for an ordinary active tab', () => {
    const c = ctx();
    assert.deepEqual(describeAfterLeaving(tab(1, { active: true, lastAccessed: NOW }), c), { reason: null, remaining: 30 * MIN });
    assert.equal(describeTab(tab(1, { active: true }), c).reason, 'visible');
  });

  it('reports the protection reason that applies after leaving', () => {
    assert.equal(describeAfterLeaving(tab(1, { active: true, pinned: true }), ctx()).reason, 'pinned');
    assert.equal(describeAfterLeaving(tab(1, { active: true }), ctx({ protectedIds: new Set([1]) })).reason, 'manual');
    assert.equal(describeAfterLeaving(tab(1, { active: true }), ctx({ dirtyIds: new Set([1]) })).reason, 'dirty');
    assert.equal(describeAfterLeaving(tab(1, { active: true }), { ...ctx(), paused: true }).reason, 'paused');
  });

  it('uses site rules and reports no limit when there is none', () => {
    const timed = ctx({ settings: { siteRules: [{ domain: 'example.com', mode: 'timeout', timeoutMin: 5 }] } });
    assert.equal(describeAfterLeaving(tab(1, { active: true, url: 'https://example.com/' }), timed).remaining, 5 * MIN);
    const never = ctx({ settings: { siteRules: [{ domain: 'example.com', mode: 'never' }] } });
    assert.equal(describeAfterLeaving(tab(1, { active: true, url: 'https://example.com/' }), never).reason, 'site');
    assert.equal(describeAfterLeaving(tab(1, { active: true }), ctx({ settings: { timeoutMin: 0 } })).remaining, Infinity);
  });

  it('ignores the split view that only keeps the tab visible right now', () => {
    const c = ctx({ activeSplitViewIds: new Set([7]) });
    assert.equal(describeAfterLeaving(tab(1, { active: true, splitViewId: 7 }), c).reason, null);
  });
});

describe('mode "only the inclusion list"', () => {
  const listed = (includeRules, extra = {}) => ctx({ settings: { sleepMode: 'listed', includeRules, ...extra } });
  const site1 = { domain: 'site1.example.com', mode: 'default' };

  it('keeps tabs of sites that are not on the list active', () => {
    assert.equal(protectionReason(tab(1), listed([])), 'notListed');
    assert.equal(protectionReason(tab(1), listed([site1])), null);
    assert.equal(protectionReason({ ...tab(2), url: 'about:blank' }, listed([site1])), 'notListed');
  });

  it('matches the domain and its subdomains', () => {
    const c = listed([{ domain: 'example.com', mode: 'default' }]);
    assert.equal(protectionReason(tab(1), c), null);
    assert.equal(protectionReason({ ...tab(2), url: 'https://other.org/' }, c), 'notListed');
  });

  it('uses the standard time or the own time limit of the entry', () => {
    const c = listed([site1, { domain: 'site2.example.com', mode: 'timeout', timeoutMin: 5 }]);
    assert.equal(timeoutMinutesFor(tab(1), c.settings), 30);
    assert.equal(timeoutMinutesFor(tab(2), c.settings), 5);
  });

  it('ignores the exception list in this mode', () => {
    const c = listed([site1], { siteRules: [{ domain: 'site1.example.com', mode: 'never' }] });
    assert.equal(protectionReason(tab(1), c), null);
    assert.equal(wantsNoAutoDiscard(tab(1), c), false);
    assert.equal(isMarked(tab(1), c.settings, new Set()), false);
  });

  it('still respects manual protection and the automatic exceptions', () => {
    const c = listed([site1]);
    assert.equal(protectionReason(tab(1), { ...c, protectedIds: new Set([1]) }), 'manual');
    assert.equal(protectionReason(tab(1, { audible: true }), c), 'audible');
    assert.equal(isMarked(tab(1), c.settings, new Set([1])), true);
  });

  it('automatic sleeping and "unload others" only touch listed tabs', () => {
    const tabs = [tab(1), tab(2), tab(3)];
    const c = listed([site1, { domain: 'site3.example.com', mode: 'default' }]);
    assert.deepEqual(planUnloads(tabs, c), [1, 3]);
    assert.deepEqual(manualUnloadCandidates(tabs, c, 3), [1]);
  });

  it('leaves the mode "all tabs" unchanged (the inclusion list does not count there)', () => {
    const c = ctx({
      settings: {
        siteRules: [{ domain: 'site1.example.com', mode: 'never' }],
        includeRules: [{ domain: 'site2.example.com', mode: 'timeout', timeoutMin: 5 }],
      },
    });
    assert.equal(protectionReason(tab(1), c), 'site');
    assert.equal(protectionReason(tab(2), c), null);
    assert.equal(timeoutMinutesFor(tab(2), c.settings), 30);
  });
});
