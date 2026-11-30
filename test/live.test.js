// /api/werft/live: whether a save is online, on Cloudflare Pages deployed by the site's workflow
// (GitHub stood in for by fake-github.js, the deployed build by ASSETS), also as the build host of
// PHP web space, and on `werft serve`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pagesFunction } from '../adapters/cloudflare.js';
import { serve } from '../adapters/node.js';
import { buildToDisk } from '../lib/node.js';
import { hashPassword, serializeUsers } from '../gateway/auth.js';
import { fakeGitHub } from './fake-github.js';

const site = { name: 'Test', content: 'content' };
const theme = { renderPage: (page, ctx) => ctx.html`<title>${page.title}</title>` };
const json = { 'content-type': 'application/json' };
const page = (title) => Buffer.from(JSON.stringify({ title, status: 'published' })).toString('base64');
const keys = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });

async function pages(env = {}) {
  const hub = fakeGitHub({ workflows: { 'gate.yml': true }, ...(env.GITHUB_APP_ID && { app: { id: env.GITHUB_APP_ID, slug: 'werft', publicKey: keys.publicKey } }) });
  hub.seed({ '.werft/users.json': serializeUsers([{ email: 'admin@test', name: 'Ada', role: 'administrator', password: await hashPassword('admin-password', 1000) }]), 'content/pages/index.json': '{"title":"Start"}' });
  // The build the Pages deployment serves; a deploy replaces it.
  const deployed = { built_at: '2026-11-29T10:00:00.000Z', commit: hub.head('main') };
  // reads counts the reads; onRead(n) may change the deployment before the n-th.
  const assets = { reads: 0, onRead: () => {} };
  const ASSETS = { fetch: async (url) => { assets.onRead(++assets.reads); return new URL(url).pathname === '/_werft/build.json' ? Response.json(deployed) : new Response('', { status: 404 }); } };
  const onRequest = pagesFunction({ site, theme, fetch: (url, init) => hub.fetch(url, init) });
  const call = async (p, init = {}) => {
    const response = await onRequest({ request: new Request(`https://x.pages.dev/api/werft${p}`, { ...init, headers: { ...init.headers, ...(token && { authorization: `token ${token}` }) } }), env: { WERFT_SECRET: 's'.repeat(32), GITHUB_TOKEN: 't', WERFT_REPO: `${hub.owner}/${hub.repo}`, ASSETS, ...env } });
    return { status: response.status, data: await response.json() };
  };
  let token = null;
  token = (await call('/session', { method: 'POST', headers: json, body: JSON.stringify({ email: 'admin@test', password: 'admin-password' }) })).data.access_token;
  const pageSHA = async () => (await call('/api/v1/repos/werft/site/git/trees/main')).data.tree
    .find((file) => file.path === 'content/pages/index.json').sha;
  const save = async (title) => (await call('/api/v1/repos/werft/site/contents', { method: 'POST', headers: json, body: JSON.stringify({ branch: 'main', message: title, files: [{ operation: 'update', path: 'content/pages/index.json', sha: await pageSHA(), content: page(title) }] }) })).data.commit.sha;
  const live = async (commit) => (await call(`/live${commit ? `?commit=${commit}` : ''}`)).data;
  return { hub, deployed, assets, call, save, live };
}

