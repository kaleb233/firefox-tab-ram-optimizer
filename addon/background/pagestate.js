// Zustand eines Tabs über das Schlafen retten, damit sich das Aufwachen nicht wie ein Neustart anfühlt:
// die Scrollposition (mit Textanker, auch bei Seiten, die ihren Inhalt erst nachladen), der innere Scrollbereich
// von Web-Apps und die Stelle von Videos. Verlauf, Anmeldungen und meist auch Formulare stellt Firefox selbst her.
//
// Vor dem Schlafenlegen sammelt saveInPage den Zustand in allen Frames ein (gemerkt in storage.session); sobald sich
// die geweckte Seite meldet (Content-Script "hello"), stellt restoreInPage ihn wieder her. Beide laufen in der
// Webseite (scripting.executeScript) und müssen deshalb in sich geschlossen sein – keine Verweise auf dieses Modul.
// Die Einstellungen "Scrollposition merken" und "Videostelle merken" schalten die beiden Teile ab.

import { loadSettings } from './settings.js';
import * as state from './state.js';

const SAVE_TIMEOUT_MS = 2000; // hängt eine Seite, schläft der Tab trotzdem
const URL_SETTLE_MS = 250; // Firefox die geänderte YouTube-Adresse in den Verlauf übernehmen lassen

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function savePageState(tabId) {
  const { restoreScroll, restoreVideo } = await loadSettings();
  if (!restoreScroll && !restoreVideo) return; // beides aus: nichts merken und nichts in der Seite ausführen
  let results;
  try {
    results = await Promise.race([
      browser.scripting.executeScript({
        target: { tabId, allFrames: true },
        func: saveInPage,
        args: [{ scroll: restoreScroll, video: restoreVideo }],
      }),
      sleep(SAVE_TIMEOUT_MS).then(() => null),
    ]);
  } catch {
    return; // interne Seite oder kein Zugriff auf Webseiten
  }
  if (!results) return;
  const saved = { url: null, videos: [], scroll: null, box: null };
  let urlChanged = false;
  for (const { result } of results) {
    if (!result) continue;
    saved.videos.push(...result.videos);
    if (result.url) saved.url = result.url;
    if (result.scroll) saved.scroll = result.scroll;
    if (result.box) saved.box = result.box;
    if (result.urlChanged) urlChanged = true;
  }
  saved.videos = saved.videos.slice(0, 5);
  if (!saved.videos.length && !saved.scroll && !saved.box) return;
  await state.setPageState(tabId, saved);
  if (urlChanged) await sleep(URL_SETTLE_MS);
}

export async function restorePageState(tabId) {
  const saved = await state.takePageState(tabId);
  if (!saved) return;
  // Was inzwischen ausgeschaltet wurde, gilt auch für Tabs, die schon schlafen
  const { restoreScroll, restoreVideo } = await loadSettings();
  const wanted = {
    ...saved,
    videos: restoreVideo ? saved.videos : [],
    scroll: restoreScroll ? saved.scroll : null,
    box: restoreScroll ? saved.box : null,
  };
  if (!wanted.videos.length && !wanted.scroll && !wanted.box) return;
  try {
    await browser.scripting.executeScript({ target: { tabId, allFrames: true }, func: restoreInPage, args: [wanted] });
  } catch {
    // Seite nicht erreichbar: dann bleibt es bei dem, was Firefox selbst wiederherstellt
  }
}

// --- Läuft in der Webseite ------------------------------------------------------------------------

