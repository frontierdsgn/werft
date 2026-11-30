// E-mail alerts when a save or a scheduled entry did not go live: once per stopped commit (and
// once per stopped scheduled rebuild), to administrators and optional WERFT_ALERT_TO, triggered on
// /api/werft/live and /api/werft/tick, recorded in .werft/alerts.json on werft-sessions so
// concurrent ticks and separate isolates never send twice without touching session state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pagesFunction } from '../adapters/cloudflare.js';
import { serve } from '../adapters/node.js';
import { createGateway } from '../gateway/core.js';
import { githubStorage } from '../gateway/storage/github.js';
import { hashPassword, serializeUsers } from '../gateway/auth.js';
import { memoryMail } from '../gateway/mail.js';
import { fakeGitHub } from './fake-github.js';
import { fakeMailApi, KEYS } from './fake-mail.js';

const site = { name: 'Test', content: 'content' };
const theme = { postType: { name: 'events' }, renderPage: (page, ctx) => ctx.html`<title>${page.title}</title>` };
const json = { 'content-type': 'application/json' };
const page = (title) => Buffer.from(JSON.stringify({ title, status: 'published' })).toString('base64');
const MAIL_ENV = { WERFT_MAIL: 'resend', WERFT_MAIL_FROM: 'werft@example.org', WERFT_MAIL_KEY: KEYS.resend };