test('on a site deployed by its workflow: on its way, stopped by the gate with the failing step, then online', async () => {
  const { hub, deployed, save, live } = await pages({ WERFT_DEPLOY_WORKFLOW: 'gate.yml' });
  const first = deployed.commit;
  assert.deepEqual(await live(), { state: 'online', live: deployed, head: first, since: deployed.built_at }, 'the live build is the head');

  const saved = await save('Neu');
  assert.equal((await live(saved)).state, 'publishing', 'GitHub has not started the run yet');
  const run = hub.run({ workflow: 'gate.yml', sha: saved });
  assert.equal((await live(saved)).state, 'publishing');
  Object.assign(run, { status: 'completed', conclusion: 'failure', jobs: [{ name: 'gate', conclusion: 'failure', steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'Run npm run gate', conclusion: 'failure' }] }, { name: 'deploy', conclusion: 'skipped', steps: [] }] });
  assert.deepEqual(await live(saved), { state: 'stopped', live: deployed, head: saved, reason: { kind: 'check', job: 'gate', step: 'Run npm run gate', url: run.html_url } });
  assert.equal((await live(first)).state, 'online', 'the save before it is still online');

  // A fix after it: its run brings both saves.
  const fixed = await save('Neu, korrigiert');
  hub.run({ workflow: 'gate.yml', sha: fixed, status: 'in_progress' });
  assert.equal((await live(saved)).state, 'publishing', 'the head\'s run decides');
  Object.assign(hub.run({ workflow: 'gate.yml', sha: fixed }), { status: 'completed', conclusion: 'success' });
  Object.assign(deployed, { commit: fixed, built_at: '2026-11-29T10:05:00.000Z' });
  assert.deepEqual(await live(saved), { state: 'online', live: deployed, head: fixed, since: '2026-11-29T10:05:00.000Z' });

  // A newer save on its way: the earlier ones stay online (GitHub's compare).
  const later = await save('Später');
  assert.equal((await live(first)).state, 'online');
  assert.equal((await live(later)).state, 'publishing');
  assert.ok(hub.requests.some((r) => r.startsWith(`GET /repos/o/r/compare/${first}...${fixed}`)));
});

test('a run that never started is not called on its way', async () => {
  const { save, live } = await pages({ WERFT_DEPLOY_WORKFLOW: 'gate.yml' });
  const saved = await save('Neu');
  const realNow = Date.now;
  Date.now = () => realNow() + 3 * 60 * 1000;
  try { assert.equal((await live(saved)).state, 'waiting'); } finally { Date.now = realNow; }
});

test('as the build host of PHP web space: online only once the run with werft publish passed', async () => {
  const php = { WERFT_DEPLOY_WORKFLOW: 'gate.yml', WERFT_PUBLISH_URL: 'https://web.example/werft-publish.php' };
  const { hub, deployed, save, live } = await pages(php);
  const saved = await save('Neu');
  // Wrangler has put the build on Pages; `werft publish` runs after it in the same job.
  deployed.commit = saved;
  assert.equal((await live(saved)).state, 'waiting', 'no run yet: Pages alone does not say online');
  const run = hub.run({ workflow: 'gate.yml', sha: saved, status: 'in_progress' });
  assert.equal((await live(saved)).state, 'publishing');
  Object.assign(run, { status: 'completed', conclusion: 'failure', jobs: [{ name: 'gate', conclusion: 'success', steps: [] }, { name: 'deploy', conclusion: 'failure', steps: [{ name: 'Run npx wrangler pages deploy', conclusion: 'success' }, { name: 'Run npx werft publish', conclusion: 'failure' }] }] });
  const stopped = await live(saved);
  assert.deepEqual([stopped.state, stopped.reason.kind, stopped.reason.step], ['stopped', 'deploy', 'Run npx werft publish']);
  Object.assign(hub.run({ workflow: 'gate.yml', sha: saved }), { status: 'completed', conclusion: 'success' });
  assert.equal((await live(saved)).state, 'online', 'run again, it passed');

  // Without the workflow, or when its runs cannot be read, never online from Pages alone.
  for (const env of [{ WERFT_PUBLISH_URL: php.WERFT_PUBLISH_URL }, { ...php, WERFT_DEPLOY_WORKFLOW: 'missing.yml' }]) {
    const other = await pages(env);
    const commit = await other.save('Neu');
    other.deployed.commit = commit;
    const error = console.error;
    console.error = () => {};
    try { assert.equal((await other.live(commit)).state, 'waiting', JSON.stringify(env)); } finally { console.error = error; }
  }
});

test('a save that went live while its status was read is not called stopped', async () => {
  const { hub, deployed, assets, save, live } = await pages({ WERFT_DEPLOY_WORKFLOW: 'gate.yml' });
  const first = await save('B');
  hub.run({ workflow: 'gate.yml', sha: first, status: 'completed', conclusion: 'success' });
  const later = await save('C');
  hub.run({ workflow: 'gate.yml', sha: later, status: 'completed', conclusion: 'failure' });
  // B's deploy finishes between the first read of the live build and the check of B's run.
  const before = assets.reads;
  assets.onRead = (n) => { if (n === before + 2) deployed.commit = first; };
  assert.equal((await live(first)).state, 'online');
});

