const $ = (id) => document.getElementById(id);

/* ------------------------------------------------------------------ */
/* GitHub connection                                                   */
/* ------------------------------------------------------------------ */

const githubStatus = $('githubStatus');

function setStatus(text, kind) {
  githubStatus.textContent = text;
  githubStatus.className = 'status ' + (kind || '');
}

$('saveToken').addEventListener('click', () => {
  chrome.storage.local.set({ githubToken: $('githubToken').value.trim() }, () =>
    setStatus('Saved. Open GitHub tabs pick it up automatically.', 'ok')
  );
});

$('clearToken').addEventListener('click', () => {
  chrome.storage.local.remove('githubToken', () => {
    $('githubToken').value = '';
    setStatus('Token cleared.', 'ok');
  });
});

$('testToken').addEventListener('click', () => {
  const token = $('githubToken').value.trim();
  if (!token) {
    setStatus('Enter a token first.', 'err');
    return;
  }
  setStatus('Checking...');
  chrome.runtime.sendMessage({ type: 'github:testToken', token }, (res) => {
    if (chrome.runtime.lastError) {
      setStatus(chrome.runtime.lastError.message, 'err');
    } else if (!res || res.error) {
      setStatus((res && res.error) || 'No response from the extension.', 'err');
    } else {
      setStatus(`Authenticated as ${res.login}. ${res.remaining} API points left this hour.`, 'ok');
    }
  });
});

/* ------------------------------------------------------------------ */
/* Azure DevOps connection                                             */
/* ------------------------------------------------------------------ */

const adoStatus = $('adoStatus');

function setAdoStatus(text, kind) {
  adoStatus.textContent = text;
  adoStatus.className = 'status ' + (kind || '');
}

// Same rule as shared/ado.js: https://dev.azure.com/<org> or https://<org>.visualstudio.com
function normaliseOrg(url) {
  const u = String(url || '').trim().replace(/\/+$/, '');
  return /^https:\/\/dev\.azure\.com\/[^/?#]+$/i.test(u) || /^https:\/\/[a-z0-9-]+\.visualstudio\.com$/i.test(u) ? u : '';
}

chrome.storage.local.get(['adoOrg', 'adoToken'], (stored) => {
  $('adoOrg').value = stored.adoOrg || '';
  $('adoToken').value = stored.adoToken || '';
});

$('saveAdo').addEventListener('click', () => {
  const raw = $('adoOrg').value.trim();
  const org = normaliseOrg(raw);
  if (raw && !org) {
    setAdoStatus('Organisation URL should look like https://dev.azure.com/your-org or https://your-org.visualstudio.com', 'err');
    return;
  }
  $('adoOrg').value = org;
  chrome.storage.local.set({ adoOrg: org, adoToken: $('adoToken').value.trim() }, () =>
    setAdoStatus(!org ? 'Saved, but no organisation set: billing VSO lookups are off.'
      : $('adoToken').value.trim() ? 'Saved, using the PAT.' : 'Saved, using your browser sign-in.', 'ok')
  );
});

$('testAdo').addEventListener('click', () => {
  setAdoStatus('Checking...');
  chrome.runtime.sendMessage({ type: 'ado:test', org: $('adoOrg').value.trim(), pat: $('adoToken').value.trim() }, (res) => {
    if (chrome.runtime.lastError) {
      setAdoStatus(chrome.runtime.lastError.message, 'err');
    } else if (!res || res.error) {
      setAdoStatus((res && res.error) || 'No response from the extension.', 'err');
    } else {
      setAdoStatus(`Signed in as ${res.user} (via ${res.via}).`, 'ok');
    }
  });
});

/* ------------------------------------------------------------------ */
/* Per-tool settings: saved on change, no Save button.                 */
/* Map each input id to its storage key; checkboxes store booleans.    */
/* ------------------------------------------------------------------ */

const TOOL_FIELDS = {
  metaSelector: 'metaSelector',            // pr-approvals
  debug: 'debug',                          // pr-approvals
  resetDay: 'review-timer.resetDay',       // review-timer: '0'..'6', Sunday = 0
  resetTime: 'review-timer.resetTime'      // review-timer: 'HH:MM'
};

chrome.storage.local.get(['githubToken', ...Object.values(TOOL_FIELDS)], (stored) => {
  $('githubToken').value = stored.githubToken || '';
  for (const [id, key] of Object.entries(TOOL_FIELDS)) {
    const el = $(id);
    if (el.type === 'checkbox') el.checked = !!stored[key];
    else if (stored[key] != null) el.value = stored[key]; // unset: keep the HTML default
  }
});

for (const [id, key] of Object.entries(TOOL_FIELDS)) {
  const el = $(id);
  el.addEventListener('change', () => {
    const value = el.type === 'checkbox' ? el.checked : el.value.trim();
    chrome.storage.local.set({ [key]: value });
  });
}
