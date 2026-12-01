/*
 * review-timer, time entry page side (Timesheet/EditTime.aspx).
 *
 * Shows a panel of this week's logged review time, grouped by VSO and day.
 * "Fill" adds the hours into that VSO's row for that day; nothing is saved
 * until the user clicks Save Timesheet, and that click is what marks the
 * filled entries as added. "Mark added" ticks one off without filling.
 *
 * Grid layout: one <tr> per task, cells[1] is
 * the case number (VSO id), followed by 7 text inputs Mon..Sun.
 */
(() => {
  'use strict';
  // Matched on the whole host because match patterns are case-sensitive.
  if (!/\/timesheet\/edittime\.aspx$/i.test(location.pathname)) return;

  const DAY_MS = 86400000;
  const ENTRIES_KEY = 'review-timer.entries';
  const SAVE_SELECTOR = '[id$="btnSave"]';

  let panel = null;
  let collapsed = false;
  const filled = new Set(); // entry ids filled into the grid on this page load

  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => resolve(chrome.runtime.lastError ? null : res));
      } catch (_) {
        resolve(null);
      }
    });
  }

  /* ---------------------------------------------------------------- */
  /* reading the timesheet                                             */
  /* ---------------------------------------------------------------- */

  function isMonday(d) {
    return d && !isNaN(d) && d.getDay() === 1;
  }

  /* Monday of the week the page shows, or null if it can't be told for sure.
     The "week dd/mm/yyyy" label wins over ?date= because the prev/next week
     buttons post back without changing the URL. */
  function pageMonday() {
    const m = /week\D{0,20}?(\d{1,2})\/(\d{1,2})\/(\d{2,4})/i.exec(document.body.innerText);
    if (m) {
      let y = Number(m[3]);
      if (y < 100) y += 2000;
      const dmy = new Date(y, Number(m[2]) - 1, Number(m[1]));
      if (isMonday(dmy)) return dmy;
      const mdy = new Date(y, Number(m[1]) - 1, Number(m[2]));
      if (isMonday(mdy)) return mdy;
    }
    const p = new URLSearchParams(location.search).get('date');
    if (p && /^\d{4}-\d{2}-\d{2}$/.test(p)) {
      const [y, mo, d] = p.split('-').map(Number);
      const date = new Date(y, mo - 1, d);
      date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
      return date;
    }
    return null;
  }

  /* case number -> the row's 7 day inputs */
  function gridRows() {
    const rows = {};
    for (const tr of document.querySelectorAll('table tr')) {
      if (!tr.cells || tr.cells.length < 2) continue;
      const inputs = Array.from(tr.querySelectorAll('input[type="text"]'));
      if (inputs.length !== 7) continue;
      const key = tr.cells[1].textContent.trim();
      if (/^\d+$/.test(key)) rows[key] = inputs;
    }
    return rows;
  }

  /* ---------------------------------------------------------------- */
  /* adding a task row through the page's own Add Task form            */
  /* ---------------------------------------------------------------- */

  function outsidePanel(node) {
    return !node.closest('.rvt-panel');
  }

  /* The page's case-number box and Add Task button. Known ids first (read off
     the live page 2026-12-02: plain submit, no client-side validation; the
     Workstream/Task/Activity dropdowns beside them are the other way to pick a
     task and aren't needed). Falls back to finding the button by its label,
     and returns null rather than guess when the box is ambiguous. */
  function addTaskControls() {
    const knownBox = document.getElementById('ctl00_cphMain_txtCaseNumber');
    const knownBtn = document.getElementById('ctl00_cphMain_btnAddTask');
    if (knownBox && knownBtn) return { btn: knownBtn, input: knownBox };

    const btn = Array.from(document.querySelectorAll('input[type="submit"], input[type="button"], button, a'))
      .filter(outsidePanel)
      .find((b) => /^\s*add\s*task\s*$/i.test(b.value || b.textContent || ''));
    if (!btn) return null;

    const gridInputs = new Set(Object.values(gridRows()).flat());
    const boxes = (root) => Array.from(root.querySelectorAll('input[type="text"], input:not([type])'))
      .filter((i) => outsidePanel(i) && !gridInputs.has(i) && !i.disabled && !i.readOnly);

    // Prefer a box whose id/name mentions "case"; else the one text box
    // sharing the nearest container with the button.
    const named = boxes(document).find((i) => /case/i.test(i.id + ' ' + i.name));
    if (named) return { btn, input: named };
    for (let node = btn.parentElement; node && node !== document.body; node = node.parentElement) {
      const near = boxes(node);
      if (near.length === 1) return { btn, input: near[0] };
      if (near.length > 1) return null;
    }
    return null;
  }

  /* Hours typed or filled into the grid but not saved yet. Add Task posts the
     page back, which would most likely throw them away. */
  function gridIsDirty() {
    return Object.values(gridRows()).flat().some((i) => i.value !== i.defaultValue);
  }

  /** Types the case number and clicks Add Task. Returns an error, or null. */
  function addRow(vso) {
    if (gridIsDirty()) return 'Save Timesheet first: adding a task reloads the page and would drop unsaved hours.';
    const c = addTaskControls();
    if (!c) return "Couldn't find the case number box and Add Task button on this page.";
    c.input.focus();
    c.input.value = vso;
    c.input.dispatchEvent(new Event('input', { bubbles: true }));
    c.input.dispatchEvent(new Event('change', { bubbles: true }));
    c.btn.click(); // ASP.NET postback; the panel re-renders on the reloaded page
    return null;
  }

  function startOfDay(ms) {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    return d;
  }

  function isoDate(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function fmtHours(minutes) {
    return String(Math.round((minutes / 60) * 100) / 100);
  }

  /* Where a group would go, or why it can't. */
  function target(group, monday, rows) {
    if (!group.vso) return { reason: 'No VSO on these reviews' };
    if (group.unresolved) return { reason: "Couldn't check billing VSO", detail: group.error, retry: true };
    if (!monday) return { reason: "Can't tell which week this page shows" };
    const idx = Math.round((group.day - monday) / DAY_MS);
    if (idx < 0 || idx > 6) return { reason: 'Different week', otherWeek: true };
    const inputs = rows[group.vso];
    if (!inputs) return { noRow: true };
    const input = inputs[idx];
    if (input.disabled || input.readOnly) return { reason: 'Week is submitted' };
    return { input };
  }

  /* ---------------------------------------------------------------- */
  /* grouping                                                          */
  /* ---------------------------------------------------------------- */

  /* One row per review: entries for the same PR on the same day (a PR
     reviewed twice) share a row and its "N reviews" count. */
  function group(entries) {
    const map = new Map();
    for (const e of entries) {
      const day = startOfDay(e.at);
      // Bill to the billing VSO when the ticket has one. Entries whose lookup
      // hasn't succeeded stay apart so they can't be filled onto the ticket.
      const unresolved = !!e.vso && e.billingStatus !== 'ok';
      const billTo = unresolved ? e.vso : (e.billingVso || e.vso);
      const key = e.prKey + '|' + (unresolved ? '?' : '') + (billTo || '') + '|' + day.getTime();
      if (!map.has(key)) {
        map.set(key, {
          prKey: e.prKey, title: e.title, ticket: e.vso, vso: billTo, unresolved,
          error: e.billingError, day, minutes: 0, seconds: 0, entries: []
        });
      }
      const g = map.get(key);
      g.minutes += e.minutesOverride != null ? e.minutesOverride : e.minutes; // Edit wins
      g.rounded = (g.rounded || 0) + e.minutes;
      g.seconds += e.seconds || 0;
      g.entries.push(e);
    }
    const groups = Array.from(map.values());
    for (const g of groups) {
      g.ids = g.entries.map((e) => e.id);
      g.edited = g.entries.some((e) => e.minutesOverride != null);
      g.added = g.entries.every((e) => e.added);
      g.filled = g.entries.every((e) => filled.has(e.id));
    }
    // Outstanding first, newest day first, then PR.
    groups.sort((a, b) => (a.added - b.added) || (b.day - a.day) || a.prKey.localeCompare(b.prKey));
    return groups;
  }

  /* ---------------------------------------------------------------- */
  /* panel                                                             */
  /* ---------------------------------------------------------------- */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(text, onClick, className) {
    const b = el('button', 'rvt-btn' + (className ? ' ' + className : ''), text);
    b.type = 'button'; // never submit the ASP.NET form
    b.addEventListener('click', (e) => {
      e.preventDefault();
      onClick();
    });
    return b;
  }

  function fmtElapsed(s) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h) return h + 'h ' + String(m).padStart(2, '0') + 'm';
    return m + 'm ' + String(sec).padStart(2, '0') + 's';
  }

  const ICON_COPY = 'M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25ZM5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z';
  const ICON_PENCIL = 'M11.013 1.427a1.75 1.75 0 0 1 2.474 0l1.086 1.086a1.75 1.75 0 0 1 0 2.474l-8.61 8.61c-.21.21-.47.364-.756.445l-3.251.93a.75.75 0 0 1-.927-.928l.929-3.25c.081-.286.235-.547.445-.758l8.61-8.61Zm.176 4.823L9.75 4.81l-6.286 6.287a.253.253 0 0 0-.064.108l-.558 1.953 1.953-.558a.253.253 0 0 0 .108-.064Zm1.238-3.763a.25.25 0 0 0-.354 0L10.811 3.75l1.439 1.44 1.263-1.263a.25.25 0 0 0 0-.354Z';
  const ICON_X = 'M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.75.75 0 1 1 1.06 1.06L9.06 8l3.22 3.22a.75.75 0 1 1-1.06 1.06L8 9.06l-3.22 3.22a.75.75 0 0 1-1.06-1.06L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z';
  const ICON_CHECK = 'M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.75.75 0 1 1 1.06-1.06L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z';

  function icon(d) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '14');
    svg.setAttribute('height', '14');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', 'currentColor');
    svg.appendChild(path);
    return svg;
  }

  /* The page is plain http, so navigator.clipboard (secure contexts only) is
     usually missing; fall back to a hidden textarea + execCommand. */
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_) { /* fall through */ }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.className = 'rvt-clip'; // ignored by the page watcher below
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    ta.remove();
    return ok;
  }

  function copyButton(text) {
    const b = el('button', 'rvt-btn rvt-copy');
    b.type = 'button';
    b.title = 'Copy ' + text;
    b.setAttribute('aria-label', 'Copy ' + text + ' hours');
    b.appendChild(icon(ICON_COPY));
    b.addEventListener('click', async (e) => {
      e.preventDefault();
      const ok = await copyText(text);
      b.textContent = '';
      b.appendChild(icon(ok ? ICON_CHECK : ICON_COPY));
      b.classList.toggle('rvt-copied', ok);
      b.title = ok ? 'Copied ' + text : "Couldn't copy - select it manually";
      setTimeout(() => {
        b.textContent = '';
        b.appendChild(icon(ICON_COPY));
        b.classList.remove('rvt-copied');
        b.title = 'Copy ' + text;
      }, 1500);
    });
    return b;
  }

  function fill(g, input) {
    const current = parseFloat(input.value) || 0;
    input.value = fmtHours(current * 60 + g.minutes);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.classList.add('rvt-filled');
    g.ids.forEach((id) => filled.add(id));
  }

  async function render() {
    const res = await send({ type: 'review-timer:list' });
    if (!res || !res.entries) return;

    const monday = pageMonday();
    const rows = gridRows();
    const groups = group(res.entries);
    const outstanding = groups.filter((g) => !g.added);

    if (!panel) {
      panel = el('aside', 'rvt-panel');
      panel.setAttribute('aria-label', 'Review time');
      document.body.appendChild(panel);
    }
    panel.textContent = '';
    panel.classList.toggle('rvt-collapsed', collapsed);

    // header
    const head = el('div', 'rvt-head');
    const title = el('strong', null, 'Review time');
    const owed = outstanding.reduce((n, g) => n + g.minutes, 0);
    const badge = el('span', 'rvt-count', owed ? fmtHours(owed) + 'h to add' : 'all added');
    const toggle = button(collapsed ? 'Show' : 'Hide', () => {
      collapsed = !collapsed;
      render();
    }, 'rvt-link');
    head.append(title, badge, toggle);
    panel.appendChild(head);
    if (collapsed) return;

    const since = new Date(res.since);
    const hhmm = since.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
    panel.appendChild(el('div', 'rvt-sub',
      'Since ' + since.toLocaleDateString(undefined, DAY_FMT) + ', ' + hhmm + '. Resets '
      + since.toLocaleDateString(undefined, { weekday: 'long' }) + ' ' + hhmm + ' (change in Settings).'));

    if (!groups.length) {
      panel.appendChild(el('div', 'rvt-empty', 'No reviews logged yet this week.'));
      return;
    }

    const list = el('ul', 'rvt-list');
    const fillable = [];
    for (const g of groups) list.appendChild(entryRow(g, monday, rows, fillable));
    panel.appendChild(list);

    if (fillable.length > 1) {
      panel.appendChild(button('Fill all (' + fillable.length + ')', () => {
        fillable.forEach((f) => fill(f.g, f.input));
        render();
      }, 'rvt-primary'));
    }
    panel.appendChild(el('div', 'rvt-sub',
      'Fill adds hours to the grid without saving. Clicking Save Timesheet marks filled rows as added.'));
  }

  const DAY_FMT = { weekday: 'short', day: 'numeric', month: 'short' };

  /* Line 1: owner/repo#43 (4m 45s)                         Wed, 2 Dec
     Line 2: AB#123456 [status]               1 review  [Fill 0.25h] [copy]
     The PR title is in the row's hover tooltip. */
  function rowShell(prKey, seconds, day) {
    const li = el('li', 'rvt-row');
    const line1 = el('div', 'rvt-line1');
    const real = el('span', 'rvt-real', fmtElapsed(seconds));
    real.title = 'Actual time on the PR page';
    line1.append(el('span', 'rvt-pr', prKey), real, el('span', 'rvt-day', day.toLocaleDateString(undefined, DAY_FMT)));
    const line2 = el('div', 'rvt-line2');
    li.append(line1, line2);
    return { li, line2 };
  }

  function entryRow(g, monday, rows, fillable) {
    const t = g.added || g.filled ? null : target(g, monday, rows);
    let tag = null;
    if (g.added) tag = el('span', 'rvt-tag rvt-tag-done', 'added');
    else if (g.filled) tag = el('span', 'rvt-tag rvt-tag-pending', 'filled - Save Timesheet to keep');
    else if (t.noRow) {
      tag = el('span', 'rvt-tag rvt-tag-warn', 'no row');
      tag.title = 'No row for AB#' + g.vso + ' on this timesheet. Add the task, then Fill.';
    }
    const { li, line2 } = rowShell(g.prKey, g.seconds, g.day);
    if (g.added) li.classList.add('rvt-done');
    li.title = g.title || g.prKey;

    const vso = el('span', 'rvt-vso-id', g.vso ? 'AB#' + g.vso : 'No VSO');
    line2.appendChild(vso);
    if (g.ticket && g.ticket !== g.vso) {
      vso.title = 'Billing VSO for AB#' + g.ticket;
      line2.appendChild(el('span', 'rvt-via', 'via AB#' + g.ticket));
    }
    if (tag) line2.appendChild(tag);
    if (g.edited) {
      const ed = el('span', 'rvt-tag rvt-tag-edited', 'edited');
      ed.title = 'Edited from ' + fmtHours(g.rounded) + 'h (actual time rounded up). Clear the box to go back.';
      line2.appendChild(ed);
    }
    line2.appendChild(el('span', 'rvt-n', g.entries.length + (g.entries.length === 1 ? ' review' : ' reviews')));

    const actions = el('span', 'rvt-actions');
    const hours = fmtHours(g.minutes);
    if (editing && editing.id === g.ids[0] && !g.added && !g.filled) {
      actions.append(...timeEditor(g));
      line2.appendChild(actions);
      return li;
    }
    // Pen: the left half of a split [✎|Fill 0.5h] button when the row can be
    // filled, otherwise a small icon button of its own, first in the row.
    let edit = null;
    if (!g.added && !g.filled) {
      edit = button('', () => {
        editing = { id: g.ids[0], value: hours };
        render();
      }, 'rvt-edit-btn');
      edit.appendChild(icon(ICON_PENCIL));
      edit.title = 'Edit the hours for this review';
      edit.setAttribute('aria-label', 'Edit hours');
    }
    if (g.added) {
      actions.append(button('Undo', () => mark(g.ids, false), 'rvt-link'));
    } else if (t && t.input) {
      fillable.push({ g, input: t.input });
      const fillBtn = button('Fill ' + hours + 'h', () => {
        fill(g, t.input);
        render();
      });
      const split = el('span', 'rvt-split');
      split.append(edit, fillBtn);
      actions.append(split);
      edit = null; // placed
    } else if (edit) {
      actions.append(edit);
      edit = null;
    }
    if (!g.added && t && !t.noRow && !t.input) { // no row: the pill says so
      if (t.otherWeek) {
        const a = el('a', 'rvt-link', 'Open week');
        a.href = location.pathname + '?date=' + isoDate(g.day);
        actions.append(a);
      } else {
        const reason = el('span', 'rvt-reason', t.reason);
        if (t.detail) reason.title = t.detail;
        actions.append(reason);
        if (t.retry) actions.append(button('Retry', render, 'rvt-link')); // list re-tries lookups
      }
    }
    if (t && t.noRow) {
      const add = button('Add row', () => {
        const err = addRow(g.vso);
        if (err) {
          add.title = err;
          add.textContent = 'Add row ⚠';
          add.classList.add('rvt-btn-err');
        } else {
          // The page watcher re-renders the panel once the page updates the grid.
          add.disabled = true;
          add.textContent = 'Adding…';
          setTimeout(() => {
            if (!add.isConnected) return;
            add.disabled = false;
            add.textContent = 'Add row';
            add.title = 'No change from the page after 30 seconds. Try again, or add it by hand.';
          }, 30000);
        }
      });
      add.title = 'Add AB#' + g.vso + " to this timesheet with the page's Add Task (reloads the grid)";
      actions.append(add);
    }
    actions.append(copyButton(hours));
    line2.appendChild(actions);
    return li;
  }

  /* ---------------------------------------------------------------- */
  /* custom time                                                       */
  /* ---------------------------------------------------------------- */

  // The row being edited, kept outside the DOM so the draft survives the
  // panel re-rendering (storage changes, grid updates) mid-edit.
  let editing = null; // { id: first entry id of the row, value: draft hours }

  /* [Save| 0.5 h |✕] in place of the row's buttons - the same split shape as
     [✎|Fill 0.5h]: Save where the pen was, cancel on the far right.
     Hours, as the timesheet takes them. Enter saves, Esc cancels, an empty box
     reverts to the rounded actual time. */
  function timeEditor(g) {
    const box = el('input', 'rvt-edit');
    box.type = 'text';
    box.inputMode = 'decimal';
    box.value = editing.value;
    box.setAttribute('aria-label', 'Hours for this review');
    const field = el('label', 'rvt-edit-field');
    field.append(box, el('span', 'rvt-unit', 'h'));

    const cancel = () => {
      editing = null;
      render();
    };
    const commit = () => {
      const raw = box.value.trim();
      const h = parseFloat(raw);
      if (raw !== '' && !(h >= 0 && h <= 24)) {
        field.classList.add('rvt-edit-bad');
        field.title = 'Enter hours between 0 and 24, e.g. 0.5';
        return;
      }
      editing = null;
      send({ type: 'review-timer:setMinutes', ids: g.ids, minutes: raw === '' ? null : Math.round(h * 60) }).then(render);
    };

    box.addEventListener('input', () => {
      editing.value = box.value;
      field.classList.remove('rvt-edit-bad');
      field.title = '';
    });
    box.addEventListener('keydown', (e) => {
      // Enter in a text box would submit the page's ASP.NET form; keep it here.
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        commit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancel();
      }
    });
    setTimeout(() => {
      box.focus();
      box.setSelectionRange(box.value.length, box.value.length);
    }, 0);

    const cancelBtn = button('', cancel, 'rvt-edit-btn');
    cancelBtn.appendChild(icon(ICON_X));
    cancelBtn.title = 'Cancel (Esc)';
    cancelBtn.setAttribute('aria-label', 'Cancel');
    const saveBtn = button('Save', commit, 'rvt-save');
    saveBtn.title = 'Save (Enter). Save an empty box to go back to the rounded actual time.';

    const split = el('span', 'rvt-split');
    split.append(saveBtn, field, cancelBtn);
    return [split];
  }

  function mark(ids, added) {
    send({ type: 'review-timer:mark', ids, added }).then(render);
  }

  /* Save Timesheet posts the page back; mark what we filled before it goes. */
  function onClick(e) {
    if (!filled.size || !(e.target instanceof Element)) return;
    if (!e.target.closest(SAVE_SELECTOR)) return;
    send({ type: 'review-timer:mark', ids: Array.from(filled), added: true });
  }

  function onStorage(changes, area) {
    if (area === 'local' && changes[ENTRIES_KEY] && panel) render();
  }

  /* Add Task (and other page buttons) can swap the grid in place via an
     ASP.NET partial postback instead of reloading the page, so the panel
     would keep showing "Adding..." / "no row" for a row that now exists.
     Re-render whenever the page changes outside the panel. */
  let pageTimer = null;
  const pageObserver = new MutationObserver((mutations) => {
    const ours = (n) => n.nodeType === 1 && (n.classList.contains('rvt-clip') || n.classList.contains('rvt-panel'));
    const relevant = mutations.some((m) =>
      !(m.target instanceof Element && m.target.closest('.rvt-panel'))
      && !(Array.from(m.addedNodes).concat(Array.from(m.removedNodes)).every(ours)));
    if (!relevant) return;
    clearTimeout(pageTimer);
    pageTimer = setTimeout(() => { if (panel) render(); }, 250);
  });

  function start() {
    document.addEventListener('click', onClick, true);
    chrome.storage.onChanged.addListener(onStorage);
    pageObserver.observe(document.body, { childList: true, subtree: true });
    render();
  }

  function stop() {
    document.removeEventListener('click', onClick, true);
    chrome.storage.onChanged.removeListener(onStorage);
    pageObserver.disconnect();
    clearTimeout(pageTimer);
    if (panel) panel.remove();
    panel = null;
  }

  ToolRuntime.define('review-timer', { start, stop });
})();
