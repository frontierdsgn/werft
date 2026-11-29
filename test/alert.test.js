// E-mail alerts when a save or a scheduled entry did not go live: once per stopped commit (and
// once per stopped scheduled rebuild), to administrators and optional WERFT_ALERT_TO, triggered on
// /api/werft/live and /api/werft/tick, recorded on werft-sessions so concurrent ticks and separate
// isolates never send twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pagesFunction } from '../adapters/cloudflare.js';
import { serve } from '../adapters/node.js';
import { hashPassword, serializeUsers } from '../gateway/auth.js';
import { fakeGitHub } from './fake-github.js';
import { fakeMailApi, KEYS } from './fake-mail.js';

const site = { name: 'Test', content: 'content' };
const theme = { postType: { name: 'events' }, renderPage: (page, ctx) => ctx.html`<title>${page.title}</title>` };
const json = { 'content-type': 'application/json' };
const page = (title) => Buffer.from(JSON.stringify({ title, status: 'published' })).toString('base64');
const MAIL_ENV = { WERFT_MAIL: 'resend', WERFT_MAIL_FROM: 'werft@example.org', WERFT_MAIL_KEY: KEYS.resend };

async function pages({ env = {}, users, files = {} } = {}) {
  const hub = fakeGitHub({ api: 'https://api.github.com', workflows: { 'gate.yml': true } });
  const mailApi = fakeMailApi();
  users ??= [
    { email: 'admin@example.org', name: 'Ada', role: 'administrator', password: await hashPassword('admin-password', 1000) },
    { email: 'editor@example.org', name: 'Eda', role: 'editor', password: await hashPassword('editor-password', 1000) },
  ];
  hub.seed({
    '.werft/users.json': serializeUsers(users),
    'content/pages/index.json': '{"title":"Start","status":"published"}',
    ...files,
  });
  const deployed = { built_at: '2026-11-29T10:00:00.000Z', commit: hub.head('main') };
  const ASSETS = { fetch: async (url) => (new URL(url).pathname === '/_werft/build.json' ? Response.json(deployed) : new Response('', { status: 404 })) };
  const fullEnv = { WERFT_SECRET: 's'.repeat(32), GITHUB_TOKEN: 't', WERFT_REPO: `${hub.owner}/${hub.repo}`, WERFT_DEPLOY_WORKFLOW: 'gate.yml', WERFT_TICK_KEY: 'k'.repeat(32), ASSETS, ...MAIL_ENV, ...env };
  const route = (url, init) => (String(url).startsWith(hub.api) ? hub.fetch(url, init) : mailApi.fetch(url, init));
  const instance = () => {
    const onRequest = pagesFunction({ site, theme, fetch: route });
    let token = null;
    const call = async (p, init = {}) => {
      const response = await onRequest({ request: new Request(`https://x.pages.dev/api/werft${p}`, { ...init, headers: { ...init.headers, ...(token && { authorization: `token ${token}` }) } }), env: fullEnv });
      return { status: response.status, data: await response.json() };
    };
    return {
      signIn: async (email = 'admin@example.org', password = 'admin-password') => { token = (await call('/session', { method: 'POST', headers: json, body: JSON.stringify({ email, password }) })).data.access_token; return token; },
      call,
      save: async (title) => (await call('/api/v1/repos/werft/site/contents', { method: 'POST', headers: json, body: JSON.stringify({ branch: 'main', message: title, files: [{ operation: 'update', path: 'content/pages/index.json', content: page(title) }] }) })).data.commit.sha,
      live: async (commit) => (await call(`/live${commit ? `?commit=${commit}` : ''}`)).data,
      tick: async () => (await call(`/tick?key=${'k'.repeat(32)}`)).data,
    };
  };
  const primary = instance();
  await primary.signIn();
  return { hub, mailApi, deployed, instance, ...primary };
}

