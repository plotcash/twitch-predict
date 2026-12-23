import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MARKER, commentBody, githubApi, onClosed, processBlocked, skipReason, sweep} from '../scripts/auto-ready.mjs';

type Issue = {number: number; state: string; labels: (string | {name: string})[]; state_reason?: string; closed_at?: string; pull_request?: unknown; repository_url?: string};
type Comment = {id: number; body?: string};
type Write = [string, string, ({labels: string[]} | {body: string})?];

const LOCAL = 'https://api.github.com/repos/plotcash/twitch-predict';
const REMOTE = 'https://api.github.com/repos/other/repo';
const issue = (number: number, extra: Partial<Issue> = {}): Issue => ({number, state: 'open', labels: [], repository_url: LOCAL, ...extra});
const closed = (number: number, extra: Partial<Issue> = {}) => issue(number, {state: 'closed', state_reason: 'completed', closed_at: '2026-12-09T10:00:00Z', ...extra});

// In-memory GitHub: issues by number, dependencies, comments. Records every write.
function fakeApi({issues, blockedBy = {}, blocking = {}, comments = {}}: {issues: Issue[]; blockedBy?: Record<number, (number | Issue)[]>; blocking?: Record<number, Issue[]>; comments?: Record<number, Comment[]>}) {
  const writes: Write[] = [];
  let nextId = 1000;
  const byNumber: Record<number, Issue> = Object.fromEntries(issues.map(i => [i.number, i]));
  const blockerOf = (dep: number | Issue) => (typeof dep === 'number' ? byNumber[dep] : dep);
  const blockedIssues = (n: number) => blocking[n] ?? issues.filter(i => (blockedBy[i.number] || []).some(dep => dep === n));
  const match = (re: RegExp, path: string) => {
    const m = re.exec(path);
    return m && m.slice(1).map((part, i) => (i === 0 ? Number(part) : part)) as [number, string?];
  };
  const api = {
    writes,
    async get(path: string) {
      const [n] = match(/^issues\/(\d+)$/, path)!;
      return structuredClone(byNumber[n]);
    },
    async list(path: string): Promise<unknown[]> {
      let m;
      if (path === 'issues?state=open') return issues.filter(i => i.state === 'open');
      if ((m = match(/^issues\/(\d+)\/dependencies\/blocking$/, path))) return blockedIssues(m[0]);
      if ((m = match(/^issues\/(\d+)\/dependencies\/blocked_by$/, path))) return (blockedBy[m[0]] || []).map(blockerOf);
      if ((m = match(/^issues\/(\d+)\/comments$/, path))) return (comments[m[0]] ||= []);
      throw new Error(`unexpected list ${path}`);
    },
    async post(path: string, body: {labels: string[]} | {body: string}) {
      writes.push(['POST', path, body]);
      const [n, kind] = match(/^issues\/(\d+)\/(labels|comments)$/, path)!;
      if ('labels' in body) byNumber[n].labels.push(...body.labels.map(name => ({name})));
      const comment = {id: nextId++, ...body};
      if (kind === 'comments') (comments[n] ||= []).push(comment);
      return comment;
    },
    async delete(path: string) {
      writes.push(['DELETE', path]);
    },
  };
  return api;
}
const quiet = (_line: string) => {};

test('labels and comments a blocked issue once all its blockers are closed', async () => {
  const api = fakeApi({issues: [closed(182), closed(183), issue(184)], blockedBy: {184: [182, 183]}});
  assert.deepEqual(await onClosed(api, 182, quiet), {184: 'labeled'});
  assert.deepEqual(api.writes, [
    ['POST', 'issues/184/labels', {labels: ['agent:ready']}],
    ['POST', 'issues/184/comments', {body: 'Unblocked: all blockers closed (last: #182). Labeled agent:ready automatically.'}],
  ]);
});

test('waits while another blocker is still open', async () => {
  const api = fakeApi({issues: [closed(182), issue(183), issue(184)], blockedBy: {184: [182, 183]}});
  assert.deepEqual(await onClosed(api, 182, quiet), {184: 'blocked'});
  assert.deepEqual(api.writes, []);
});

test('an issue closed as not planned unblocks nothing, and says so', async () => {
  const api = fakeApi({issues: [closed(182, {state_reason: 'not_planned'}), issue(184)], blockedBy: {184: [182]}});
  const lines: string[] = [];
  assert.deepEqual(await onClosed(api, 182, line => lines.push(line)), {});
  assert.deepEqual(api.writes, []);
  assert.match(lines.join('\n'), /not_planned/);
});

test('an issue that is open again does nothing', async () => {
  const api = fakeApi({issues: [issue(182), issue(184)], blockedBy: {184: [182]}});
  assert.deepEqual(await onClosed(api, 182, quiet), {});
  assert.deepEqual(api.writes, []);
});

test('skips closed issues, pull requests and issues with an agent or opt-out label', async () => {
  const skipped = [
    closed(190),
    issue(191, {pull_request: {url: 'x'}}),
    ...['agent:ready', 'agent:running', 'agent:review', 'agent:question', 'agent:failed', 'stretch', 'no-auto-ready'].map((name, i) => issue(192 + i, {labels: [{name}]})),
  ];
  const blockedBy = Object.fromEntries(skipped.map(i => [i.number, [182]]));
  const api = fakeApi({issues: [closed(182), ...skipped, issue(200)], blockedBy: {...blockedBy, 200: [182]}});
  const results = await onClosed(api, 182, quiet);
  assert.equal(results[200], 'labeled');
  for (const i of skipped) assert.equal(results[i.number], 'skipped', `#${i.number}`);
  assert.deepEqual(api.writes.map(w => w[1]), ['issues/200/labels', 'issues/200/comments']);
});

