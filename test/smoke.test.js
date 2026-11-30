import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const werft = fileURLToPath(new URL('..', import.meta.url));

function fixture(t, { hoisted = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-smoke-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const site = path.join(tmp, 'site');
  const output = path.join(tmp, 'original-build');
  // Outside tmp, so a hoisted node_modules in tmp is not found by accident.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-smoke-scratch-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const put = (file, text) => {
    const dest = path.join(site, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
  };
  const globalConfig = path.join(tmp, 'gitconfig');
  const excludes = path.join(tmp, 'excludes');
  fs.writeFileSync(excludes, 'ignored.env\n');
  const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalConfig };
  execFileSync('git', ['config', '--file', globalConfig, 'core.excludesFile', excludes], { env: gitEnv });
  const git = (...args) => execFileSync('git', args, { cwd: site, env: gitEnv, encoding: 'utf8' });
  put('.gitignore', 'node_modules/\n');
  put('package.json', '{"type":"module"}');
  put('ignored.env', 'ignored by the user\n');
  put('werft.config.js', `import { existsSync } from 'node:fs';
    if (existsSync(new URL('./ignored.env', import.meta.url))) throw new Error('Copied a globally ignored file');
    export default { theme: './theme/index.js', content: 'data', languages: ['de', 'en'], twoFactor: true, output: ${JSON.stringify(output)} };`);
  put('theme/index.js', "import { html } from 'werft'; export default { renderPage: (page) => html\`<h1>\${page.title}</h1>\` };");
  put('data/pages/index.json', '{"title":"Home","sections":[]}');
  put('data/forms/contact.json', '{"receive":true}');
  put('data/forms/external.json', '{"receive":false}');
  put('data/en/forms/external.json', '{"receive":true}');
  put('data/en/forms/only-english.json', '{"receive":true,"store":false,"notify":{"to":"team@example.test"}}');
  put('.werft/users.json', '{"users":[]}');
  const deps = path.join(hoisted ? tmp : site, 'node_modules');
  fs.mkdirSync(path.join(deps, '.cache'), { recursive: true });
  fs.symlinkSync(werft, path.join(deps, 'werft'), 'junction');
  fs.writeFileSync(path.join(deps, '.cache/keep'), 'unchanged');
  fs.mkdirSync(output);
  fs.writeFileSync(path.join(output, 'keep'), 'unchanged');
  execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: hoisted ? tmp : site, env: gitEnv });
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '--quiet', '-m', 'Fixture');

  const env = { ...gitEnv, TMPDIR: scratch, WERFT_MAIL: 'resend', TURNSTILE_SECRET_KEY: 'unused-by-smoke' };
  const args = (pkg) => [path.join(pkg, 'bin/werft.js'), 'smoke', 'site'];
  function smoke(pkg = werft) {
    const before = git('show-ref');
    const status = git('status', '--porcelain');
    const result = spawnSync(process.execPath, args(pkg), {
      cwd: tmp, env, encoding: 'utf8', timeout: 60_000,
    });
    assert.ifError(result.error);
    assert.equal(git('show-ref'), before);
    assert.equal(git('status', '--porcelain'), status);
    assert.equal(fs.readFileSync(path.join(site, '.werft/users.json'), 'utf8'), '{"users":[]}');
    assert.deepEqual(fs.readdirSync(output), ['keep']);
    assert.deepEqual(fs.readdirSync(path.join(deps, '.cache')), ['keep']);
    assert.deepEqual(fs.readdirSync(scratch), []);
    return result;
  }

  function patchGateway(code) {
    const copy = path.join(tmp, 'werft');
    for (const dir of ['adapters', 'admin', 'bin', 'gateway', 'lib']) {
      fs.cpSync(path.join(werft, dir), path.join(copy, dir), { recursive: true });
    }
    fs.copyFileSync(path.join(werft, 'package.json'), path.join(copy, 'package.json'));
    fs.symlinkSync(path.join(werft, 'node_modules'), path.join(copy, 'node_modules'), 'junction');
    const core = path.join(copy, 'gateway/core.js');
    const original = fs.readFileSync(core, 'utf8');
    const marker = 'const path = url.pathname.slice(PREFIX.length);';
    assert.ok(original.includes(marker));
    fs.writeFileSync(core, original.replace(marker, `${marker}\n    ${code}`));
    return copy;
  }

  function refuse(route, status, message) {
    return smoke(patchGateway(`if (path === ${JSON.stringify(route)}) return error(${status}, ${JSON.stringify(message)});`));
  }

  return { put, smoke, refuse, patchGateway, tmp, scratch, env, args, deps };
}