test('a save whose deploy is under way is not stopped by a later save that fails its gate', async () => {
  const { hub, deployed, save, live } = await pages({ WERFT_DEPLOY_WORKFLOW: 'gate.yml' });
  const first = await save('B');
  const own = hub.run({ workflow: 'gate.yml', sha: first, status: 'in_progress' });
  const later = await save('C');
  hub.run({ workflow: 'gate.yml', sha: later, status: 'completed', conclusion: 'failure' });
  assert.equal((await live(later)).state, 'stopped');
  assert.equal((await live(first)).state, 'publishing', 'its own deploy may still put it live');
  // Its run passed without deploying (no longer the newest): stopped with the later one.
  Object.assign(own, { status: 'completed', conclusion: 'success' });
  assert.equal((await live(first)).state, 'stopped');
  // It did deploy: online.
  deployed.commit = first;
  assert.equal((await live(first)).state, 'online');
});

test('only runs on the production branch that can deploy count, not those of pull requests', async () => {
  const { hub, save, live } = await pages({ WERFT_DEPLOY_WORKFLOW: 'gate.yml' });
  const saved = await save('Neu');
  hub.run({ workflow: 'gate.yml', sha: saved, status: 'completed', conclusion: 'failure', event: 'pull_request', branch: 'feature' });
  hub.run({ workflow: 'gate.yml', sha: saved, status: 'completed', conclusion: 'failure', event: 'pull_request', branch: 'main' });
  assert.equal((await live(saved)).state, 'publishing', 'GitHub has not started the push run yet');
  hub.run({ workflow: 'gate.yml', sha: saved, status: 'completed', conclusion: 'failure', branch: 'other' });
  assert.equal((await live(saved)).state, 'publishing');
  hub.run({ workflow: 'gate.yml', sha: saved, status: 'completed', conclusion: 'failure' });
  assert.equal((await live(saved)).state, 'stopped');
});

test('a live build that does not name its commit still shows a run under way or stopped', async () => {
  const { hub, deployed, save, live } = await pages({ WERFT_DEPLOY_WORKFLOW: 'gate.yml' });
  delete deployed.commit;
  const saved = await save('Neu');
  const run = hub.run({ workflow: 'gate.yml', sha: saved, status: 'in_progress' });
  assert.equal((await live(saved)).state, 'publishing');
  Object.assign(run, { status: 'completed', conclusion: 'failure' });
  assert.deepEqual(await live(saved), { state: 'stopped', live: null, head: saved, reason: { kind: null, job: null, step: null, url: run.html_url } });
  Object.assign(hub.run({ workflow: 'gate.yml', sha: saved }), { status: 'completed', conclusion: 'success' });
  assert.equal((await live(saved)).state, 'unknown', 'passed, but which build is live it cannot tell');
});

test('without the workflow, a save that is not online is only that; a build without its commit says nothing', async () => {
  const { deployed, save, live } = await pages();
  const saved = await save('Neu');
  assert.equal((await live(saved)).state, 'waiting');
  deployed.commit = saved;
  assert.equal((await live(saved)).state, 'online');
  delete deployed.commit;
  assert.deepEqual(await live(saved), { state: 'unknown', live: null, head: saved });
  assert.equal((await live('not-a-commit')).state, 'unknown', 'any other value asks about the head');
  const anonymous = await pagesFunction({ site, theme })({ request: new Request('https://x.pages.dev/api/werft/live'), env: { WERFT_SECRET: 's'.repeat(32), GITHUB_TOKEN: 't', WERFT_REPO: 'o/r' } });
  assert.equal(anonymous.status, 401, 'only for signed-in users');
});