test('sends one e-mail per stopped commit to administrators and WERFT_ALERT_TO, across live, tick and new isolates', async () => {
  const { hub, mailApi, save, live, tick, instance, call } = await pages({ env: { WERFT_ALERT_TO: 'ops@example.org, ADMIN@example.org, kein-adresse' } });
  const saved = await save('Neu');
  const run = hub.run({ workflow: 'gate.yml', sha: saved, status: 'in_progress' });
  assert.equal((await live(saved)).state, 'publishing');
  assert.equal(mailApi.requests.length, 0, 'nothing sent while the build is still under way');

  Object.assign(run, { status: 'completed', conclusion: 'failure', jobs: [{ name: 'gate', conclusion: 'failure', steps: [{ name: 'Run npm run gate', conclusion: 'failure' }] }] });
  assert.equal((await live(saved)).state, 'stopped');
  assert.equal(mailApi.requests.length, 1);
  const [first] = mailApi.requests.map((r) => r.body);
  assert.deepEqual(first.to, ['admin@example.org', 'ops@example.org'], 'only administrators and valid WERFT_ALERT_TO, deduplicated');
  assert.equal(first.subject, 'Test: Ihre Änderung ist noch nicht online');
  assert.match(first.text, /Die Prüfung der Website hat einen Fehler gefunden\./);
  assert.match(first.text, /Redaktion: https:\/\/x\.pages\.dev\/admin\//);
  assert.match(first.text, /gate · Run npm run gate/);
  assert.ok(first.text.includes(run.html_url));
  assert.ok(JSON.parse(hub.fileAt('werft-sessions', '.werft/sessions.json')).alerts[saved], 'recorded on werft-sessions');
  assert.equal(hub.fileAt('main', '.werft/sessions.json'), undefined, 'main stays untouched');

  // Repeated /live, /tick, a sign-out and a brand-new Workers isolate send nothing more for this commit.
  assert.equal((await live(saved)).state, 'stopped');
  await tick();
  await call('/session', { method: 'DELETE' });
  assert.ok(JSON.parse(hub.fileAt('werft-sessions', '.werft/sessions.json')).alerts[saved], 'sign-out keeps the recorded alert');
  const fresh = instance();
  await fresh.tick();
  await fresh.signIn();
  await fresh.live(saved);
  assert.equal(mailApi.requests.length, 1, 'still only one e-mail for the stopped commit');

  // A later commit that also fails gets its own e-mail.
  const second = await fresh.save('Noch einmal');
  hub.run({ workflow: 'gate.yml', sha: second, status: 'completed', conclusion: 'failure', jobs: [{ name: 'deploy', conclusion: 'failure', steps: [{ name: 'Wrangler', conclusion: 'failure' }] }] });
  await fresh.tick();
  assert.equal(mailApi.requests.length, 2);
  assert.match(mailApi.requests[1].body.text, /Die Website konnte nicht übertragen werden\./);
});

test('a scheduled entry that stays due produces exactly one e-mail when its rebuild stops', async () => {
  const { hub, mailApi, deployed, tick, instance } = await pages({
    files: { 'content/events/sommerfest.json': JSON.stringify({ title: 'Sommerfest', status: 'published', publish_date: '2026-11-29T11:00:00.000Z' }) },
  });
  // The original push run passed and produced the live build at 10:00.
  hub.run({ workflow: 'gate.yml', sha: deployed.commit, status: 'completed', conclusion: 'success', createdAt: '2026-11-29T09:59:00.000Z' });
  // Tick 1 dispatches the workflow; while it has not failed yet, no alert goes out.
  const started = await tick();
  assert.deepEqual([started.rebuilt, started.due], [true, ['sommerfest']]);
  assert.equal(mailApi.requests.length, 0);
  const scheduledRun = hub.run({ workflow: 'gate.yml', sha: deployed.commit, event: 'workflow_dispatch', status: 'in_progress', createdAt: '2026-11-29T11:01:00.000Z' });
  await tick();
  assert.equal(mailApi.requests.length, 0, 'still under way');

  // The scheduled gate fails: the entry stays due, and the next tick sends one e-mail.
  Object.assign(scheduledRun, { status: 'completed', conclusion: 'failure', jobs: [{ name: 'gate', conclusion: 'failure', steps: [{ name: 'Run npm run gate', conclusion: 'failure' }] }] });
  await tick();
  assert.equal(mailApi.requests.length, 1);
  assert.equal(mailApi.requests[0].body.subject, 'Test: Ihre Änderung ist noch nicht online');
  assert.match(mailApi.requests[0].body.text, /Eine geplante Änderung an Test ist noch nicht online \(sommerfest\)\./);
  assert.match(mailApi.requests[0].body.text, /Die Prüfung der Website hat einen Fehler gefunden\./);

  // Repeated ticks (including from a fresh isolate) send no second e-mail.
  await tick();
  await instance().tick();
  assert.equal(mailApi.requests.length, 1);

  // Once a re-run succeeds and updates build.json, a later due entry that fails alerts again.
  hub.run({ workflow: 'gate.yml', sha: deployed.commit, event: 'workflow_dispatch', status: 'completed', conclusion: 'success', createdAt: '2026-11-29T11:10:00.000Z' });
  deployed.built_at = '2026-11-29T11:12:00.000Z';
  await tick();
  assert.equal(mailApi.requests.length, 1);
  // Add a second scheduled entry that is due after 11:12 on the same commit via another live build time.
  deployed.built_at = '2026-11-29T10:30:00.000Z';
  hub.run({ workflow: 'gate.yml', sha: deployed.commit, event: 'workflow_dispatch', status: 'completed', conclusion: 'failure', createdAt: '2026-11-29T11:15:00.000Z' });
  await instance().tick();
  assert.equal(mailApi.requests.length, 2, 'a fresh build cycle alerts again if a later scheduled rebuild stops');
});

test('two concurrent ticks (or live checks) across isolates send only one e-mail', async () => {
  const { hub, mailApi, save, instance } = await pages();
  const saved = await save('Gleichzeitig');
  hub.run({ workflow: 'gate.yml', sha: saved, status: 'completed', conclusion: 'failure', jobs: [{ name: 'gate', conclusion: 'failure', steps: [] }] });
  // Neither isolate has seen werft-sessions yet (the branch does not even exist yet).
  const a = instance();
  const b = instance();
  const c = instance();
  await c.signIn();
  await Promise.all([a.tick(), b.tick(), c.live(saved)]);
  assert.equal(mailApi.requests.length, 1, 'atomic claim on werft-sessions lets only one caller send');

  // Same when werft-sessions already exists.
  const second = await c.save('Gleichzeitig 2');
  hub.run({ workflow: 'gate.yml', sha: second, status: 'completed', conclusion: 'failure' });
  await Promise.all([instance().tick(), instance().tick()]);
  assert.equal(mailApi.requests.length, 2);
});

test('PHP web space build host: alerts once when werft publish fails after Pages deployed', async () => {
  const { hub, mailApi, deployed, save, live, tick } = await pages({ env: { WERFT_PUBLISH_URL: 'https://web.example/werft-publish.php' } });
  const saved = await save('PHP');
  deployed.commit = saved;
  hub.run({ workflow: 'gate.yml', sha: saved, status: 'completed', conclusion: 'failure', jobs: [{ name: 'gate', conclusion: 'success', steps: [] }, { name: 'deploy', conclusion: 'failure', steps: [{ name: 'Run npx werft publish', conclusion: 'failure' }] }] });
  assert.equal((await live(saved)).state, 'stopped');
  await tick();
  assert.equal(mailApi.requests.length, 1);
  assert.match(mailApi.requests[0].body.text, /Die Website konnte nicht übertragen werden\./);
  assert.match(mailApi.requests[0].body.text, /Run npx werft publish/);
});

test('sends nothing without e-mail configured, logs a failed send, and uses the admin\'s language', async () => {
  const withoutMail = await pages({ env: { WERFT_MAIL: '', WERFT_MAIL_FROM: '', WERFT_MAIL_KEY: '' } });
  const s1 = await withoutMail.save('Ohne Mail');
  withoutMail.hub.run({ workflow: 'gate.yml', sha: s1, status: 'completed', conclusion: 'failure' });
  assert.equal((await withoutMail.live(s1)).state, 'stopped');
  await withoutMail.tick();
  assert.equal(withoutMail.mailApi.requests.length, 0);
  assert.equal(withoutMail.hub.head('werft-sessions'), undefined, 'without mail, werft-sessions is not touched');

  const failing = await pages();
  failing.mailApi.failure = { status: 502, body: { message: 'mail down' } };
  const s2 = await failing.save('Mail kaputt');
  failing.hub.run({ workflow: 'gate.yml', sha: s2, status: 'completed', conclusion: 'failure' });
  const errors = [];
  const origError = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    assert.equal((await failing.live(s2)).state, 'stopped', 'a failed e-mail never breaks /live');
  } finally { console.error = origError; }
  assert.match(errors.join('\n'), /alert e-mail:.*502/);

  const english = await pages({
    users: [{ email: 'admin@example.org', name: 'Ada', role: 'administrator', locale: 'en', password: await hashPassword('admin-password', 1000) }],
  });
  const s3 = await english.save('English');
  english.hub.run({ workflow: 'gate.yml', sha: s3, status: 'completed', conclusion: 'failure', jobs: [{ name: 'gate', conclusion: 'failure', steps: [] }] });
  await english.tick();
  assert.equal(english.mailApi.requests[0].body.subject, 'Test: Your change is not online yet');
  assert.match(english.mailApi.requests[0].body.text, /The check of the website found an error\. Your change stays saved\./);
});

