/*
 * review-timer, GitHub side.
 *
 * Counts seconds while a pull request page is visible and the user has been
 * active in the last few minutes, and keeps a running total per PR in the
 * service worker. When the "Finish your review" dialog opens, a bar is added
 * above its footer showing the time, the rounded-up billable time and the VSO
 * (from AB#<n> in the PR title, editable). Clicking "Submit review" (or
 * Ctrl+Enter) turns the total into an entry for the time entry panel.
 *
 * Runs on all of github.com because GitHub navigates client-side: a content
 * script scoped to /pull/ would miss PRs opened from the inbox.
 */
(() => {
  'use strict';

  const PR_PATH = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#]|$)/;
  const VSO_RE = /\bAB#(\d+)/i;
  const IDLE_MS = 5 * 60 * 1000;  // stop counting after 5 minutes with no input
  const FLUSH_EVERY = 15;         // seconds between saves to the service worker
  const SUBMIT_SELECTOR = 'button[data-telemetry-action="pull_requests.review.submit"]';
  const ACTIVITY_EVENTS = ['mousemove', 'pointerdown', 'keydown', 'wheel', 'scroll', 'touchstart'];
  // Identifies this copy of the script. Copies cut off by an extension reload
  // can linger on a page (older ones can't tell they're dead) and keep their
  // own bar alive, so the live copy hides every bar but its own. Hidden with
  // an inline style on the bar itself, not removed (the dead copy would just
  // re-add it) and not via a <style> in <head> (GitHub's page swap after
  // "Submit review" merges <head>; an extra element there is the suspected
  // cause of GitHub losing its page CSS after a submit).
  const INSTANCE = Math.random().toString(36).slice(2);

  function hideForeignBars() {
    for (const b of document.querySelectorAll('.rvt-bar')) {
      if (b.dataset.rvtInstance !== INSTANCE && b.style.display !== 'none') b.style.display = 'none';
    }
  }

  const CLOCK = 'M8 0a8 8 0 1 1 0 16A8 8 0 0 1 8 0ZM1.5 8a6.5 6.5 0 1 0 13 0 6.5 6.5 0 0 0-13 0Zm7-3.25v2.992l2.028.812a.75.75 0 0 1-.557 1.392l-2.5-1A.751.751 0 0 1 7 8.25v-3.5a.75.75 0 0 1 1.5 0Z';

  let tickTimer = null;
  let prKey = null;       // PR currently on screen
  let known = 0;          // seconds the service worker holds for prKey
  let unsent = 0;         // seconds counted here but not yet flushed
  let lastActivity = Date.now();
  let lastSubmitAt = 0;
  let bar = null;         // injected element, while the dialog is open
  let submitBtn = null;
  let checkQueued = false;
  let generation = 0;     // bumped when the total is reset, so stale replies are ignored

  /* ---------------------------------------------------------------- */
  /* helpers                                                           */
  /* ---------------------------------------------------------------- */

  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => {
          if (chrome.runtime.lastError) resolve(null);
          else resolve(res);
        });
      } catch (_) {
        resolve(null); // extension reloaded under us
      }
    });
  }

  function currentPr() {
    const m = PR_PATH.exec(location.pathname);
    return m ? m[1] + '/' + m[2] + '#' + m[3] : null;
  }

  function prTitle() {
    const h = document.querySelector('[data-testid="issue-title"], .js-issue-title, bdi.markdown-title');
    if (h && h.textContent.trim()) return h.textContent.trim();
    // "Title by author · Pull Request #12 · owner/repo · GitHub"
    return document.title.split(' · ')[0].replace(/ by [^ ]+$/, '');
  }

  function titleVso() {
    const m = VSO_RE.exec(prTitle()) || VSO_RE.exec(document.title);
    return m ? m[1] : '';
  }

  function roundUpMinutes(seconds) {
    return seconds > 0 ? Math.ceil(seconds / 900) * 15 : 0;
  }

  function fmtElapsed(s) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h) return h + 'h ' + String(m).padStart(2, '0') + 'm';
    return m + 'm ' + String(sec).padStart(2, '0') + 's';
  }

  function fmtHours(minutes) {
    return (minutes / 60).toFixed(2).replace(/0$/, '') + 'h';
  }

  /* ---------------------------------------------------------------- */
  /* timing                                                            */
  /* ---------------------------------------------------------------- */

  /* ---------------------------------------------------------------- */
  /* hand-over across extension reloads                                */
  /* ---------------------------------------------------------------- */

  // Page localStorage, because chrome.storage is unreachable once this copy
  // of the script has been cut off by a reload. Holds { [prKey]: seconds }.
  const STASH_KEY = 'dev-toolbox.review-timer.stash';

  function stash(key, seconds) {
    if (!key || seconds <= 0) return;
    try {
      const s = JSON.parse(localStorage.getItem(STASH_KEY) || '{}');
      s[key] = (s[key] || 0) + seconds;
      localStorage.setItem(STASH_KEY, JSON.stringify(s));
    } catch (_) { /* storage blocked: nothing more we can do */ }
  }

  function drainStash() {
    let s;
    try {
      s = JSON.parse(localStorage.getItem(STASH_KEY) || '{}');
      localStorage.removeItem(STASH_KEY);
    } catch (_) {
      return;
    }
    for (const [key, seconds] of Object.entries(s)) {
      send({ type: 'review-timer:tick', prKey: key, seconds }).then((res) => {
        if (!res) stash(key, seconds); // still failing: keep it for next time
      });
    }
  }

  /* ---------------------------------------------------------------- */
  /* timing                                                            */
  /* ---------------------------------------------------------------- */

  function flush() {
    if (!prKey || unsent <= 0) return;
    const key = prKey;
    const gen = generation;
    const n = unsent;
    unsent = 0;
    known += n;
    send({ type: 'review-timer:tick', prKey: key, seconds: n, vso: titleVso(), title: prTitle() }).then((res) => {
      if (!res) {
        // Didn't land. Put the seconds back if we're still on that PR, else
        // stash them so they're not silently dropped.
        if (gen === generation) {
          known -= n;
          unsent += n;
        } else {
          stash(key, n);
        }
        return;
      }
      // The worker's total includes other tabs on the same PR; unsent is
      // tracked separately, so the display stays known + unsent.
      if (typeof res.total === 'number' && gen === generation) known = res.total;
    });
  }

  function switchPr(key) {
    flush();
    generation++;
    const gen = generation;
    prKey = key;
    known = 0;
    unsent = 0;
    if (!key) return;
    send({ type: 'review-timer:get', prKey: key }).then((res) => {
      if (res && gen === generation) known = res.total;
    });
  }

  function tick() {
    const key = currentPr();
    if (key !== prKey) switchPr(key);
    if (!prKey) return;

    const onScreen = document.visibilityState === 'visible';
    const active = Date.now() - lastActivity < IDLE_MS;
    if (onScreen && active) {
      unsent++;
      if (unsent >= FLUSH_EVERY) flush();
    }
    updateBar(onScreen && active);
    if (bar) hideForeignBars();
  }

  function onActivity() {
    lastActivity = Date.now();
  }

  function onVisibility() {
    if (document.visibilityState === 'hidden') flush();
    else lastActivity = Date.now(); // coming back to the tab counts as activity
  }

  /* ---------------------------------------------------------------- */
  /* the bar in "Finish your review"                                   */
  /* ---------------------------------------------------------------- */

  function findSubmit() {
    const btn = document.querySelector(SUBMIT_SELECTOR);
    if (btn) return btn;
    for (const b of document.querySelectorAll('[role="dialog"] button')) {
      if (/^submit review/i.test(b.textContent.trim())) return b;
    }
    return null;
  }

  function buildBar() {
    const el = document.createElement('div');
    el.className = 'rvt-bar';
    el.dataset.rvtInstance = INSTANCE;

    const NS = 'http://www.w3.org/2000/svg';
    const icon = document.createElementNS(NS, 'svg');
    icon.setAttribute('viewBox', '0 0 16 16');
    icon.setAttribute('width', '16');
    icon.setAttribute('height', '16');
    icon.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', CLOCK);
    path.setAttribute('fill', 'currentColor');
    icon.appendChild(path);

    const time = document.createElement('span');
    time.className = 'rvt-time';

    const billed = document.createElement('span');
    billed.className = 'rvt-billed';

    const vsoLabel = document.createElement('label');
    vsoLabel.className = 'rvt-vso';
    vsoLabel.append('to AB#');
    const vsoInput = document.createElement('input');
    vsoInput.type = 'text';
    vsoInput.inputMode = 'numeric';
    vsoInput.size = 10;
    vsoInput.value = titleVso();
    vsoInput.placeholder = 'VSO';
    vsoInput.setAttribute('aria-label', 'VSO number to bill');
    vsoLabel.appendChild(vsoInput);

    const billing = document.createElement('span');
    billing.className = 'rvt-billing';

    let lookupTimer = null;
    vsoInput.addEventListener('input', () => {
      vsoInput.value = vsoInput.value.replace(/\D/g, '');
      el.classList.toggle('rvt-novso', !vsoInput.value);
      clearTimeout(lookupTimer);
      lookupTimer = setTimeout(() => lookupBilling(vsoInput, billing), 500);
    });

    const logLabel = document.createElement('label');
    logLabel.className = 'rvt-log';
    const logBox = document.createElement('input');
    logBox.type = 'checkbox';
    logBox.checked = true;
    logLabel.append(logBox, ' Log time');
    logBox.addEventListener('change', () => el.classList.toggle('rvt-off', !logBox.checked));

    el.append(icon, time, billed, vsoLabel, billing, logLabel);
    el.classList.toggle('rvt-novso', !vsoInput.value);
    lookupBilling(vsoInput, billing);
    el.title = 'Counted while this PR is on screen and you have been active in the last 5 minutes. '
      + 'Billed time is rounded up to the next 15 minutes.';
    return el;
  }

  /* Show where the time will actually be billed. The service worker repeats
     the lookup at submit, so this is display only. */
  function lookupBilling(input, out) {
    const vso = input.value;
    out.textContent = vso ? 'checking billing VSO…' : '';
    out.className = 'rvt-billing';
    out.title = '';
    if (!vso) return;
    send({ type: 'review-timer:resolve', vso }).then((res) => {
      if (input.value !== vso) return; // edited since
      if (!res || res.status === 'error') {
        out.textContent = "couldn't check billing VSO";
        out.title = (res && res.error) || 'No response from the extension.';
        out.classList.add('rvt-warn');
      } else if (res.billingVso && res.billingVso !== vso) {
        out.textContent = '→ bills to AB#' + res.billingVso;
        out.classList.add('rvt-redirect');
      } else {
        out.textContent = '(no billing VSO)';
      }
    });
  }

  function updateBar(counting) {
    if (!bar) return;
    const total = known + unsent;
    bar.querySelector('.rvt-time').textContent = fmtElapsed(total);
    bar.querySelector('.rvt-billed').textContent = '→ log ' + fmtHours(roundUpMinutes(total));
    bar.classList.toggle('rvt-paused', !counting);
  }

  function checkDialog() {
    checkQueued = false;
    const btn = prKey ? findSubmit() : null;
    if (btn && bar && document.contains(bar) && btn === submitBtn) return;

    if (bar) bar.remove();
    bar = null;
    submitBtn = null;
    if (!btn) return;

    // Footer is the bordered strip holding Cancel / Submit review.
    const footer = btn.closest('.border-top') || btn.parentElement;
    if (!footer || !footer.parentElement) return;
    bar = buildBar();
    submitBtn = btn;
    footer.parentElement.insertBefore(bar, footer);
    hideForeignBars();
    updateBar(true);
  }

  function queueCheck() {
    if (checkQueued) return;
    checkQueued = true;
    requestAnimationFrame(checkDialog);
  }

  const observer = new MutationObserver(queueCheck);

  /* ---------------------------------------------------------------- */
  /* submit capture                                                    */
  /* ---------------------------------------------------------------- */

  function record() {
    if (!bar || !prKey) return;
    if (submitBtn && (submitBtn.disabled || submitBtn.getAttribute('aria-disabled') === 'true')) return;
    if (Date.now() - lastSubmitAt < 3000) return; // click + shortcut can both fire
    lastSubmitAt = Date.now();

    const vso = bar.querySelector('.rvt-vso input').value.replace(/\D/g, '');
    const log = bar.querySelector('.rvt-log input').checked;
    const key = prKey;
    const extra = unsent;
    generation++;
    unsent = 0;
    known = 0;
    send({ type: 'review-timer:submit', prKey: key, vso, title: prTitle(), extraSeconds: extra, log }).then((res) => {
      // The worker never got it: the PR's saved total is untouched, so keep
      // the unsaved seconds with it for the next submit of this PR.
      if (!res) stash(key, extra);
    });
  }

  function onClick(e) {
    if (submitBtn && e.target instanceof Node && submitBtn.contains(e.target)) record();
  }

  function onKeydown(e) {
    if (!bar || e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return;
    const dialog = bar.closest('[role="dialog"]') || bar.parentElement;
    if (dialog && e.target instanceof Node && dialog.contains(e.target)) record();
  }

  /* ---------------------------------------------------------------- */
  /* lifecycle                                                         */
  /* ---------------------------------------------------------------- */

  function start() {
    lastActivity = Date.now();
    ACTIVITY_EVENTS.forEach((evt) => window.addEventListener(evt, onActivity, { passive: true, capture: true }));
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKeydown, true);
    observer.observe(document.body, { childList: true, subtree: true });
    tickTimer = setInterval(tick, 1000);
    drainStash();
    tick();
    queueCheck();
  }

  function stop(info) {
    clearInterval(tickTimer);
    if (info && info.orphaned) {
      stash(prKey, unsent); // the fresh copy of this script picks it up
      unsent = 0;
    } else {
      flush();
    }
    prKey = null;
    observer.disconnect();
    ACTIVITY_EVENTS.forEach((evt) => window.removeEventListener(evt, onActivity, { capture: true }));
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', flush);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKeydown, true);
    if (bar) bar.remove();
    bar = null;
    submitBtn = null;
  }

  ToolRuntime.define('review-timer', { start, stop });
})();
