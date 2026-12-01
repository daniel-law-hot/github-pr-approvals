/*
 * Storage layout (chrome.storage.local):
 *
 *   tools        { [toolId]: boolean }   which tools are switched on
 *   githubToken  string                  shared by every GitHub-backed tool
 *   <toolId>.*   any                     a tool's own settings, prefixed with its id
 *
 * pr-approvals predates the prefix rule and still uses bare `metaSelector`
 * and `debug` keys.
 */
import { TOOLS } from './registry.js';

export async function getToolStates() {
  const { tools = {} } = await chrome.storage.local.get('tools');
  const out = {};
  for (const t of TOOLS) out[t.id] = t.id in tools ? !!tools[t.id] : t.defaultEnabled;
  return out;
}

export async function setToolEnabled(id, enabled) {
  const { tools = {} } = await chrome.storage.local.get('tools');
  await chrome.storage.local.set({ tools: { ...tools, [id]: !!enabled } });
}

/* Run on install/update: write defaults for any tool not yet in storage, and
   carry settings forward from the single-purpose version of the extension. */
export async function migrate() {
  const stored = await chrome.storage.local.get(['tools', 'token', 'githubToken']);

  const tools = { ...(stored.tools || {}) };
  let changed = false;
  for (const t of TOOLS) {
    if (!(t.id in tools)) {
      tools[t.id] = t.defaultEnabled;
      changed = true;
    }
  }
  if (changed) await chrome.storage.local.set({ tools });

  // v1 kept the token under `token`.
  if (stored.token && !stored.githubToken) {
    await chrome.storage.local.set({ githubToken: stored.token });
  }
  if ('token' in stored) await chrome.storage.local.remove('token');
}
