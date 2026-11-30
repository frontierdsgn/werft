// Gateway contract: sign-in, the file API the editor uses, conflicts and role checks, against
// each storage: a throwaway git repository and an in-memory GitHub.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGateway, gatewaySite } from '../gateway/core.js';
import { fields } from '../lib/index.js';
import { gitStorage } from '../gateway/storage/git.js';
import { githubStorage } from '../gateway/storage/github.js';
import { hashPassword, parseUsers, serializeUsers } from '../gateway/auth.js';
import { codeAt, newSecret, sealSecret, STEP } from '../gateway/totp.js';
import { memoryMail } from '../gateway/mail.js';
import { fakeGitHub } from './fake-github.js';
import { MAX_SAVE_BYTES } from '../lib/media.js';

const ORIGIN = 'https://site.test';
const API = `${ORIGIN}/api/werft/api/v1/repos/werft/site`;
const b64 = (text) => Buffer.from(text).toString('base64');

// The repository: the site lives in site/, next to a file the gateway must neither show nor lose.
async function repoFiles() {
  const users = [
    { email: 'admin@example.test', name: 'Ada', role: 'administrator', password: await hashPassword('admin-password', 1000) },
    { email: 'editor@example.test', name: 'Ed', role: 'editor', password: await hashPassword('editor-password', 1000) },
    { email: 'author@example.test', name: 'Aut', role: 'author', password: await hashPassword('author-password', 1000) },
    { email: 'contrib@example.test', name: 'Con', role: 'contributor', password: await hashPassword('contrib-password', 1000) },
  ];
  return {
    'site/.werft/users.json': serializeUsers(users),
    'site/content/pages/index.json': '{"title":"Start","status":"published"}\n',
    'site/content/events/a.json': '{"title":"A","status":"published"}\n',
    'site/content/settings/site.json': '{"title":"Site"}\n',
    'site/content/forms/newsletter.json': '{"title":"Newsletter","receive":true}\n',
    // A name the editor cannot save, from outside the editor: neither listed nor mistaken for another.
    'site/content/pages/a\tb.json': '{"title":"Tab"}\n',
    'outside.txt': 'not part of the site\n',
  };
}

const temporaryRoots = [];
after(() => {
  for (const root of temporaryRoots) fs.rmSync(root, { recursive: true, force: true });
});

const storages = {
  async git(files, site = 'site') {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-gw-'));
    temporaryRoots.push(root);
    for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); }
    const git = (...args) => execFileSync('git', args, { cwd: root, env: { ...process.env, GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'admin@example.test', GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: 'admin@example.test' } });
    git('init', '--quiet', '-b', 'main');
    git('add', '.');
    git('commit', '--quiet', '-m', 'init');
    // Whether a commit the branch leads to has a file with this text.
    const reachable = (branch, text) => { try { return git('log', '-p', '--format=', branch, '--').toString().includes(text); } catch { return false; } };
    return { root, git, storage: await gitStorage(path.join(root, site)), outside: () => fs.readFileSync(path.join(root, 'outside.txt'), 'utf8'), working: (rel) => (fs.existsSync(path.join(root, 'site', rel)) ? fs.readFileSync(path.join(root, 'site', rel), 'utf8') : null), reachable };
  },
  async github(files, site = 'site') {
    const hub = fakeGitHub();
    hub.seed(files);
    return { storage: githubStorage({ owner: hub.owner, repo: hub.repo, token: 't', dir: site === '.' ? '' : site, api: hub.api, fetch: hub.fetch }), outside: () => hub.fileAt('main', 'outside.txt'), working: (rel) => hub.fileAt('main', `site/${rel}`), reachable: (branch, text) => [...hub.history(branch)].some((t) => t.includes(text)) };
  },
};

for (const [kind, setup] of Object.entries(storages)) describe(`gateway on ${kind} storage`, () => {
let gateway, store;
let clock = Date.parse('2026-06-01T00:00:00Z');
const commits = [];
const ticks = [];

before(async () => {
  store = await setup(await repoFiles());
  gateway = createGateway({
    storage: store.storage, secret: 'x'.repeat(32), branch: 'main', iterations: 1000,
    site: { name: 'Test', contentDir: 'content', postType: 'events', mediaDirs: ['assets/img'], mediaMaxBytes: 32 },
    onCommit: (c) => commits.push(c),
    onTick: ({ due }) => { ticks.push(due); },
    lastBuild: () => '2026-01-01T00:00:00Z',
    now: () => clock,
  });
});

async function call(url, { token, method = 'GET', body } = {}) {
  const response = await gateway(new Request(url.startsWith('http') ? url : `${API}${url}`, {
    method, headers: { ...(token && { authorization: `token ${token}` }), ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body),
  }));
  const type = response.headers.get('content-type') ?? '';
  return { status: response.status, data: type.includes('json') ? await response.json() : await response.text() };
}

const signIn = async (email, password) => (await call(`${ORIGIN}/api/werft/session`, { method: 'POST', body: { email, password } })).data.access_token;

test('signs in with the right password only', async () => {
  assert.equal((await call(`${ORIGIN}/api/werft/session`, { method: 'POST', body: { email: 'admin@example.test', password: 'wrong' } })).status, 401);
  assert.ok(await signIn('admin@example.test', 'admin-password'));
  assert.equal((await call('')).status, 401);
});

test('lists the site directory without the users file', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const { data } = await call('/git/trees/main?recursive=1', { token });
  const paths = data.tree.map((e) => e.path).sort();
  assert.deepEqual(paths, ['content/events/a.json', 'content/forms/newsletter.json', 'content/pages/index.json', 'content/settings/site.json']);
  const contents = await call('/file-contents?ref=main', { token, method: 'POST', body: { files: ['content/pages/index.json', '.werft/users.json'] } });
  assert.equal(Buffer.from(contents.data[0].content, 'base64').toString(), '{"title":"Start","status":"published"}\n');
  assert.equal(contents.data[1], null);
  assert.equal((await call('/raw/.werft/users.json?ref=main', { token })).status, 404);
});

test('rejects malformed requests before changing any files', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const head = (await store.storage.head('main')).sha;
  const post = (path, body) => gateway(new Request(`${ORIGIN}/api/werft${path}`, {
    method: 'POST', headers: { authorization: `token ${token}`, 'content-type': 'application/json' }, body,
  }));
  for (const path of ['/session', '/password/forgot', '/login/oauth/access_token', '/me']) {
    assert.equal((await post(path, '{')).status, 400, path);
  }
  assert.equal((await post('/users', 'null')).status, 400);
  assert.equal((await post('/submissions', '{"delete":{"length":1}}')).status, 422);
  const create = (path, content = b64('{}')) => ({ operation: 'create', path, content });
  const unrelated = create('content/pages/other.json');
  for (const file of [
    create('content/pages/new.json', '%'),
    create('content/pages/index.json/sub.json'),
    create('content/pages'),
    create('content/pages/other.json/sub.json'),
  ]) {
    const { status } = await call('/contents', { token, method: 'POST', body: { files: [unrelated, file] } });
    assert.equal(status, 422, file.path);
    assert.equal(store.working(unrelated.path) ?? null, null);
  }
  for (const path of ['/raw/%ZZ', '/commits?limit=abc']) {
    assert.equal((await call(path, { token })).status, 400, path);
  }
  assert.equal((await store.storage.head('main')).sha, head);
});

test('requires a base SHA for updates and content deletions', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const path = 'content/pages/index.json';
  const head = (await store.storage.head('main')).sha;
  const save = (file) => call('/contents', { token, method: 'POST', body: { files: [file] } });
  assert.equal((await save({ operation: 'update', path, content: b64('{}') })).status, 409);
  assert.equal((await save({ operation: 'delete', path })).status, 409);
  assert.equal((await store.storage.head('main')).sha, head);
});

test('only direct JSON entries get post and collection write permissions', async () => {
  for (const [role, folder] of [['author', 'events'], ['contrib', 'events'], ['editor', 'pages']]) {
    const token = await signIn(role + '@example.test', role + '-password');
    for (const name of ['file.txt', 'file.html', 'nested/file.json']) {
      const file = { operation: 'create', path: `content/${folder}/${name}`, content: b64('{"status":"draft"}') };
      assert.equal((await call('/contents', { token, method: 'POST', body: { files: [file] } })).status, 403, file.path);
    }
  }
});

test('root, folder and file commit history omit commits that touch private files', async () => {
  const files = Object.fromEntries(Object.entries(await repoFiles()).filter(([p]) => p.startsWith('site/')).map(([p, text]) => [p.slice(5), text]));
  const { storage } = await setup(files, '.');
  const handler = createGateway({ storage, secret: 'x'.repeat(32), site: { contentDir: 'content' } });
  const signIn = await handler(new Request(ORIGIN + '/api/werft/session', {
    method: 'POST', body: JSON.stringify({ email: 'contrib@example.test', password: 'contrib-password' }),
  }));
  const { access_token } = await signIn.json();
  let { sha } = await storage.head('main');
  const add = async (message, paths) => {
    ({ sha } = await storage.commit({
      branch: 'main', parent: sha, message, author: { name: 'Ada', email: 'admin@example.test' },
      changes: paths.map((path) => ({ path, data: new TextEncoder().encode(message) })),
    }));
  };
  await add('private', ['.werft/note.txt']);
  await add('mixed', ['.werft/note.txt', 'content/user-visible.txt']);
  await add('public', ['content/user-visible.txt']);
  for (const query of ['', '?path=content', '?path=content/user-visible.txt']) {
    const result = await handler(new Request(API + '/commits' + query, {
      headers: { authorization: `token ${access_token}` },
    }));
    assert.equal(result.status, 200);
    assert.deepEqual((await result.json()).map(({ commit }) => commit.message), ['public']);
  }
});