async function pages({ env = {}, users, files = {}, now } = {}) {
  const hub = fakeGitHub({ api: 'https://api.github.com', workflows: { 'gate.yml': true }, ...(now && { now }) });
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
    const pageSHA = async () => (await call('/api/v1/repos/werft/site/git/trees/main')).data.tree
      .find((file) => file.path === 'content/pages/index.json').sha;
    return {
      signIn: async (email = 'admin@example.org', password = 'admin-password') => { token = (await call('/session', { method: 'POST', headers: json, body: JSON.stringify({ email, password }) })).data.access_token; return token; },
      call,
      save: async (title) => (await call('/api/v1/repos/werft/site/contents', { method: 'POST', headers: json, body: JSON.stringify({ branch: 'main', message: title, files: [{ operation: 'update', path: 'content/pages/index.json', sha: await pageSHA(), content: page(title) }] }) })).data.commit.sha,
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
  assert.ok(JSON.parse(hub.fileAt('werft-sessions', '.werft/alerts.json')).alerts[saved], 'recorded in .werft/alerts.json on werft-sessions');
  assert.equal(hub.fileAt('main', '.werft/alerts.json'), undefined, 'main stays untouched');

  // Repeated /live in the same isolate hits the cached claim before reading werft-sessions or recipients.
  const beforeRepeat = hub.requests.length;
  assert.equal((await live(saved)).state, 'stopped');
  const repeatRequests = hub.requests.slice(beforeRepeat);
  assert.ok(!repeatRequests.some((r) => r.includes('werft-sessions')), `repeated /live did not re-read werft-sessions: ${repeatRequests.join(', ')}`);

  // Repeated /tick, a sign-out and a brand-new Workers isolate send nothing more for this commit.
  await tick();
  await call('/session', { method: 'DELETE' });
  assert.ok(JSON.parse(hub.fileAt('werft-sessions', '.werft/alerts.json')).alerts[saved], 'sign-out keeps .werft/alerts.json intact');
  assert.equal('alerts' in JSON.parse(hub.fileAt('werft-sessions', '.werft/sessions.json')), false, '.werft/sessions.json stays session-only');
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

test('an alert claim interleaved with sign-out never overwrites sessionsCache with a stale snapshot', async () => {
  // Pause the alert path's storage.read of the pre-sign-out werft-sessions commit so sign-out
  // commits a newer snapshot into sessionsCache in the same gateway before the alert read returns.
  const hub = fakeGitHub({ workflows: { 'gate.yml': true } });
  hub.seed({ '.werft/users.json': serializeUsers([{ email: 'admin@example.org', name: 'Ada', role: 'administrator', password: await hashPassword('admin-password', 1000) }]), 'content/pages/index.json': '{"title":"Start","status":"published"}' });
  const baseStorage = githubStorage({ owner: hub.owner, repo: hub.repo, token: 't', api: hub.api, fetch: hub.fetch });
  let oldSessionsSha = null;
  let pausedOnce = false;
  let releaseAlert;
  const alertReadStarted = new Promise((resolve) => { releaseAlert = resolve; });
  let continueAlert;
  const alertGate = new Promise((resolve) => { continueAlert = resolve; });
  const storage = {
    ...baseStorage,
    read: async (sha, file) => {
      const result = await baseStorage.read(sha, file);
      if (oldSessionsSha && sha === oldSessionsSha && !pausedOnce && (file === '.werft/alerts.json' || file === '.werft/sessions.json')) {
        pausedOnce = true;
        releaseAlert();
        await alertGate;
      }
      return result;
    },
  };
  const mail = memoryMail({ from: 'werft@example.org' });
  const gw = createGateway({
    storage, secret: 's'.repeat(32), site: { name: 'T', contentDir: 'content' }, mail, tickKey: 'k'.repeat(32),
    live: async () => ({ commit: '0'.repeat(40), built_at: '2026-11-29T10:00:00.000Z' }),
    progress: async () => ({ state: 'stopped', reason: { kind: 'build' } }),
  });
  const call = async (p, { method = 'GET', token, body } = {}) => {
    const r = await gw(new Request(`https://x.test/api/werft${p}`, { method, headers: { ...(token && { authorization: `token ${token}` }), ...(body && json) }, body: body && JSON.stringify(body) }));
    return { status: r.status, data: await r.json() };
  };
  const signIn = async () => (await call('/session', { method: 'POST', body: { email: 'admin@example.org', password: 'admin-password' } })).data.access_token;
  // Seed werft-sessions with an earlier sign-out so the branch exists, then sign in again.
  const seedToken = await signIn();
  assert.equal((await call('/session', { method: 'DELETE', token: seedToken })).status, 200);
  const activeToken = await signIn();

  // Start tick (triggers alert read of oldSessionsSha), pause after it reads oldSessionsSha, sign out
  // activeToken in the same gateway, then let the alert read resume.
  oldSessionsSha = hub.head('werft-sessions');
  const tickPromise = call(`/tick?key=${'k'.repeat(32)}`);
  await alertReadStarted;
  assert.equal((await call('/session', { method: 'DELETE', token: activeToken })).status, 200);
  continueAlert();
  await tickPromise;
  assert.equal(pausedOnce, true, 'the alert read actually interleaved with sign-out');
  assert.equal(mail.sent.length, 1);
  assert.equal((await call('/me', { token: activeToken })).status, 401, 'signed-out token is still refused immediately');
});

test('a scheduled entry that stays due produces one e-mail; a second due entry waits for its own run and then alerts', async () => {
  let clock = Date.parse('2026-11-29T11:05:00.000Z');
  const realNow = Date.now;
  Date.now = () => clock;
  try {
    const { hub, mailApi, deployed, tick, instance } = await pages({
      now: () => clock,
      files: {
        'content/events/sommerfest.json': JSON.stringify({ title: 'Sommerfest', status: 'published', publish_date: '2026-11-29T11:00:00.000Z' }),
        'content/events/herbstfest.json': JSON.stringify({ title: 'Herbstfest', status: 'published', publish_date: '2026-11-29T12:00:00.000Z' }),
      },
    });
    // The original push run passed and produced the live build at 10:00.
    hub.run({ workflow: 'gate.yml', sha: deployed.commit, status: 'completed', conclusion: 'success', createdAt: '2026-11-29T09:59:00.000Z' });
    // Tick 1 dispatches the workflow; while it has not failed yet, no alert goes out.
    const started = await tick();
    assert.deepEqual([started.rebuilt, started.due], [true, ['sommerfest']]);
    assert.equal(mailApi.requests.length, 0);
    const scheduledRun = hub.run({ workflow: 'gate.yml', sha: deployed.commit, event: 'workflow_dispatch', status: 'in_progress', createdAt: '2026-11-29T11:05:01.000Z' });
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

    // A second entry falls due at 12:00 on the same commit while live.built_at is still 10:00.
    clock = Date.parse('2026-11-29T12:05:00.000Z');
    const secondDispatch = await tick();
    assert.deepEqual([secondDispatch.rebuilt, secondDispatch.due], [true, ['herbstfest', 'sommerfest']]);
    assert.equal(mailApi.requests.length, 1, 'dispatching tick does not misclassify the 11:05 failure as the 12:05 run');
    // Even a fresh isolate ticking before GitHub lists the new run does not alert on the older 11:05 failure.
    await instance().tick();
    assert.equal(mailApi.requests.length, 1, 'earlier 11:05 failure is filtered out by the 12:00 due time');

    // Once the new 12:05 run itself fails, the second due entry produces its own alert despite unchanged live.built_at.
    hub.run({ workflow: 'gate.yml', sha: deployed.commit, event: 'workflow_dispatch', status: 'completed', conclusion: 'failure', createdAt: '2026-11-29T12:05:02.000Z', jobs: [{ name: 'gate', conclusion: 'failure', steps: [] }] });
    await instance().tick();
    assert.equal(mailApi.requests.length, 2, 'second due entry on the same commit gets its own alert');
    assert.match(mailApi.requests[1].body.text, /Eine geplante Änderung an Test ist noch nicht online \(herbstfest, sommerfest\)\./);
    await instance().tick();
    assert.equal(mailApi.requests.length, 2, 'and only once');
  } finally {
    Date.now = realNow;
  }
});

test('a stopped editor save while a scheduled entry is also due is reported as a save, not a scheduled change', async () => {
  const { hub, mailApi, save, tick } = await pages({
    files: { 'content/events/sommerfest.json': JSON.stringify({ title: 'Sommerfest', status: 'published', publish_date: '2026-11-29T11:00:00.000Z' }) },
  });
  const saved = await save('Editor-Änderung');
  hub.run({ workflow: 'gate.yml', sha: saved, status: 'completed', conclusion: 'failure', jobs: [{ name: 'gate', conclusion: 'failure', steps: [] }] });
  await tick();
  assert.equal(mailApi.requests.length, 1);
  assert.match(mailApi.requests[0].body.text, /^Die letzte Änderung an Test ist noch nicht online\./);
  assert.doesNotMatch(mailApi.requests[0].body.text, /Eine geplante Änderung/);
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

test('PHP web space build host: alerts on failed werft publish, and a failed scheduled gate keeps the published save online', async () => {
  const { hub, mailApi, deployed, save, live, tick } = await pages({
    env: { WERFT_PUBLISH_URL: 'https://web.example/werft-publish.php' },
    files: { 'content/events/sommerfest.json': JSON.stringify({ title: 'Sommerfest', status: 'published', publish_date: '2026-11-29T11:00:00.000Z' }) },
  });
  // Commit already published on PHP web space (push run passed at 09:59).
  const published = deployed.commit;
  hub.run({ workflow: 'gate.yml', sha: published, status: 'completed', conclusion: 'success', createdAt: '2026-11-29T09:59:00.000Z' });
  // Scheduled gate fails at 11:05: /live must still report the published save as online and not claim the scheduled alert.
  hub.run({ workflow: 'gate.yml', sha: published, event: 'workflow_dispatch', status: 'completed', conclusion: 'failure', createdAt: '2026-11-29T11:05:00.000Z', jobs: [{ name: 'gate', conclusion: 'failure', steps: [] }] });
  assert.equal((await live(published)).state, 'online', 'the already published save stays online');
  assert.equal(mailApi.requests.length, 0, '/live does not alert or steal the scheduled key');
  // Tick reports the scheduled failure with its own scheduled key.
  await tick();
  assert.equal(mailApi.requests.length, 1);
  assert.match(mailApi.requests[0].body.text, /Eine geplante Änderung an Test ist noch nicht online \(sommerfest\)\./);

  // A new save where Wrangler deploys to Pages and werft publish fails alerts once via /live and not again on /tick.
  const saved = await save('PHP');
  deployed.commit = saved;
  deployed.built_at = '2026-11-29T11:10:00.000Z';
  hub.run({ workflow: 'gate.yml', sha: saved, status: 'completed', conclusion: 'failure', createdAt: '2026-11-29T11:10:00.000Z', jobs: [{ name: 'gate', conclusion: 'success', steps: [] }, { name: 'deploy', conclusion: 'failure', steps: [{ name: 'Run npx werft publish', conclusion: 'failure' }] }] });
  assert.equal((await live(saved)).state, 'stopped');
  await tick();
  assert.equal(mailApi.requests.length, 2);
  assert.match(mailApi.requests[1].body.text, /Die Website konnte nicht übertragen werden\./);
  assert.match(mailApi.requests[1].body.text, /Run npx werft publish/);
});

test('sends nothing without e-mail configured, logs failed sends without provider text or mailbox, and uses the admin\'s language', async () => {
  const withoutMail = await pages({ env: { WERFT_MAIL: '', WERFT_MAIL_FROM: '', WERFT_MAIL_KEY: '' } });
  const s1 = await withoutMail.save('Ohne Mail');
  withoutMail.hub.run({ workflow: 'gate.yml', sha: s1, status: 'completed', conclusion: 'failure' });
  assert.equal((await withoutMail.live(s1)).state, 'stopped');
  await withoutMail.tick();
  assert.equal(withoutMail.mailApi.requests.length, 0);
  assert.equal(withoutMail.hub.head('werft-sessions'), undefined, 'without mail, werft-sessions is not touched');

  const failing = await pages();
  failing.mailApi.failure = { status: 502, body: { message: 'mailbox admin@example.org rejected by relay' } };
  const s2 = await failing.save('Mail kaputt');
  failing.hub.run({ workflow: 'gate.yml', sha: s2, status: 'completed', conclusion: 'failure' });
  const errors = [];
  const origError = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    assert.equal((await failing.live(s2)).state, 'stopped', 'a failed e-mail never breaks /live');
    // Also verify an SMTP-like error message containing a personal mailbox is scrubbed to driver, operation and status.
    const smtpHub = fakeGitHub();
    smtpHub.seed({ '.werft/users.json': serializeUsers([{ email: 'secret-owner@example.org', name: 'Ada', role: 'administrator', password: await hashPassword('admin-password', 1000) }]) });
    const smtpMail = Object.assign(memoryMail({ from: 'werft@example.org' }), { kind: 'smtp', failure: Object.assign(new Error('E-mail (smtp mail.example:587): RCPT TO (recipient 1 of 1): 550 5.1.1 <secret-owner@example.org>: User unknown'), { status: 550 }) });
    const gw = createGateway({
      storage: githubStorage({ owner: smtpHub.owner, repo: smtpHub.repo, token: 't', api: smtpHub.api, fetch: smtpHub.fetch }),
      secret: 's'.repeat(32), site: { name: 'T', contentDir: 'content' }, mail: smtpMail, tickKey: 'k'.repeat(32),
      live: async () => ({ commit: '0'.repeat(40), built_at: '2026-11-29T10:00:00.000Z' }),
      progress: async () => ({ state: 'stopped', reason: { kind: 'build' } }),
    });
    await gw(new Request(`https://x.test/api/werft/tick?key=${'k'.repeat(32)}`));
  } finally { console.error = origError; }
  assert.ok(errors.includes('werft gateway: alert send (resend): 502'), errors.join('\n'));
  assert.ok(errors.includes('werft gateway: alert send (smtp): 550'), errors.join('\n'));
  assert.doesNotMatch(errors.join('\n'), /admin@example\.org|secret-owner@example\.org|User unknown|rejected by relay/);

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

    const pageSHA = async () => (await call('/api/v1/repos/werft/site/git/trees/main')).tree
      .find((file) => file.path === 'content/pages/index.json').sha;

    // 1. Stopped save
    const broken = (await call('/api/v1/repos/werft/site/contents', { branch: 'main', message: 'Kaputt', files: [{ operation: 'update', path: 'content/pages/index.json', sha: await pageSHA(), content: page('Kaputt') }] })).commit.sha;
    await rebuild('test');
    assert.equal((await call(`/live?commit=${broken}`)).state, 'stopped');
    await Promise.all([call(`/live?commit=${broken}`), call('/tick'), call('/tick')]);
    assert.equal(alerts().length, 1, 'exactly one alert e-mail for the stopped save');
    assert.match(alerts()[0], /E-Mail an admin@example\.org, maintainer@example\.org: NodeSite: Ihre Änderung ist noch nicht online/);
    assert.match(alerts()[0], /Die Website konnte nicht erstellt werden\./);
    assert.match(alerts()[0], /Redaktion: https:\/\/site\.example\/admin\//);
    assert.ok(!fs.existsSync(path.join(root, '.werft/alerts.json')), 'working tree stays clean');

    // Fix the save so the site builds cleanly again, with a future scheduled page that will break when due.
    const dueTime = new Date(Date.now() + 2000).toISOString();
    await call('/api/v1/repos/werft/site/contents', {
      branch: 'main', message: 'Wieder gut + geplant',
      files: [
        { operation: 'update', path: 'content/pages/index.json', sha: await pageSHA(), content: page('Start') },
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
