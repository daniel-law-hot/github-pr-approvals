/*
 * Injects an approvals count into each pull request row.
 *
 * On the pulls inbox each row carries a MetadataContainer holding the
 * status / checks / comments columns. We append a fourth column after
 * Comments, cloning that column's class list so the new cell inherits
 * GitHub's own width and alignment - the class names are hashed per
 * release, so borrowing them at runtime beats hard-coding them.
 *
 * Older list layouts (repo-level /pulls) have no such container, so there
 * is a fallback chain ending at "append to the end of the row".
 */
(() => {
  'use strict';

  const MARK = 'ghprApprovals';   // becomes data-ghpr-approvals on a processed row
  const PR_PATH = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:[/?#]|$)/;

  // Candidates for "the element that is one PR row".
  const ROW_SELECTOR = 'li, [role="row"], [role="listitem"], .Box-row, .js-issue-row';

  // Substring matches are case sensitive, and GitHub uses both
  // MetadataContainer-module__container and PullsInboxSection-module__metadataContainer.
  // Dropping the first letter matches either casing.
  const METADATA_CONTAINER = '[class*="etadataContainer"]';
  const COMMENTS_COLUMN = '[class*="ommentsColumn"]';

  // Last-resort placements, best first, for layouts with no metadata columns.
  const FALLBACK_SELECTORS = [
    '[data-testid*="metadata"]',
    '[class*="trailingBadges"]',
    '[class*="TrailingBadges"]',
    '[class*="Metadata"]',
    '[class*="metadata"]'
  ];

  let settings = { debug: false, metaSelector: '' };
  let injecting = false;
  let scanTimer = null;

  /* ---------------------------------------------------------------- */
  /* row discovery                                                     */
  /* ---------------------------------------------------------------- */

  function parsePr(anchor) {
    let url;
    try {
      url = new URL(anchor.getAttribute('href'), location.origin);
    } catch (_) {
      return null;
    }
    if (url.hostname !== location.hostname) return null;
    const m = PR_PATH.exec(url.pathname);
    if (!m) return null;
    return {
      owner: m[1],
      repo: m[2],
      number: Number(m[3]),
      key: m[1] + '/' + m[2] + '#' + m[3]
    };
  }

  function collectRows() {
    const rows = new Map(); // row element -> pr descriptor
    for (const anchor of document.querySelectorAll('a[href*="/pull/"]')) {
      if (anchor.closest('.ghpr-badge')) continue;
      const pr = parsePr(anchor);
      if (!pr) continue;
      const row = anchor.closest(ROW_SELECTOR) || anchor.parentElement;
      if (!row || row.dataset[MARK]) continue;
      if (!rows.has(row)) rows.set(row, pr);
    }
    return rows;
  }

  function classOf(el) {
    return (el && el.getAttribute && el.getAttribute('class')) || '';
  }

  function query(root, selector) {
    try {
      return root.querySelector(selector);
    } catch (_) {
      return null; // a bad user-supplied selector must not kill the run
    }
  }

  /*
   * Preferred placement: a real column in the inbox metadata grid, to the
   * right of Comments. Returns true if the badge was placed.
   */
  function placeInColumn(row, badge) {
    const container = query(row, settings.metaSelector || METADATA_CONTAINER);
    if (!container) return false;

    const comments = query(container, COMMENTS_COLUMN) || container.lastElementChild;
    if (!comments) return false;

    const column = document.createElement('div');
    column.className = (classOf(comments) + ' ghpr-column').trim();

    const cell = document.createElement('span');
    cell.className = classOf(comments.firstElementChild);
    cell.appendChild(badge);
    column.appendChild(cell);

    badge.classList.add('ghpr-incolumn');
    // If the container is a grid sized for exactly three columns, let the
    // extra track flow sideways rather than wrapping onto a second row.
    container.classList.add('ghpr-host');

    if (comments.parentElement === container) {
      comments.insertAdjacentElement('afterend', column);
    } else {
      container.appendChild(column);
    }
    return true;
  }

  function placeFallback(row, badge) {
    for (const sel of FALLBACK_SELECTORS) {
      const el = query(row, sel);
      if (el && el !== row) {
        el.appendChild(badge);
        return;
      }
    }
    badge.classList.add('ghpr-standalone');
    row.appendChild(badge);
  }

  /* ---------------------------------------------------------------- */
  /* column header                                                     */
  /* ---------------------------------------------------------------- */

  /* Replace an element's visible text while keeping its wrapper markup
     (and therefore GitHub's styling) intact. */
  function relabel(el, text) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let node;
    while ((node = walker.nextNode())) nodes.push(node);
    if (!nodes.length) {
      el.textContent = text;
      return;
    }
    nodes.forEach((n, i) => { n.nodeValue = i === 0 ? text : ''; });
  }

  /* The header row reuses the same column classes as the cells, so a
     "Comments" header is any element matching COMMENTS_COLUMN that is not
     inside a list item. If the header is built some other way this simply
     finds nothing and does nothing. */
  function injectHeader() {
    for (const cell of document.querySelectorAll(COMMENTS_COLUMN)) {
      if (cell.closest('li')) continue;
      if (!cell.parentElement) continue;
      if (cell.parentElement.querySelector('.ghpr-header')) continue;

      const clone = cell.cloneNode(true);
      clone.classList.add('ghpr-header');
      clone.removeAttribute('id');
      clone.querySelectorAll('svg').forEach((s) => s.remove());
      relabel(clone, 'Approvals');
      cell.insertAdjacentElement('afterend', clone);
    }
  }

  /* ---------------------------------------------------------------- */
  /* badge rendering                                                   */
  /* ---------------------------------------------------------------- */

  const ICON = {
    check: 'M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.75.75 0 1 1 1.06-1.06L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z',
    x: 'M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.75.75 0 1 1 1.06 1.06L9.06 8l3.22 3.22a.75.75 0 1 1-1.06 1.06L8 9.06l-3.22 3.22a.75.75 0 0 1-1.06-1.06L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z',
    eye: 'M8 2c1.98 0 3.67.99 4.93 2.08 1.27 1.09 2.19 2.34 2.64 3.02a1.62 1.62 0 0 1 0 1.8c-.45.68-1.37 1.93-2.64 3.02C11.67 13.01 9.98 14 8 14c-1.98 0-3.67-.99-4.93-2.08C1.8 10.83.88 9.58.43 8.9a1.62 1.62 0 0 1 0-1.8c.45-.68 1.37-1.93 2.64-3.02C4.33 2.99 6.02 2 8 2Zm0 2a4 4 0 1 0 0 8 4 4 0 0 0 0-8Zm0 1.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Z'
  };

  function svg(pathD) {
    const NS = 'http://www.w3.org/2000/svg';
    const el = document.createElementNS(NS, 'svg');
    el.setAttribute('viewBox', '0 0 16 16');
    el.setAttribute('width', '14');
    el.setAttribute('height', '14');
    el.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', pathD);
    path.setAttribute('fill', 'currentColor');
    el.appendChild(path);
    return el;
  }

  function part(className, iconKey, text) {
    const span = document.createElement('span');
    span.className = 'ghpr-part ' + className;
    span.appendChild(svg(ICON[iconKey]));
    span.appendChild(document.createTextNode(text));
    return span;
  }

  function createBadge(row) {
    const badge = document.createElement('span');
    badge.className = 'ghpr-badge ghpr-loading';
    badge.textContent = '···';
    badge.title = 'Loading approvals...';

    if (!placeInColumn(row, badge)) placeFallback(row, badge);
    return badge;
  }

  function render(badge, data) {
    badge.classList.remove('ghpr-loading');
    badge.textContent = '';

    if (!data) {
      badge.remove();
      return;
    }

    if (data.error) {
      badge.classList.add('ghpr-error');
      badge.textContent = '!';
      badge.title = data.error;
      return;
    }

    const approvals = data.approvals || 0;
    const changes = data.changesRequested || 0;
    const pending = data.pending || 0;

    badge.classList.toggle('ghpr-approved', data.decision === 'APPROVED');
    badge.classList.toggle('ghpr-blocked', changes > 0);

    badge.appendChild(part('ghpr-approvals', 'check', String(approvals)));
    if (changes > 0) {
      badge.appendChild(part('ghpr-changes', 'x', String(changes)));
    }
    badge.appendChild(part('ghpr-pending', 'eye', String(pending)));

    const lines = [];
    lines.push(approvals === 1 ? '1 approval' : approvals + ' approvals');
    if (data.approvers && data.approvers.length) {
      lines.push('Approved by: ' + data.approvers.join(', '));
    }
    if (changes > 0) {
      lines.push('Changes requested by: ' + (data.blockers || []).join(', '));
    }
    if (pending > 0) {
      lines.push(pending + ' review' + (pending === 1 ? '' : 's') + ' still requested');
    }
    if (data.decision) {
      lines.push('Review decision: ' + data.decision.toLowerCase().replace(/_/g, ' '));
    }
    badge.title = lines.join('\n');
  }

  /* ---------------------------------------------------------------- */
  /* scan + fetch                                                      */
  /* ---------------------------------------------------------------- */

  function applyToAll(map, data) {
    for (const list of map.values()) {
      list.forEach(function (b) { render(b, data); });
    }
  }

  function scan() {
    injecting = true;
    try {
      injectHeader();
    } catch (e) {
      if (settings.debug) console.warn('[pr-approvals] header injection skipped', e);
    }

    const rows = collectRows();
    if (!rows.size) {
      setTimeout(function () { injecting = false; }, 0);
      return;
    }

    const pending = [];
    const badgesByKey = new Map();

    for (const entry of rows) {
      const row = entry[0];
      const pr = entry[1];
      row.dataset[MARK] = '1';
      if (settings.debug) {
        console.log('[pr-approvals] row for', pr.key, row, row.outerHTML.slice(0, 800));
      }
      const badge = createBadge(row);
      if (!badgesByKey.has(pr.key)) {
        badgesByKey.set(pr.key, []);
        pending.push(pr);
      }
      badgesByKey.get(pr.key).push(badge);
    }

    // MutationObserver callbacks are microtasks, so they run before this
    // timeout fires - which is what stops our own DOM writes from
    // re-triggering a scan.
    setTimeout(function () { injecting = false; }, 0);

    if (!pending.length) return;

    chrome.runtime.sendMessage({ type: 'pr-approvals:fetch', prs: pending }, function (res) {
      if (chrome.runtime.lastError) {
        // Usually means the extension reloaded mid-page. Drop the badges.
        for (const list of badgesByKey.values()) {
          list.forEach(function (b) { b.remove(); });
        }
        return;
      }
      if (!res || !running) return;

      if (res.error === 'NO_TOKEN') {
        applyToAll(badgesByKey, { error: 'No GitHub token set. Open the extension options to add one.' });
        return;
      }
      if (res.error) {
        applyToAll(badgesByKey, { error: res.error });
        return;
      }

      for (const entry of badgesByKey) {
        const key = entry[0];
        entry[1].forEach(function (b) { render(b, res.results[key]); });
      }
    });
  }

  function queueScan(delay) {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, delay == null ? 300 : delay);
  }

  /* Remove everything this tool has added to the page. */
  function clearInjected() {
    document.querySelectorAll('.ghpr-column, .ghpr-header').forEach(function (el) { el.remove(); });
    document.querySelectorAll('.ghpr-badge').forEach(function (b) { b.remove(); });
    document.querySelectorAll('.ghpr-host').forEach(function (el) { el.classList.remove('ghpr-host'); });
    document.querySelectorAll('[data-ghpr-approvals]').forEach(function (r) {
      delete r.dataset[MARK];
    });
  }

  function resetAll() {
    clearInjected();
    queueScan(0);
  }

  /* ---------------------------------------------------------------- */
  /* lifecycle (driven by the popup toggle via ToolRuntime)            */
  /* ---------------------------------------------------------------- */

  // GitHub navigates with Turbo/pjax, so load events alone are not enough.
  const NAV_EVENTS = ['turbo:load', 'turbo:render', 'pjax:end', 'popstate'];
  let running = false;

  const observer = new MutationObserver(function () {
    if (injecting) return;
    queueScan();
  });

  function onNavigate() {
    queueScan(150);
  }

  function start() {
    running = true;
    chrome.storage.local.get(['debug', 'metaSelector'], function (stored) {
      if (!running) return; // switched off again before settings arrived
      settings = {
        debug: !!(stored && stored.debug),
        metaSelector: (stored && stored.metaSelector) || ''
      };
      observer.observe(document.body, { childList: true, subtree: true });
      NAV_EVENTS.forEach(function (evt) { window.addEventListener(evt, onNavigate); });
      queueScan(0);
    });
  }

  function stop() {
    running = false;
    observer.disconnect();
    NAV_EVENTS.forEach(function (evt) { window.removeEventListener(evt, onNavigate); });
    clearTimeout(scanTimer);
    clearInjected();
  }

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local') return;
    if (changes.debug) settings.debug = !!changes.debug.newValue;
    if (changes.metaSelector) settings.metaSelector = changes.metaSelector.newValue || '';
    if (running && (changes.githubToken || changes.metaSelector)) resetAll();
  });

  ToolRuntime.define('pr-approvals', { start: start, stop: stop });
})();