test('read routes refuse write methods and unknown trees return 404', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const raw = '/raw/content/pages/index.json';
  for (const url of ['/git/trees/main', raw, '/commits', ORIGIN + '/api/werft/status', ORIGIN + '/api/werft/live']) {
    assert.equal((await call(url, { token, method: 'POST' })).status, 405);
  }
  for (const page of [1, 2]) {
    assert.equal((await call('/git/trees/' + '0'.repeat(40) + '?page=' + page, { token })).status, 404);
  }
  assert.deepEqual(await call(raw, { token, method: 'HEAD' }), { status: 200, data: '' });
});

test('preview links require a canonical file path', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const endpoint = ORIGIN + '/api/werft/previews';
  for (const path of ['/content/pages/index.json', 'content//pages/index.json', 'content/../index.json', 'content/pages/a\0.json']) {
    assert.equal((await call(endpoint + '?path=' + encodeURIComponent(path), { token })).status, 422);
    assert.equal((await call(endpoint, { token, method: 'POST', body: { path } })).status, 422);
  }
  assert.equal((await call(endpoint, { token, method: 'POST', body: { path: null } })).status, 422);
});

test('bounds control bodies, password bytes and bulk reads', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const endpoint = (p) => ORIGIN + '/api/werft' + p;
  const post = (url, body, method = 'POST') => call(url, { token, method, body });
  for (const path of ['/session', '/password/forgot', '/password/reset', '/login/oauth/access_token', '/users', '/me', '/me/two-factor', '/previews', '/submissions']) {
    assert.equal((await post(endpoint(path), { pad: 'x'.repeat(65536) })).status, 413, path);
  }
  assert.equal((await post(endpoint('/session'), { pad: 'x'.repeat(65536) }, 'DELETE')).status, 413);
  assert.equal((await post('/file-contents', { pad: 'x'.repeat(65536) })).status, 413);
  const password = 'é'.repeat(513);
  assert.equal((await post(endpoint('/session'), { email: 'admin@example.test', password: [password] })).status, 422);
  for (const path of ['/session', '/password/reset', '/users', '/me']) {
    assert.equal((await post(endpoint(path), { email: 'admin@example.test', password })).status, 422, path);
  }
  assert.equal((await post(endpoint('/me/two-factor'), { action: 'enable', current_password: password })).status, 422);
  const files = Array.from({ length: 201 }, (_, i) => `file-${i}.txt`);
  assert.equal((await post('/file-contents', { files })).status, 422);
  assert.equal((await post('/file-contents', { files: [files[0], files[0]] })).status, 422);
  assert.equal((await post('/file-contents', { files: files.slice(1) })).status, 200);
});

test('allows a source path only on updates and requires its current SHA', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const from_path = 'content/pages/index.json';
  const path = 'content/pages/renamed.json';
  const { data: [source] } = await call('/file-contents', { token, method: 'POST', body: { files: [from_path] } });
  const save = (file) => call('/contents', { token, method: 'POST', body: { files: [{ path, from_path, content: source.content, ...file }] } });
  for (const operation of ['create', 'delete']) assert.equal((await save({ operation })).status, 422);
  assert.equal((await save({ operation: 'update', from_path: 'missing.json' })).status, 404);
  assert.equal((await save({ operation: 'update' })).status, 409);
  assert.equal((await save({ operation: 'update', sha: 'stale' })).status, 409);
  assert.equal(store.working(from_path), Buffer.from(source.content, 'base64').toString());
  assert.equal(store.working(path) ?? null, null);
});

test('rejects invalid commit messages and path segments before saving', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const save = (files, message) => call('/contents', { token, method: 'POST', body: { files, message } });
  const file = { operation: 'create', path: 'example.txt', content: b64('hello') };
  for (const message of ['', ' ', 'bad\0message']) assert.equal((await save([file], message)).status, 422);
  assert.equal((await save([{ ...file, path: 'é'.repeat(128) }])).status, 422);
  assert.equal((await save([{ ...file, path: 'control\u0085.txt' }])).status, 422);
  assert.equal(store.working(file.path) ?? null, null);
});

test('local git refuses ignored paths and rolls back failed saves', { skip: kind !== 'git' }, async () => {
  const local = await setup({ ...await repoFiles(), '.gitignore': 'site/ignored.txt\n' });
  const handler = createGateway({ storage: local.storage, secret: 'x'.repeat(32), site: { contentDir: 'content' } });
  const post = (url, body, token) => handler(new Request(url, {
    method: 'POST', headers: token ? { authorization: `token ${token}` } : {}, body: JSON.stringify(body),
  }));
  const { access_token } = await (await post(`${ORIGIN}/api/werft/session`, { email: 'admin@example.test', password: 'admin-password' })).json();
  const head = await local.storage.head('main');
  const old = 'content/pages/index.json';
  const { sha } = (await local.storage.tree(head.sha)).find((f) => f.path === old);
  const added = { operation: 'create', path: 'added/nested/file.txt', content: b64('new') };
  const removed = { operation: 'delete', path: old, sha };
  const save = (...files) => post(`${API}/contents`, { files }, access_token);
  const assertClean = async () => {
    assert.equal(local.git('status', '--porcelain').toString(), '');
    assert.equal(await local.storage.head('main').then((h) => h.sha), head.sha);
    assert.ok(local.working(old));
    assert.ok(!fs.existsSync(path.join(local.root, 'site/added')));
  };
  assert.equal((await save(added, { ...added, path: 'ignored.txt' })).status, 422);
  assert.ok(!local.working('ignored.txt'));
  await assertClean();
  fs.mkdirSync(path.join(local.root, 'site/leftover'));
  assert.equal((await save(added, removed, { ...added, path: 'leftover' })).status, 422);
  await assertClean();
  fs.writeFileSync(path.join(local.root, 'site/untracked.txt'), 'Keep this file');
  assert.equal((await save(added, removed, { ...added, path: 'untracked.txt' })).status, 422);
  assert.equal(local.working('untracked.txt'), 'Keep this file');
  fs.unlinkSync(path.join(local.root, 'site/untracked.txt'));
  await assertClean();
  const hook = path.join(local.root, '.git/hooks/pre-commit');
  fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  assert.equal((await save(added, removed)).status, 500);
  await assertClean();
  fs.unlinkSync(hook);
  assert.equal((await save(added)).status, 201);
  const addedBlob = (await local.storage.tree((await local.storage.head('main')).sha)).find((f) => f.path === added.path);
  assert.equal((await save({ operation: 'delete', path: added.path, sha: addedBlob.sha })).status, 201);
  assert.ok(!fs.existsSync(path.join(local.root, 'site/added')));
});

test('requires a string payload when creating or updating a file', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const from = 'content/pages/index.json';
  const { data: [old] } = await call('/file-contents', { token, method: 'POST', body: { files: [from] } });
  const save = (file) => call('/contents', { token, method: 'POST', body: { files: [file] } });
  for (const content of [undefined, null, 0, {}]) {
    assert.equal((await save({ operation: 'create', path: 'new.txt', content })).status, 422);
    assert.equal((await save({ operation: 'update', path: from, sha: old.sha, content })).status, 422);
  }
  assert.equal((await save({ operation: 'create', path: 'empty.txt', content: '' })).status, 201);
  assert.equal(store.working('empty.txt'), '');
});

test('accepts an unchanged save', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const path = 'content/pages/index.json';
  const { data: [file] } = await call('/file-contents', { token, method: 'POST', body: { files: [path] } });
  const head = (await store.storage.head('main')).sha;
  const response = await call('/contents', { token, method: 'POST', body: {
    files: [{ operation: 'update', path, content: file.content, sha: file.sha }],
    message: 'Save unchanged',
  } });
  assert.equal(response.status, 201);
  assert.notEqual(response.data.commit.sha, head);
  assert.equal(response.data.files[0].sha, file.sha);
});

test('commits a change, then refuses a stale one', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const { data: { tree } } = await call('/git/trees/main?recursive=1', { token });
  const file = tree.find((e) => e.path === 'content/pages/index.json');
  const update = (text) => call('/contents', { token, method: 'POST', body: { branch: 'main', message: 'Edit start', files: [{ operation: 'update', path: 'content/pages/index.json', content: b64(text), sha: file.sha }] } });
  const first = await update('{"title":"Neu","status":"published"}\n');
  assert.equal(first.status, 201);
  assert.equal(store.working('content/pages/index.json'), '{"title":"Neu","status":"published"}\n');
  assert.equal(commits.at(-1).author, 'admin@example.test');
  assert.equal((await update('{"title":"Alt"}\n')).status, 409);
  const { data: log } = await call('/commits?sha=main&path=content/pages/index.json&limit=100', { token });
  assert.deepEqual(log.map((c) => c.commit.message), ['Edit start'], 'the initial commit also changed the private users file');
});

test('moves and deletes files', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const created = await call('/contents', { token, method: 'POST', body: { branch: 'main', message: 'add', files: [{ operation: 'create', path: 'content/pages/alt.json', content: b64('{"title":"Alt"}') }] } });
  const moved = await call('/contents', { token, method: 'POST', body: { branch: 'main', message: 'rename', files: [{ operation: 'update', path: 'content/pages/neu.json', from_path: 'content/pages/alt.json', content: b64('{"title":"Neu"}'), sha: created.data.files[0].sha }] } });
  assert.equal(moved.status, 201);
  assert.equal(store.working('content/pages/alt.json') ?? null, null, 'the old name is gone');
  const deleted = await call('/contents', { token, method: 'POST', body: { branch: 'main', message: 'remove', files: [{ operation: 'delete', path: 'content/pages/neu.json', sha: moved.data.files[0].sha }] } });
  assert.equal(deleted.status, 201);
  const { data } = await call('/git/trees/main?recursive=1', { token });
  assert.ok(!data.tree.some((e) => e.path.startsWith('content/pages/neu')));
  assert.equal(store.outside(), 'not part of the site\n');
});

