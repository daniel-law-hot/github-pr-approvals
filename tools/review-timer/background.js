/*
 * review-timer, service-worker half. The single writer for timer state, so
 * several GitHub tabs and the time entry page never race each other on storage.
 *
 * Storage:
 *   review-timer.timers   { [prKey]: { seconds, updatedAt } }   running totals
 *   review-timer.entries  [ Entry ]                             submitted reviews
 *
 * Everything older than the most recent weekly reset point (local time;
 * default Monday 10:00, set in the options page) is dropped whenever state is
 * loaded.
 *
 * Billing VSO: time is billed to the ticket's billing VSO
 * (Custom.BillingVSOnumber in Azure DevOps) when it has one, else the ticket.
 * It's looked up at submit; entries whose lookup failed are retried on list.
 */
import { getWorkItemFields } from '../../shared/ado.js';

const BILLING_FIELD = 'Custom.BillingVSOnumber';
const BILLING_CACHE_MS = 30 * 60 * 1000;
const TIMERS = 'review-timer.timers';
const ENTRIES = 'review-timer.entries';
const ROUND_MINUTES = 15;
const MAX_TICK_SECONDS = 300; // ignore absurd deltas from a confused tab

/**
 * @typedef {Object} Entry
 * @property {string}      id
 * @property {string|null} vso      Digits only, from AB#<n> in the PR title (editable before submit).
 * @property {string|null} billingVso     Billing VSO from Azure DevOps, null if the ticket has none.
 * @property {'ok'|'error'} [billingStatus] 'ok' once looked up; anything else means retry.
 * @property {string}      [billingError]
 * @property {string}      prKey    owner/repo#number
 * @property {string}      title
 * @property {number}      seconds  Raw time on the page.
 * @property {number}      minutes  Rounded up to ROUND_MINUTES - what gets billed...
 * @property {number}      [minutesOverride]  ...unless edited on the time entry panel.
 * @property {number}      at       Submit time, epoch ms.
 * @property {boolean}     added    Ticked off as entered on the time entry page.
 */

/* Weekly reset point, from the options page. */
const RESET_DAY = 'review-timer.resetDay';   // '0'..'6', Sunday = 0 (Date#getDay)
const RESET_TIME = 'review-timer.resetTime'; // 'HH:MM', 24h local time
const DEFAULT_RESET = { day: 1, minutes: 10 * 60 }; // Monday 10:00

export async function resetConfig() {
  const s = await chrome.storage.local.get([RESET_DAY, RESET_TIME]);
  const day = Number(s[RESET_DAY]);
  const m = /^(\d{1,2}):(\d{2})$/.exec(s[RESET_TIME] || '');
  return {
    day: s[RESET_DAY] !== undefined && s[RESET_DAY] !== '' && day >= 0 && day <= 6 ? day : DEFAULT_RESET.day,
    minutes: m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : DEFAULT_RESET.minutes
  };
}

/** Most recent reset point at or before `now`. */
export function weekStart(now = Date.now(), reset = DEFAULT_RESET) {
  const d = new Date(now);
  const back = (d.getDay() - reset.day + 7) % 7;
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - back,
    Math.floor(reset.minutes / 60), reset.minutes % 60, 0, 0);
  if (start.getTime() > now) start.setDate(start.getDate() - 7);
  return start.getTime();
}

export function roundUpMinutes(seconds) {
  return seconds > 0 ? Math.ceil(seconds / (ROUND_MINUTES * 60)) * ROUND_MINUTES : 0;
}

// Serialise every read-modify-write: handlers await storage, so two messages
// arriving together would otherwise interleave and lose an update.
let lock = Promise.resolve();
function serial(fn) {
  const run = lock.then(fn);
  lock = run.catch(() => {});
  return run;
}

async function load() {
  const stored = await chrome.storage.local.get([TIMERS, ENTRIES]);
  const reset = await resetConfig();
  const since = weekStart(Date.now(), reset);
  const timers = {};
  for (const [k, v] of Object.entries(stored[TIMERS] || {})) {
    if (v && v.updatedAt >= since) timers[k] = v;
  }
  const entries = (stored[ENTRIES] || []).filter((e) => e.at >= since);
  return { timers, entries, since, reset };
}

function save(state) {
  return chrome.storage.local.set({ [TIMERS]: state.timers, [ENTRIES]: state.entries });
}

/* ticket -> { at, billingVso }. Only successful lookups are cached. */
const billingCache = new Map();

/** Never throws: { status: 'ok', billingVso } or { status: 'error', error }. */
async function resolveBilling(vso) {
  if (!vso) return { status: 'ok', billingVso: null };
  const hit = billingCache.get(vso);
  if (hit && Date.now() - hit.at < BILLING_CACHE_MS) return { status: 'ok', billingVso: hit.billingVso };
  try {
    const fields = await getWorkItemFields(vso);
    const m = /\d+/.exec(String(fields[BILLING_FIELD] || ''));
    const billingVso = m ? m[0] : null;
    billingCache.set(vso, { at: Date.now(), billingVso });
    return { status: 'ok', billingVso };
  } catch (e) {
    return { status: 'error', error: String((e && e.message) || e) };
  }
}

