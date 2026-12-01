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
  server = spawn('php', ['-d', 'opcache.enable_cli=1', '-d', 'opcache.validate_timestamps=0', '-d', 'opcache.file_update_protection=0', '-S', `127.0.0.1:${PORT}`, '-t', web], { stdio: 'ignore' });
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
  await assert.rejects(publish({ outDir: out, url: 'http://site.example/werft-publish.php', secret: SECRET, fetch }), { message: 'Publish manifest: http://site.example/werft-publish.php redirects to https://site.example/werft-publish.php; set WERFT_PUBLISH_URL to that address.' });
  assert.deepEqual(requests, [['http://site.example/werft-publish.php', 'POST', 'manual']], 'the redirect is not followed');
  fs.rmSync(out, { recursive: true, force: true });
});
