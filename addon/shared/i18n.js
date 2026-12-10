// Übersetzungen für Hintergrund und Seiten des Addons.

import { splitDuration } from '../background/policy.js';

export function t(key, substitutions) {
  const text = browser.i18n.getMessage(key, substitutions);
  return text || key;
}

export function formatDuration(ms) {
  const { hours, minutes } = splitDuration(ms);
  if (hours === 0) return t('durMinutes', [String(minutes)]);
  if (minutes === 0) return t('durHours', [String(hours)]);
  return t('durHoursMinutes', [String(hours), String(minutes)]);
}

// Füllt Elemente mit data-i18n (Text), data-i18n-title, data-i18n-placeholder und data-i18n-aria-label.
export function localizePage(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-i18n-title]')) el.title = t(el.dataset.i18nTitle);
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder);
  for (const el of root.querySelectorAll('[data-i18n-aria-label]')) {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  }
  document.documentElement.lang = browser.i18n.getUILanguage();
}
