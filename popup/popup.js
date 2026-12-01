import { TOOLS } from '../shared/registry.js';
import { getToolStates, setToolEnabled } from '../shared/settings.js';

const $ = (id) => document.getElementById(id);

/* What each `requires` value means, and how to tell it's satisfied. */
const REQUIREMENTS = {
  githubToken: {
    met: (stored) => !!(stored.githubToken || '').trim(),
    message: 'Needs a GitHub token.'
  }
};

function openOptions(section) {
  const url = chrome.runtime.getURL('options/options.html') + (section ? '#' + section : '');
  chrome.tabs.create({ url });
  window.close();
}

function link(text, onClick) {
  const a = document.createElement('a');
  a.textContent = text;
  a.href = '#';
  a.addEventListener('click', (e) => {
    e.preventDefault();
    onClick();
  });
  return a;
}

async function render() {
  const [states, stored] = await Promise.all([
    getToolStates(),
    chrome.storage.local.get(Object.keys(REQUIREMENTS))
  ]);

  const list = $('tools');
  const tpl = $('toolRow');
  list.textContent = '';

  for (const tool of TOOLS) {
    const row = tpl.content.firstElementChild.cloneNode(true);
    row.querySelector('.tool-name').textContent = tool.name;
    row.querySelector('.tool-desc').textContent = tool.description;

    const input = row.querySelector('input');
    input.checked = states[tool.id];
    input.setAttribute('aria-label', tool.name);
    input.addEventListener('change', () => setToolEnabled(tool.id, input.checked));

    const unmet = (tool.requires || []).filter((r) => REQUIREMENTS[r] && !REQUIREMENTS[r].met(stored));
    if (unmet.length) {
      const warn = row.querySelector('.tool-warn');
      warn.hidden = false;
      warn.append(REQUIREMENTS[unmet[0]].message + ' ', link('Add one', () => openOptions('github')));
    }

    if (tool.hasOptions) {
      row.querySelector('.tool-desc').append(' ', link('Settings', () => openOptions(tool.id)));
    }

    list.appendChild(row);
  }

  $('footer').textContent = 'Changes apply to open tabs straight away.';
}

$('openOptions').addEventListener('click', () => openOptions());
render();
