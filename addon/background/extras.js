// Zusatzfunktionen: Leerlauf-Neuladen geschützter Tabs und Neustart-Erinnerung.
// (Die Höchstzahl geladener Tabs läuft im Entlade-Takt, siehe unloader.js.)

import { t } from '../shared/i18n.js';
import { idleReloadCandidates, nextReminderAt, restartReminderDue, uptimeDays } from './policy.js';
import { loadSettings } from './settings.js';
import * as state from './state.js';
import { buildContext } from './unloader.js';

const RELOAD_TAB_VALUE = 'lastIdleReload';
const RELOAD_GAP_MS = 1500;
export const REMINDER_ID = 'restart-reminder';

export async function applyIdleDetection(settings) {
  await browser.idle.setDetectionInterval(Math.max(15, settings.idleReloadMin * 60));
}

async function readLastReloads(tabs) {
  const entries = await Promise.all(
    tabs.map(async (tab) => {
      try {
        return [tab.id, Number(await browser.sessions.getTabValue(tab.id, RELOAD_TAB_VALUE)) || 0];
      } catch {
        return [tab.id, 0];
      }
    }),
  );
  return Object.fromEntries(entries);
}

// ignoreInterval: nur für Tests über die Addon-Seiten; lädt alle passenden Tabs sofort neu.
export async function reloadProtectedTabs(settings, { ignoreInterval = false } = {}) {
  const tabs = await browser.tabs.query({});
  const ctx = await buildContext(tabs, settings);
  const [lastReload, sessionStart] = await Promise.all([readLastReloads(tabs), state.getSessionStart()]);
  const ids = ignoreInterval
    ? idleReloadCandidates(tabs, ctx, {}, 0, 0)
    : idleReloadCandidates(tabs, ctx, lastReload, settings.idleReloadHours, sessionStart);
  let count = 0;
  for (const id of ids) {
    try {
      await browser.tabs.reload(id);
      await browser.sessions.setTabValue(id, RELOAD_TAB_VALUE, Date.now());
      count += 1;
    } catch (error) {
      console.warn('[ram-optimizer] Neuladen fehlgeschlagen', id, error);
    }
    await new Promise((resolve) => setTimeout(resolve, RELOAD_GAP_MS));
  }
  return count;
}

export async function onIdleStateChanged(newState) {
  if (newState !== 'idle' && newState !== 'locked') return 0;
  const settings = await loadSettings();
  if (!settings.idleReloadEnabled) return 0;
  return reloadProtectedTabs(settings);
}

// now: für Tests überschreibbar.
// Wann die Neustart-Erinnerung frühestens fällig wird (null, wenn ausgeschaltet) – für die Planung des Takts.
export async function nextReminderTime(settings) {
  if (!settings.restartReminderEnabled) return null;
  const [sessionStart, lastReminder] = await Promise.all([state.getSessionStart(), state.getLastReminder()]);
  return nextReminderAt({ sessionStart, lastReminder, days: settings.restartReminderDays });
}

export async function checkRestartReminder(settings, now = Date.now()) {
  if (!settings.restartReminderEnabled) return false;
  const [sessionStart, lastReminder] = await Promise.all([state.getSessionStart(), state.getLastReminder()]);
  if (!restartReminderDue({ sessionStart, lastReminder, now, days: settings.restartReminderDays })) return false;
  await browser.notifications.create(REMINDER_ID, {
    type: 'basic',
    title: t('reminderTitle'),
    message: t('reminderMessage', [String(uptimeDays(sessionStart, now))]),
  });
  await state.setLastReminder(now);
  return true;
}
