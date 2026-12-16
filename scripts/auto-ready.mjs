#!/usr/bin/env node
// Labels agent:ready on the issues that a completed issue unblocks, once all their blockers are closed.
// Runs from .github/workflows/auto-ready.yml. Docs: docs/issue-workflow.md, "Perfil rstack".
import {pathToFileURL} from 'node:url';

export const READY = 'agent:ready';
export const SKIP_LABELS = ['agent:ready', 'agent:running', 'agent:review', 'agent:question', 'agent:failed', 'stretch', 'no-auto-ready'];
export const MARKER = 'Unblocked: all blockers closed';

export function commentBody(last) {
  return `${MARKER} (last: #${last}). Labeled ${READY} automatically.`;
}

const labelNames = issue => (issue.labels || []).map(label => (typeof label === 'string' ? label : label.name));
const sameRepo = (item, repositoryUrl) => !item.repository_url || !repositoryUrl || item.repository_url.replace(/\/$/, '') === repositoryUrl.replace(/\/$/, '');

// Why a blocked issue must be left alone, or null if it can be considered.
export function skipReason(issue) {
  if (issue.pull_request) return 'is a pull request';
  if (issue.state !== 'open') return 'is closed';
  const label = labelNames(issue).find(name => SKIP_LABELS.includes(name));
  return label ? `has ${label}` : null;
}

export async function processBlocked(api, number, last, log = console.log) {
  const issue = await api.get(`issues/${number}`);
  const skip = skipReason(issue);
  if (skip) return log(`#${number}: skipped, ${skip}`), 'skipped';
  const blockers = (await api.list(`issues/${number}/dependencies/blocked_by`)).filter(blocker => sameRepo(blocker, issue.repository_url));
  if (!blockers.length) return log(`#${number}: skipped, no blockers in this repo`), 'skipped';
  const open = blockers.filter(blocker => blocker.state !== 'closed').map(blocker => `#${blocker.number}`);
  if (open.length) return log(`#${number}: still blocked by ${open.join(', ')}`), 'blocked';
  const comments = await api.list(`issues/${number}/comments`);
  if (!labelNames(await api.get(`issues/${number}`)).includes(READY)) await api.post(`issues/${number}/labels`, {labels: [READY]});
  if (comments.some(comment => comment.body?.startsWith(MARKER))) log(`#${number}: labeled, comment already there`);
  else {
    const posted = await api.post(`issues/${number}/comments`, {body: commentBody(last)});
    // Two blockers closed at once run in parallel: the run whose comment is not the first one removes its own.
    const all = await api.list(`issues/${number}/comments`);
    if (all.some(comment => comment.body?.startsWith(MARKER) && comment.id < posted.id)) {
      await api.delete(`issues/comments/${posted.id}`);
      log(`#${number}: removed a duplicate comment`);
    }
  }
  log(`#${number}: labeled ${READY} (last blocker: #${last})`);
  return 'labeled';
}

// Handles a closed issue: only "closed as completed" unblocks anything.
export async function onClosed(api, number, log = console.log) {
  const issue = await api.get(`issues/${number}`);
  if (issue.state !== 'closed') return log(`#${number} is open: nothing to do`), {};
  if (issue.state_reason !== 'completed') return log(`#${number} closed as ${issue.state_reason || 'unknown'}: nothing to do`), {};
  const blocked = (await api.list(`issues/${number}/dependencies/blocking`)).filter(item => sameRepo(item, issue.repository_url));
  if (!blocked.length) log(`#${number} blocks no issues in this repo`);
  const results = {};
  for (const {number: b} of blocked) results[b] = await processBlocked(api, b, number, log);
  return results;
}

// Manual re-run without an issue: every open issue whose blockers are all closed, the last one as completed.
export async function sweep(api, log = console.log) {
  const results = {};
  for (const issue of await api.list('issues?state=open')) {
    if (skipReason(issue)) continue;
    const blockers = (await api.list(`issues/${issue.number}/dependencies/blocked_by`)).filter(blocker => sameRepo(blocker, issue.repository_url));
    if (!blockers.length || blockers.some(blocker => blocker.state !== 'closed')) continue;
    const last = blockers.reduce((a, b) => (Date.parse(b.closed_at) > Date.parse(a.closed_at) ? b : a));
    if (last.state_reason !== 'completed') {
      log(`#${issue.number}: last blocker #${last.number} closed as ${last.state_reason || 'unknown'}, skipped`);
      continue;
    }
    results[issue.number] = await processBlocked(api, issue.number, last.number, log);
  }
  return results;
}

export function githubApi({token, repo, base = 'https://api.github.com', fetch = globalThis.fetch}) {
  const headers = {Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28'};
  const call = async (url, init = {}) => {
    const response = await fetch(url, {...init, headers: {...headers, ...init.headers}});
    if (!response.ok) throw new Error(`${init.method || 'GET'} ${url}: ${response.status} ${await response.text()}`);
    return response;
  };
  const url = path => `${base}/repos/${repo}/${path}`;
  return {
    get: async path => (await call(url(path))).json(),
    async list(path) {
      const items = [];
      for (let next = `${url(path)}${path.includes('?') ? '&' : '?'}per_page=100`; next;) {
        const response = await call(next);
        items.push(...(await response.json()));
        next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get('link') || '')?.[1];
      }
      return items;
    },
    post: async (path, body) => (await call(url(path), {method: 'POST', body: JSON.stringify(body), headers: {'Content-Type': 'application/json'}})).json(),
    delete: async path => void (await call(url(path), {method: 'DELETE'})),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const arg = process.argv[2] || '';
  const number = Number(arg);
  if (arg && (!Number.isInteger(number) || number < 1)) throw new Error('usage: auto-ready.mjs [closed issue number]');
  const api = githubApi({token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPOSITORY, base: process.env.GITHUB_API_URL || undefined});
  await (arg ? onClosed(api, number) : sweep(api));
}
