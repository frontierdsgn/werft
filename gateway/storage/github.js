// Storage on a GitHub repository through its REST API (fetch only: Workers, Node, Deno). Each save
// is one commit made with the Git data API; the branch only moves forward (or, for a squash, only
// from the head it was read at), so a concurrent save fails instead of overwriting. Paths are relative to `dir`, the site's directory in the repository.
//
// The token needs "Contents: read and write" on that one repository: a fine-grained token, or
// `auth`, a function resolving to { token, committer } such as githubApp (./github-app.js) returns.
// The committer, if given, makes the commits; the editor is always the author. dispatch() starts a
// workflow and needs "Actions: Read and write" as well (githubApp: auth.actions()); runs() and
// failure() read a workflow's runs with the same credentials.

import { messages } from '../messages.js';
import { validPath } from '../paths.js';

const german = messages('de');

const decodeBase64 = (text) => Uint8Array.from(atob(text.replace(/\s/g, '')), (c) => c.charCodeAt(0));
// Text goes into the tree request itself; only other files need a request each.
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const asText = (bytes) => { try { return utf8.decode(bytes); } catch { return null; } };
// Git's object id of a blob, as GitHub would report it.
async function blobId(bytes) {
  const header = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const object = new Uint8Array(header.length + bytes.length);
  object.set(header);
  object.set(bytes, header.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', object))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const encodeBase64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

export function githubStorage({ owner, repo, token, auth = async () => ({ token }), dir = '', api = 'https://api.github.com', fetch: request = globalThis.fetch.bind(globalThis) }) {
  const prefix = dir.replace(/^\/+|\/+$/g, '');
  const full = (p) => (prefix ? `${prefix}/${p}` : p);
  // The caches hold results, never a promise that is still pending: on Cloudflare Workers a promise
  // belongs to the request that made it, and once that request has ended (its browser went away)
  // every other request waiting for it fails. So requests that come at the same time each ask GitHub.
  const commits = new Map();
  const trees = new Map();
  const blobs = new Map();
  const keep = (cache, key, value, limit) => {
    cache.set(key, value);
    if (cache.size > limit) cache.delete(cache.keys().next().value);
    return value;
  };
  // The credentials for several calls at the same time: each asking for its own would get a token of
  // its own when the current one has just run out, and a request has 50 calls in all.
  const held = async () => {
    const own = await auth();
    return async () => own;
  };

  async function gh(path, { method = 'GET', body, root = `/repos/${owner}/${repo}`, credentials = auth } = {}) {
    const { token: bearer } = await credentials();
    const response = await request(`${api}${root}${path}`, {
      method,
      headers: { authorization: `Bearer ${bearer}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'werft', ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text();
      throw Object.assign(new Error(`GitHub ${method} ${path}: ${response.status} ${text.slice(0, 200)}`), { status: response.status >= 500 ? 502 : response.status, github: response.status });
    }
    return { data: response.status === 204 ? null : await response.json(), link: response.headers.get('link') };
  }

  async function commitObject(sha) {
    return commits.get(sha) ?? keep(commits, sha, (await gh(`/git/commits/${sha}`)).data, 500);
  }

  async function head(branch) {
    const { data } = await gh(`/git/ref/heads/${encodeURIComponent(branch)}`).catch((e) => { throw e.github === 404 ? Object.assign(new Error(`Branch ${branch} not found`), { status: 404 }) : e; });
    const commit = await commitObject(data.object.sha);
    return { sha: commit.sha, message: commit.message, date: commit.committer.date };
  }

  // The site directory's files at a commit, from the directory's tree (recursive, one request).
  async function tree(sha) {
    return trees.get(sha) ?? keep(trees, sha, await filesAt(sha), 20);
  }
  async function filesAt(sha) {
    let treeSha = (await commitObject(sha)).tree.sha;
    for (const segment of prefix ? prefix.split('/') : []) {
      const entry = (await gh(`/git/trees/${treeSha}`)).data.tree.find((e) => e.path === segment && e.type === 'tree');
      if (!entry) return [];
      treeSha = entry.sha;
    }
    const { data } = await gh(`/git/trees/${treeSha}?recursive=1`);
    if (data.truncated) throw new Error('The site directory has too many files for one GitHub tree request.');
    return data.tree.filter((e) => e.type === 'blob').map(({ path, mode, sha: blob, size }) => ({ path, mode, type: 'blob', sha: blob, size }));
  }

  async function read(sha, path) {
    const entry = (await tree(sha)).find((e) => e.path === path);
    return entry ? blobs.get(entry.sha) ?? loadBlob(entry.sha) : null;
  }
  const loadBlob = async (sha, credentials) => keep(blobs, sha, decodeBase64((await gh(`/git/blobs/${sha}`, { credentials })).data.content), 500);

  async function objectsAt(expressions, selection) {
    const aliases = expressions.map((_, i) => `e${i}`);
    const variables = { owner, name: repo, ...Object.fromEntries(aliases.map((key, i) => [key, expressions[i]])) };
    const argumentsOf = ['$owner: String!', '$name: String!', ...aliases.map((key) => `$${key}: String!`)].join(', ');
    const fields = aliases.map((key, i) => `f${i}: object(expression: $${key}) { ${selection} }`).join(' ');
    const query = `query(${argumentsOf}) { repository(owner: $owner, name: $name) { ${fields} } }`;
    const { data } = await gh('/graphql', { method: 'POST', body: { query, variables }, root: '' });
    if (data.errors) throw new Error(`GitHub GraphQL: ${data.errors[0].message}`);
    return aliases.map((_, i) => data.data.repository[`f${i}`]);
  }

  // Many files in one GraphQL request (Cloudflare's free plan allows 50 outgoing requests per
  // invocation, and the admin loads up to 50 files at once). Binary or very large files fall back
  // to one REST request each.
  async function readMany(sha, paths) {
    const files = await tree(sha);
    const entries = paths.map((p) => files.find((e) => e.path === p) ?? null);
    // Held here as well: the caches may let go of a file while others are still on their way.
    const found = new Map(entries.filter((e) => e && blobs.has(e.sha)).map((e) => [e.sha, blobs.get(e.sha)]));
    const missing = () => [...new Map(entries.filter((e) => e && !found.has(e.sha)).map((e) => [e.sha, e])).values()];
    const wanted = missing();
    for (let i = 0; i < wanted.length; i += 100) {
      const chunk = wanted.slice(i, i + 100);
      const objects = await objectsAt(chunk.map((e) => `${sha}:${full(e.path)}`), '... on Blob { text isBinary isTruncated }');
      chunk.forEach((e, j) => {
        const blob = objects[j];
        if (blob && blob.text != null && !blob.isBinary && !blob.isTruncated) found.set(e.sha, keep(blobs, e.sha, new TextEncoder().encode(blob.text), 500));
      });
    }
    const rest = missing();
    if (rest.length) {
      const credentials = await held();
      await Promise.all(rest.map(async (e) => found.set(e.sha, await loadBlob(e.sha, credentials))));
    }
    return entries.map((e) => (e ? found.get(e.sha) : null));
  }

  // Moves a branch to a commit that does not follow from its head, only if the head is still `from`.
  // REST can only force such a move unconditionally; GraphQL's updateRefs checks the old value.
  let repositoryId;
  async function replaceRef(branch, from, to) {
    const graphql = async (query, variables) => (await gh('/graphql', { method: 'POST', body: { query, variables }, root: '' })).data;
    repositoryId ??= (await graphql('query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id } }', { owner, name: repo })).data.repository.id;
    const result = await graphql('mutation($id: ID!, $ref: GitRefname!, $from: GitObjectID!, $to: GitObjectID!) { updateRefs(input: { repositoryId: $id, refUpdates: [{ name: $ref, beforeOid: $from, afterOid: $to, force: true }] }) { clientMutationId } }',
      { id: repositoryId, ref: `refs/heads/${branch}`, from, to });
    if (!result.errors) return;
    // GitHub's errors for a changed head vary; the head tells.
    if ((await head(branch).then((h) => h.sha, () => null)) !== from) throw Object.assign(new Error('The branch has moved on.'), { status: 409 });
    throw new Error(`GitHub GraphQL: ${result.errors[0].message}`);
  }

  // parent null creates the branch; squash makes the new commit a root commit, so the branch no
  // longer leads to its earlier commits.
  async function commit({ branch, parent, message, author, changes, squash = false }) {
    const wrong = changes.find((c) => !validPath(c.path));
    if (wrong) throw Object.assign(new Error(`Invalid path ${JSON.stringify(wrong.path)}`), { status: 422 });
    const base = parent && await commitObject(parent);
    const credentials = await held();
    const entries = await Promise.all(changes.map(async ({ path, data }) => {
      if (!data) return { path: full(path), mode: '100644', type: 'blob', sha: null };
      const text = asText(data);
      if (text != null) return { path: full(path), mode: '100644', type: 'blob', content: text, id: await blobId(data) };
      const { data: blob } = await gh('/git/blobs', { method: 'POST', body: { content: encodeBase64(data), encoding: 'base64' }, credentials });
      return { path: full(path), mode: '100644', type: 'blob', sha: blob.sha };
    }));
    const { data: newTree } = await gh('/git/trees', { method: 'POST', body: { ...(base && { base_tree: base.tree.sha }), tree: entries.map(({ id, ...e }) => e) }, credentials });
    const date = new Date().toISOString();
    const { committer } = await credentials();
    const { data: created } = await gh('/git/commits', { method: 'POST', body: { message, tree: newTree.sha, parents: parent && !squash ? [parent] : [], author: { ...author, date }, ...(committer && { committer: { ...committer, date } }) }, credentials });
    try {
      if (!parent) await gh('/git/refs', { method: 'POST', body: { ref: `refs/heads/${branch}`, sha: created.sha }, credentials });
      else if (squash) await replaceRef(branch, parent, created.sha);
      else await gh(`/git/refs/heads/${encodeURIComponent(branch)}`, { method: 'PATCH', body: { sha: created.sha, force: false }, credentials });
    } catch (e) {
      // Not a fast-forward, or the branch exists already: someone saved in between.
      if (e.github === 422 || e.github === 409) throw Object.assign(new Error('The branch has moved on.'), { status: 409 });
      throw e;
    }
    keep(commits, created.sha, created, 500);
    const blobsByPath = Object.fromEntries(entries.filter((e) => e.sha || e.id).map((e) => [prefix ? e.path.slice(prefix.length + 1) : e.path, e.sha ?? e.id]));
    return { sha: created.sha, date: created.committer?.date ?? date, blobs: blobsByPath };
  }

  // Starts a workflow of the repository on `ref` (its trigger workflow_dispatch). A refusal names
  // what is missing as `reason`, a key of gateway/messages.js, for the tick's answer in the
  // admin's language; its message is the German text, for the log.
  async function dispatch(workflow, ref) {
    try {
      await gh(`/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, { method: 'POST', body: { ref }, credentials: auth.actions ?? auth });
    } catch (e) {
      const reason = e.permission ? e.reason ?? { key: 'tick.actionsPermission' }
        : e.github === 403 ? { key: 'tick.actionsPermission' }
          : e.github === 404 ? { key: 'tick.noWorkflow', values: { workflow } }
            : e.github === 422 ? { key: 'tick.notStartable', values: { workflow, ref } }
              : null;
      throw reason ? Object.assign(new Error(german('tick.problem', { reason: german(reason.key, reason.values) })), { plain: true, reason }) : e;
    }
  }

  // Whether commit a is b or one of its ancestors; commits do not change, so neither does the answer.
  const ancestry = new Map();
  async function contains(a, b) {
    if (a === b) return true;
    const key = `${a}...${b}`;
    if (ancestry.has(key)) return ancestry.get(key);
    const status = await gh(`/compare/${a}...${b}?per_page=1`).then((r) => r.data.status, (e) => { if (e.github === 404) return null; throw e; });
    return status === null ? false : keep(ancestry, key, ['identical', 'ahead'].includes(status), 100);
  }

  // A workflow's runs for a commit on a branch, newest first, without those of pull requests (which
  // do not deploy, and may come from a fork's branch of the same name); and the first failed job and
  // step of a run.
  async function runs(workflow, sha, branch) {
    const query = new URLSearchParams({ head_sha: sha, ...(branch && { branch }), per_page: '10' });
    const { data } = await gh(`/actions/workflows/${encodeURIComponent(workflow)}/runs?${query}`, { credentials: auth.actions ?? auth });
    return data.workflow_runs.filter((r) => !String(r.event).startsWith('pull_request')).map((r) => ({ id: r.id, status: r.status, conclusion: r.conclusion, url: r.html_url, createdAt: r.created_at }));
  }
  async function failure(id) {
    const { data } = await gh(`/actions/runs/${id}/jobs?filter=latest`, { credentials: auth.actions ?? auth });
    const job = data.jobs.find((j) => j.conclusion === 'failure');
    return job ? { job: job.name, step: job.steps?.find((s) => s.conclusion === 'failure')?.name ?? null } : null;
  }

  // Deletes a branch if its head is still `sha` (GitHub cannot make a commit without files).
  const removeBranch = (branch, sha) => replaceRef(branch, sha, '0'.repeat(sha.length));

  const toEntry = (c) => ({ sha: c.sha, author: { name: c.commit.author.name, email: c.commit.author.email }, date: c.commit.author.date, message: c.commit.message });

  async function log({ branch, path, limit = 100, skipPrivate = false }) {
    const query = new URLSearchParams({ sha: branch, per_page: String(Math.min(limit, 100)), ...((path || prefix) && { path: full(path ?? '').replace(/\/$/, '') }) });
    const { data: history } = await gh(`/commits?${query}`);
    if (!skipPrivate) return history.map(toEntry);

    // Compare the protected path with every parent without one REST request per commit.
    const ids = [...new Set(history.flatMap((commit) => [commit.sha, ...commit.parents.map((p) => p.sha)]))];
    const protectedAt = new Map();
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100);
      const entries = await objectsAt(chunk.map((sha) => `${sha}:${full('.werft')}`), 'oid');
      chunk.forEach((sha, j) => protectedAt.set(sha, entries[j]?.oid ?? null));
    }
    return history.filter((commit) => {
      const current = protectedAt.get(commit.sha);
      return commit.parents.length
        ? commit.parents.every((parent) => protectedAt.get(parent.sha) === current)
        : current === null;
    }).map(toEntry);
  }

  // The current file was added just after the most recent deletion, or at the start of its history.
  async function creator(branch, path) {
    const file = full(path);
    const query = new URLSearchParams({ sha: branch, path: file, per_page: '100' });
    let author = null;
    for (let page = 1; ; page++) {
      query.set('page', String(page));
      const { data: history } = await gh(`/commits?${query}`);
      if (history.length === 0) return author;
      const objects = await objectsAt(history.map(({ sha }) => `${sha}:${file}`), '__typename');
      for (const [i, commit] of history.entries()) {
        if (objects[i]?.__typename !== 'Blob') return author;
        author = commit.commit.author.email;
      }
      if (history.length < 100) return author;
    }
  }

  return { kind: 'github', head, tree, read, readMany, commit, removeBranch, log, creator, dispatch, contains, runs, failure };
}
