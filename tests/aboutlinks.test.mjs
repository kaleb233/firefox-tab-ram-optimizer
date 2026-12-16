import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { splitAboutPages } from '../addon/options/aboutlinks.js';

const messages = (lang) => JSON.parse(fs.readFileSync(new URL(`../addon/_locales/${lang}/messages.json`, import.meta.url), 'utf8'));
const pagesIn = (text) => splitAboutPages(text).filter((part) => part.page).map((part) => part.page);

describe('splitAboutPages', () => {
  it('cuts the about: page out of the sentence, without the full stop', () => {
    assert.deepEqual(splitAboutPages('Du kannst den Zugriff jederzeit unter about:addons zurücknehmen.'), [
      { text: 'Du kannst den Zugriff jederzeit unter ' },
      { page: 'about:addons' },
      { text: ' zurücknehmen.' },
    ]);
    assert.deepEqual(splitAboutPages('… open about:processes.'), [{ text: '… open ' }, { page: 'about:processes' }, { text: '.' }]);
  });

  it('finds several pages and leaves texts without one alone', () => {
    assert.deepEqual(pagesIn('about:config, dann about:support'), ['about:config', 'about:support']);
    assert.deepEqual(splitAboutPages('Keine Adresse hier'), [{ text: 'Keine Adresse hier' }]);
    assert.deepEqual(splitAboutPages(''), []);
  });

  it('finds the pages in the settings hints of both languages', () => {
    for (const lang of ['de', 'en']) {
      const m = messages(lang);
      assert.deepEqual(pagesIn(m.accessRevokeHint.message), ['about:addons'], `${lang}: accessRevokeHint`);
      assert.deepEqual(pagesIn(m.memoryHint.message), ['about:processes'], `${lang}: memoryHint`);
    }
  });
});
