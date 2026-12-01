/*
 * The tool catalogue. Pure metadata - no side effects - so the popup,
 * options page and service worker can all import it.
 *
 * Adding a tool:
 *   1. Add an entry here.
 *   2. Put its files in tools/<id>/.
 *   3. If it runs on web pages: add a content_scripts entry to manifest.json
 *      that loads shared/tool-runtime.js first, then tools/<id>/content.js,
 *      and call ToolRuntime.define('<id>', { start, stop }) from it.
 *   4. If it needs the service worker: export `handlers` from
 *      tools/<id>/background.js and import it in background/service-worker.js.
 *   5. If it has settings: add a <section id="<id>"> to options/options.html
 *      and set `hasOptions: true` below.
 */

/**
 * @typedef {Object} Tool
 * @property {string}   id              Stable key - used in storage and message types.
 * @property {string}   name            Shown in the popup.
 * @property {string}   description     One line, shown under the name.
 * @property {boolean}  defaultEnabled  State on first install.
 * @property {string[]} [requires]      Shared settings the tool can't work without ('githubToken').
 * @property {boolean}  [hasOptions]    Options page has a <section id="<id>">.
 */

/** @type {Tool[]} */
export const TOOLS = [
  {
    id: 'pr-approvals',
    name: 'PR approvals',
    description: 'Approval, changes-requested and pending-review counts on GitHub pull request lists.',
    defaultEnabled: true,
    requires: ['githubToken'],
    hasOptions: true
  },
  {
    id: 'review-timer',
    name: 'Review timer',
    description: 'Times PR reviews against the AB# VSO in the title, then lists the time on your time entry page to fill in.',
    defaultEnabled: true,
    hasOptions: true
  }
];
