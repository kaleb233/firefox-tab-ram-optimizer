import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { REASONS } from '../addon/background/policy.js';
import { describeRow, isKept, STATE_KEYS } from '../addon/shared/rowstate.js';

const MIN = 60000;
const row = (props = {}) => ({
  id: 1,
  active: false,
  discarded: false,
  manual: false,
  siteNever: false,
  reason: null,
  remainingMs: 20 * MIN,
  noLimit: false,
  after: null,
  ...props,
});

describe('describeRow', () => {
  it('reports unloaded tabs first', () => {
    const d = describeRow(row({ discarded: true, reason: 'pinned' }));
    assert.deepEqual([d.tone, d.kind, d.key], ['unloaded', 'unloaded', STATE_KEYS.unloaded]);
  });

  it('counts down and lets the countdown run on with elapsed time', () => {
    assert.equal(describeRow(row()).kind, 'countdown');
    assert.equal(describeRow(row()).ms, 20 * MIN);
    assert.equal(describeRow(row(), 5 * MIN).ms, 15 * MIN);
    assert.equal(describeRow(row({ remainingMs: 1000 }), 5000).kind, 'soon');
  });

  it('maps every protection reason to its own key', () => {
    for (const reason of REASONS) {
      const d = describeRow(row({ reason, remainingMs: null }));
      assert.equal(d.kind, reason);
      assert.ok(d.key, reason);
    }
    assert.equal(describeRow(row({ reason: 'manual' })).tone, 'protected');
    assert.equal(describeRow(row({ reason: 'loading' })).tone, 'info');
    assert.equal(describeRow(row({ reason: 'paused' })).tone, 'info');
  });

  it('reports "no limit" and tolerates missing data', () => {
    assert.equal(describeRow(row({ remainingMs: null, noLimit: true })).kind, 'noLimit');
    assert.equal(describeRow(row({ remainingMs: null })).key, null);
  });

  it('describes what applies after leaving for the active tab', () => {
    const active = row({ active: true, reason: 'visible', remainingMs: null, after: { reason: null, remainingMs: 30 * MIN, noLimit: false } });
    const d = describeRow(active, 99 * MIN);
    assert.deepEqual([d.kind, d.ms, d.afterLeaving], ['countdown', 30 * MIN, true]);
    const pinned = row({ active: true, reason: 'visible', after: { reason: 'pinned', remainingMs: null, noLimit: false } });
    assert.deepEqual([describeRow(pinned).kind, describeRow(pinned).afterLeaving], ['pinned', true]);
  });

  it('falls back to the plain reason when there is no after data', () => {
    const d = describeRow(row({ active: true, reason: 'visible', remainingMs: null }));
    assert.deepEqual([d.kind, d.afterLeaving], ['visible', false]);
  });
});

describe('isKept', () => {
  it('is true for manual protection and site rules only', () => {
    assert.equal(isKept(row({ manual: true })), true);
    assert.equal(isKept(row({ siteNever: true })), true);
    assert.equal(isKept(row({ reason: 'pinned' })), false);
  });
});