test('applies WordPress-style roles', async () => {
  const author = await signIn('author@example.test', 'author-password');
  const contrib = await signIn('contrib@example.test', 'contrib-password');
  const create = (token, path, text) => call('/contents', { token, method: 'POST', body: { branch: 'main', message: 'x', files: [{ operation: 'create', path, content: b64(text) }] } });
  assert.equal((await create(author, 'content/pages/neu.json', '{}')).status, 403, 'authors cannot create pages');
  assert.equal((await create(author, 'content/events/b.json', '{"title":"B","status":"published"}')).status, 201, 'authors publish their own posts');
  const entryOf = async (path) => (await call('/git/trees/main?recursive=1', { token: author })).data.tree.find((e) => e.path === path);
  const a = await entryOf('content/events/a.json');
  const edit = await call('/contents', { token: author, method: 'POST', body: { branch: 'main', message: 'x', files: [{ operation: 'update', path: 'content/events/a.json', content: b64('{}'), sha: a.sha }] } });
  assert.equal(edit.status, 403, "authors cannot edit someone else's post");
  const b = await entryOf('content/events/b.json');
  const rename = await call('/contents', { token: author, method: 'POST', body: { branch: 'main', message: 'x', files: [{ operation: 'update', from_path: 'content/events/b.json', path: 'content/events/a.json', content: b64('{"title":"B"}'), sha: b.sha }] } });
  assert.equal(rename.status, 422, "renaming onto someone else's post does not replace it");
  assert.equal(store.working('content/events/a.json'), '{"title":"A","status":"published"}\n');
  assert.equal((await create(contrib, 'content/events/c.json', '{"title":"C","status":"published"}')).status, 403, 'contributors cannot publish');
  assert.equal((await create(contrib, 'content/events/c.json', '{"title":"C","status":"pending"}')).status, 201, 'contributors submit for review');
  const permissions = async (token) => (await call('/file-contents?ref=main&permissions=edit', {
    token, method: 'POST', body: { files: ['content/events/a.json', 'content/events/b.json', 'content/events/c.json'] },
  })).data.map(({ canEdit }) => canEdit);
  assert.deepEqual(await permissions(author), [false, true, false]);
  assert.deepEqual(await permissions(contrib), [false, false, true]);
  const posts = Array.from({ length: 9 }, (_, i) => `content/events/permission-${i}.json`);
  const query = '/file-contents?ref=main&permissions=edit';
  const read = (token, files, url = query) => call(url, { token, method: 'POST', body: { files } });
  for (const token of [author, contrib]) {
    assert.equal((await read(token, posts)).status, 422);
    assert.equal((await read(token, [...posts.slice(0, 8), 'content/pages/index.json'])).status, 200);
    assert.equal((await read(token, posts, '/file-contents?ref=main')).status, 200);
  }
  assert.equal((await create(contrib, 'assets/img/x.png', 'x')).status, 403, 'contributors cannot upload');
  assert.deepEqual((await call(`${ORIGIN}/api/werft/me`, { token: contrib })).data.statuses, ['draft', 'pending'], 'the admin offers contributors only what they may save');
  assert.deepEqual((await call(`${ORIGIN}/api/werft/me`, { token: author })).data.statuses, ['draft', 'pending', 'published']);
  assert.equal((await create(author, 'assets/img/photo.jpg', Buffer.from([0xff, 0xd8, 0xff]))).status, 201, 'authors upload images');
  assert.equal((await create(author, 'assets/img/author-guide.PDF', '%PDF-1.4')).status, 201, 'authors upload documents');
  assert.equal((await create(contrib, 'assets/img/contributor-guide.pdf', '%PDF-1.4')).status, 403, 'contributors cannot upload documents');
  for (const name of ['evil.html', 'evil.svg', 'evil.js', 'evil.jpg.html', 'evil.constructor']) {
    assert.equal((await create(author, `assets/img/${name}`, '<script>alert(1)</script>')).status, 403, `no ${name} as media`);
  }
});

test('a contributor cannot change a published post they created', async () => {
  const contributor = await signIn('contrib@example.test', 'contrib-password');
  const admin = await signIn('admin@example.test', 'admin-password');
  const path = 'content/events/reviewed.json';
  const save = (token, operation, status, sha) => call('/contents', {
    token, method: 'POST', body: { branch: 'main', message: operation, files: [{ operation, path, sha, content: b64(JSON.stringify({ status })) }] },
  });
  const draft = await save(contributor, 'create', 'pending');
  assert.equal(draft.status, 201);
  const post = await save(admin, 'update', 'published', draft.data.files[0].sha);
  assert.equal(post.status, 201);
  const sha = post.data.files[0].sha;
  assert.equal((await save(contributor, 'update', 'draft', sha)).status, 403);
  assert.equal((await save(contributor, 'delete', 'published', sha)).status, 403);
});

test('a reused post path belongs to the author who created the current post', async () => {
  const admin = await signIn('admin@example.test', 'admin-password');
  const users = await call(`${ORIGIN}/api/werft/users`, {
    token: admin, method: 'POST', body: { email: 'second-author@example.test', password: 'second-password', role: 'author' },
  });
  assert.equal(users.status, 200);
  const first = await signIn('author@example.test', 'author-password');
  const second = await signIn('second-author@example.test', 'second-password');
  const path = 'content/events/reused.json';
  const save = (token, operation, title, sha) => call('/contents', {
    token, method: 'POST', body: { branch: 'main', message: operation, files: [{ operation, path, sha, content: b64(JSON.stringify({ title })) }] },
  });
  const original = await save(first, 'create', 'First');
  assert.equal(original.status, 201);
  assert.equal((await save(admin, 'delete', '', original.data.files[0].sha)).status, 201);
  const replacement = await save(second, 'create', 'Second');
  assert.equal(replacement.status, 201);
  const edited = await save(admin, 'update', 'Reviewed', replacement.data.files[0].sha);
  assert.equal(edited.status, 201);
  const sha = edited.data.files[0].sha;
  assert.equal((await save(second, 'update', 'Updated', sha)).status, 201);
  assert.equal((await save(first, 'update', 'Old author')).status, 403);
});

test('explains why authors and editors cannot upload HEIC files', async () => {
  for (const role of ['author', 'editor']) {
    const token = await signIn(`${role}@example.test`, `${role}-password`);
    const path = 'assets/img/photo.heic';
    const result = await call('/contents', {
      token, method: 'POST', body: { files: [{ operation: 'create', path, content: b64('HEIC') }] },
    });
    assert.equal(result.status, 403);
    assert.match(result.data.message, /Dateityp wird für Uploads nicht unterstützt/);
    assert.equal(store.working(path) ?? null, null);
  }
});

test('accepts AVIF brands and refuses HEIC or MP4 renamed as AVIF', async () => {
  const token = await signIn('author@example.test', 'author-password');
  const save = (name, major, compatible) => {
    const bytes = Buffer.concat([Buffer.alloc(4), Buffer.from(`ftyp${major}`), Buffer.alloc(4), Buffer.from(compatible)]);
    bytes.writeUInt32BE(bytes.length);
    return call('/contents', {
      token, method: 'POST', body: { files: [{ operation: 'create', path: `assets/img/${name}.avif`, content: b64(bytes) }] },
    });
  };
  assert.equal((await save('heic', 'heic', 'mif1')).status, 422);
  assert.equal((await save('mp4', 'isom', 'mp42')).status, 422);
  assert.equal((await save('still', 'avif', 'mif1')).status, 201);
  assert.equal((await save('sequence', 'msf1', 'avis')).status, 201);
});

test('rejects oversized media on create and update and rejects mismatched media', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const path = 'assets/img/limited.pdf';
  let sha;
  const save = (operation, text, target = path) => call('/contents', {
    token, method: 'POST', body: { files: [{ operation, path: target, sha, content: b64(text) }] },
  });
  const pdf = '%PDF-1.4'.padEnd(32, ' ');
  const large = await save('create', pdf + ' ');
  assert.equal(large.status, 413);
  assert.match(large.data.message, /höchstens 0,00003052 MB/);
  assert.equal(store.working(path) ?? null, null);
  const created = await save('create', pdf);
  assert.equal(created.status, 201);
  sha = created.data.files[0].sha;
  assert.equal((await save('update', pdf + ' ')).status, 413);
  const mismatch = await save('update', 'This is plain text.');
  assert.equal(mismatch.status, 422);
  assert.match(mismatch.data.message, /passt nicht zur Dateiendung/);
  assert.equal((await save('create', 'This is plain text.', 'assets/img/clip.webm')).status, 422);
  assert.equal(store.working(path), pdf);
  const files = [{ operation: 'delete', path }];
  assert.equal((await call('/contents', { token, method: 'POST', body: { files } })).status, 201);
  assert.equal(store.working(path) ?? null, null);
});

test('rejects an oversized save request before reading its body', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const request = new Request(`${API}/contents`, {
    method: 'POST',
    headers: { authorization: `token ${token}`, 'content-type': 'application/json', 'content-length': String(MAX_SAVE_BYTES + 1), 'accept-language': 'de' },
    body: 'not JSON',
  });
  const response = await gateway(request);
  assert.equal(response.status, 413);
  assert.match((await response.json()).message, /Bitte speichern Sie weniger Dateien auf einmal/);
  assert.equal(request.bodyUsed, false);
});

test('rejects an oversized save stream without a declared length', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const chunk = new Uint8Array(1024 * 1024).fill(32);
  let remaining = MAX_SAVE_BYTES / chunk.length + 1;
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      if (remaining-- > 0) controller.enqueue(chunk);
      else {
        controller.enqueue(new TextEncoder().encode('{}'));
        controller.close();
      }
    },
    cancel() { cancelled = true; },
  });
  const response = await gateway(new Request(`${API}/contents`, {
    method: 'POST', headers: { authorization: `token ${token}`, 'content-type': 'application/json' }, body, duplex: 'half',
  }));
  assert.equal(response.status, 413);
  assert.equal(cancelled, true);
});

