import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  FRAME_HOOK,
  TITLE_PREFIX,
  isAllowedIconUrl,
  isMarked,
  isPublicHost,
  markedTitle,
  markerConfig,
  mixHex,
  nearestGroupColor,
  stripTitleMarkers,
} from '../addon/background/policy.js';
import { normalizeSettings } from '../addon/background/settings.js';

describe('marker settings', () => {
  it('defaults to the ring in green', () => {
    const s = normalizeSettings({});
    assert.equal(s.markRing, true);
    assert.equal(s.markDot || s.markPrefix || s.markGroup || s.markTheme || s.markFrame, false);
    assert.equal(s.markColor, '#1a7f37');
  });

  it('accepts only #rrggbb colors', () => {
    assert.equal(normalizeSettings({ markColor: '#0061E0' }).markColor, '#0061e0');
    assert.equal(normalizeSettings({ markColor: 'red' }).markColor, '#1a7f37');
    assert.equal(normalizeSettings({ markColor: '#abc' }).markColor, '#1a7f37');
  });

  it('builds the content-script config only for content markers', () => {
    const base = normalizeSettings({ markRing: false });
    assert.equal(markerConfig(base), null);
    assert.equal(markerConfig({ ...base, markGroup: true, markTheme: true }), null);
    assert.deepEqual(markerConfig({ ...base, markDot: true, markFrame: true }), {
      ring: false,
      dot: true,
      prefix: false,
      hook: true,
    });
  });

  it('marks kept tabs and never-unload sites', () => {
    const settings = normalizeSettings({ siteRules: [{ domain: 'mail.example.com', mode: 'never' }] });
    assert.equal(isMarked({ id: 1, url: 'https://x.org/' }, settings, new Set([1])), true);
    assert.equal(isMarked({ id: 2, url: 'https://mail.example.com/' }, settings, new Set()), true);
    assert.equal(isMarked({ id: 3, url: 'https://x.org/' }, settings, new Set()), false);
  });
});

describe('title markers', () => {
  it('adds the hook first, then the visible symbol, and strips both again', () => {
    const marked = markedTitle('Posteingang', { hook: true, prefix: true });
    assert.equal(marked, `${FRAME_HOOK}${TITLE_PREFIX}Posteingang`);
    assert.equal(stripTitleMarkers(marked), 'Posteingang');
    assert.equal(markedTitle(marked, { hook: false, prefix: true }), `${TITLE_PREFIX}Posteingang`);
  });

  it('leaves empty titles alone', () => {
    assert.equal(markedTitle('', { hook: true, prefix: true }), '');
  });
});

describe('colors', () => {
  it('mixes colors', () => {
    assert.equal(mixHex('#000000', '#ffffff', 0.5), '#808080');
    assert.equal(mixHex('#1a7f37', '#ffffff', 1), '#1a7f37');
    assert.equal(mixHex('nope', '#ffffff', 0.5), 'nope');
  });

  it('maps accent colors to the nearest Firefox tab group color', () => {
    assert.equal(nearestGroupColor('#1a7f37'), 'green');
    assert.equal(nearestGroupColor('#0061e0'), 'blue');
    assert.equal(nearestGroupColor('#c2410c'), 'orange');
    assert.equal(nearestGroupColor('#7542e5'), 'purple');
    assert.equal(nearestGroupColor('#d70022'), 'red');
    assert.equal(nearestGroupColor('#808080'), 'grey');
    assert.equal(nearestGroupColor('kaputt'), 'green');
  });
});

describe('icon sources', () => {
  it('recognises private and local hosts', () => {
    for (const host of ['localhost', 'printer.local', 'wiki.intranet', '10.0.0.5', '192.168.1.1', '172.20.0.1', '127.0.0.1', '169.254.1.1', 'server']) {
      assert.equal(isPublicHost(host), false, host);
    }
    for (const host of ['example.com', 'cdn.github.com', '8.8.8.8', '172.32.0.1']) {
      assert.equal(isPublicHost(host), true, host);
    }
  });

  it('allows same-host icons, public icons and data URLs, nothing else', () => {
    assert.equal(isAllowedIconUrl('https://cdn.example.net/i.png', 'https://site.example.com/'), true);
    assert.equal(isAllowedIconUrl('http://192.168.1.1/i.png', 'http://192.168.1.1/page'), true);
    assert.equal(isAllowedIconUrl('http://192.168.1.1/i.png', 'https://evil.example.com/'), false);
    assert.equal(isAllowedIconUrl('http://localhost:8080/i.png', 'https://evil.example.com/'), false);
    assert.equal(isAllowedIconUrl('data:image/png;base64,AAAA', 'https://x.org/'), true);
    assert.equal(isAllowedIconUrl('file:///C:/icon.png', 'file:///C:/page.html'), false);
    assert.equal(isAllowedIconUrl('javascript:alert(1)', 'https://x.org/'), false);
    assert.equal(isAllowedIconUrl('', 'https://x.org/'), false);
  });
});
