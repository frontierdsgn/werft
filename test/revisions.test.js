// "Für später sichern": changes to a live entry are kept away from the site's content, one version
// per entry, never replaced unseen, and only for those who may change the entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGateway, SESSIONS_BRANCH } from '../gateway/core.js';
import { githubStorage } from '../gateway/storage/github.js';
import { hashPassword, serializeUsers } from '../gateway/auth.js';
import { fakeGitHub } from './fake-github.js';

const home = 'content/pages/index.json';
const news = 'content/news/a.json';
const json = (data) => `${JSON.stringify(data)}\n`;

async function setup({ page = { title: 'Start', status: 'published' }, ...site } = {}) {
  const hub = fakeGitHub();
  const password = await hashPassword('ein-langes-passwort', 1000);
  hub.seed({
    '.werft/users.json': serializeUsers(['administrator', 'editor', 'author', 'contributor'].map((role) => ({ email: `${role}@test`, name: role, role, password }))),
    [home]: json(page), [news]: json({ title: 'A', status: 'published' }), 'content/settings/site.json': json({ title: 'Test' }),
  });
  const storage = githubStorage({ owner: hub.owner, repo: hub.repo, token: 't', dir: '', api: hub.api, fetch: hub.fetch });
  const hooks = { beforeCommit: null };
  const gateway = createGateway({
    storage: { ...storage, async commit(options) { const hook = hooks.beforeCommit; hooks.beforeCommit = null; await hook?.(); return storage.commit(options); } },
    secret: 'x'.repeat(32), now: () => Date.parse('2026-06-01T10:00:00Z'), site: { name: 'Test', contentDir: 'content', postType: 'news', ...site },
  });
  const request = async (path, token, body) => {
    const response = await gateway(new Request(`https://site.test/api/werft${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...(token && { authorization: `token ${token}` }) }, ...(body && { body: JSON.stringify(body) }) }));
    return { status: response.status, data: await response.json() };
  };
  const as = async (role) => {
    const { data } = await request('/session', null, { email: `${role}@test`, password: 'ein-langes-passwort' });
    return { list: async () => (await request('/revisions', data.access_token)).data.revisions, post: (body) => request('/revisions', data.access_token, body), save: (files) => request('/api/v1/repos/werft/site/contents', data.access_token, { files }) };
  };
  const sha = async (path) => (await storage.tree((await storage.head('main')).sha)).find((f) => f.path === path).sha;
  return { hub, storage, hooks, as, sha };
}

test('keeps changes away from the site, lists them with what was live, and discards them', async () => {
  const { hub, storage, as, sha } = await setup();
  const admin = await as('administrator');
  assert.deepEqual(await admin.list(), [], 'nothing kept yet, and no branch either');
  const head = (await storage.head('main')).sha;
  const { status, data } = await admin.post({ path: home, sha: await sha(home), data: { title: 'Neu', status: 'published' } });
  assert.equal(status, 200);
  assert.equal((await storage.head('main')).sha, head, 'no commit to the site, so no build');
  assert.equal(hub.fileAt('main', home), json({ title: 'Start', status: 'published' }));
  const [kept] = await (await as('editor')).list();
  assert.deepEqual(kept, { path: home, id: data.revision.id, by: 'administrator@test', name: 'administrator', saved_at: '2026-06-01T10:00:00.000Z', before: { title: 'Start', status: 'published' }, data: { title: 'Neu', status: 'published' } });
  assert.equal((await admin.post({ path: home, id: 'other', discard: true })).status, 409);
  assert.equal((await admin.post({ path: home, id: kept.id, discard: true })).status, 200);
  assert.deepEqual(await admin.list(), []);
});

test('another kept version is never replaced unseen, and an outdated entry is a conflict', async () => {
  const { as, sha } = await setup();
  const admin = await as('administrator');
  const editor = await as('editor');
  const current = await sha(home);
  const first = (await admin.post({ path: home, sha: current, data: { title: 'Eins' } })).data.revision;
  const blind = await editor.post({ path: home, sha: current, data: { title: 'Zwei' } });
  assert.equal(blind.status, 409);
  assert.equal(blind.data.conflicts, undefined);
  assert.equal((await editor.post({ path: home, sha: current, data: { title: 'Zwei' }, id: first.id })).status, 200);
  const [now] = await admin.list();
  assert.equal(now.data.title, 'Zwei');
  const stale = await admin.post({ path: home, sha: 'stale', data: { title: 'Drei' }, id: now.id });
  assert.equal(stale.status, 409);
  assert.deepEqual(stale.data.conflicts, [home]);
});

test('a sign-out or another entry\'s version in between does not get lost', async () => {
  const { storage, hooks, as, sha } = await setup();
  const admin = await as('administrator');
  await admin.post({ path: news, sha: await sha(news), data: { title: 'B' } });
  hooks.beforeCommit = async () => storage.commit({ branch: SESSIONS_BRANCH, parent: (await storage.head(SESSIONS_BRANCH)).sha, message: 'x', author: { name: 'x', email: 'x@test' }, changes: [{ path: '.werft/alerts.json', data: new TextEncoder().encode('{}') }] });
  assert.equal((await admin.post({ path: home, sha: await sha(home), data: { title: 'Neu' } })).status, 200);
  assert.deepEqual((await admin.list()).map((r) => r.path).sort(), [news, home].sort());
  assert.ok(await storage.read((await storage.head(SESSIONS_BRANCH)).sha, '.werft/alerts.json'));
});

test('only for those who may change the entry; authors see their own', async () => {
  const { as, sha } = await setup();
  const [admin, author, contributor] = await Promise.all(['administrator', 'author', 'contributor'].map(as));
  const own = 'content/news/mein.json';
  assert.equal((await author.save([{ operation: 'create', path: own, content: Buffer.from(json({ title: 'Mein', status: 'published' })).toString('base64') }])).status, 201);
  for (const who of [author, contributor]) for (const path of [home, news]) assert.equal((await who.post({ path, sha: await sha(path), data: { title: 'X' } })).status, 403, path);
  assert.equal((await contributor.post({ path: own, sha: await sha(own), data: { title: 'X' } })).status, 403);
  assert.equal((await author.post({ path: own, sha: await sha(own), data: { title: 'Neu' } })).status, 200);
  await admin.post({ path: home, sha: await sha(home), data: { title: 'Neu' } });
  assert.deepEqual((await author.list()).map((r) => r.path), [own]);
  assert.deepEqual(await contributor.list(), []);
  assert.equal((await admin.list()).length, 2);
});

test('takes pages and posts only, and content only as an object', async () => {
  const { as, sha } = await setup();
  const admin = await as('administrator');
  for (const path of ['content/settings/site.json', '.werft/users.json', '../x.json', 'content/pages/../../x.json', undefined]) assert.equal((await admin.post({ path, sha: 'x', data: {} })).status, 422, String(path));
  for (const data of [null, [], 'x', undefined]) assert.equal((await admin.post({ path: home, sha: await sha(home), data })).status, 422);
  assert.equal((await admin.post({ path: 'content/pages/fehlt.json', sha: 'x', data: {} })).status, 403);
  assert.deepEqual(await admin.list(), []);
});

test('with fixed pages an editor keeps and discards changes to the sections only', async () => {
  const page = { title: 'Start', status: 'published', sections: [{ type: 'text', heading: 'Alt' }] };
  const { as, sha } = await setup({ page, fixedPages: { text: ['heading'] } });
  const [editor, admin] = [await as('editor'), await as('administrator')];
  const current = await sha(home);
  const kept = await editor.post({ path: home, sha: current, data: { ...page, sections: [{ type: 'text', heading: 'Neu' }] } });
  assert.equal(kept.status, 200);
  const { id } = kept.data.revision;
  for (const data of [{ ...page, title: 'Neu' }, { ...page, sections: [] }]) {
    assert.equal((await editor.post({ path: home, sha: current, data, id })).status, 403);
  }
  assert.equal((await editor.post({ path: home, id, discard: true })).status, 200);
  assert.equal((await admin.post({ path: home, sha: current, data: { ...page, title: 'Neu' } })).status, 200);
});