test('accepts each path in one spelling only, on every file route', async () => {
  const admin = await signIn('admin@example.test', 'admin-password');
  const contrib = await signIn('contrib@example.test', 'contrib-password');
  const refused = (response, path) => {
    assert.equal(response.status, 422, JSON.stringify(path));
    assert.equal(response.data.message, `Dieser Dateiname ist nicht erlaubt: „${path}“.`);
  };
  // "./" and ".." do not lead around the private files.
  for (const path of ['./.werft/users.json', 'content/../.werft/users.json', '.werft//users.json']) {
    refused(await call(`/raw/${encodeURIComponent(path)}?ref=main`, { token: contrib }), path);
    refused(await call(`/commits?sha=main&path=${encodeURIComponent(path)}`, { token: contrib }), path);
    refused(await call('/file-contents?ref=main', { token: contrib, method: 'POST', body: { files: [path] } }), path);
  }
  assert.deepEqual((await call('/commits?sha=main&path=.werft/users.json', { token: contrib })).data, []);
  // git reads the path literally: no wildcard or magic spelling reaches the private files.
  for (const path of [':/.werft/users.json', '.werf?/users.json', '.werf[t]/users.json', '*users.json', ':(glob)**/users.json']) {
    const response = await call(`/commits?sha=main&path=${encodeURIComponent(path)}`, { token: contrib });
    assert.ok(response.status === 422 || (response.status === 200 && response.data.length === 0), `${path}: ${response.status} ${JSON.stringify(response.data)}`);
  }
  // Nothing is written into git's own directory, under any spelling of it.
  const save = (file) => call('/contents', { token: admin, method: 'POST', body: { branch: 'main', message: 'x', files: [file] } });
  const text = b64('{"title":"X"}');
  for (const path of ['.git/hooks/x', '.GIT/hooks/x', 'content/.Git/config', '/content/pages/x.json', 'content/pages//x.json', 'content/pages/./x.json', 'content/pages/', 'content/pages/a\tb.json', 'content/pages/a\0b.json', 'content/pages/a\x7fb.json', '']) {
    refused(await save({ operation: 'create', path, content: text }), path);
  }
  const { data: { tree } } = await call('/git/trees/main?recursive=1', { token: admin });
  const index = tree.find((e) => e.path === 'content/pages/index.json');
  refused(await save({ operation: 'update', from_path: '.git/config', path: 'content/pages/index.json', content: text, sha: index.sha }), '.git/config');
  refused(await save({ operation: 'update', from_path: 'content/pages/index.json', path: '.git/config', content: text, sha: index.sha }), '.git/config');
  assert.equal(store.working('.git/hooks/x') ?? null, null);
  assert.equal(store.working('.GIT/hooks/x') ?? null, null);
  assert.equal(store.working('content/pages/x.json') ?? null, null);
  // The storage refuses such a path itself.
  const { sha: parent } = await store.storage.head('main');
  await assert.rejects(store.storage.commit({ branch: 'main', parent, message: 'x', author: { name: 'A', email: 'admin@example.test' }, changes: [{ path: '.git/hooks/y', data: Buffer.from('x') }] }), { status: 422 });
  assert.equal(store.working('.git/hooks/y') ?? null, null);
  // A tab in a name is part of the name: the storage lists the whole name, the editor does not see it.
  assert.ok((await store.storage.tree(parent)).some((e) => e.path === 'content/pages/a\tb.json'));
  assert.ok(!tree.some((e) => e.path.startsWith('content/pages/a')), JSON.stringify(tree.map((e) => e.path)));
  // A valid path still saves, with the new file's sha.
  const created = await save({ operation: 'create', path: 'content/pages/x.json', content: text });
  assert.equal(created.status, 201);
  assert.equal(created.data.files[0].sha, (await call('/git/trees/main?recursive=1', { token: admin })).data.tree.find((e) => e.path === 'content/pages/x.json').sha);
});

test('lets administrators manage users and revokes tokens of changed users', async () => {
  const admin = await signIn('admin@example.test', 'admin-password');
  const contrib = await signIn('contrib@example.test', 'contrib-password');
  assert.equal((await call(`${ORIGIN}/api/werft/users`, { token: contrib })).status, 403);
  const changed = await call(`${ORIGIN}/api/werft/users`, { token: admin, method: 'POST', body: { email: 'contrib@example.test', password: 'a-new-password' } });
  assert.equal(changed.status, 200);
  assert.equal((await call('', { token: contrib })).status, 401, 'old token no longer works');
  assert.ok(await signIn('contrib@example.test', 'a-new-password'));
});

test('rejects invalid roles, passwords and names when saving users', async () => {
  const admin = await signIn('admin@example.test', 'admin-password');
  const users = `${ORIGIN}/api/werft/users`;
  const save = (body) => call(users, { token: admin, method: 'POST', body });
  for (const role of ['', null, ['administrator'], 'constructor', 'author']) {
    assert.equal((await save({ email: 'admin@example.test', role })).status, 422, JSON.stringify(role));
  }
  for (const fields of [{ name: {} }, { name: null }, { password: {} }, { password: null }, { password: '' }]) {
    assert.equal((await save({ email: 'author@example.test', ...fields })).status, 422, JSON.stringify(fields));
  }
  assert.equal((await call(users, { token: admin })).status, 200);
  assert.ok(await signIn('author@example.test', 'author-password'));
});

test('validates user actions, names, email addresses and methods', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const users = ORIGIN + '/api/werft/users';
  const save = (body) => call(users, { token, method: 'POST', body });
  assert.equal((await call(users, { token, method: 'PUT', body: { email: 'admin@example.test' } })).status, 405);
  assert.equal((await save({ action: 'unknown', email: 'admin@example.test', name: 'Unexpected' })).status, 422);
  for (const name of ['', ' ', 'first\nsecond', 'x'.repeat(101)]) {
    assert.equal((await save({ email: 'admin@example.test', name })).status, 422);
    assert.equal((await call(ORIGIN + '/api/werft/me', { token, method: 'POST', body: { name } })).status, 422);
  }
  for (const email of ['broken@test', 'x\0@example.test', '\tadmin@example.test']) {
    assert.equal((await save({ email, password: 'strong-password' })).status, 422);
    assert.equal((await call(ORIGIN + '/api/werft/password/forgot', { method: 'POST', body: { email } })).status, 422);
  }
  const created = await save({ email: 'new@example.test', name: '  New Name  ', password: 'strong-password' });
  assert.equal(created.data.users.find((u) => u.email === 'new@example.test').name, 'New Name');
});

test('administrators can manage existing accounts with a dotless email domain', async () => {
  const secret = 'x'.repeat(32);
  const files = await repoFiles();
  const email = 'ada@localhost';
  const users = parseUsers(files['site/.werft/users.json']);
  users.push({
    email, name: 'Ada', role: 'contributor', password: await hashPassword('user-password', 1000),
    totp: await sealSecret(secret, newSecret()),
  });
  files['site/.werft/users.json'] = serializeUsers(users);
  const { storage } = await setup(files);
  const handler = createGateway({ storage, secret, site: { contentDir: 'content' } });
  const post = (path, body, token) => handler(new Request(ORIGIN + '/api/werft' + path, {
    method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: 'token ' + token } : {},
  }));
  const { access_token } = await (await post('/session', { email: 'admin@example.test', password: 'admin-password' })).json();
  const save = (body) => post('/users', { email, ...body }, access_token);
  for (const action of ['signout', 'two-factor-off']) assert.equal((await save({ action })).status, 200, action);
  const changed = await save({ role: 'editor' });
  assert.equal((await changed.json()).users.find((user) => user.email === email).role, 'editor');
  assert.equal((await save({ action: 'delete' })).status, 200);
  assert.equal((await save({ password: 'user-password' })).status, 422);
});

test('password reset responds normally when the configured URL is malformed', async () => {
  const { storage } = await setup({
    ...await repoFiles(), 'site/content/settings/site.json': '{"url":"http://"}',
  });
  const mail = memoryMail();
  const handler = createGateway({ storage, secret: 'x'.repeat(32), mail, site: { contentDir: 'content' } });
  const response = await handler(new Request(ORIGIN + '/api/werft/password/forgot', {
    method: 'POST', body: JSON.stringify({ email: 'admin@example.test' }),
  }));
  assert.equal(response.status, 200);
  assert.equal(mail.sent.length, 0);
});

test('a user change based on an outdated list fails instead of undoing another', async () => {
  const admin = await signIn('admin@example.test', 'admin-password');
  const users = `${ORIGIN}/api/werft/users`;
  await call(users, { token: admin, method: 'POST', body: { email: 'temp@example.test', password: 'temp-password', role: 'author' } });
  // A reads the users, then waits for its body while B deletes the account.
  let send;
  const body = new ReadableStream({ start: (c) => { send = () => { c.enqueue(new TextEncoder().encode(JSON.stringify({ email: 'temp@example.test', name: 'Renamed' }))); c.close(); }; } });
  const slow = gateway(new Request(users, { method: 'POST', headers: { authorization: `token ${admin}`, 'content-type': 'application/json' }, body, duplex: 'half' }));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await call(users, { token: admin, method: 'POST', body: { action: 'delete', email: 'temp@example.test' } })).status, 200);
  send();
  assert.equal((await slow).status, 409);
  assert.ok(!(await call(users, { token: admin })).data.users.some((u) => u.email === 'temp@example.test'), 'the deleted account stays deleted');
});

test('asks for a rebuild when a scheduled entry falls due', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const add = (slug, date) => call('/contents', { token, method: 'POST', body: { branch: 'main', message: 'plan', files: [{ operation: 'create', path: `content/events/${slug}.json`, content: b64(JSON.stringify({ title: slug, status: 'published', publish_date: date })) }] } });
  await add('later', '2026-09-01T10:00:00Z');
  assert.equal((await call(`${ORIGIN}/api/werft/tick`)).status, 401, 'not for anonymous callers');
  let { data } = await call(`${ORIGIN}/api/werft/tick`, { token });
  assert.deepEqual([data.rebuilt, data.due, data.next_publish], [false, [], '2026-09-01T10:00:00Z']);
  await add('due', '2026-05-31T10:00:00Z');
  await add('old', '2025-12-31T10:00:00Z');
  ({ data } = await call(`${ORIGIN}/api/werft/tick`, { token }));
  assert.deepEqual([data.rebuilt, data.due], [true, ['due']], 'only entries due since the last build');
  assert.deepEqual(ticks.at(-1), ['due']);
  ({ data } = await call(`${ORIGIN}/api/werft/tick`, { token }));
  assert.deepEqual([data.rebuilt, data.pending, ticks.length], [false, true, 1], 'no second rebuild while the first runs');
});

