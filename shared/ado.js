/*
 * Azure DevOps (ADO) access for the service worker.
 *
 * Organisation: set once on the options page (`adoOrg`), either
 * https://dev.azure.com/<org> or https://<org>.visualstudio.com. Both forms
 * are covered by host_permissions.
 *
 * Auth: if a PAT is saved (`adoToken`), it's sent as Basic auth. Otherwise
 * the request rides on the browser's own ADO sign-in cookies, which
 * extension requests carry because the org is in host_permissions.
 * X-TFS-FedAuthRedirect: Suppress makes a signed-out request fail with a 401
 * instead of redirecting to the login page.
 */

const ORG_PATTERNS = [
  /^https:\/\/dev\.azure\.com\/[^/?#]+$/i,
  /^https:\/\/[a-z0-9-]+\.visualstudio\.com$/i
];

/** Trimmed org URL without a trailing slash, or '' if it isn't a valid ADO org URL. */
export function normaliseOrg(url) {
  const u = String(url || '').trim().replace(/\/+$/, '');
  return ORG_PATTERNS.some((re) => re.test(u)) ? u : '';
}

async function savedSettings() {
  const { adoOrg, adoToken } = await chrome.storage.local.get(['adoOrg', 'adoToken']);
  return { org: normaliseOrg(adoOrg), pat: (adoToken || '').trim() };
}

function noOrg() {
  return new Error('Azure DevOps organisation not set. Add it in the extension settings (Azure DevOps connection).');
}

function notSignedIn(org, pat) {
  return new Error(pat
    ? 'Azure DevOps rejected the PAT (401). Check it in the extension settings.'
    : 'Not signed in to Azure DevOps in this browser. Sign in at ' + org + ' or add a PAT in the extension settings.');
}

async function adoFetch(org, path, pat) {
  if (!org) throw noOrg();
  const headers = { Accept: 'application/json', 'X-TFS-FedAuthRedirect': 'Suppress' };
  if (pat) headers.Authorization = 'Basic ' + btoa(':' + pat);

  const res = await fetch(org + path, { headers, credentials: pat ? 'omit' : 'include' });
  if (res.status === 401 || res.status === 203 || res.redirected) throw notSignedIn(org, pat);
  if (res.status === 404) throw new Error('Not found in Azure DevOps (check the organisation URL and work item number).');
  if (!res.ok) throw new Error('Azure DevOps returned ' + res.status + ' ' + res.statusText);
  if (!(res.headers.get('content-type') || '').includes('json')) throw notSignedIn(org, pat); // login page
  return res.json();
}

/** All fields of one work item. */
export async function getWorkItemFields(id) {
  const { org, pat } = await savedSettings();
  const json = await adoFetch(org, '/_apis/wit/workitems/' + Number(id) + '?api-version=7.0', pat);
  return json.fields || {};
}

/** Who ADO thinks we are, for the given org and `pat` (or the browser session if empty). */
export async function testConnection(orgIn, patIn) {
  const org = normaliseOrg(orgIn);
  if (!org) throw new Error('Enter the organisation URL, e.g. https://dev.azure.com/your-org');
  const pat = (patIn || '').trim();
  const json = await adoFetch(org, '/_apis/connectionData', pat);
  const user = json.authenticatedUser || {};
  const name = user.providerDisplayName || user.customDisplayName || '';
  if (!name || /anonymous/i.test(name)) throw notSignedIn(org, pat);
  return { user: name, via: pat ? 'PAT' : 'browser session' };
}

export const handlers = {
  'ado:test': (msg) => testConnection(msg.org, msg.pat)
};
