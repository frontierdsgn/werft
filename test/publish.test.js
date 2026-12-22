// Publishing to PHP web space: werft publish against werft-publish.php under `php -S`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, createHmac } from 'node:crypto';
import { publish } from '../lib/publish.js';
import { build, SECURITY_HEADERS } from '../lib/build.js';

const hasPhp = (() => { try { execFileSync('php', ['--version']); return true; } catch { return false; } })();
const SECRET = 'p'.repeat(40);
const PORT = 18000 + Math.floor(Math.random() * 1000);
const URL_ = `http://127.0.0.1:${PORT}/werft-publish.php`;
let server, web, out;

const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const read = (rel) => (fs.existsSync(path.join(web, rel)) ? fs.readFileSync(path.join(web, rel), 'utf8') : null);
const signed = (body, secret = SECRET) => { const t = String(Math.floor(Date.now() / 1000)); return fetch(URL_, { method: 'POST', headers: { 'x-werft-signature': `t=${t},s=${createHmac('sha256', secret).update(`${t}\n${body}`).digest('hex')}` }, body }); };

before(async () => {
  if (!hasPhp) return;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-pub-'));
  web = path.join(root, 'web');
  out = path.join(root, '_site');
  const receiver = fs.readFileSync(new URL('../adapters/php/werft-publish.php', import.meta.url), 'utf8').replace('replace-with-the-output-of-werft-secret', SECRET);
  write(web, 'werft-publish.php', receiver);
  write(web, 'foreign.html', 'not published by werft');
  // Start with an existing manifest so the first read can cache it before any writes.
  write(web, 'werft-publish-manifest.php', '<?php return [];');
  server = spawn('php', ['-d', 'opcache.enable_cli=1', '-d', 'opcache.validate_timestamps=0', '-d', 'opcache.file_update_protection=0', '-S', `127.0.0.1:${PORT}`, '-t', web], { stdio: 'ignore', env: { ...process.env, PHP_CLI_SERVER_WORKERS: '4' } });
  for (let i = 0; i < 50; i++) { try { await fetch(URL_); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
});
after(() => server?.kill());

test('put batches and done see the latest PHP manifest with OPcache enabled', { skip: !hasPhp && 'php not installed' }, async () => {
  const request = async (action, data = {}) => {
    const response = await signed(JSON.stringify({ action, ...data }));
    assert.equal(response.status, 200);
    return response.json();
  };
  const put = (path, text) => request('put', { files: [{ path, content: Buffer.from(text).toString('base64') }] });
  const sha = (text) => createHash('sha256').update(text).digest('hex');
  assert.deepEqual(await request('manifest'), { files: {} });
  await put('first.html', 'one');
  await put('second.html', 'two');
  const files = { 'first.html': sha('one'), 'second.html': sha('two') };
  assert.deepEqual(await request('done', { files }), { files: 2 });
  assert.deepEqual(await request('manifest'), { files });
  await put('first.html', 'updated');
  await request('delete', { paths: Object.keys(files) });
  await request('done', { files: {} });
});

test('publishes changes and deletions, leaving other files alone', { skip: !hasPhp && 'php not installed' }, async () => {
  write(out, 'index.html', 'one');
  write(out, 'sub/page.html', 'page');
  write(out, 'sub/old.html', 'old');
  write(out, 'admin/index.html', 'admin');
  write(out, '.htaccess', 'Redirect 301 /alt /neu\n');
  let result = await publish({ outDir: out, url: URL_, secret: SECRET, exclude: ['admin'] });
  assert.equal(result.changed.length, 4);
  assert.deepEqual([read('index.html'), read('sub/old.html'), read('.htaccess'), read('admin/index.html')], ['one', 'old', 'Redirect 301 /alt /neu\n', null]);
  write(out, 'index.html', 'two');
  fs.rmSync(path.join(out, 'sub/old.html'));
  result = await publish({ outDir: out, url: URL_, secret: SECRET, exclude: ['admin'] });
  assert.deepEqual([result.changed, result.removed], [['index.html'], ['sub/old.html']]);
  assert.deepEqual([read('index.html'), read('sub/old.html'), read('sub/page.html'), read('foreign.html')], ['two', null, 'page', 'not published by werft']);
  result = await publish({ outDir: out, url: URL_, secret: SECRET, exclude: ['admin'] });
  assert.deepEqual([result.changed, result.removed], [[], []], 'done keeps the unchanged files in the manifest');
});

const php = { skip: !hasPhp && 'php not installed' };
const options = (more = {}) => ({ outDir: out, url: URL_, secret: SECRET, exclude: ['admin'], wait: 1, ...more });
const ask = async (action, data = {}) => { const response = await signed(JSON.stringify({ action, ...data })); return { status: response.status, ...await response.json() }; };
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const content = (text) => Buffer.from(text).toString('base64');
const stagedFiles = () => fs.readdirSync(path.join(web, '.werft-publish')).filter((name) => /^[0-9a-f]{64}$/.test(name));
// Passes requests on, noting their actions; before(action, n) may throw, after(action, n) too, once
// the receiver has answered.
const watched = ({ before = () => {}, after = () => {} } = {}) => {
  const actions = [];
  const fetchIt = async (url, init) => {
    const { action } = JSON.parse(init.body);
    actions.push(action);
    before(action, actions.filter((a) => a === action).length);
    const response = await fetch(url, init);
    after(action, actions.filter((a) => a === action).length);
    return response;
  };
  return { fetch: fetchIt, actions };
};

test('a publisher that cannot lock the site stops before replacing the active publish', php, async () => {
  const { publish: active } = await ask('begin');
  const lock = path.join(web, '.werft-publish', 'lock');
  fs.unlinkSync(lock);
  fs.mkdirSync(lock);
  try {
    const result = await signed(JSON.stringify({ action: 'begin' }));
    assert.equal(result.status, 500);
  } finally { fs.rmdirSync(lock); }
  assert.equal((await ask('stage', { publish: active, files: [] })).status, 200);
});

test('an interrupted upload leaves the site as it was; the next publish goes on from there', php, async () => {
  const texts = { 'index.html': 'drei', 'a.css': 'a', 'b.css': 'b', 'sub/page.html': 'page 3' };
  for (const [name, text] of Object.entries(texts)) write(out, name, text);
  const before = ['index.html', 'sub/page.html', 'a.css'].map(read);
  const cut = watched({ before: (action, n) => { if (action === 'stage' && n > 1) throw new Error('offline'); } });
  await assert.rejects(publish(options({ fetch: cut.fetch, batchBytes: 1 })), /Publish stage: offline/);
  assert.deepEqual(['index.html', 'sub/page.html', 'a.css'].map(read), before, 'nothing changed on the site');
  assert.equal(stagedFiles().length, 1);
  const rest = watched();
  await publish(options({ fetch: rest.fetch, batchBytes: 1 }));
  assert.deepEqual(rest.actions, ['begin', 'stage', 'stage', 'stage', 'commit'], 'what was there is not sent again');
  assert.deepEqual(Object.keys(texts).map(read), Object.values(texts));
  assert.deepEqual(stagedFiles(), [], 'nothing is left behind');
});

test('the latest publish counts: one that began earlier stops without changing anything', php, async () => {
  write(out, 'index.html', 'older');
  let newer;
  const older = watched({ after: (action) => { if (action === 'begin') newer = 'due'; } });
  const race = publish(options({ fetch: async (url, init) => {
    if (newer === 'due' && JSON.parse(init.body).action === 'commit') {
      newer = 'done';
      write(out, 'index.html', 'newer');
      await publish(options());
    }
    return older.fetch(url, init);
  } }));
  await assert.rejects(race, /Publish commit: 409 A newer publish has taken over/);
  assert.equal(read('index.html'), 'newer');
});

test('publishes at the same moment end with one of them, whole', php, async () => {
  const dirs = ['x', 'y'].map((name) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `werft-pub-${name}-`));
    for (let i = 0; i < 40; i++) write(dir, `teil/${i}.html`, `${name} ${i}`);
    write(dir, 'index.html', name);
    return dir;
  });
  const results = await Promise.allSettled(dirs.map((outDir) => publish(options({ outDir, batchBytes: 40 }))));
  assert.ok(results.some((r) => r.status === 'fulfilled'));
  const winner = read('index.html');
  for (let i = 0; i < 40; i++) assert.equal(read(`teil/${i}.html`), `${winner} ${i}`);
  for (const r of results.filter((x) => x.status === 'rejected')) assert.match(r.reason.message, /newer publish/);
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  await publish(options());
});

