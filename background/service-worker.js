/*
 * Service worker: seeds settings on install and routes runtime messages to
 * the tool that owns them.
 *
 * Message types are namespaced "<owner>:<action>" (e.g. "pr-approvals:fetch").
 * Each module exports `handlers`: { [type]: (msg, sender) => value | Promise }.
 * Service workers can't use dynamic import(), so each tool's background
 * module is imported here by name.
 */
import { migrate } from '../shared/settings.js';
import * as github from '../shared/github.js';
import * as ado from '../shared/ado.js';
import * as prApprovals from '../tools/pr-approvals/background.js';
import * as reviewTimer from '../tools/review-timer/background.js';

const MODULES = [github, ado, prApprovals, reviewTimer];

const handlers = {};
for (const mod of MODULES) {
  for (const [type, fn] of Object.entries(mod.handlers || {})) {
    if (handlers[type]) throw new Error('Duplicate message handler: ' + type);
    handlers[type] = fn;
  }
}

chrome.runtime.onInstalled.addListener(() => {
  migrate().catch((e) => console.error('[toolbox] settings migration failed', e));
  reinjectContentScripts().catch((e) => console.error('[toolbox] re-injection failed', e));
});

/* On install/update/reload Chrome doesn't put content scripts into tabs that
   are already open, and the old copies there are cut off from the extension.
   Inject the new ones so open tabs keep working without a refresh; the old
   copies notice they're orphaned (tool-runtime.js) and step aside. */
async function reinjectContentScripts() {
  for (const cs of chrome.runtime.getManifest().content_scripts || []) {
    const tabs = await chrome.tabs.query({ url: cs.matches });
    for (const tab of tabs) {
      if (!tab.id || tab.discarded) continue;
      try {
        if (cs.css && cs.css.length) await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: cs.css });
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: cs.js });
      } catch (_) {
        // Tab mid-navigation or not scriptable: it gets the scripts on its next load.
      }
    }
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fn = msg && handlers[msg.type];
  if (!fn) return false;
  Promise.resolve()
    .then(() => fn(msg, sender))
    .then(sendResponse)
    .catch((err) => sendResponse({ error: String((err && err.message) || err) }));
  return true; // keep the channel open for the async reply
});