test('labels every issue a closed issue unblocks', async () => {
  const api = fakeApi({issues: [closed(182), issue(184), issue(185)], blockedBy: {184: [182], 185: [182]}});
  assert.deepEqual(await onClosed(api, 182, quiet), {184: 'labeled', 185: 'labeled'});
});

test('re-running never labels or comments twice', async () => {
  const api = fakeApi({issues: [closed(182), issue(184)], blockedBy: {184: [182]}});
  await onClosed(api, 182, quiet);
  assert.deepEqual(await onClosed(api, 182, quiet), {184: 'skipped'});
  assert.equal(api.writes.length, 2);
});

test('does not comment again when a previous run commented but the label was removed', async () => {
  const api = fakeApi({issues: [closed(182), issue(184)], blockedBy: {184: [182]}, comments: {184: [{id: 1, body: commentBody(182)}]}});
  assert.deepEqual(await onClosed(api, 182, quiet), {184: 'labeled'});
  assert.deepEqual(api.writes, [['POST', 'issues/184/labels', {labels: ['agent:ready']}]]);
});

test('a parallel run that commented first wins: the later comment is deleted', async () => {
  const api = fakeApi({issues: [closed(182), closed(183), issue(184)], blockedBy: {184: [182, 183]}});
  const list = api.list;
  // The other run comments between our check and our post.
  let seen = 0;
  api.list = async (path: string) => {
    const items = await list(path);
    if (path === 'issues/184/comments' && seen++ === 0) {
      const result = structuredClone(items);
      items.push({id: 1, body: commentBody(183)});
      return result;
    }
    return items;
  };
  await onClosed(api, 182, quiet);
  const posted = api.writes.findIndex(w => w[1] === 'issues/184/comments');
  assert.ok(posted >= 0);
  assert.deepEqual(api.writes.at(-1), ['DELETE', `issues/comments/${1000 + posted}`]);
});

test('ignores cross-repo dependencies even when their number matches a local issue', async () => {
  const remote = issue(184, {repository_url: REMOTE});
  const api = fakeApi({issues: [closed(182), issue(184)], blocking: {182: [remote]}});
  assert.deepEqual(await onClosed(api, 182, quiet), {});
  assert.deepEqual(api.writes, []);
});

test('ignores blockers from another repo when deciding whether an issue is unblocked', async () => {
  const remoteOpen = issue(900, {repository_url: REMOTE});
  const api = fakeApi({issues: [closed(182), issue(184)], blockedBy: {184: [182, remoteOpen]}});
  assert.deepEqual(await onClosed(api, 182, quiet), {184: 'labeled'});
});

test('skips an issue whose only blockers are in another repo', async () => {
  const remoteClosed = closed(900, {repository_url: REMOTE});
  const api = fakeApi({issues: [issue(184)], blockedBy: {184: [remoteClosed]}});
  assert.equal(await processBlocked(api, 184, 900, quiet), 'skipped');
  assert.deepEqual(api.writes, []);
});

test('the sweep ignores blockers from another repo', async () => {
  const remoteOpen = issue(900, {repository_url: REMOTE});
  const remoteClosed = closed(901, {repository_url: REMOTE});
  const api = fakeApi({
    issues: [closed(182), issue(184), issue(185)],
    blockedBy: {184: [remoteClosed], 185: [182, remoteOpen]},
  });
  assert.deepEqual(await sweep(api, quiet), {185: 'labeled'});
  assert.deepEqual(api.writes.at(-1)?.[2], {body: commentBody(182)});
});

test('the sweep labels open issues whose blockers are closed, naming the last one closed', async () => {
  const api = fakeApi({
    issues: [
      closed(182, {closed_at: '2026-12-09T16:35:12Z'}),
      closed(183, {closed_at: '2026-12-09T11:36:04Z'}),
      closed(170, {state_reason: 'not_planned'}),
      issue(184),
      issue(185),
      issue(186),
      issue(187),
    ],
    blockedBy: {184: [183, 182], 185: [182, 186], 187: [170]},
  });
  assert.deepEqual(await sweep(api, quiet), {184: 'labeled'});
  assert.deepEqual(api.writes.at(-1)?.[2], {body: commentBody(182)});
});

test('the marker matches the comment the workflow posts', () => {
  assert.ok(commentBody(5).startsWith(MARKER));
  assert.equal(skipReason(issue(1, {labels: ['stretch']})), 'has stretch');
  assert.equal(skipReason(issue(1)), null);
});

test('the GitHub client follows pagination and sends the token', async () => {
  const calls: [string, string][] = [];
  const fetch = async (url: string, init: {headers: Record<string, string>}) => {
    calls.push([url, init.headers.Authorization]);
    const page = url.includes('page=2') ? 2 : 1;
    const link = page === 1 ? '<https://api.github.com/repos/o/r/issues/1/dependencies/blocked_by?per_page=100&page=2>; rel="next"' : '';
    return new Response(JSON.stringify([{number: page}]), {headers: {link}});
  };
  const api = githubApi({token: 't', repo: 'o/r', fetch});
  assert.deepEqual(await api.list('issues/1/dependencies/blocked_by'), [{number: 1}, {number: 2}]);
  assert.equal(calls[0][0], 'https://api.github.com/repos/o/r/issues/1/dependencies/blocked_by?per_page=100');
  assert.equal(calls[0][1], 'Bearer t');
  await assert.rejects(githubApi({token: 't', repo: 'o/r', fetch: async () => new Response('nope', {status: 404})}).get('issues/1'), /404/);
});