test('a lost answer is asked for again, and a host that is away for a moment is waited for', php, async () => {
  write(out, 'index.html', 'vier');
  const lost = watched({ after: (action, n) => { if (n === 1) throw new Error(`${action} answer lost`); } });
  const result = await publish(options({ fetch: lost.fetch }));
  assert.deepEqual(result.changed, ['index.html']);
  assert.deepEqual(lost.actions, ['begin', 'begin', 'stage', 'stage', 'commit', 'commit']);
  assert.equal(read('index.html'), 'vier');
  await assert.rejects(publish(options({ fetch: async () => new Response('<b>Warning</b>') })), /did not answer like werft-publish\.php/);
  let busy = 2;
  await publish(options({ fetch: async (url, init) => (busy-- > 0 ? new Response('', { status: 503 }) : fetch(url, init)) }));
  await assert.rejects(publish(options({ fetch: async () => new Response('', { status: 503 }) })), /Publish begin: 503/);
});

test('a commit cut off in the middle is finished by the next publish', { ...php, skip: php.skip || (process.getuid?.() === 0 && 'root ignores file modes') }, async () => {
  write(out, 'index.html', 'fünf');
  write(out, 'c.css', 'c');
  write(out, 'sub/page.html', 'page 5');
  write(out, 'sub/neu.html', 'neu');
  fs.chmodSync(path.join(web, 'sub'), 0o555);
  try { await assert.rejects(publish(options()), /Publish commit: 500/); } finally { fs.chmodSync(path.join(web, 'sub'), 0o755); }
  assert.equal(read('c.css'), 'c', 'what pages refer to comes first');
  assert.notEqual(read('sub/page.html'), 'page 5');
  await publish(options());
  assert.deepEqual(['index.html', 'c.css', 'sub/page.html', 'sub/neu.html'].map(read), ['fünf', 'c', 'page 5', 'neu']);
  // And the files of the cut-off commit are still werft's to change.
  write(out, 'c.css', 'c2');
  await publish(options());
  assert.equal(read('c.css'), 'c2');
});

