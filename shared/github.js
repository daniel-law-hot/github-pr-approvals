/*
 * GitHub API access for the service worker. Only the service worker imports
 * this: the token never reaches a content script, and fetching from here
 * avoids CORS (host_permissions covers api.github.com).
 */

const GRAPHQL_URL = 'https://api.github.com/graphql';

export async function getToken() {
  const { githubToken } = await chrome.storage.local.get('githubToken');
  return (githubToken || '').trim();
}

/* Partial failures are normal: one inaccessible repo nulls its own alias
   while the rest of the response still comes back populated, so callers
   should read `data` per field rather than failing on `errors`. */
export async function graphql(token, query) {
  const res = await fetch(GRAPHQL_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/vnd.github+json'
    },
    body: JSON.stringify({ query })
  });

  if (res.status === 401) throw new Error('GitHub rejected the token (401). Check it in the extension options.');
  if (res.status === 403) {
    const body = await res.text();
    if (/saml|sso/i.test(body)) {
      throw new Error('Token needs SSO authorisation for this organisation (403).');
    }
    throw new Error('Forbidden (403) - token scope or rate limit.');
  }
  if (!res.ok) throw new Error(`GitHub API returned ${res.status} ${res.statusText}`);

  return res.json();
}

export async function testToken(token) {
  const t = (token || '').trim();
  if (!t) throw new Error('No token supplied.');
  const json = await graphql(t, '{ viewer { login } rateLimit { remaining resetAt } }');
  if (json.errors && json.errors.length) throw new Error(json.errors[0].message);
  return {
    login: json.data.viewer.login,
    remaining: json.data.rateLimit.remaining,
    resetAt: json.data.rateLimit.resetAt
  };
}

export const handlers = {
  'github:testToken': (msg) => testToken(msg.token)
};
