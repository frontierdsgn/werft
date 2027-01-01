// Saves that meet other people's: the gateway checks everything again when the branch moved, names
// the files someone else changed, and holds the theme's field rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGateway, gatewaySite } from '../gateway/core.js';
import { githubStorage } from '../gateway/storage/github.js';
import { hashPassword, serializeUsers } from '../gateway/auth.js';
import { fakeGitHub } from './fake-github.js';
import { fields } from '../lib/index.js';

const theme = {
  blocks: { text: { label: 'Text', fields: [fields.string('heading', 'Überschrift', { required: true, maxLength: 10 })] } },
  settingsFields: [], renderPage() {},
};
const config = { name: 'Test', contentDir: 'content', mediaDirs: ['assets/img'] };
const json = (data) => `${JSON.stringify(data)}\n`;
const page = (title, ...headings) => json({ title, status: 'published', sections: headings.map((heading) => ({ type: 'text', heading })) });
const home = 'content/pages/index.json';
const other = 'content/pages/kontakt.json';

async function setup({ maxFiles, headings = ['Kurz'], render = { site: config, theme }, role = 'administrator' } = {}) {
  const hub = fakeGitHub();
  hub.seed({
    '.werft/users.json': serializeUsers([{ email: 'admin@test', name: 'Ada', role, password: await hashPassword('admin-password', 1000) }]),
    [home]: page('Start', ...headings), [other]: page('Kontakt', 'Hallo'), 'content/settings/site.json': json({ title: 'Test' }),
  });
  const storage = githubStorage({ owner: hub.owner, repo: hub.repo, token: 't', dir: '', api: hub.api, fetch: hub.fetch });
  // before(path, text): what someone else commits right before the next commit of this save.
  const others = [];
  let attempts = 0;
  const racing = { ...storage, async commit(options) {
    attempts++;
    const change = others.shift();
    if (change) await storage.commit({ branch: 'main', parent: (await storage.head('main')).sha, message: 'someone else', author: { name: 'Bo', email: 'bo@test' }, changes: [{ path: change[0], data: change[1] === null ? null : new TextEncoder().encode(change[1]) }] });
    return storage.commit(options);
  } };
  const gateway = createGateway({ storage: racing, secret: 'x'.repeat(32), site: gatewaySite(config, render?.theme ?? theme), render, maxFiles });
  const call = async (path, body, token) => {
    const response = await gateway(new Request(`https://site.test/api/werft${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `token ${token}` }) }, body: JSON.stringify(body) }));
    return { status: response.status, data: await response.json() };
  };
  const token = (await call('/session', { email: 'admin@test', password: 'admin-password' })).data.access_token;
  const shas = async () => Object.fromEntries((await storage.tree((await storage.head('main')).sha)).map((f) => [f.path, f.sha]));
  const save = (files) => call('/api/v1/repos/werft/site/contents', { message: 'Geändert', files: files.map((f) => ({ ...f, ...(f.content !== undefined && { content: Buffer.from(f.content).toString('base64') }) })) }, token);
  return { hub, others, save, shas, attempts: () => attempts };
}

test('a save goes through when someone else changed another file in between', async () => {
  const { hub, others, save, shas, attempts } = await setup();
  others.push([other, page('Kontakt', 'Neu')]);
  const sha = (await shas())[home];
  assert.equal((await save([{ operation: 'update', path: home, sha, content: page('Start', 'Meins') }])).status, 201);
  assert.equal(attempts(), 2);
  assert.equal(hub.fileAt('main', home), page('Start', 'Meins'));
  assert.equal(hub.fileAt('main', other), page('Kontakt', 'Neu'), 'the other change stays');
});

test('a change of the same file in between is a conflict that names it, and nothing is saved', async () => {
  const { hub, others, save, shas } = await setup();
  others.push([home, page('Start', 'Ihres')]);
  const before = await shas();
  const { status, data } = await save([{ operation: 'update', path: home, sha: before[home], content: page('Start', 'Meins') }, { operation: 'update', path: other, sha: before[other], content: page('Kontakt', 'Meins') }]);
  assert.equal(status, 409);
  assert.deepEqual(data.conflicts, [home]);
  assert.equal(hub.fileAt('main', home), page('Start', 'Ihres'));
  assert.equal(hub.fileAt('main', other), page('Kontakt', 'Hallo'), 'a save is all or nothing');
});

test('all conflicts are named at once, also an entry someone deleted', async () => {
  const { others, save, shas } = await setup();
  const before = await shas();
  others.push([home, null]);
  const { status, data } = await save([{ operation: 'update', path: home, sha: before[home], content: page('Start') }, { operation: 'update', path: other, sha: 'stale', content: page('Kontakt') }]);
  assert.equal(status, 409);
  assert.deepEqual(data.conflicts, [other]);
  const late = await save([{ operation: 'create', path: 'content/pages/neu.json', content: page('Neu') }]);
  assert.equal(late.status, 201);
  const again = await save([{ operation: 'update', path: home, sha: before[home], content: page('Start') }, { operation: 'update', path: other, sha: 'stale', content: page('Kontakt') }]);
  assert.deepEqual(again.data.conflicts, [home, other]);
});

test('a branch that keeps moving ends in a conflict; a large save on limited storage gets one attempt', async () => {
  const busy = await setup();
  busy.others.push(...['a', 'b', 'c'].map((text) => [other, page(text)]));
  const { status, data } = await busy.save([{ operation: 'create', path: 'content/pages/neu.json', content: page('Neu') }]);
  assert.equal(status, 409);
  assert.deepEqual(data.conflicts, []);
  assert.equal(busy.attempts(), 3);
  const limited = await setup({ maxFiles: 6 });
  limited.others.push([other, page('a')]);
  const files = ['eins', 'zwei'].map((name) => ({ operation: 'create', path: `content/pages/${name}.json`, content: page(name) }));
  assert.equal((await limited.save(files)).status, 409);
  assert.equal(limited.attempts(), 1);
});

test('refuses content that breaks a field rule of the theme or is not JSON', async () => {
  const { hub, save, shas } = await setup();
  const sha = (await shas())[home];
  const update = (content) => save([{ operation: 'update', path: home, sha, content }]);
  const long = await update(page('Start', 'Viel zu lang für das Feld'));
  assert.equal(long.status, 422);
  assert.match(long.data.message, /„Überschrift“ in „content\/pages\/index\.json“/);
  assert.equal((await update(page('Start', ''))).status, 422, 'a required field is empty');
  for (const broken of ['{', '[]', 'null']) assert.match((await update(broken)).data.message, /ungültiges JSON/, broken);
  assert.equal(hub.fileAt('main', home), page('Start', 'Kurz'));
});

test('an entry that broke a rule before can be saved with it and repaired bit by bit', async () => {
  const long = 'Viel zu lang für das Feld';
  const { save, shas } = await setup({ headings: [long, long] });
  const update = async (...headings) => (await save([{ operation: 'update', path: home, sha: (await shas())[home], content: page('Start', ...headings) }])).status;
  assert.equal(await update(long, long, 'Neu'), 201);
  assert.equal(await update('Gut', long, 'Neu'), 201);
  assert.equal(await update(long, long, 'Neu'), 422, 'one more than before');
});

test('files the theme says nothing about, and a gateway without the theme, are left alone', async () => {
  const { save } = await setup();
  assert.equal((await save([{ operation: 'create', path: 'content/notes.json', content: '{"a":1}' }, { operation: 'create', path: 'readme.txt', content: 'x' }])).status, 201);
  const bare = await setup({ render: null });
  assert.equal((await bare.save([{ operation: 'update', path: home, sha: (await bare.shas())[home], content: page('Start', 'Viel zu lang für das Feld') }])).status, 201);
});

test('with fixed pages an editor saves what the sections hold and is refused the rest', async () => {
  const fixed = { ...theme, fixedPages: true };
  const { hub, save, shas } = await setup({ role: 'editor', render: { site: config, theme: fixed } });
  const sha = (await shas())[home];
  for (const files of [
    [{ operation: 'update', path: home, sha, content: page('Anders', 'Kurz') }],
    [{ operation: 'update', path: home, sha, content: page('Start', 'Kurz', 'Zwei') }],
    [{ operation: 'delete', path: home, sha }],
    [{ operation: 'update', path: 'content/pages/neu.json', from_path: home, sha, content: page('Start', 'Kurz') }],
    [{ operation: 'create', path: 'content/pages/neu.json', content: page('Neu', 'Kurz') }],
  ]) assert.equal((await save(files)).status, 403, JSON.stringify(files));
  assert.equal(hub.fileAt('main', home), page('Start', 'Kurz'));
  assert.equal((await save([{ operation: 'update', path: home, sha, content: page('Start', 'Neu') }])).status, 201);
  assert.equal(hub.fileAt('main', home), page('Start', 'Neu'));
});