// want: { scroll, video } – welche Teile gemerkt werden sollen (Einstellungen)
function saveInPage(want) {
  const isTop = window === window.top;
  const out = { url: isTop ? location.href : null, videos: [], scroll: null, box: null, urlChanged: false };

  // Videos mit Fortschritt – keine Livestreams, keine kurzen Clips, nicht ganz am Anfang oder Ende; größtes zuerst
  const videos = [];
  for (const video of want.video ? document.querySelectorAll('video') : []) {
    const duration = video.duration;
    const time = video.currentTime;
    if (!Number.isFinite(duration) || duration < 30 || time < 5 || duration - time < 5) continue;
    const rect = video.getBoundingClientRect();
    videos.push({ duration, time, area: rect.width * rect.height });
  }
  videos.sort((a, b) => b.area - a.area);
  out.videos = videos.slice(0, 3).map(({ duration, time }) => ({ duration, time }));
  if (!isTop) return out;

  // Fensterposition plus Textanker: ein Textstück oben im Bild und sein Abstand zum oberen Rand
  if (want.scroll && window.scrollY > 0) {
    let anchor = null;
    for (const y of [60, 120, 200]) {
      for (const fx of [0.5, 0.3, 0.7]) {
        const pos = document.caretPositionFromPoint(window.innerWidth * fx, Math.min(y, window.innerHeight - 1));
        const node = pos && pos.offsetNode;
        if (!node || node.nodeType !== Node.TEXT_NODE) continue;
        const text = node.data.trim().slice(0, 80);
        if (text.length < 15) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        anchor = { text, top: range.getBoundingClientRect().top };
        break;
      }
      if (anchor) break;
    }
    out.scroll = { x: window.scrollX, y: window.scrollY, anchor };
  }

  // Größter innerer Scrollbereich: Web-Apps wie Mail oder Chat scrollen nicht das Fenster, sondern einen Bereich
  let best = null;
  for (const el of want.scroll ? document.querySelectorAll('body *') : []) {
    if (el.scrollTop <= 0 || el.scrollHeight <= el.clientHeight + 10 || el.clientHeight < window.innerHeight * 0.3) continue;
    const area = el.clientWidth * el.clientHeight;
    if (!best || area > best.area) best = { el, area };
  }
  if (best) {
    const parts = [];
    for (let node = best.el; node && node !== document.body; node = node.parentElement) {
      if (node.id && /^[A-Za-z][\w-]*$/.test(node.id)) {
        parts.unshift(`#${node.id}`);
        break;
      }
      let index = 1;
      for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) if (sib.localName === node.localName) index += 1;
      parts.unshift(`${node.localName}:nth-of-type(${index})`);
    }
    if (parts.length && !parts[0].startsWith('#')) parts.unshift('body');
    out.box = { path: parts.join(' > '), top: best.el.scrollTop };
  }

  // YouTube: die Stelle zusätzlich als t=…s in die Adresse – dann startet YouTube nach dem Aufwachen selbst dort
  try {
    if (out.videos.length && /(^|\.)youtube\.com$/.test(location.hostname) && location.pathname === '/watch') {
      const url = new URL(location.href);
      url.searchParams.set('t', `${Math.floor(out.videos[0].time)}s`);
      const pageHistory = window.wrappedJSObject ? window.wrappedJSObject.history : history;
      pageHistory.replaceState(pageHistory.state, '', url.href);
      out.urlChanged = true;
    }
  } catch {
    // Adresse bleibt; die Stelle stellt restoreInPage trotzdem wieder her
  }
  return out;
}