test('the GitHub App reads the runs with one actions token, kept between checks', async () => {
  const { hub, save, live } = await pages({ GITHUB_TOKEN: '', GITHUB_APP_ID: 'Iv23liwerft', GITHUB_APP_PRIVATE_KEY: keys.privateKey, WERFT_DEPLOY_WORKFLOW: 'gate.yml' });
  const saved = await save('Neu');
  const error = console.error;
  console.error = () => {};
  try { assert.equal((await live(saved)).state, 'waiting', 'without "Actions" the app cannot tell, and says no more'); } finally { console.error = error; }
  hub.grant({ contents: 'write', actions: 'write' });
  hub.run({ workflow: 'gate.yml', sha: saved, status: 'in_progress' });
  const before = hub.requests.length;
  for (let i = 0; i < 3; i++) assert.equal((await live(saved)).state, 'publishing');
  const used = hub.requests.slice(before); // per check: the head twice (session, status) and the runs
  assert.equal(used.filter((r) => r.startsWith('POST /app/')).length, 1, used.join('\n'));
  assert.ok(used.length <= 3 * 3 + 1, `${used.length} requests for three checks:\n${used.join("\n")}`);
});

test('werft serve: online once rebuilt, stopped while the build fails', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-live-'));
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  write('werft.config.js', "export default { name: 'T', theme: './theme/index.js', output: '_site', admin: false };\n");
  write('theme/index.js', "export default { blocks: {}, renderPage: (page, ctx) => { if (page.title === 'Kaputt') throw new Error('broken'); return ctx.html`<title>${page.title}</title>`; } };\n");
  write('content/pages/index.json', '{"title":"Start","status":"published"}\n');
  write('.werft/users.json', serializeUsers([{ email: 'admin@test', name: 'Ada', role: 'administrator', password: await hashPassword('admin-password', 1000) }]));
  write('.gitignore', '_site*\n');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@test', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '--quiet', '-b', 'main');
  git('add', '.');
  git('commit', '--quiet', '-m', 'init');
  const first = git('rev-parse', 'HEAD');
  const { server, rebuild, close } = await serve({ dir: root, port: 0, secret: 'x'.repeat(32), log: () => {} });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/werft`;
    const { access_token: token } = await (await fetch(`${base}/session`, { method: 'POST', headers: json, body: JSON.stringify({ email: 'admin@test', password: 'admin-password' }) })).json();
    const call = async (p, body) => (await fetch(`${base}${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `token ${token}`, ...json }, body: body && JSON.stringify(body) })).json();
    const pageSHA = async () => (await call('/api/v1/repos/werft/site/git/trees/main')).tree
      .find((file) => file.path === 'content/pages/index.json').sha;
    const save = async (title) => (await call('/api/v1/repos/werft/site/contents', { branch: 'main', message: title, files: [{ operation: 'update', path: 'content/pages/index.json', sha: await pageSHA(), content: page(title) }] })).commit.sha;
    const built = JSON.parse(fs.readFileSync(path.join(root, '_site/_werft/build.json'), 'utf8'));
    assert.equal(built.commit, first, 'the build names the commit it was made from');
    assert.deepEqual(await call(`/live?commit=${first}`), { state: 'online', live: { commit: first, built_at: built.built_at }, head: first, since: built.built_at });

    const broken = await save('Kaputt');
    await rebuild('test');
    assert.deepEqual(await call(`/live?commit=${broken}`), { state: 'stopped', live: { commit: first, built_at: built.built_at }, head: broken, reason: { kind: 'build' } });
    assert.equal((await call(`/live?commit=${first}`)).state, 'online', 'what was online stays online');

    const fixed = await save('Wieder gut');
    await rebuild('test');
    const status = await call(`/live?commit=${broken}`);
    assert.deepEqual([status.state, status.live.commit], ['online', fixed], 'a later build brings the earlier save');
  } finally {
    close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a build outside a git checkout names the commit GitHub Actions gives, else none', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-commit-'));
  fs.writeFileSync(path.join(root, 'werft.config.js'), "export default { name: 'T', theme: './theme.js', output: '_site', admin: false };\n");
  fs.writeFileSync(path.join(root, 'theme.js'), 'export default { renderPage: () => ({ value: "" }) };\n');
  const given = process.env.GITHUB_SHA;
  const commit = async () => JSON.parse(fs.readFileSync(path.join((await buildToDisk(root, { log: () => {} })).outDir, '_werft/build.json'), 'utf8')).commit;
  try {
    process.env.GITHUB_SHA = 'a'.repeat(40);
    assert.equal(await commit(), 'a'.repeat(40));
    delete process.env.GITHUB_SHA;
    assert.equal(await commit(), undefined);
  } finally {
    if (given === undefined) delete process.env.GITHUB_SHA; else process.env.GITHUB_SHA = given;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