// A session as the admin holds it: the access token, and the refresh cookie the browser sends back.
async function session(email, password) {
  const response = await gateway(new Request(`${ORIGIN}/api/werft/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }));
  const setCookie = response.headers.get('set-cookie');
  return { ...(await response.json()), setCookie, cookie: setCookie.split(';')[0] };
}
const renew = (cookie, body = {}, on = gateway) => on(new Request(`${ORIGIN}/api/werft/login/oauth/access_token`, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie && { cookie }) }, body: JSON.stringify({ grant_type: 'refresh_token', client_id: 'werft', ...body }) }));
const endSession = (token, body = {}) => gateway(new Request(`${ORIGIN}/api/werft/session`, { method: 'DELETE', headers: { authorization: `token ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }));

test('renews a session with its refresh cookie only', async () => {
  const s = await session('admin@example.test', 'admin-password');
  assert.equal(s.refresh_token, undefined, 'scripts never see the refresh token');
  assert.match(s.setCookie, /^werft_refresh=[^;]+; Path=\/api\/werft\/; Max-Age=2592000; HttpOnly; SameSite=Strict; Secure$/);
  const renewed = await renew(s.cookie);
  assert.equal(renewed.status, 200);
  assert.match(renewed.headers.get('set-cookie'), /^werft_refresh=/);
  assert.equal((await call(`${ORIGIN}/api/werft/me`, { token: (await renewed.json()).access_token })).data.email, 'admin@example.test');
  assert.equal((await renew(null, { refresh_token: s.cookie.slice('werft_refresh='.length) })).status, 200, 'a werft 0.5 refresh token from the body still works');
  assert.equal((await renew('werft_refresh=', { refresh_token: s.cookie.slice('werft_refresh='.length) })).status, 200);
  assert.equal((await renew(`werft_refresh=${s.access_token}`)).status, 400, 'an access token is no refresh token');
  assert.equal((await call(`${ORIGIN}/api/werft/login/oauth/access_token`, { method: 'POST', body: { grant_type: 'authorization_code', code: 'x' } })).status, 400);
});

test('rejects access tokens with trailing segments', async () => {
  const token = await signIn('admin@example.test', 'admin-password');
  const me = `${ORIGIN}/api/werft/me`;
  assert.equal((await call(me, { token })).status, 200);
  for (const suffix of ['.', '.extra']) {
    assert.equal((await call(me, { token: token + suffix })).status, 401);
  }
});

test('sign-out ends the session on the server, without a commit to the site', async () => {
  const before = commits.length;
  const mainHead = (await store.storage.head('main')).sha;
  const a = await session('author@example.test', 'author-password');
  const b = await session('author@example.test', 'author-password');
  const ended = await endSession(a.access_token);
  assert.equal(ended.status, 200);
  assert.match(ended.headers.get('set-cookie'), /^werft_refresh=; .*Max-Age=0/);
  assert.equal((await renew(a.cookie)).status, 400, 'the signed-out refresh token is refused');
  assert.equal((await call(`${ORIGIN}/api/werft/me`, { token: a.access_token })).status, 401, 'and its access token');
  assert.equal((await renew(b.cookie)).status, 200, 'other sessions go on');
  const fresh = createGateway({ storage: store.storage, secret: 'x'.repeat(32), site: { name: 'Test', contentDir: 'content' }, now: () => clock });
  assert.equal((await renew(a.cookie, {}, fresh)).status, 400, 'another process reads the list');
  assert.deepEqual([commits.length, (await store.storage.head('main')).sha], [before, mainHead], 'no commit on the site branch, no rebuild');
  assert.ok(!store.working('.werft/sessions.json') && store.reachable('werft-sessions', '"ended"'), 'the list is on its own branch');
});

test('a renewal racing "everywhere" does not outlive it', async () => {
  const s = await session('author@example.test', 'author-password');
  const signedInAt = clock;
  clock += 1000;
  const raced = await renew(s.cookie);
  const racedCookie = raced.headers.get('set-cookie').split(';')[0];
  // "Everywhere" picked its time before that renewal and lands after it.
  clock = signedInAt + 200;
  const other = await session('author@example.test', 'author-password');
  clock = signedInAt + 500;
  assert.equal((await endSession(other.access_token, { everywhere: true })).status, 200);
  clock = signedInAt + 2000;
  assert.equal((await renew(racedCookie)).status, 400, 'the renewed session began before, so it ended too');
});

test('a sign-out that cannot be recorded says so and clears the cookie', async () => {
  const failing = createGateway({ storage: { ...store.storage, commit: async () => { throw new Error('down'); } }, secret: 'x'.repeat(32), site: { name: 'Test', contentDir: 'content' }, now: () => clock });
  const s = await session('admin@example.test', 'admin-password');
  const response = await failing(new Request(`${ORIGIN}/api/werft/session`, { method: 'DELETE', headers: { authorization: `token ${s.access_token}` } }));
  assert.equal(response.status, 503);
  assert.match((await response.json()).message, /Abmeldung hat nicht geklappt/);
  assert.match(response.headers.get('set-cookie'), /Max-Age=0/);
});

test('a session issued in the same millisecond as revocation works until revoked again', async () => {
  const first = await session('admin@example.test', 'admin-password');
  assert.equal((await endSession(first.access_token, { everywhere: true })).status, 200);
  const next = await session('admin@example.test', 'admin-password');
  assert.equal((await renew(next.cookie)).status, 200);
  assert.equal((await endSession(next.access_token, { everywhere: true })).status, 200);
  assert.equal((await renew(next.cookie)).status, 400);
});

test('signs a user out everywhere, by themselves or by an administrator', async () => {
  const one = await session('contrib@example.test', 'a-new-password');
  const two = await session('contrib@example.test', 'a-new-password');
  assert.equal((await endSession(one.access_token, { everywhere: true })).status, 200);
  assert.equal((await renew(two.cookie)).status, 400, 'the other session ended too');
  assert.equal((await call(`${ORIGIN}/api/werft/me`, { token: two.access_token })).status, 401);
  clock += 1000;
  const again = await session('contrib@example.test', 'a-new-password');
  assert.equal((await renew(again.cookie)).status, 200, 'signing in again works');

  const admin = await signIn('admin@example.test', 'admin-password');
  assert.equal((await call(`${ORIGIN}/api/werft/users`, { token: again.access_token, method: 'POST', body: { action: 'signout', email: 'admin@example.test' } })).status, 403, 'only administrators sign others out');
  assert.equal((await call(`${ORIGIN}/api/werft/users`, { token: admin, method: 'POST', body: { action: 'signout', email: 'contrib@example.test' } })).status, 200);
  assert.equal((await renew(again.cookie)).status, 400);
  assert.equal((await call(`${ORIGIN}/api/werft/me`, { token: admin })).status, 200, 'the administrator stays signed in');
  clock += 1000;
});

test('device tokens lose recognition after password changes and all-device sign-outs', async () => {
  const admin = await signIn('admin@example.test', 'admin-password');
  const users = ORIGIN + '/api/werft/users';
  const email = 'device@example.test';
  const password = 'first-password';
  const create = (password) => call(users, { token: admin, method: 'POST', body: { email, password } });
  assert.equal((await create(password)).status, 200);
  const login = (password, device) => call(ORIGIN + '/api/werft/session', { method: 'POST', body: { email, password, device } });
  const first = await session(email, password);
  const id = (reply) => JSON.parse(Buffer.from(reply.device.split('.')[0], 'base64url')).id;
  assert.equal(id((await login(password, first.device)).data), id(first));
  assert.equal((await endSession(first.access_token, { everywhere: true })).status, 200);
  const second = (await login(password, first.device)).data;
  assert.notEqual(id(second), id(first));
  assert.equal((await create('second-password')).status, 200);
  assert.notEqual(id((await login('second-password', second.device)).data), id(second));
});

test('a successful MFA exchange consumes its ticket across gateway instances', async () => {
  const secret = 'x'.repeat(32);
  const totp = newSecret();
  const files = await repoFiles();
  files['site/.werft/users.json'] = serializeUsers([
    { email: 'mfa@example.test', name: 'MFA', role: 'administrator',
      password: await hashPassword('mfa-password', 1000), totp: await sealSecret(secret, totp) },
  ]);
  const { storage } = await setup(files);
  let time = clock;
  const instance = () => createGateway({ storage, secret, now: () => time, site: { contentDir: 'content' } });
  const a = instance();
  const b = instance();
  const login = (gateway, body) => gateway(new Request(ORIGIN + '/api/werft/session', { method: 'POST', body: JSON.stringify(body) }));
  const password = { email: 'mfa@example.test', password: 'mfa-password' };
  const { ticket } = await (await login(a, password)).json();
  const code = () => codeAt(totp, Math.floor(time / 1000 / STEP));
  assert.equal((await login(a, { ticket, code: await code() })).status, 200);
  time += STEP * 1000;
  const reused = await login(b, { ticket, code: await code() });
  assert.equal(reused.status, 401);
  assert.equal((await reused.json()).code, 'signin_again');
  const next = await (await login(b, password)).json();
  assert.equal((await login(b, { ticket: next.ticket, code: await code() })).status, 200);
});