test('werft smoke signs in, saves a draft and posts every receiving form on a temporary copy', (t) => {
  const site = fixture(t);
  // The installed version runs on the current files, including edits outside HEAD.
  site.put('data/forms/uncommitted.json', JSON.stringify({
    receive: true, fields: [{ type: 'consent', required: true }, { type: 'textarea', required: true }],
  }));
  const result = site.smoke();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Sign in: OK\s+List files: OK\s+Save draft: OK/);
  for (const slug of ['contact', 'only-english', 'uncommitted']) assert.match(result.stdout, new RegExp(`Submit form ${slug}: OK`));
  assert.doesNotMatch(result.stdout, /Submit form external/);
  assert.match(result.stdout, /Smoke check passed \(3 receiving forms\)/);
});

test('werft smoke skips dangling dependency links', (t) => {
  const site = fixture(t);
  fs.symlinkSync(path.join(site.deps, 'missing'), path.join(site.deps, 'dangling'), 'junction');
  const result = site.smoke();
  assert.equal(result.status, 0, result.stderr);
});

test('werft smoke uses dependencies hoisted above the site directory', (t) => {
  const result = fixture(t, { hoisted: true }).smoke();
  assert.equal(result.status, 0, result.stderr);
});

test('werft smoke explains that the site needs a Git working tree', (t) => {
  const { tmp, env, args } = fixture(t);
  fs.mkdirSync(path.join(tmp, 'new-site'));
  const result = spawnSync(process.execPath, [...args(werft).slice(0, -1), 'new-site'], { cwd: tmp, env, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /needs a Git working tree/);
  assert.doesNotMatch(result.stderr, /fatal:/);
});

test('werft smoke fails when the rebuild after saving a draft fails', (t) => {
  const site = fixture(t);
  site.put('theme/index.js', `
    import { readdirSync } from 'node:fs';
    export default { renderPage: (page, ctx) => {
      if (readdirSync('data/pages').some((name) => name.startsWith('werft-smoke-'))) {
        throw new Error('Cannot build after saving a draft');
      }
      return ctx.html\`<h1>\${page.title}</h1>\`;
    } };
  `);
  const result = site.smoke();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Rebuild after saving the draft failed:.*Cannot build after saving a draft/);
  assert.doesNotMatch(result.stdout, /Smoke check passed/);
});

test('werft smoke reports the gateway answer when sign-in fails', (t) => {
  const result = fixture(t).refuse('/session', 401, 'Sign-in refused');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Sign in: HTTP 401: Sign-in refused/);
  assert.doesNotMatch(result.stdout, /Save draft/);
});

test('werft smoke reports the gateway answer when saving fails', (t) => {
  const result = fixture(t).refuse('/api/v1/repos/werft/site/contents', 409, 'Save refused');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Save draft: HTTP 409: Save refused/);
  assert.doesNotMatch(result.stdout, /Submit form/);
});

test('werft smoke names the form and reports the gateway answer when a submission fails', (t) => {
  const site = fixture(t);
  site.put('data/forms/contact.json', '{"receive":true,"store":false}');
  const result = site.smoke();
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Save draft: OK/);
  assert.match(result.stderr, /Submit form contact: HTTP 502: Ihre Nachricht konnte nicht per E-Mail gesendet werden/);
});

test('SIGTERM to werft smoke stops its worker and removes the temporary site', { timeout: 15_000 }, async (t) => {
  const { tmp, scratch, env, args, patchGateway } = fixture(t);
  const ready = path.join(tmp, 'live-worker');
  const pkg = patchGateway(`if (path === '/session') {
    const fs = await import('node:fs');
    fs.writeFileSync(${JSON.stringify(ready)}, String(process.pid));
    await new Promise(() => {});
  }`);
  const child = spawn(process.execPath, args(pkg), { cwd: tmp, env, stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const closed = once(child, 'close');
  for (let i = 0; i < 200 && !fs.existsSync(ready) && child.exitCode === null; i++) await delay(25);
  assert.ok(fs.existsSync(ready), stderr || 'worker did not reach sign-in');
  const worker = Number(fs.readFileSync(ready, 'utf8'));
  try {
    assert.ok(child.kill('SIGTERM'));
    const [code, signal] = await closed;
    assert.equal(signal, null);
    assert.equal(code, 1);
    assert.match(stderr, /Interrupted by SIGTERM/);
    assert.deepEqual(fs.readdirSync(scratch), []);
    assert.throws(() => process.kill(worker, 0), { code: 'ESRCH' });
  } catch (failure) {
    try { process.kill(worker, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    throw failure;
  }
});