test('files the web space lost come back; a page can become a folder, and two files the same', php, async () => {
  fs.rmSync(path.join(web, 'a.css'));
  assert.deepEqual((await publish(options())).changed, ['a.css']);
  assert.equal(read('a.css'), 'a');
  write(out, 'thema', 'als Datei');
  await publish(options());
  fs.rmSync(path.join(out, 'thema'));
  write(out, 'thema/index.html', 'gleich');
  write(out, 'thema/kopie.html', 'gleich');
  write(out, '404', 'eine Zahl als Name');
  assert.deepEqual((await publish(options())).removed, ['thema']);
  assert.deepEqual(['thema/index.html', 'thema/kopie.html', '404'].map(read), ['gleich', 'gleich', 'eine Zahl als Name']);
  assert.deepEqual((await publish(options())).changed, []);
});

test('a staged publish keeps every rule: names, .htaccess, foreign files, and all or nothing', php, async () => {
  const { publish: id, files } = await ask('begin');
  const stage = (name, text) => ask('stage', { publish: id, files: [{ path: name, content: content(text) }] });
  const commit = (more) => ask('commit', { publish: id, files: { ...files, ...more } });
  for (const name of ['x.php', '../x.html', 'php.ini', '.werft-publish/x.html', '.WERFT-publish/state.json']) assert.equal((await stage(name, 'x')).status, 422, name);
  const handler = 'AddHandler application/x-httpd-php .html\n';
  assert.equal((await stage('.htaccess', handler)).status, 422);
  assert.equal((await stage('harmlos.txt', handler)).status, 200);
  assert.equal((await stage('neu.html', 'neu')).status, 200);
  const before = read('.htaccess');
  assert.equal((await commit({ 'neu.html': sha256('neu'), '.htaccess': sha256(handler) })).status, 422, 'a text checked under another name');
  assert.equal((await commit({ 'neu.html': sha256('neu'), 'x.php': sha256('neu') })).status, 422);
  assert.equal((await commit({ 'neu.html': '../../neu' })).status, 422);
  write(web, 'fremd.html', 'von jemand anderem');
  assert.equal((await commit({ 'neu.html': sha256('neu'), 'fremd.html': sha256('neu') })).status, 409);
  assert.deepEqual((await commit({ 'neu.html': sha256('neu'), 'fehlt.html': sha256('fehlt') })).missing, ['fehlt.html']);
  assert.equal((await ask('commit', { publish: id, files: {} })).status, 422, 'an empty build does not empty the site');
  assert.deepEqual([read('neu.html'), read('.htaccess'), read('fremd.html')], [null, before, 'von jemand anderem'], 'nothing changed');
  assert.equal((await ask('commit', { publish: 'other', files })).status, 409);
});

