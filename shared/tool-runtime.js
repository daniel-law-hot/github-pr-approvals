/*
 * Content-script side of the on/off switch.
 *
 * Every tool's content_scripts entry loads this file first. All of an
 * extension's content scripts share one isolated world per page, so the
 * guard stops a second copy from replacing a live first one.
 *
 *   ToolRuntime.define('my-tool', {
 *     start() { ...inject, observe... },
 *     stop(info) { ...remove everything start() added... }
 *   });
 *
 * start/stop run whenever the popup toggle changes, on pages that are
 * already open, so stop() must fully undo start() and start() must be safe
 * to call again afterwards.
 *
 * Extension reloads: scripts already on a page are cut off from the extension
 * (every chrome.* call fails) while still running. The watchdog notices and
 * calls stop({ orphaned: true }) so the dead copy removes its UI and can hand
 * unsaved state to the fresh copy the service worker injects (via page
 * localStorage - chrome.storage is gone by then).
 */
(() => {
  'use strict';

  function alive() {
    try {
      return !!(chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  if (globalThis.ToolRuntime && globalThis.ToolRuntime.alive()) return;

  const tools = new Map(); // id -> { start, stop, running }

  function apply(id, enabled, info) {
    const tool = tools.get(id);
    if (!tool || tool.running === enabled) return;
    tool.running = enabled;
    try {
      if (enabled) tool.start();
      else tool.stop(info || {});
    } catch (e) {
      console.error('[toolbox] ' + id + (enabled ? ' start' : ' stop') + ' failed', e);
    }
  }

  // service-worker.js seeds `tools` on install, so a missing entry only means
  // seeding hasn't landed yet - the onChanged listener picks it up when it does.
  function isOn(states, id) {
    return !!(states && states[id]);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.tools) return;
    for (const id of tools.keys()) apply(id, isOn(changes.tools.newValue, id));
  });

  const watchdog = setInterval(() => {
    if (alive()) return;
    clearInterval(watchdog);
    for (const id of tools.keys()) apply(id, false, { orphaned: true });
  }, 1000);

  globalThis.ToolRuntime = {
    alive,
    define(id, hooks) {
      if (tools.has(id)) return;
      tools.set(id, { start: hooks.start, stop: hooks.stop, running: false });
      chrome.storage.local.get('tools', (stored) => apply(id, isOn(stored && stored.tools, id)));
    }
  };
})();
