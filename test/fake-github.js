// An in-memory stand-in for the parts of GitHub's REST API that githubStorage uses: refs, the Git
// data API (blobs, trees, commits), the commit list with path filter and pagination, and the GraphQL
// queries it sends (files, a checked forced ref update). With `app`
// ({ id, slug, publicKey }), it is a GitHub App installed on the repository: it checks the app's
// JWTs, issues installation tokens for the permissions it was granted (`grant()` changes them) and
// accepts only those on the repository. `workflows` (file → has a workflow_dispatch trigger, or
// 'forbidden' for a token without the permission) can be started; `dispatches` lists the starts.
// `run()` adds a workflow run for a commit (its jobs and steps say what failed) and returns it, to
// change its status; the runs are listed per workflow and commit. `now` is its clock.
import { createHash, verify } from 'node:crypto';

export function fakeGitHub({ owner = 'o', repo = 'r', api = 'https://api.github.test', app = null, tokenTtl = 3600, now = Date.now, workflows = {} } = {}) {
  let granted = { contents: 'write' };
  const dispatches = [];
  const runs = [];
  const objects = new Map();
  const refs = new Map();
  const put = (object) => { const sha = createHash('sha1').update(JSON.stringify(object)).digest('hex'); objects.set(sha, object); return sha; };
  // Blobs under their real git object id, as GitHub names them.
  const putBlob = (bytes) => { const sha = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'); objects.set(sha, { type: 'blob', data: bytes.toString('base64') }); return sha; };
  const requests = [];

  // flat: Map path → blob sha; returns the root tree's sha.
  function writeTree(flat) {
    const here = new Map();
    const sub = new Map();
    for (const [path, sha] of flat) {
      const [first, ...rest] = path.split('/');
      if (rest.length) { if (!sub.has(first)) sub.set(first, new Map()); sub.get(first).set(rest.join('/'), sha); } else here.set(first, sha);
    }
    const entries = [...here].map(([path, sha]) => ({ path, mode: '100644', type: 'blob', sha }));
    for (const [path, files] of sub) entries.push({ path, mode: '040000', type: 'tree', sha: writeTree(files) });
    return put({ type: 'tree', entries: entries.sort((a, b) => a.path.localeCompare(b.path)) });
  }

  function flatten(treeSha, prefix = '', out = new Map(), withTrees = null) {
    for (const e of objects.get(treeSha).entries) {
      const path = prefix + e.path;
      if (e.type === 'tree') { withTrees?.push({ ...e, path }); flatten(e.sha, `${path}/`, out, withTrees); } else { out.set(path, e.sha); withTrees?.push({ ...e, path, size: objects.get(e.sha).data.length }); }
    }
    return out;
  }

  function makeCommit({ message, tree, parents, author, committer = author }) {
    const date = author.date ?? new Date().toISOString();
    return put({ type: 'commit', message, tree, parents, author: { ...author, date }, committer: { ...committer, date: committer.date ?? date }, n: objects.size });
  }

  const commitJSON = (sha) => { const c = objects.get(sha); return { sha, message: c.message, tree: { sha: c.tree }, parents: c.parents.map((p) => ({ sha: p })), author: c.author, committer: c.committer }; };

  // Seeds a branch with one commit holding `files` (path → text).
  function seed(files, { branch = 'main', author = { name: 'Ada', email: 'admin@test' } } = {}) {
    const flat = new Map(Object.entries(files).map(([p, text]) => [p, putBlob(Buffer.from(text))]));
    refs.set(branch, makeCommit({ message: 'init', tree: writeTree(flat), parents: [], author }));
  }

  const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

  // GitHub App: the issued installation tokens (token → { repositories, permissions, expires }).
  const tokens = new Map();
  const bearer = (init) => init.headers?.authorization?.replace(/^Bearer /, '');
  let installation = 7;
  // A JWT signed with the app's key, issued by the app, not issued in the future, expiring within
  // the next 10 minutes.
  const validJwt = (init) => {
    const [header, payload, signature] = (bearer(init) ?? '').split('.');
    if (!signature || !verify('sha256', Buffer.from(`${header}.${payload}`), app.publicKey, Buffer.from(signature, 'base64url'))) return false;
    const { iss, iat, exp } = JSON.parse(Buffer.from(payload, 'base64url'));
    const t = now() / 1000;
    return JSON.parse(Buffer.from(header, 'base64url')).alg === 'RS256' && iss === String(app.id) && iat <= t && exp > t && exp <= t + 600;
  };
  const validToken = (init) => { const t = tokens.get(bearer(init)); return !!t && t.expires > now(); };
  const authorized = (init) => (app ? validToken(init) : !!init.headers?.authorization);

  async function fetch(url, init = {}) {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    requests.push(`${method} ${u.pathname}${u.search}`);
    if (app && /^\/repos\/[^/]+\/[^/]+\/installation$/.test(u.pathname)) {
      if (!validJwt(init)) return json({ message: 'Bad credentials' }, 401);
      return u.pathname === `/repos/${owner}/${repo}/installation` ? json({ id: installation, app_id: app.id, app_slug: app.slug }) : json({ message: 'Not Found' }, 404);
    }
    const tokenFor = u.pathname.match(/^\/app\/installations\/(\d+)\/access_tokens$/)?.[1];
    if (app && tokenFor && method === 'POST') {
      if (!validJwt(init)) return json({ message: 'Bad credentials' }, 401);
      if (Number(tokenFor) !== installation) return json({ message: 'Not Found' }, 404);
      const { repositories, permissions } = JSON.parse(init.body);
      if (Object.entries(permissions ?? {}).some(([name, level]) => granted[name] !== level && !(level === 'read' && granted[name] === 'write'))) return json({ message: 'The permissions requested are not granted to this installation.' }, 422);
      const token = `ghs_${tokens.size + 1}`;
      const expires = now() + tokenTtl * 1000;
      tokens.set(token, { repositories, permissions, expires });
      return json({ token, expires_at: new Date(expires).toISOString().replace(/\.\d+Z$/, 'Z'), permissions, repository_selection: 'selected' }, 201);
    }
    if (app && u.pathname === `/users/${encodeURIComponent(`${app.slug}[bot]`)}`) return validToken(init) ? json({ login: `${app.slug}[bot]`, id: 9000, type: 'Bot' }) : json({ message: 'Bad credentials' }, 401);
    if (!authorized(init)) return json({ message: 'Bad credentials' }, 401);
    if (u.pathname === '/graphql' && method === 'POST') {
      const { query, variables } = JSON.parse(init.body);
      if (query.includes('updateRefs')) {
        // Only the one update githubStorage sends: a forced move or a deletion that checks the old value.
        const branch = variables.ref.replace(/^refs\/heads\//, '');
        if (refs.get(branch) !== variables.from) return json({ data: { updateRefs: null }, errors: [{ type: 'UNPROCESSABLE', message: 'twirp error' }] });
        if (/^0+$/.test(variables.to)) refs.delete(branch); else refs.set(branch, variables.to);
        return json({ data: { updateRefs: { clientMutationId: null } } });
      }
      if (query.includes('repository(owner: $owner, name: $name) { id }')) return json({ data: { repository: { id: 'R_1' } } });
      // Answers the object queries githubStorage sends: variable eN → alias fN.
      const result = {};
      for (const [key, expression] of Object.entries(variables)) {
        if (!/^e\d+$/.test(key)) continue;
        const [commit, ...rest] = expression.split(':');
        if (query.includes('{ oid }')) {
          let oid = objects.get(commit)?.tree;
          for (const part of rest.join(':').split('/')) {
            oid = objects.get(oid)?.entries?.find((entry) => entry.path === part)?.sha;
          }
          result[`f${key.slice(1)}`] = oid ? { oid } : null;
          continue;
        }
        const sha = objects.get(commit) && flatten(objects.get(commit).tree).get(rest.join(':'));
        const data = sha && Buffer.from(objects.get(sha).data, 'base64');
        const isBinary = !!data && data.includes(0);
        result[`f${key.slice(1)}`] = sha ? { __typename: 'Blob', text: isBinary ? null : data.toString(), isBinary, isTruncated: false } : null;
      }
      return json({ data: { repository: result } });
    }
    const base = `/repos/${owner}/${repo}`;
    if (!u.pathname.startsWith(base)) return json({ message: 'Not Found' }, 404);
    const path = u.pathname.slice(base.length);
    const body = init.body && JSON.parse(init.body);
    let m;
    if ((m = path.match(/^\/actions\/workflows\/([^/]+)\/dispatches$/)) && method === 'POST') {
      if (app && tokens.get(bearer(init))?.permissions?.actions !== 'write') return json({ message: 'Resource not accessible by integration' }, 403);
      const file = decodeURIComponent(m[1]);
      if (!(file in workflows)) return json({ message: 'Not Found' }, 404);
      if (workflows[file] === 'forbidden') return json({ message: 'Resource not accessible by personal access token' }, 403);
      if (!workflows[file]) return json({ message: "Workflow does not have 'workflow_dispatch' trigger" }, 422);
      dispatches.push({ workflow: file, ref: body.ref });
      return new Response(null, { status: 204 });
    }
    const actionsAllowed = (file) => (app ? !!tokens.get(bearer(init))?.permissions?.actions : workflows[file] !== 'forbidden');
    if ((m = path.match(/^\/actions\/workflows\/([^/]+)\/runs$/)) && method === 'GET') {
      const file = decodeURIComponent(m[1]);
      if (!actionsAllowed(file)) return json({ message: 'Resource not accessible by integration' }, 403);
      if (!(file in workflows)) return json({ message: 'Not Found' }, 404);
      const list = runs.filter((r) => r.workflow === file && ['head_sha', 'branch'].every((q) => !u.searchParams.get(q) || r[q === 'branch' ? 'head_branch' : q] === u.searchParams.get(q))).reverse();
      return json({ total_count: list.length, workflow_runs: list.map(({ jobs, workflow, ...r }) => r) });
    }
    if ((m = path.match(/^\/actions\/runs\/(\d+)\/jobs$/)) && method === 'GET') {
      const found = runs.find((r) => r.id === Number(m[1]));
      if (!found) return json({ message: 'Not Found' }, 404);
      if (!actionsAllowed(found.workflow)) return json({ message: 'Resource not accessible by integration' }, 403);
      return json({ total_count: found.jobs.length, jobs: found.jobs });
    }
    if ((m = path.match(/^\/compare\/(\w+)\.\.\.(\w+)$/)) && method === 'GET') {
      if (objects.get(m[1])?.type !== 'commit' || objects.get(m[2])?.type !== 'commit') return json({ message: 'Not Found' }, 404);
      const ancestors = (sha) => { const seen = new Set(); for (const queue = [sha]; queue.length;) { const c = queue.pop(); if (!seen.has(c)) { seen.add(c); queue.push(...objects.get(c).parents); } } return seen; };
      const status = m[1] === m[2] ? 'identical' : ancestors(m[2]).has(m[1]) ? 'ahead' : ancestors(m[1]).has(m[2]) ? 'behind' : 'diverged';
      return json({ status });
    }
    if ((m = path.match(/^\/git\/ref\/heads\/(.+)$/)) && method === 'GET') {
      const sha = refs.get(decodeURIComponent(m[1]));
      return sha ? json({ object: { sha, type: 'commit' } }) : json({ message: 'Not Found' }, 404);
    }
    if ((m = path.match(/^\/git\/commits\/(\w+)$/))) return objects.get(m[1])?.type === 'commit' ? json(commitJSON(m[1])) : json({}, 404);
    if ((m = path.match(/^\/git\/trees\/(\w+)$/))) {
      if (objects.get(m[1])?.type !== 'tree') return json({}, 404);
      if (u.searchParams.get('recursive')) { const list = []; flatten(m[1], '', new Map(), list); return json({ sha: m[1], tree: list, truncated: false }); }
      return json({ sha: m[1], tree: objects.get(m[1]).entries, truncated: false });
    }
    if ((m = path.match(/^\/git\/blobs\/(\w+)$/))) return objects.get(m[1])?.type === 'blob' ? json({ sha: m[1], content: objects.get(m[1]).data, encoding: 'base64' }) : json({}, 404);
    if (path === '/git/blobs' && method === 'POST') return json({ sha: putBlob(Buffer.from(body.content, body.encoding === 'base64' ? 'base64' : 'utf8')) }, 201);
    if (path === '/git/trees' && method === 'POST') {
      const flat = body.base_tree ? flatten(body.base_tree) : new Map();
      for (const e of body.tree) { if (e.sha === null) flat.delete(e.path); else flat.set(e.path, e.content != null ? putBlob(Buffer.from(e.content, 'utf8')) : e.sha); }
      return json({ sha: writeTree(flat) }, 201);
    }
    if (path === '/git/commits' && method === 'POST') { const sha = makeCommit(body); return json(commitJSON(sha), 201); }
    if (path === '/git/refs' && method === 'POST') {
      const branch = body.ref.replace(/^refs\/heads\//, '');
      if (refs.has(branch)) return json({ message: 'Reference already exists' }, 422);
      refs.set(branch, body.sha);
      return json({ ref: body.ref, object: { sha: body.sha } }, 201);
    }
    if ((m = path.match(/^\/git\/refs\/heads\/(.+)$/)) && method === 'PATCH') {
      const branch = decodeURIComponent(m[1]);
      if (!body.force && !objects.get(body.sha).parents.includes(refs.get(branch))) return json({ message: 'Update is not a fast forward' }, 422);
      refs.set(branch, body.sha);
      return json({ object: { sha: body.sha } });
    }
    if (path === '/commits' && method === 'GET') {
      const filter = u.searchParams.get('path');
      const perPage = Number(u.searchParams.get('per_page') ?? 30);
      const page = Number(u.searchParams.get('page') ?? 1);
      const touched = (sha) => {
        const c = objects.get(sha);
        const now = flatten(c.tree);
        const before = c.parents[0] ? flatten(objects.get(c.parents[0]).tree) : new Map();
        const inside = (p) => !filter || p === filter || p.startsWith(`${filter}/`);
        return [...new Set([...now.keys(), ...before.keys()])].some((p) => inside(p) && now.get(p) !== before.get(p));
      };
      const all = [];
      for (let sha = refs.get(u.searchParams.get('sha')); sha; sha = objects.get(sha).parents[0]) if (touched(sha)) all.push(sha);
      const pages = Math.max(1, Math.ceil(all.length / perPage));
      const last = new URL(url); last.searchParams.set('page', String(pages));
      const link = pages > 1 ? { link: `<${last}>; rel="last"` } : {};
      return json(all.slice((page - 1) * perPage, page * perPage).map((sha) => { const c = objects.get(sha); return { sha, parents: c.parents.map((sha) => ({ sha })), commit: { message: c.message, author: c.author, committer: c.committer } }; }), 200, link);
    }
    return json({ message: `fake: ${method} ${path} not implemented` }, 501);
  }

  // Every file text in the commits a branch leads to.
  const history = (branch) => {
    const texts = new Set();
    for (const queue = refs.has(branch) ? [refs.get(branch)] : []; queue.length;) {
      const c = objects.get(queue.pop());
      for (const sha of flatten(c.tree).values()) texts.add(Buffer.from(objects.get(sha).data, 'base64').toString());
      queue.push(...c.parents);
    }
    return texts;
  };
  const fileAt = (branch, path) => { const sha = flatten(objects.get(refs.get(branch)).tree).get(path); return sha && Buffer.from(objects.get(sha).data, 'base64').toString(); };
  // The app is uninstalled and installed again: a new installation id.
  const reinstall = () => { installation += 1; };
  const grant = (permissions) => { granted = permissions; };
  // jobs: [{ name, conclusion, steps: [{ name, conclusion }] }]; event and branch as GitHub names them.
  const run = ({ workflow, sha, status = 'queued', conclusion = null, jobs = [], event = 'push', branch = 'main', createdAt } = {}) => {
    const added = { id: runs.length + 1, workflow, head_sha: sha, head_branch: branch, event, status, conclusion, created_at: createdAt ?? new Date(now()).toISOString(), html_url: `https://github.test/${owner}/${repo}/actions/runs/${runs.length + 1}`, jobs };
    runs.push(added);
    return added;
  };
  return { fetch, seed, fileAt, history, headCommit: (branch) => objects.get(refs.get(branch)), head: (branch) => refs.get(branch), tokens, reinstall, grant, dispatches, run, requests, owner, repo, api };
}
