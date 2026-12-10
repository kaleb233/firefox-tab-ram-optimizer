// Content-Script:
// 1. Erkennt ungespeicherte Eingaben (alle Frames) und meldet sie dem Hintergrund; solche Tabs werden nicht entladen.
// 2. Markiert geschützte Tabs (nur oberster Frame): Logo mit Ring/Punkt, Zeichen vor dem Titel,
//    unsichtbares Kennzeichen für userChrome.css. Der Hintergrund sagt, was gewünscht ist.
(() => {
  if (globalThis.__ramOptimizerContent) return;
  globalThis.__ramOptimizerContent = true;

  // --- Ungespeicherte Eingaben --------------------------------------------------------------

  const TEXT_TYPES = new Set([
    'text', 'email', 'url', 'tel', 'number', 'password', 'date', 'datetime-local', 'month', 'week', 'time',
  ]);
  const REPORT_DELAY_MS = 400;
  const RECHECK_MS = 30000;

  const baselines = new WeakMap(); // bearbeitbarer Bereich -> Text beim ersten Fokus
  const tracked = new Set(); // Felder mit ungespeicherten Änderungen
  let reported = false;
  let reportTimer = 0;
  let recheckTimer = 0;

  function fieldOf(node) {
    if (!(node instanceof Element)) return null;
    if (node instanceof HTMLTextAreaElement) return node;
    if (node instanceof HTMLInputElement) return TEXT_TYPES.has((node.type || 'text').toLowerCase()) ? node : null;
    if (node.isContentEditable) {
      let root = node;
      while (root.parentElement && root.parentElement.isContentEditable) root = root.parentElement;
      return root;
    }
    return null;
  }

  function targetOf(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    return path.length ? path[0] : event.target;
  }

  function isUnsaved(field) {
    if (!field.isConnected) return false;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      return field.value.trim() !== '' && field.value !== field.defaultValue;
    }
    const text = field.textContent || '';
    return text.trim() !== '' && text !== (baselines.get(field) ?? '');
  }

  function sendDirty(dirty) {
    try {
      browser.runtime.sendMessage({ type: 'dirty', dirty }).catch(() => {});
    } catch {
      // Addon wurde neu geladen; dieses Script ist verwaist.
    }
  }

  function report() {
    reportTimer = 0;
    for (const field of [...tracked]) if (!isUnsaved(field)) tracked.delete(field);
    const dirty = tracked.size > 0;
    if (dirty !== reported) {
      reported = dirty;
      sendDirty(dirty);
    }
    clearTimeout(recheckTimer);
    // Solange etwas offen ist, regelmäßig nachsehen (z. B. Dialog geschlossen, Feld entfernt).
    recheckTimer = dirty ? setTimeout(report, RECHECK_MS) : 0;
  }

  function scheduleReport() {
    if (!reportTimer) reportTimer = setTimeout(report, REPORT_DELAY_MS);
  }

  document.addEventListener(
    'focusin',
    (event) => {
      const field = fieldOf(targetOf(event));
      if (field && field.isContentEditable && !baselines.has(field)) baselines.set(field, field.textContent || '');
    },
    true,
  );

  function onEdit(event) {
    const field = fieldOf(targetOf(event));
    if (!field) return;
    if (field.isContentEditable && !baselines.has(field)) baselines.set(field, '');
    if (isUnsaved(field)) tracked.add(field);
    else tracked.delete(field);
    scheduleReport();
  }
  document.addEventListener('input', onEdit, true);
  document.addEventListener('change', onEdit, true);

  function onFormDone(event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    for (const field of [...tracked]) if (form.contains(field)) tracked.delete(field);
    scheduleReport();
  }
  document.addEventListener('submit', onFormDone, true);
  document.addEventListener('reset', onFormDone, true);

  window.addEventListener('pagehide', () => {
    if (reported) {
      reported = false;
      sendDirty(false);
    }
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) report();
  });

  // --- Markierung (nur oberster Frame) ------------------------------------------------------

  if (window !== window.top) return;

  const MARK = 'data-ram-optimizer';
  const ORIGINAL_REL = 'data-ram-optimizer-rel';
  const RESTORE = 'data-ram-optimizer-restore';
  const TITLE_PREFIX = '● ';
  const FRAME_HOOK = '⁠';
  const NEUTRAL_ICON = `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">' +
      '<path d="M3.5 1.5h6l3 3v10h-9z" fill="#e0e0e6" stroke="#8f8f9d"/>' +
      '<path d="M9.5 1.5v3h3" fill="none" stroke="#8f8f9d"/></svg>',
  )}`;
  const ICON_DELAY_MS = 300;
  const MAX_ICON_FAILURES = 3;

  let config = null;
  let observer = null;
  let ourLink = null;
  let ourHref = '';
  let iconTimer = 0;
  let iconRequest = 0;
  let iconFailures = 0;
  let iconApplied = false;
  let pageSource = ''; // das Logo, das die Seite zuletzt zeigen wollte
  let titleApplied = document.title.startsWith(FRAME_HOOK);

  function stripTitle(title) {
    let s = String(title || '');
    if (s.startsWith(FRAME_HOOK)) s = s.slice(FRAME_HOOK.length);
    if (s.startsWith(TITLE_PREFIX)) s = s.slice(TITLE_PREFIX.length);
    return s;
  }

  function quiet() {
    if (observer) observer.takeRecords(); // eigene Änderungen nicht als Änderungen der Seite werten
  }

  function syncTitle() {
    const wantMarks = !!(config && (config.prefix || config.hook));
    const plain = stripTitle(document.title);
    if (wantMarks && plain) {
      const want = (config.hook ? FRAME_HOOK : '') + (config.prefix ? TITLE_PREFIX : '') + plain;
      if (document.title !== want) document.title = want;
      titleApplied = true;
    } else if (titleApplied) {
      if (document.title !== plain) document.title = plain;
      titleApplied = false;
    }
    quiet();
  }

  function isIconLink(link) {
    return /(^|\s)icon(\s|$)/i.test(link.getAttribute('rel') || '');
  }

  function pageIconLinks() {
    return [...document.querySelectorAll('link[rel]')].filter((link) => isIconLink(link) && !link.hasAttribute(MARK));
  }

  function disabledIconLinks() {
    return [...document.querySelectorAll(`link[${ORIGINAL_REL}]`)];
  }

  function bestIconHref(links) {
    let best = '';
    let bestScore = -1;
    for (const link of links) {
      const sizes = (link.getAttribute('sizes') || '').toLowerCase();
      const type = (link.getAttribute('type') || '').toLowerCase();
      let score = 2;
      if (sizes.includes('32x32')) score = 4;
      else if (type.includes('svg') || sizes === 'any') score = 3;
      else if (sizes && !sizes.includes('16x16')) score = 1;
      if (link.href && score > bestScore) {
        best = link.href;
        bestScore = score;
      }
    }
    return best || new URL('/favicon.ico', location.href).href;
  }

  // Firefox lädt ein Symbol nur neu, wenn ein Link eingefügt wird (nicht, wenn sich nur "rel" ändert):
  // dasselbe Element herausnehmen und wieder einsetzen, damit Verweise der Seite darauf gültig bleiben.
  function reinsert(link) {
    const parent = link.parentNode;
    if (!parent) return;
    const next = link.nextSibling;
    parent.removeChild(link);
    parent.insertBefore(link, next);
  }

  // Die Seite hatte kein eigenes Symbol: /favicon.ico nehmen, wenn es existiert, sonst ein neutrales Symbol,
  // damit Firefox nicht beim Ring stehen bleibt.
  function restoreDefaultIcon() {
    const favicon = new URL('/favicon.ico', location.href).href;
    const add = (href) => {
      if (config && (config.ring || config.dot)) return; // inzwischen wieder markiert
      const link = document.createElement('link');
      link.setAttribute('rel', 'icon');
      link.setAttribute('href', href);
      link.setAttribute(RESTORE, '');
      (document.head || document.documentElement).append(link);
      quiet();
    };
    const probe = new Image();
    probe.onload = () => add(favicon);
    probe.onerror = () => add(NEUTRAL_ICON);
    probe.src = favicon;
  }

  function restoreIcons() {
    iconRequest += 1;
    for (const link of document.querySelectorAll(`link[${MARK}], link[${RESTORE}]`)) link.remove();
    ourLink = null;
    ourHref = '';
    const originals = disabledIconLinks();
    // Hat die Seite zwischendurch ein anderes Logo gesetzt (über unseren Link), dieses zurückgeben.
    if (pageSource && originals.length && !originals.some((link) => link.href === pageSource)) {
      originals[0].setAttribute('href', pageSource);
    }
    pageSource = '';
    for (const link of originals) {
      link.setAttribute('rel', link.getAttribute(ORIGINAL_REL) || 'icon');
      link.removeAttribute(ORIGINAL_REL);
      reinsert(link);
    }
    if (iconApplied && !originals.length) restoreDefaultIcon();
    iconApplied = false;
    quiet();
  }

  async function syncIcon() {
    iconTimer = 0;
    const request = ++iconRequest;
    if (!config || (!config.ring && !config.dot)) {
      if (iconApplied || ourLink || disabledIconLinks().length) restoreIcons();
      return;
    }
    // Neu hinzugekommene Symbole der Seite sind ihr aktueller Wunsch; danach als Original abschalten.
    const fresh = pageIconLinks();
    if (fresh.length) pageSource = bestIconHref(fresh);
    for (const link of fresh) {
      link.setAttribute(ORIGINAL_REL, link.getAttribute('rel') || 'icon');
      link.setAttribute('rel', 'ram-optimizer-original');
    }
    quiet();
    if (!pageSource) pageSource = bestIconHref(disabledIconLinks());
    const source = pageSource;
    let dataUrl = null;
    try {
      dataUrl = await browser.runtime.sendMessage({ type: 'renderIcon', url: source });
    } catch {
      dataUrl = null;
    }
    if (request !== iconRequest || !config || (!config.ring && !config.dot)) return;
    if (!dataUrl) {
      iconFailures += 1;
      restoreIcons();
      return;
    }
    iconFailures = 0;
    if (!ourLink || !ourLink.isConnected) {
      ourLink = document.createElement('link');
      ourLink.setAttribute('rel', 'icon');
      ourLink.setAttribute(MARK, '');
    }
    ourHref = dataUrl;
    ourLink.setAttribute('href', dataUrl);
    (document.head || document.documentElement).append(ourLink);
    iconApplied = true;
    quiet();
  }

  function scheduleIcon() {
    if (iconFailures >= MAX_ICON_FAILURES) return;
    clearTimeout(iconTimer);
    iconTimer = setTimeout(syncIcon, ICON_DELAY_MS);
  }

  // Die Seite ändert ihr Symbol oder ihren Titel (z. B. Zähler für ungelesene Mails): Markierung nachziehen.
  function onMutations(mutations) {
    if (!config) return;
    let icon = false;
    let title = false;
    for (const mutation of mutations) {
      const target = mutation.target;
      if (mutation.type === 'attributes') {
        if (target === ourLink) {
          if (ourLink.getAttribute('href') !== ourHref) {
            // Die Seite hat unseren Link als ihr Symbol benutzt (sucht es jedes Mal neu): ihr neues Logo
            // merken, sofort unseren Ring zurücksetzen und neu ans Ende hängen, damit Firefox ihn behält.
            pageSource = ourLink.href;
            ourLink.setAttribute('href', ourHref);
            (document.head || document.documentElement).append(ourLink);
            quiet();
            icon = true;
          }
        } else if (target.nodeName === 'LINK' && target.hasAttribute(ORIGINAL_REL)) {
          // Die Seite ändert ihr eigenes (abgeschaltetes) Symbol-Element.
          if (mutation.attributeName === 'href' && target.href) {
            pageSource = target.href;
            icon = true;
          }
        } else if (target.nodeName === 'LINK' && isIconLink(target) && !target.hasAttribute(MARK)) {
          icon = true;
        }
        continue;
      }
      for (const node of mutation.addedNodes) {
        if (node.nodeName === 'LINK' && !node.hasAttribute(MARK) && isIconLink(node)) icon = true;
        if (node.nodeName === 'TITLE') title = true;
      }
      if (target.nodeName === 'TITLE' || (target.parentNode && target.parentNode.nodeName === 'TITLE')) title = true;
    }
    if (title) syncTitle();
    if (icon && (config.ring || config.dot)) {
      iconFailures = 0;
      scheduleIcon();
    }
  }

  function setConfig(next) {
    config = next && (next.ring || next.dot || next.prefix || next.hook) ? next : null;
    if (config && !observer) {
      observer = new MutationObserver(onMutations);
      observer.observe(document.head || document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['href', 'rel'],
        characterData: true,
      });
    }
    syncTitle();
    if (config) {
      iconFailures = 0;
      scheduleIcon();
    } else {
      clearTimeout(iconTimer);
      if (iconApplied || ourLink || disabledIconLinks().length || document.querySelector(`link[${MARK}]`)) restoreIcons();
      if (observer) {
        observer.disconnect();
        observer = null;
      }
    }
  }

  browser.runtime.onMessage.addListener((message) => {
    if (message && message.type === 'markers') setConfig(message.config || null);
  });

  browser.runtime
    .sendMessage({ type: 'hello' })
    .then((initial) => setConfig(initial || null))
    .catch(() => {});
})();
