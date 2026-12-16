// Gemeinsame Hilfen der Addon-Seiten (Übersicht, Einstellungen, Seitenleiste).

import { formatDuration, t } from './i18n.js';
import { STATE_KEYS } from './rowstate.js';

export const FALLBACK_ICON = '/icons/page.svg';

export function send(type, fields = {}) {
  return browser.runtime.sendMessage({ type, ...fields });
}

// Fenster, zu dem die Seite gehört: ?windowId=… (Übersicht als kleines Fenster) sonst das aktuelle Fenster.
export async function resolveWindowId() {
  const raw = new URLSearchParams(location.search).get('windowId');
  const id = Number(raw);
  if (raw !== null && Number.isInteger(id)) return id;
  return (await browser.windows.getCurrent()).id;
}

// --- DOM ---------------------------------------------------------------------------------------

// el('div', { class: 'a', dataset: { id: 1 }, text: '…', onclick }, kind1, kind2) – ohne innerHTML.
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) if (child) node.append(child);
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const SHIELD = 'M8 1.4 13.6 3.6v3.9c0 3.4-2.3 5.9-5.6 7.1C4.7 13.4 2.4 10.9 2.4 7.5V3.6z';
const CHECK = 'M5.2 8.2 7.1 10.1l3.7-4.1';
// Symbole im 16-px-Raster, Strichstärke wie bei Firefox' eigenen Symbolen.
const ICONS = {
  shield: [['path', { d: SHIELD }]],
  'shield-on': [['path', { d: SHIELD, fill: 'currentColor' }], ['path', { d: CHECK, stroke: 'var(--on-accent, #fff)' }]],
  // Schlafen legen: Mond mit „zz“ aus der Vorlage schlaf-icon-klein-c.svg (24er-Raster, Strich 1,5 – siehe
  // ICON_FRAMES). Dieselben Pfade ergeben in tools/make-icons.mjs das Symbol der Symbolleiste.
  sleep: [
    ['path', { d: 'M8.43 6.17A8 8 0 1 0 18.23 15.97A7.62 7.62 0 0 1 8.43 6.17Z' }],
    ['path', { d: 'M13.6 7.2h2.6l-2.6 2.6h2.6' }],
    ['path', { d: 'M18 2.4h3.4L18 5.8h3.4' }],
  ],
  sliders: [
    ['path', { d: 'M2 4.5h6M12.5 4.5H14M2 11.5h1.5M8 11.5h6' }],
    ['circle', { cx: 10.2, cy: 4.5, r: 1.7 }],
    ['circle', { cx: 5.8, cy: 11.5, r: 1.7 }],
  ],
  pause: [['path', { d: 'M5.5 3.2v9.6M10.5 3.2v9.6' }]],
  play: [['path', { d: 'M5 3.3v9.4L12.6 8z', fill: 'currentColor' }]],
  trash: [['path', { d: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5M7 7v4M9 7v4' }]],
  copy: [
    ['rect', { x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.5 }],
    ['path', { d: 'M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5' }],
  ],
};

// Symbole mit eigenem Raster: viewBox und Strichstärke (sonst 16er-Raster, Strich 1,4)
const ICON_FRAMES = { sleep: { viewBox: '0 0 24 24', strokeWidth: '1.5' } };

export function icon(name, size = 16) {
  const frame = ICON_FRAMES[name];
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', frame ? frame.viewBox : '0 0 16 16');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', frame ? frame.strokeWidth : '1.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const [tag, attrs] of ICONS[name] || []) {
    const part = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) part.setAttribute(key, String(value));
    svg.append(part);
  }
  return svg;
}

// --- Logo, Farben, Texte -----------------------------------------------------------------------

// Logo der Seite; Internes (chrome://…), Fehler und leere Adressen zeigen das neutrale Seitensymbol.
export function setFavicon(img, url) {
  img.referrerPolicy = 'no-referrer';
  img.alt = '';
  img.draggable = false;
  const usable = typeof url === 'string' && /^(https?:|data:image\/)/i.test(url);
  img.onerror = () => {
    img.onerror = null;
    img.src = FALLBACK_ICON;
  };
  img.src = usable ? url : FALLBACK_ICON;
}

// Akzentfarbe der Markierungen (markColor) für Schild und Rahmen; Text darauf je nach Helligkeit.
export function applyAccent(color) {
  const root = document.documentElement.style;
  root.setProperty('--accent', color);
  const n = parseInt(color.slice(1), 16);
  const luminance = (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
  root.setProperty('--on-accent', luminance > 0.62 ? '#15141a' : '#ffffff');
}

// Zustand eines Tabs als Text, z. B. "Schläft in 12 Min. ein" oder "Danach: Angepinnt".
export function stateText(desc) {
  if (!desc.key) return '';
  const base = desc.kind === 'countdown' ? t(desc.key, [formatDuration(desc.ms)]) : t(desc.key);
  return desc.afterLeaving ? t(STATE_KEYS.afterPrefix, [base]) : base;
}

// "Pausiert bis 14:35" bzw. "Pausiert bis zum Neustart".
export function pauseText(pause) {
  if (pause.untilRestart) return t('pausePausedRestart');
  const time = new Date(pause.until).toLocaleTimeString(browser.i18n.getUILanguage(), { hour: '2-digit', minute: '2-digit' });
  return t('pausePausedUntil', [time]);
}

// Ruft fn alle ms auf, solange die Seite sichtbar ist (Popup und Seitenleiste werden oft nur kurz geöffnet).
export function every(ms, fn) {
  setInterval(() => {
    if (!document.hidden) fn();
  }, ms);
}