test('every role changes its own name and password, and no one else\'s', async () => {
  const admin = await signIn('admin@example.test', 'admin-password');
  for (const role of ['editor', 'author', 'contributor']) {
    const email = `own-${role}@example.test`;
    await call(`${ORIGIN}/api/werft/users`, { token: admin, method: 'POST', body: { email, name: 'Own', password: 'first-password', role } });
    const me = (body, token) => call(`${ORIGIN}/api/werft/me`, { token, method: 'POST', body });
    const other = await session(email, 'first-password');
    const token = await signIn(email, 'first-password');
    assert.equal((await me({ name: 'Neu' }, token)).data.name, 'Neu');
    assert.equal((await call(`${ORIGIN}/api/werft/me`, { token })).data.name, 'Neu', 'a new name keeps the session');
    for (const body of [{ email: 'admin@example.test', password: 'taken-over-1' }, { role: 'administrator' }, { name: 'X', email: 'author@example.test' }]) {
      assert.equal((await me(body, token)).status, 403, `refused: ${JSON.stringify(body)}`);
    }
    assert.equal((await me({ password: 'short', current_password: 'first-password' }, token)).status, 422);
    assert.equal((await me({ password: 'second-password', current_password: 'wrong' }, token)).status, 422, 'the current password is needed');
    const changed = await gateway(new Request(`${ORIGIN}/api/werft/me`, { method: 'POST', headers: { authorization: `token ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ password: 'second-password', current_password: 'first-password' }) }));
    assert.equal(changed.status, 200);
    assert.match(changed.headers.get('set-cookie'), /^werft_refresh=[^;]+;/, 'this session goes on with a new cookie');
    assert.equal((await call(`${ORIGIN}/api/werft/me`, { token: (await changed.json()).access_token })).data.email, email);
    assert.equal((await renew(other.cookie)).status, 400, 'other sessions end');
    assert.equal((await call(`${ORIGIN}/api/werft/session`, { method: 'POST', body: { email, password: 'first-password' } })).status, 401);
    assert.ok(await signIn(email, 'second-password'));
  }
  const users = (await call(`${ORIGIN}/api/werft/users`, { token: admin })).data.users;
  assert.deepEqual(users.filter((u) => ['admin@example.test', 'author@example.test'].includes(u.email)).map((u) => [u.name, u.role]), [['Ada', 'administrator'], ['Aut', 'author']]);
  assert.ok(await signIn('admin@example.test', 'admin-password'), 'the administrator\'s password is unchanged');
});

test('guessing the current password counts against the session, not guesses elsewhere', async () => {
  const admin = await signIn('admin@example.test', 'admin-password');
  await call(`${ORIGIN}/api/werft/users`, { token: admin, method: 'POST', body: { email: 'guessed@example.test', name: 'G', password: 'first-password', role: 'author' } });
  const token = await signIn('guessed@example.test', 'first-password');
  for (let i = 0; i < 5; i++) await call(`${ORIGIN}/api/werft/session`, { method: 'POST', body: { email: 'guessed@example.test', password: `elsewhere-${i}` } });
  const me = (body) => call(`${ORIGIN}/api/werft/me`, { token, method: 'POST', body });
  assert.equal((await me({ password: 'second-password', current_password: 'first-password' })).status, 200, 'the account is locked for sign-ins, not for its own session');
  clock += 60 * 60 * 1000;
  const session2 = await signIn('guessed@example.test', 'second-password');
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await call(`${ORIGIN}/api/werft/me`, { token: session2, method: 'POST', body: { password: 'third-password', current_password: `guess-${i}` } })).status);
  assert.deepEqual(statuses, [422, 422, 422, 422, 422, 429]);
  assert.match((await call(`${ORIGIN}/api/werft/me`, { token: session2, method: 'POST', body: { password: 'third-password', current_password: 'x' } })).data.message, /^Zu viele Versuche\./);
  clock += 60 * 60 * 1000;
});

test('a change to the own account keeps a newer password and needs a valid session', async () => {
  const admin = await signIn('admin@example.test', 'admin-password');
  const users = `${ORIGIN}/api/werft/users`;
  await call(users, { token: admin, method: 'POST', body: { email: 'raced@example.test', name: 'R', password: 'first-password', role: 'author' } });
  const token = await signIn('raced@example.test', 'first-password');
  const me = (body) => call(`${ORIGIN}/api/werft/me`, { token, method: 'POST', body });
  const before = (await store.storage.head('main')).sha;
  assert.equal((await me({ name: 'R' })).status, 200);
  assert.equal((await store.storage.head('main')).sha, before, 'nothing to change, nothing committed');
  for (const body of [{ name: '  ' }, { name: { x: 1 } }, { password: { length: 20 } }]) assert.equal((await me(body)).status, 422, JSON.stringify(body));
  // The request is signed in, then waits for its body while an administrator sets a new password.
  let send;
  const body = new ReadableStream({ start: (c) => { send = () => { c.enqueue(new TextEncoder().encode(JSON.stringify({ name: 'Renamed' }))); c.close(); }; } });
  const slow = gateway(new Request(`${ORIGIN}/api/werft/me`, { method: 'POST', headers: { authorization: `token ${token}`, 'content-type': 'application/json' }, body, duplex: 'half' }));
  await new Promise((r) => setTimeout(r, 50));
  await call(users, { token: admin, method: 'POST', body: { email: 'raced@example.test', password: 'admin-set-password' } });
  send();
  assert.equal((await slow).status, 401, 'the session ended with the new password');
  assert.equal((await call(`${ORIGIN}/api/werft/session`, { method: 'POST', body: { email: 'raced@example.test', password: 'first-password' } })).status, 401);
  assert.ok(await signIn('raced@example.test', 'admin-set-password'), 'the administrator\'s password stays');
});

test('validates JSON fields and inherits fields from the default form', async () => {
  const definition = { receive: true, fields: [
    { type: 'text', name: 'name', required: true },
    { type: 'consent', name: 'agree', required: true },
  ] };
  const { storage } = await setup({
    ...await repoFiles(),
    'site/content/forms/required.json': JSON.stringify(definition),
    'site/content/en/forms/required.json': JSON.stringify({ fields: [] }),
  });
  const handler = createGateway({ storage, secret: 'x'.repeat(32), site: { contentDir: 'content', languages: ['de', 'en'] } });
  const send = (body) => handler(new Request(ORIGIN + '/api/werft/forms/required', {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ _lang: 'en', name: 'Ada', agree: 'yes', ...body }),
  }));
  for (const value of [{}, [false, 1], 1]) assert.equal((await send({ name: value })).status, 422);
  for (const value of [{}, ['yes'], 1, false]) assert.equal((await send({ agree: value })).status, 422);
  assert.equal((await send({ name: ['Ada', false, 'Ed'], agree: true })).status, 201);
  const login = await handler(new Request(ORIGIN + '/api/werft/session', {
    method: 'POST', body: JSON.stringify({ email: 'admin@example.test', password: 'admin-password' }),
  }));
  const { access_token } = await login.json();
  const response = await handler(new Request(ORIGIN + '/api/werft/submissions', {
    headers: { authorization: 'token ' + access_token },
  }));
  const { forms } = await response.json();
  assert.deepEqual(forms.find((form) => form.slug === 'required').submissions[0].fields, { name: ['Ada', 'Ed'], agree: 'true' });
});

test('mail-only form saves enforce the mail recipient limit', async () => {
  const handler = createGateway({ storage: store.storage, secret: 'x'.repeat(32), mail: memoryMail(), site: { contentDir: 'content' } });
  const signIn = await handler(new Request(ORIGIN + '/api/werft/session', {
    method: 'POST', body: JSON.stringify({ email: 'admin@example.test', password: 'admin-password' }),
  }));
  const { access_token } = await signIn.json();
  const save = (recipientCount) => {
    const to = Array.from({ length: recipientCount }, (_, i) => `user-${i}@example.test`).join(', ');
    const content = b64(JSON.stringify({ receive: true, store: false, notify: { to } }));
    const files = [{ operation: 'create', path: 'content/forms/mail-limit.json', content }];
    return handler(new Request(API + '/contents', {
      method: 'POST', headers: { authorization: `token ${access_token}` }, body: JSON.stringify({ files }),
    }));
  };
  assert.equal((await save(21)).status, 422);
  assert.equal((await save(20)).status, 201);
  const head = await store.storage.head('main');
  await store.storage.commit({ branch: 'main', parent: head.sha, message: 'Remove mail fixture',
    author: { name: 'Ada', email: 'admin@example.test' }, changes: [{ path: 'content/forms/mail-limit.json', data: null }] });
});

test('keeps form submissions where only administrators and editors read them', async () => {
  const send = (form, fields, headers = {}) => gateway(new Request(`${ORIGIN}/api/werft/forms/${form}`, { method: 'POST', headers: { referer: `${ORIGIN}/kontakt.html`, ...headers }, body: new URLSearchParams(fields) }));
  const built = commits.length;
  const sent = await send('newsletter', [['email', 'a@b.test'], ['themen', 'Konzerte'], ['themen', 'Ausstellungen'], ['_gotcha', '']]);
  assert.equal(sent.status, 201);
  assert.match(await sent.text(), /angekommen.*href="https:\/\/site\.test\/kontakt\.html"/s, 'a thank-you page that leads back to the form');
  const onward = await send('newsletter', [['email', 'c@d.test'], ['_redirect', '/danke.html']]);
  assert.equal(onward.headers.get('location'), 'https://site.test/danke.html', 'on to the page on the site the form was on');
  assert.equal((await send('newsletter', [['email', 'x@y.test'], ['_redirect', '//evil.test/']])).status, 201, 'no redirect to another host');
  assert.equal((await send('newsletter', [['email', 'bot@spam.test'], ['_gotcha', 'http://spam.test']])).status, 200, 'bots are told it worked');
  assert.equal((await send('fehlt', [['email', 'a@b.test']])).status, 404, 'only forms the site defines');
  assert.equal((await send('..%2F..%2F.werft%2Fusers', [['email', 'a@b.test']])).status, 404);
  assert.equal((await send('newsletter', [['email', 'x'.repeat(20001)]])).status, 413);
  const asScript = await send('newsletter', [['email', 'e@f.test']], { accept: 'application/json' });
  assert.deepEqual([asScript.status, await asScript.json()], [201, { ok: true }]);
  assert.equal(commits.length, built, 'a submission asks for no rebuild');
  assert.ok(!store.reachable('main', 'a@b.test'), 'kept beside the site, not in its history');
  assert.ok(store.reachable('werft-submissions', 'a@b.test'));

  const admin = await signIn('admin@example.test', 'admin-password');
  const author = await signIn('author@example.test', 'author-password');
  assert.equal((await call(`${ORIGIN}/api/werft/submissions`, { token: author })).status, 403);
  assert.equal((await call(`${ORIGIN}/api/werft/submissions`)).status, 401);
  const { data } = await call(`${ORIGIN}/api/werft/submissions`, { token: admin });
  const [form] = data.forms;
  assert.deepEqual([form.slug, form.title], ['newsletter', 'Newsletter']);
  assert.deepEqual(form.submissions.map((s) => s.fields.email).sort(), ['a@b.test', 'c@d.test', 'e@f.test', 'x@y.test']);
  assert.deepEqual(form.submissions.find((s) => s.fields.email === 'a@b.test').fields, { email: 'a@b.test', themen: ['Konzerte', 'Ausstellungen'] }, 'repeated names as a list, "_" fields left out');
  const { data: tree } = await call('/git/trees/main?recursive=1', { token: admin });
  assert.ok(!tree.tree.some((e) => e.path.startsWith('.werft')), 'not in the file API');

  const gone = form.submissions.find((s) => s.fields.email === 'c@d.test').id;
  assert.equal((await call(`${ORIGIN}/api/werft/submissions`, { token: admin, method: 'POST', body: { delete: ['newsletter/../../.werft/users'] } })).status, 404);
  const after = await call(`${ORIGIN}/api/werft/submissions`, { token: admin, method: 'POST', body: { delete: [gone] } });
  assert.deepEqual(after.data.forms[0].submissions.map((s) => s.fields.email).sort(), ['a@b.test', 'e@f.test', 'x@y.test']);
  assert.ok(!store.reachable('werft-submissions', 'c@d.test'), 'a deleted submission is in no commit of the branch');
  assert.ok(store.reachable('werft-submissions', 'a@b.test'));
  assert.equal((await call(`${ORIGIN}/api/werft/submissions`, { token: admin, method: 'POST', body: { delete: [gone] } })).status, 404);
  const rest = after.data.forms[0].submissions.map((s) => s.id);
  const none = await call(`${ORIGIN}/api/werft/submissions`, { token: admin, method: 'POST', body: { delete: [...rest, rest[0]] } });
  assert.deepEqual(none.data.forms, [{ slug: 'newsletter', title: 'Newsletter', submissions: [] }]);
  await assert.rejects(store.storage.head('werft-submissions'), { status: 404 }, 'nothing left: the branch is gone');
  for (const invalid of [gone, 1, [1]]) {
    assert.equal((await call(`${ORIGIN}/api/werft/submissions`, { token: admin, method: 'POST', body: { delete: invalid } })).status, 422);
  }
  assert.equal((await send('newsletter', [['email', 'g@h.test']], { accept: 'application/json' })).status, 201, 'and is made again by the next one');
});

const postNewsletter = (body, headers = {}) => gateway(new Request(`${ORIGIN}/api/werft/forms/newsletter`, {
  method: 'POST', headers: { accept: 'application/json', ...headers }, body,
}));
const jsonNewsletter = (body) => postNewsletter(JSON.stringify(body), { 'content-type': 'application/json' });

test('keeps form fields named like object properties', async () => {
  assert.equal((await postNewsletter(new URLSearchParams({ toString: 'hello' }))).status, 201);
  assert.equal((await postNewsletter(new URLSearchParams('message=hi&toString=hello&constructor=a&constructor=b'))).status, 201);

  const admin = await signIn('admin@example.test', 'admin-password');
  const { data } = await call(`${ORIGIN}/api/werft/submissions`, { token: admin });
  const entries = data.forms[0].submissions;
  assert.ok(entries.some(({ fields }) => Object.hasOwn(fields, 'toString') && fields.toString === 'hello' && !fields.message));
  assert.deepEqual(entries.find(({ fields }) => fields.message === 'hi').fields, { message: 'hi', toString: 'hello', constructor: ['a', 'b'] });
});

test('rejects JSON form bodies that are not objects', async () => {
  for (const value of ['hello', ['a', 'b'], null, 42, true]) assert.equal((await jsonNewsletter(value)).status, 400);
});

test('checks repeated honeypots and treats JSON false as empty', async () => {
  assert.equal((await jsonNewsletter({ message: 'json', _gotcha: false })).status, 201);
  assert.equal((await postNewsletter(new URLSearchParams('message=hi&_gotcha=&_gotcha=+'))).status, 201);
  assert.equal((await jsonNewsletter({ message: 'json-array', _gotcha: ['', 'spam'] })).status, 200);
  assert.equal((await postNewsletter(new URLSearchParams('message=bot&_gotcha=&_gotcha=spam'))).status, 200);
});

test('takes at most 60 submissions of a form an hour', async () => {
  const send = (email) => gateway(new Request(`${ORIGIN}/api/werft/forms/newsletter`, { method: 'POST', headers: { accept: 'application/json' }, body: new URLSearchParams({ email }) }));
  clock += 2 * 3600 * 1000;
  for (let i = 0; i < 60; i++) assert.equal((await send(`n${i}@example.test`)).status, 201);
  const refused = await send('late@example.test');
  assert.equal(refused.status, 429);
  clock += 3600 * 1000 - 1000;
  assert.equal((await send('later@example.test')).status, 429, 'the hour is not over yet');
  clock += 1000;
  assert.equal((await send('next@example.test')).status, 201, 'an hour after the first');
});

test('with a Turnstile secret, takes only submissions Turnstile confirms', async () => {
  const checks = [];
  const guarded = createGateway({
    storage: store.storage, secret: 'x'.repeat(32), branch: 'main', now: () => clock, turnstileSecret: 'ts-secret',
    site: { name: 'Test', contentDir: 'content', mediaDirs: [] },
    fetch: async (url, init) => { checks.push([url, Object.fromEntries(init.body)]); return Response.json({ success: init.body.get('response') === 'good' }); },
  });
  const send = (fields) => guarded(new Request(`${ORIGIN}/api/werft/forms/newsletter`, { method: 'POST', headers: { accept: 'application/json', 'cf-connecting-ip': '192.0.2.7' }, body: new URLSearchParams(fields) }));
  assert.equal((await send({ email: 'robot@example.test' })).status, 403, 'without the widget');
  assert.equal((await send({ email: 'robot@example.test', 'cf-turnstile-response': 'bad' })).status, 403);
  assert.equal((await send({ email: 'human@example.test', 'cf-turnstile-response': 'good' })).status, 201);
  assert.deepEqual(checks.at(-1), ['https://challenges.cloudflare.com/turnstile/v0/siteverify', { secret: 'ts-secret', response: 'good', remoteip: '192.0.2.7' }]);
  const admin = await signIn('admin@example.test', 'admin-password');
  const { data } = await call(`${ORIGIN}/api/werft/submissions`, { token: admin });
  assert.deepEqual(data.forms[0].submissions.find((s) => s.fields.email === 'human@example.test').fields, { email: 'human@example.test' }, 'the token is not stored');
  assert.ok(!data.forms[0].submissions.some((s) => s.fields.email === 'robot@example.test'));
});

test('required consent accepts only affirmative values', async () => {
  const definition = { receive: true, fields: [{ type: 'consent', name: 'consent', required: true, value: 'agreed' }] };
  const admin = await signIn('admin@example.test', 'admin-password');
  const created = await call('/contents', {
    token: admin, method: 'POST',
    body: { files: [{ operation: 'create', path: 'content/forms/consent.json', content: b64(JSON.stringify(definition)) }] },
  });
  assert.equal(created.status, 201);
  const send = (body, contentType) => gateway(new Request(`${ORIGIN}/api/werft/forms/consent`, {
    method: 'POST', headers: { accept: 'application/json', 'content-type': contentType }, body,
  }));
  const json = (value, email) => send(JSON.stringify({ email, consent: value }), 'application/json');
  for (const value of [false, 'false', '0', '', null, undefined, 'no', 'off', 'nein']) {
    const response = await json(value, 'declined@example.test');
    assert.equal(response.status, 422, String(value));
    assert.match((await response.json()).message, /Pflichtfelder/);
  }
  for (const value of [true, 'on', 'true', '1', 'yes', 'agreed', 'akzeptiert']) {
    assert.equal((await json(value, 'agreed@example.test')).status, 201, String(value));
  }
  const browser = new URLSearchParams({ email: 'browser@example.test', consent: 'Ja' });
  assert.equal((await send(browser, 'application/x-www-form-urlencoded')).status, 201);
  const { data } = await call(`${ORIGIN}/api/werft/submissions`, { token: admin });
  const saved = data.forms.find((form) => form.slug === 'consent').submissions;
  assert.equal(saved.length, 8);
  assert.ok(saved.every(({ fields }) => fields.email !== 'declined@example.test'));
});
});

test('a site at the root of its git checkout: "./" does not lead to the private files', async () => {
  const files = Object.fromEntries(Object.entries(await repoFiles()).filter(([p]) => p.startsWith('site/')).map(([p, text]) => [p.slice(5), text]));
  const { storage } = await storages.git(files, '.');
  const gateway = createGateway({ storage, secret: 'x'.repeat(32), branch: 'main', iterations: 1000, site: { name: 'Test', contentDir: 'content', postType: 'events' } });
  const signIn = await gateway(new Request(`${ORIGIN}/api/werft/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'contrib@example.test', password: 'contrib-password' }) }));
  const headers = { authorization: `token ${(await signIn.json()).access_token}` };
  const raw = await gateway(new Request(`${API}/raw/.%2F.werft%2Fusers.json?ref=main`, { headers }));
  assert.equal(raw.status, 422);
  assert.doesNotMatch(await raw.text(), /admin@example.test/);
  const log = await gateway(new Request(`${API}/commits?sha=main&path=./.werft/users.json`, { headers }));
  assert.equal(log.status, 422);
});