test('werft serve: sends one e-mail for a stopped save and one for a scheduled entry that stays due', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-alert-node-'));
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  write('werft.config.js', "export default { name: 'NodeSite', theme: './theme/index.js', output: '_site' };\n");
  write('theme/index.js', "export default { blocks: {}, renderPage: (page, ctx) => { if (page.title === 'Kaputt') throw new Error('broken'); return ctx.html`<title>${page.title}</title>`; } };\n");
  write('content/pages/index.json', '{"title":"Start","status":"published"}\n');
  write('content/settings/site.json', '{"url":"https://site.example"}\n');
  write('.werft/users.json', serializeUsers([{ email: 'admin@example.org', name: 'Ada', role: 'administrator', password: await hashPassword('admin-password', 1000) }]));
  write('.gitignore', '_site*\n');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@test', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '--quiet', '-b', 'main');
  git('add', '.');
  git('commit', '--quiet', '-m', 'init');

  const logs = [];
  const prevAlertTo = process.env.WERFT_ALERT_TO;
  process.env.WERFT_ALERT_TO = 'maintainer@example.org';
  const { server, rebuild, close } = await serve({ dir: root, port: 0, secret: 'x'.repeat(32), mail: 'log', log: (line) => logs.push(String(line)) });
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/werft`;
    const { access_token: token } = await (await fetch(`${base}/session`, { method: 'POST', headers: json, body: JSON.stringify({ email: 'admin@example.org', password: 'admin-password' }) })).json();
    const call = async (p, body) => (await fetch(`${base}${p}`, { method: body ? 'POST' : 'GET', headers: { authorization: `token ${token}`, ...json }, body: body && JSON.stringify(body) })).json();
    const alerts = () => logs.filter((l) => l.includes('Ihre Änderung ist noch nicht online'));

    // 1. Stopped save
    const broken = (await call('/api/v1/repos/werft/site/contents', { branch: 'main', message: 'Kaputt', files: [{ operation: 'update', path: 'content/pages/index.json', content: page('Kaputt') }] })).commit.sha;
    await rebuild('test');
    assert.equal((await call(`/live?commit=${broken}`)).state, 'stopped');
    await Promise.all([call(`/live?commit=${broken}`), call('/tick'), call('/tick')]);
    assert.equal(alerts().length, 1, 'exactly one alert e-mail for the stopped save');
    assert.match(alerts()[0], /E-Mail an admin@example\.org, maintainer@example\.org: NodeSite: Ihre Änderung ist noch nicht online/);
    assert.match(alerts()[0], /Die Website konnte nicht erstellt werden\./);
    assert.match(alerts()[0], /Redaktion: https:\/\/site\.example\/admin\//);
    assert.ok(!fs.existsSync(path.join(root, '.werft/sessions.json')), 'working tree stays clean');

    // Fix the save so the site builds cleanly again, with a future scheduled page that will break when due.
    const dueTime = new Date(Date.now() + 2000).toISOString();
    await call('/api/v1/repos/werft/site/contents', {
      branch: 'main', message: 'Wieder gut + geplant',
      files: [
        { operation: 'update', path: 'content/pages/index.json', content: page('Start') },
        { operation: 'create', path: 'content/pages/termin.json', content: Buffer.from(JSON.stringify({ title: 'Kaputt', status: 'published', publish_date: dueTime })).toString('base64') },
      ],
    });
    await rebuild('test');
    assert.equal((await call('/live')).state, 'online');
    assert.equal(alerts().length, 1);

    // 2. Wait until the scheduled page is due; its rebuild fails and sends exactly one e-mail even on concurrent ticks.
    await new Promise((r) => setTimeout(r, 2200));
    await Promise.all([call('/tick'), call('/tick')]);
    await call('/tick');
    assert.equal(alerts().length, 2, 'exactly one alert e-mail for the scheduled entry that stayed due');
    assert.match(alerts()[1], /Eine geplante Änderung an NodeSite ist noch nicht online \(termin\)\./);
  } finally {
    if (prevAlertTo === undefined) delete process.env.WERFT_ALERT_TO; else process.env.WERFT_ALERT_TO = prevAlertTo;
    close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
