// Der Entlade-Takt und manuelles Entladen.

import {
  activeSplitViewIds,
  isPaused,
  manualUnloadCandidates,
  planMaxLoaded,
  planUnloads,
  wantsNoAutoDiscard,
} from './policy.js';
import { savePageState } from './pagestate.js';
import { loadSettings } from './settings.js';
import * as state from './state.js';

export async function buildContext(tabs, settings, now = Date.now()) {
  const [protectedIds, dirtyIds, lastLeft, pause] = await Promise.all([
    state.getProtectedIds(),
    state.getDirtyIds(),
    state.getLastLeft(),
    state.getPause(),
  ]);
  return {
    settings,
    now,
    protectedIds,
    dirtyIds,
    lastLeft,
    pause,
    paused: isPaused(pause, now),
    activeSplitViewIds: activeSplitViewIds(tabs),
  };
}

export async function discardTabs(ids) {
  let count = 0;
  for (const id of ids) {
    try {
      await savePageState(id); // Scrollposition und Videostelle fürs Aufwachen merken
      await browser.tabs.discard(id);
      count += 1;
    } catch (error) {
      console.warn('[ram-optimizer] Entladen fehlgeschlagen', id, error);
    }
  }
  return count;
}

export async function syncNoAutoDiscard(tabs, ctx, options) {
  const want = new Set(tabs.filter((tab) => wantsNoAutoDiscard(tab, ctx)).map((tab) => tab.id));
  await state.syncAutoDiscardable(tabs, want, options);
}

export async function tick() {
  const settings = await loadSettings();
  const tabs = await browser.tabs.query({});
  const ctx = await buildContext(tabs, settings);
  await syncNoAutoDiscard(tabs, ctx);
  const timed = planUnloads(tabs, ctx);
  const overLimit = settings.maxLoadedEnabled ? planMaxLoaded(tabs, ctx, settings.maxLoaded, new Set(timed)) : [];
  const unloaded = await discardTabs([...timed, ...overLimit]);
  return { ctx, unloaded };
}

export async function unloadOthers(windowId, keepTabId) {
  const settings = await loadSettings();
  const all = await browser.tabs.query({});
  const ctx = await buildContext(all, settings);
  const inWindow = all.filter((tab) => tab.windowId === windowId);
  return discardTabs(manualUnloadCandidates(inWindow, ctx, keepTabId));
}