test('an older receiver still works, file by file, and says what to do', php, async (t) => {
  const web = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-pub-old-'));
  t.after(() => fs.rmSync(web, { recursive: true, force: true }));
  const receiver = fs.readFileSync(new URL('../adapters/php/werft-publish.php', import.meta.url), 'utf8').replace('replace-with-the-output-of-werft-secret', SECRET).replace("case 'begin':", "case 'not yet':");
  fs.writeFileSync(path.join(web, 'werft-publish.php'), receiver);
  const port = 20000 + Math.floor(Math.random() * 1000);
  const url = `http://127.0.0.1:${port}/werft-publish.php`;
  const server = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', web], { stdio: 'ignore' });
  t.after(() => server.kill());
  for (let i = 0; i < 50; i++) { try { await fetch(url); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const lines = [];
  await publish(options({ url, log: (line) => lines.push(line) }));
  assert.equal(fs.readFileSync(path.join(web, 'index.html'), 'utf8'), fs.readFileSync(path.join(out, 'index.html'), 'utf8'));
  assert.match(lines[0], /werft-publish\.php in the web space is an older one/);
  assert.deepEqual((await publish(options({ url }))).changed, []);
});

test('refuses bad signatures, paths outside the web space and code', { skip: !hasPhp && 'php not installed' }, async () => {
  assert.equal((await signed(JSON.stringify({ action: 'manifest' }), 'q'.repeat(40))).status, 401);
  const put = (p, text) => signed(JSON.stringify({ action: 'put', files: [{ path: p, content: Buffer.from(text).toString('base64') }] }));
  for (const p of ['../escape.html', '/abs.html', 'a/../../x.html', 'shell.php', 'x.phtml', 'x.PHP85', 'x.phtm', 'x.shtml', 'x.fcgi', 'x.php.html', 'x.PHP.zzz', 'x.shtml.html', 'werft-publish.php', '.user.ini', 'php.ini', 'sub/PHP5.INI']) assert.equal((await put(p, 'x')).status, 422, p);
  assert.equal((await put('.htaccess', 'AddHandler application/x-httpd-php .html\n')).status, 422);
  for (const line of ['ErrorDocument 404 https://elsewhere.example/', 'ErrorDocument 404 /x.php', 'ErrorDocument 500 /500.html', 'ErrorDocument 404 "/a.html" SetHandler', 'ErrorDocument 404 /a.php?.html', 'ErrorDocument 404 /info.php?%{file:/etc/passwd}.html', 'ErrorDocument 404 /%{.html', 'ErrorDocument 404 /fehler.html']) assert.equal((await put('.htaccess', `${line}\n`)).status, 422, line);
  assert.equal((await put('en/.htaccess', 'ErrorDocument 404 /en/404.html\n')).status, 200, 'a local not-found page is allowed');
  const secure = ['<IfModule mod_rewrite.c>', 'RewriteEngine On', 'RewriteCond %{HTTPS} !=on', 'RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [R=301,L]', '</IfModule>',
    '<IfModule mod_headers.c>', 'Header always set Strict-Transport-Security "max-age=31536000"', 'Header always set X-Content-Type-Options "nosniff"',
    'Header always set Permissions-Policy "camera=(), geolocation=()"', 'Header always set Content-Security-Policy "default-src \'self\'; img-src * data:"', '</IfModule>', 'Redirect 301 /alt /neu', ''].join('\n');
  assert.equal((await put('.htaccess', secure)).status, 200, 'the https redirect and security headers werft writes');
  assert.equal(read('.htaccess'), secure);
  // Every header the build may write, as the build writes it.
  const headers = Object.fromEntries(SECURITY_HEADERS.map((name) => [name, "a=b; c 'self' (d) *.e/f:g,h+i_j-k"]));
  const built = await build({ site: { https: true, headers }, theme: { renderPage: () => ({ value: '' }) }, store: { list: async () => [], readText: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); } }, media: {} });
  assert.equal((await put('.htaccess', built.files.find((f) => f.path === '.htaccess').text)).status, 200, 'what the build writes');
  for (const line of [
    'Header always set X-Powered-By "werft"', 'Header set X-Frame-Options "DENY"', 'Header always set X-Frame-Options DENY', 'Header always set x-frame-options "DENY"',
    'Header always set X-Frame-Options "DENY" env=x', 'Header always set Content-Security-Policy "expr=%{REQUEST_URI}"', 'Header always set X-Frame-Options "%{HTTP_HOST}e"',
    'Header always set X-Frame-Options "a\\"', 'Header always unset X-Frame-Options', 'Header always set X-Frame-Options "DENY" "early"',
    'RewriteRule ^ https://evil.example%{REQUEST_URI} [R=301,L]', 'RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [P]', 'RewriteRule ^(.*)$ /x.php [L]',
    'RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [R=301,L,H=application/x-httpd-php]', 'RewriteCond %{HTTPS} on', 'RewriteEngine on [L]', 'RewriteOptions Inherit',
    'RewriteBase /', '<If "true">', '<IfModule mod_php.c>', '<Files *.html>', 'Options +ExecCGI', 'SetEnv A b', 'php_value auto_prepend_file x.html', 'SetHandler application/x-httpd-php',
  ]) assert.equal((await put('.htaccess', `${line}\n`)).status, 422, line);
  assert.equal((await put('index.pl.html', 'x')).status, 200, 'a language extension before .html is no code');
  assert.equal(fs.existsSync(path.join(path.dirname(web), 'escape.html')), false);
  const deleteForeign = await signed(JSON.stringify({ action: 'delete', paths: ['foreign.html'] }));
  assert.equal((await deleteForeign.json()).deleted, 0);
  assert.equal(read('foreign.html'), 'not published by werft');
  const sha = createHash('sha256').update('not published by werft').digest('hex');
  assert.equal((await signed(JSON.stringify({ action: 'done', files: { 'foreign.html': sha } }))).status, 200);
  assert.equal((await (await signed(JSON.stringify({ action: 'delete', paths: ['foreign.html'] }))).json()).deleted, 0, 'done cannot claim a file werft did not write');
  assert.equal(read('foreign.html'), 'not published by werft');
  assert.equal((await put('foreign.html', 'replaced')).status, 409, 'files werft did not publish stay');
  assert.equal(read('foreign.html'), 'not published by werft');
  assert.equal((await put('foreign.html', 'not published by werft')).status, 200, 'unless they are the same');
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-elsewhere-'));
  fs.symlinkSync(elsewhere, path.join(web, 'linked'));
  assert.equal((await put('linked/x.html', 'x')).status, 422, 'no writes through symbolic links');
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test('a host that restricts the OPcache API still gets a JSON reply', { skip: !hasPhp && 'php not installed' }, async (t) => {
  const web = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-pub-restricted-'));
  t.after(() => fs.rmSync(web, { recursive: true, force: true }));
  const receiver = fs.readFileSync(new URL('../adapters/php/werft-publish.php', import.meta.url), 'utf8').replace('replace-with-the-output-of-werft-secret', SECRET);
  fs.writeFileSync(path.join(web, 'werft-publish.php'), receiver);
  const port = 19000 + Math.floor(Math.random() * 1000);
  const url = `http://127.0.0.1:${port}/werft-publish.php`;
  // opcache.restrict_api makes opcache_invalidate() warn; with display_errors the warning would precede the JSON.
  const server = spawn('php', ['-d', 'opcache.enable_cli=1', '-d', 'opcache.restrict_api=/nonexistent', '-d', 'display_errors=1', '-S', `127.0.0.1:${port}`, '-t', web], { stdio: 'ignore' });
  t.after(() => server.kill());
  for (let i = 0; i < 50; i++) { try { await fetch(url); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const body = JSON.stringify({ action: 'put', files: [{ path: 'a.html', content: Buffer.from('a').toString('base64') }] });
  const time = String(Math.floor(Date.now() / 1000));
  const response = await fetch(url, { method: 'POST', headers: { 'x-werft-signature': `t=${time},s=${createHmac('sha256', SECRET).update(`${time}\n${body}`).digest('hex')}` }, body });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(await response.text()), { written: 1 });
});

test('a receiver that redirects stops the publish with the address to use', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-pub-redirect-'));
  write(out, 'index.html', 'one');
  const requests = [];
  const fetch = async (url, init) => { requests.push([url, init.method, init.redirect]); return new Response(null, { status: 301, headers: { location: 'https://site.example/werft-publish.php' } }); };
  await assert.rejects(publish({ outDir: out, url: 'http://site.example/werft-publish.php', secret: SECRET, fetch }), { message: 'Publish begin: http://site.example/werft-publish.php redirects to https://site.example/werft-publish.php; set WERFT_PUBLISH_URL to that address.' });
  assert.deepEqual(requests, [['http://site.example/werft-publish.php', 'POST', 'manual']], 'the redirect is not followed');
  fs.rmSync(out, { recursive: true, force: true });
});