function applyBilling(entry, result) {
  entry.billingStatus = result.status;
  entry.billingVso = result.status === 'ok' ? result.billingVso : null;
  if (result.error) entry.billingError = result.error;
  else delete entry.billingError;
}

/* Retry lookups for entries that don't have one yet. Network happens outside
   the lock so ticks from GitHub tabs aren't held up behind it. */
async function resolvePending() {
  const { entries } = await serial(() => load());
  const vsos = [...new Set(entries.filter((e) => e.vso && e.billingStatus !== 'ok').map((e) => e.vso))];
  if (!vsos.length) return;
  const results = new Map(await Promise.all(vsos.map(async (v) => [v, await resolveBilling(v)])));
  await serial(async () => {
    const state = await load();
    for (const e of state.entries) {
      if (e.vso && e.billingStatus !== 'ok' && results.has(e.vso)) applyBilling(e, results.get(e.vso));
    }
    await save(state);
  });
}

/* Turn a PR's running total (+ extraSeconds not yet ticked in) into an entry
   and clear the timer. vso/title fall back to what the last tick recorded. */
async function logTimer(prKey, vsoIn, titleIn, extraSeconds, log) {
  const { timers } = await serial(() => load());
  const saved = timers[prKey] || {};
  const vso = /^\d+$/.test(vsoIn || '') ? vsoIn : (saved.vso || null);
  const billing = log ? await resolveBilling(vso) : null; // network outside the lock

  return serial(async () => {
    const state = await load();
    const t = state.timers[prKey];
    const seconds = (t ? t.seconds : 0) + clampSeconds(extraSeconds);
    delete state.timers[prKey];

    let entry = null;
    if (log && seconds > 0) {
      entry = {
        id: crypto.randomUUID(),
        vso,
        billingVso: null,
        prKey,
        title: String(titleIn || (t && t.title) || '').slice(0, 200),
        seconds,
        minutes: roundUpMinutes(seconds),
        at: Date.now(),
        added: false
      };
      applyBilling(entry, billing);
      state.entries.push(entry);
    }
    await save(state);
    return { entry };
  });
}

function clampSeconds(n) {
  const v = Math.floor(Number(n) || 0);
  return Math.max(0, Math.min(v, MAX_TICK_SECONDS));
}

export const handlers = {
  /* Add on-screen seconds to a PR's running total. */
  'review-timer:tick': (msg) => serial(async () => {
    const state = await load();
    const t = state.timers[msg.prKey] || { seconds: 0 };
    t.seconds += clampSeconds(msg.seconds);
    t.updatedAt = Date.now();
    // Kept so a timer that never got submitted can still be logged later.
    if (/^\d+$/.test(msg.vso || '')) t.vso = msg.vso;
    if (msg.title) t.title = String(msg.title).slice(0, 200);
    state.timers[msg.prKey] = t;
    await save(state);
    return { total: t.seconds };
  }),

  'review-timer:get': (msg) => serial(async () => {
    const state = await load();
    const t = state.timers[msg.prKey];
    return { total: t ? t.seconds : 0 };
  }),

  /* Review submitted: turn the running total into an entry (unless the user
     unticked "Log time") and reset the PR's timer for any later review. */
  'review-timer:submit': (msg) => logTimer(msg.prKey, msg.vso, msg.title, msg.extraSeconds, msg.log !== false),

  /* For the GitHub bar: where would this ticket's time be billed? */
  'review-timer:resolve': (msg) => resolveBilling(/^\d+$/.test(msg.vso || '') ? msg.vso : null),

  'review-timer:list': async () => {
    await resolvePending();
    return serial(async () => {
      const state = await load();
      await save(state); // persist the weekly prune
      return { entries: state.entries, since: state.since, reset: state.reset };
    });
  },

  /* Custom time from the time entry panel's Edit. A row can hold several reviews
     of one PR, so the whole override goes on the first and the rest are
     zeroed: the row then adds up to exactly what was typed. minutes: null
     clears the override back to the rounded actual time. */
  'review-timer:setMinutes': (msg) => serial(async () => {
    const ids = msg.ids || [];
    const minutes = msg.minutes == null ? null : Math.max(0, Math.round(Number(msg.minutes) || 0));
    const state = await load();
    let first = true;
    for (const id of ids) {
      const e = state.entries.find((x) => x.id === id);
      if (!e) continue;
      if (minutes == null) delete e.minutesOverride;
      else e.minutesOverride = first ? minutes : 0;
      first = false;
    }
    await save(state);
    return { ok: true };
  }),

  'review-timer:mark': (msg) => serial(async () => {
    const ids = new Set(msg.ids || []);
    const state = await load();
    for (const e of state.entries) if (ids.has(e.id)) e.added = !!msg.added;
    await save(state);
    return { ok: true };
  })
};
