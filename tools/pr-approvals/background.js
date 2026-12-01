/*
 * pr-approvals, service-worker half: batches every PR on the page into
 * GraphQL requests and caches the answers briefly.
 */
import { getToken, graphql } from '../../shared/github.js';

const BATCH_SIZE = 40;      // PRs per GraphQL request
const CACHE_TTL_MS = 60000; // don't re-ask for the same PR within a minute

/** key -> { at: epochMs, value: result } */
const cache = new Map();

// A new token means every cached answer was fetched with the wrong identity.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.githubToken) cache.clear();
});

function chunk(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function buildQuery(prs) {
  const fields = prs.map((pr, i) => `
  p${i}: repository(owner: ${JSON.stringify(pr.owner)}, name: ${JSON.stringify(pr.repo)}) {
    pullRequest(number: ${Number(pr.number)}) {
      reviewDecision
      isDraft
      reviewRequests { totalCount }
      latestOpinionatedReviews(first: 30) {
        nodes { state author { login } }
      }
    }
  }`);
  return `query {${fields.join('\n')}\n}`;
}

async function fetchApprovals(prs) {
  const token = await getToken();
  if (!token) return { error: 'NO_TOKEN' };

  const now = Date.now();
  const results = {};
  const misses = [];

  for (const pr of prs) {
    const hit = cache.get(pr.key);
    if (hit && now - hit.at < CACHE_TTL_MS) results[pr.key] = hit.value;
    else misses.push(pr);
  }

  for (const batch of chunk(misses, BATCH_SIZE)) {
    const json = await graphql(token, buildQuery(batch));
    const data = json.data || {};

    batch.forEach((pr, i) => {
      const node = data[`p${i}`] && data[`p${i}`].pullRequest;
      let value;
      if (!node) {
        value = { error: 'No access to this pull request' };
      } else {
        const reviews = (node.latestOpinionatedReviews && node.latestOpinionatedReviews.nodes) || [];
        const approvers = reviews.filter((r) => r.state === 'APPROVED').map((r) => r.author && r.author.login).filter(Boolean);
        const blockers = reviews.filter((r) => r.state === 'CHANGES_REQUESTED').map((r) => r.author && r.author.login).filter(Boolean);
        value = {
          approvals: reviews.filter((r) => r.state === 'APPROVED').length,
          changesRequested: reviews.filter((r) => r.state === 'CHANGES_REQUESTED').length,
          decision: node.reviewDecision || null,
          pending: (node.reviewRequests && node.reviewRequests.totalCount) || 0,
          isDraft: !!node.isDraft,
          approvers,
          blockers
        };
      }
      cache.set(pr.key, { at: Date.now(), value });
      results[pr.key] = value;
    });
  }

  return { results };
}

export const handlers = {
  'pr-approvals:fetch': (msg) => fetchApprovals(msg.prs || [])
};