function restoreInPage(saved) {
  const isTop = window === window.top;
  const isYouTubeWatch = isTop && /(^|\.)youtube\.com$/.test(location.hostname) && location.pathname === '/watch';
  const pageHistory = window.wrappedJSObject ? window.wrappedJSObject.history : history;

  // Videos: das Video mit derselben Länge an die gemerkte Stelle setzen (Werbung davor hat eine andere Länge)
  const pending = (saved.videos || []).slice();
  const seek = (video) => {
    const duration = video.duration;
    if (!pending.length || !Number.isFinite(duration)) return;
    const index = pending.findIndex((entry) => Math.abs(entry.duration - duration) <= 1.5);
    if (index < 0) return;
    const [entry] = pending.splice(index, 1);
    if (Math.abs(video.currentTime - entry.time) > 3) video.currentTime = entry.time;
    if (!isYouTubeWatch) return;
    // Unser t=… wieder aus der Adresse nehmen, damit späteres Neuladen nicht dorthin zurückspringt
    try {
      const url = new URL(location.href);
      if (url.searchParams.has('t')) {
        url.searchParams.delete('t');
        pageHistory.replaceState(pageHistory.state, '', url.href);
      }
    } catch {
      // Adresse bleibt, das Video steht trotzdem richtig
    }
  };
  if (pending.length) {
    const onMedia = (event) => {
      if (event.target && event.target.localName === 'video') seek(event.target);
    };
    document.addEventListener('loadedmetadata', onMedia, true);
    document.addEventListener('durationchange', onMedia, true);
    for (const video of document.querySelectorAll('video')) seek(video);
    setTimeout(() => {
      document.removeEventListener('loadedmetadata', onMedia, true);
      document.removeEventListener('durationchange', onMedia, true);
    }, 60000);
  }

  // Scrollen nur auf derselben Seite (z. B. nicht, wenn sie beim Aufwachen zur Anmeldung umleitet)
  if (!isTop || (!saved.scroll && !saved.box)) return true;
  const plain = (href) => {
    try {
      const url = new URL(href);
      url.hash = '';
      url.searchParams.delete('t');
      return url.href;
    } catch {
      return href;
    }
  };
  if (saved.url && plain(saved.url) !== plain(location.href)) return true;

  // Wiederholt anwenden, solange die Seite nachlädt; aufhören, sobald der Nutzer selbst scrollt, klickt oder tippt,
  // oder wenn die Stelle eine Weile hält (dann ist die Seite fertig aufgebaut)
  const userEvents = ['wheel', 'touchstart', 'keydown', 'mousedown', 'pointerdown'];
  let userActed = false;
  const onUser = () => {
    userActed = true;
  };
  for (const type of userEvents) window.addEventListener(type, onUser, { capture: true, passive: true });
  const until = Date.now() + 15000;
  let anchorNode = null;
  let steady = 0;
  let timer = 0;
  // Nur sichtbar dargestellten Text: Seiten tragen ihre Texte oft zusätzlich als Daten in <script>-Blöcken
  const findText = (text) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.data.includes(text)) continue;
      if (node.parentElement && node.parentElement.closest('script, style, noscript, template, textarea')) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      if (range.getClientRects().length) return node;
    }
    return null;
  };
  const finish = () => {
    clearInterval(timer);
    for (const type of userEvents) window.removeEventListener(type, onUser, true);
  };
  const step = () => {
    if (userActed || Date.now() > until) return finish();
    let atPlace = true;
    const scroll = saved.scroll;
    if (scroll) {
      let target = scroll.y;
      let anchored = !scroll.anchor;
      if (scroll.anchor) {
        if (!anchorNode || !anchorNode.isConnected) anchorNode = findText(scroll.anchor.text);
        if (anchorNode) {
          const range = document.createRange();
          range.selectNodeContents(anchorNode);
          target = window.scrollY + range.getBoundingClientRect().top - scroll.anchor.top;
          anchored = true;
        }
      }
      if (Math.abs(window.scrollY - target) > 4) {
        window.scrollTo({ left: scroll.x, top: target, behavior: 'instant' });
        atPlace = false;
      } else if (!anchored) {
        atPlace = false; // Ankertext noch nicht da: weiter warten, die Seite lädt evtl. noch nach
      }
    }
    const box = saved.box;
    if (box) {
      const el = document.querySelector(box.path);
      if (!el) atPlace = false;
      else if (Math.abs(el.scrollTop - box.top) > 4) {
        el.scrollTo({ top: box.top, behavior: 'instant' });
        atPlace = false;
      }
    }
    steady = atPlace ? steady + 1 : 0;
    if (steady >= 4) finish();
  };
  timer = setInterval(step, 400);
  step();
  return true;
}