// A theme opens chosen site settings and menus to editors; the gateway compares each editor's
// change key by key and refuses whatever the theme did not open.
describe('settings and menus a theme opens to editors', () => {
  let gateway, store;
  const theme = {
    blocks: {},
    menus: { main: { label: 'Hauptmenü', edit: 'editor' }, footer: 'Fußmenü' },
    settingsFields: [
      fields.string('title', 'Titel', { edit: 'editor' }),
      fields.string('phone', 'Telefon', { edit: 'editor' }),
      fields.string('tracking', 'Statistik-Code', { show: 'administrator' }),
      fields.object('footer', 'Fußzeile', [fields.string('text', 'Text', { edit: 'editor' }), fields.string('code', 'Code')]),
      fields.object('contact', 'Kontakt', [fields.string('email', 'E-Mail'), fields.string('secret', 'Schlüssel', { show: 'administrator' })], { edit: 'editor' }),
      fields.list('links', 'Links', [fields.string('url', 'Adresse')]),
      fields.object('address', 'Anschrift', [fields.string('street', 'Straße')], { edit: 'editor' }),
    ],
  };
  const settings = { title: 'Site', phone: '1', tracking: 'T-1', footer: { text: 'Hallo', code: 'C' }, contact: { email: 'a@example.test', secret: 'S' }, links: [{ url: 'a' }], address: { street: 'A' } };
  const menus = { main: { label: 'Haupt', items: [{ label: 'Start', url: 'index.html' }] }, footer: { label: 'Fuß', items: [] } };
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

  before(async () => {
    const users = [
      { email: 'admin@example.test', name: 'Ada', role: 'administrator', password: await hashPassword('admin-password', 1000) },
      { email: 'editor@example.test', name: 'Ed', role: 'editor', password: await hashPassword('editor-password', 1000) },
    ];
    store = await storages.git({
      'site/.werft/users.json': serializeUsers(users),
      'site/content/settings/site.json': json(settings),
      'site/content/settings/menus.json': json(menus),
      'site/content/settings/redirects.json': json({ redirects: [] }),
    });
    gateway = createGateway({ storage: store.storage, secret: 'x'.repeat(32), site: gatewaySite({ name: 'Test', languages: ['de', 'en'] }, theme) });
  });

  async function call(url, { token, method = 'GET', body } = {}) {
    const response = await gateway(new Request(url.startsWith('http') ? url : `${API}${url}`, {
      method, headers: { ...(token && { authorization: `token ${token}` }), ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body),
    }));
    return { status: response.status, data: await response.json() };
  }
  const signIn = async (email, password) => (await call(`${ORIGIN}/api/werft/session`, { method: 'POST', body: { email, password } })).data.access_token;
  const shaOf = async (token, path) => (await call('/git/trees/main?recursive=1', { token })).data.tree.find((e) => e.path === path)?.sha;
  async function save(token, path, value, operation = 'update', more = {}) {
    const sha = await shaOf(token, more.from_path ?? path);
    return call('/contents', { token, method: 'POST', body: { message: 'x', files: [{ operation, path, sha, content: b64(value === undefined ? '' : json(value)), ...more }] } });
  }
  const current = (rel) => JSON.parse(store.working(rel));

  test('editors change what the theme opens, also inside a group and in another language', async () => {
    const editor = await signIn('editor@example.test', 'editor-password');
    const site = current('content/settings/site.json');
    assert.equal((await save(editor, 'content/settings/site.json', { ...site, title: 'Neuer Titel', phone: '2', footer: { ...site.footer, text: 'Servus' }, contact: { ...site.contact, email: 'b@example.test' }, address: { street: 'B' } })).status, 201);
    assert.deepEqual(current('content/settings/site.json'), { ...settings, title: 'Neuer Titel', phone: '2', footer: { text: 'Servus', code: 'C' }, contact: { email: 'b@example.test', secret: 'S' }, address: { street: 'B' } });
    // Keys in another order are no change.
    const { tracking, ...rest } = current('content/settings/site.json');
    assert.equal((await save(editor, 'content/settings/site.json', { tracking, ...rest, phone: '3' })).status, 201);
    assert.equal((await save(editor, 'content/en/settings/site.json', { phone: '+49 3' }, 'create')).status, 201, 'a language’s own settings');
  });

  test('editors change a menu the theme opens, whatever its entries hold', async () => {
    const editor = await signIn('editor@example.test', 'editor-password');
    const items = [{ label: 'Angebot', url: 'angebot.html', items: [{ label: 'Kurse', url: 'kurse.html' }] }];
    assert.equal((await save(editor, 'content/settings/menus.json', { ...current('content/settings/menus.json'), main: { label: 'Haupt', items } })).status, 201);
    assert.deepEqual(current('content/settings/menus.json').main.items, items);
  });

  test('refuses an editor every other key, with the reason', async () => {
    const editor = await signIn('editor@example.test', 'editor-password');
    const path = 'content/settings/site.json';
    const site = current(path);
    const refusals = [
      [{ ...site, url: 'https://example.test' }, 'Adresse der Website', "werft's own settings"],
      [{ ...site, tracking: 'T-2' }, 'Statistik-Code', 'a field kept for administrators'],
      [(({ tracking: _, ...r }) => r)(site), 'Statistik-Code', 'removing a key'],
      [{ ...site, extra: 'x' }, 'extra', 'a key the theme does not declare'],
      [{ ...site, footer: { ...site.footer, code: 'D' } }, 'Fußzeile › Code', 'a nested key not opened'],
      [{ ...site, footer: { ...site.footer, more: 'D' } }, 'Fußzeile › more', 'a nested key not declared'],
      [{ ...site, contact: { ...site.contact, secret: 'X' } }, 'Kontakt › Schlüssel', 'a field kept for administrators inside an opened group'],
      [{ ...site, contact: 'b@example.test' }, 'Kontakt', 'a group replaced by something else'],
      [{ ...site, links: [{ url: 'b' }] }, 'Links', 'a list item'],
      [{ ...site, links: [...site.links, { url: 'b' }] }, 'Links', 'a new list item'],
      [{ ...site, address: { ...site.address, extra: 'x' } }, 'Anschrift › extra', 'a key an opened group does not declare'],
      [{ ...site, address: 'Hauptstraße 1' }, 'Anschrift', 'an opened group replaced by something else'],
    ];
    for (const [value, field, why] of refusals) {
      const response = await save(editor, path, value);
      assert.equal(response.status, 403, why);
      assert.equal(response.data.message, `Nur Administratoren dürfen „${field}“ ändern.`, why);
    }
    assert.deepEqual(current(path), site, 'nothing was saved');
    assert.equal((await save(editor, path, undefined, 'delete')).status, 403, 'deleting the settings');
    assert.equal((await save(editor, 'content/settings/old.json', undefined, 'update', { from_path: path })).status, 403, 'renaming them');
    const notJSON = await call('/contents', { token: editor, method: 'POST', body: { files: [{ operation: 'update', path, sha: await shaOf(editor, path), content: b64('not json') }] } });
    assert.equal(notJSON.status, 403, 'a file that is not JSON');
    assert.equal(notJSON.data.message, 'Nur Administratoren dürfen das ändern.', 'a file that is not JSON names no field');
    const page = await save(editor, 'content/pages/menu.json', { title: 'Menü' }, 'create');
    assert.equal(page.status, 201);
    const into = await save(editor, 'content/en/settings/menus.json', { main: { label: 'Main', items: [] } }, 'update', { from_path: 'content/pages/menu.json' });
    assert.equal(into.status, 403, 'renaming a page into missing menus');
    assert.equal(store.working('content/en/settings/menus.json'), null);
    assert.equal((await save(editor, 'content/en/settings/site.json', { ...current('content/en/settings/site.json'), url: 'https://example.test' })).status, 403, 'another language too');

    const menus = current('content/settings/menus.json');
    assert.equal((await save(editor, 'content/settings/menus.json', { ...menus, footer: { label: 'Fuß', items: [{ label: 'Impressum', url: 'impressum.html' }] } })).status, 403, 'a menu not opened');
    assert.equal((await save(editor, 'content/settings/menus.json', { ...menus, side: { label: 'Seite', items: [] } })).status, 403, 'a menu the theme does not declare');
    assert.equal((await save(editor, 'content/settings/redirects.json', { redirects: [{ from: '/a', to: '/b', status: 301 }] })).status, 403, 'redirects');
    assert.deepEqual(current('content/settings/menus.json'), menus);
  });

  test('administrators still change everything', async () => {
    const admin = await signIn('admin@example.test', 'admin-password');
    assert.equal((await save(admin, 'content/settings/site.json', { ...current('content/settings/site.json'), tracking: 'T-9', extra: 'x' })).status, 201);
  });

  test('editors set an opened group a language had removed, only with keys opened to them', async () => {
    const path = 'content/en/settings/site.json';
    const admin = await signIn('admin@example.test', 'admin-password');
    assert.equal((await save(admin, path, { ...current(path), address: null })).status, 201);
    const editor = await signIn('editor@example.test', 'editor-password');
    const refused = await save(editor, path, { ...current(path), address: { street: 'C', extra: 'x' } });
    assert.equal(refused.status, 403);
    assert.equal(refused.data.message, 'Nur Administratoren dürfen „Anschrift › extra“ ändern.');
    assert.equal((await save(editor, path, { ...current(path), address: { street: 'C' } })).status, 201);
    assert.deepEqual(current(path).address, { street: 'C' });
  });

  test('a theme that opens nothing keeps settings and menus for administrators', async () => {
    const closed = createGateway({ storage: store.storage, secret: 'x'.repeat(32), site: gatewaySite({ name: 'Test' }, { blocks: {}, menus: { main: 'Hauptmenü' }, settingsFields: [fields.string('phone', 'Telefon')] }) });
    const ask = async (body, token) => (await closed(new Request(body ? `${API}/contents` : `${ORIGIN}/api/werft/session`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `token ${token}` }) }, body: JSON.stringify(body ?? { email: 'editor@example.test', password: 'editor-password' }),
    }))).json();
    const token = (await ask()).access_token;
    for (const path of ['content/settings/site.json', 'content/settings/menus.json']) {
      const value = { ...current(path), phone: '9', main: { label: 'x', items: [] } };
      const response = await ask({ files: [{ operation: 'update', path, sha: await shaOf(token, path), content: b64(json(value)) }] }, token);
      assert.equal(response.message, 'Nur Administratoren dürfen das ändern.', path);
    }
  });
});
