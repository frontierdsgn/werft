// The Node server (`werft dev` / `werft serve`) on a minimal site in a throwaway git checkout.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { serve } from '../adapters/node.js';
import { hashPassword, serializeUsers } from '../gateway/auth.js';

let server, base, root;
const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-node-'));
  write('werft.config.js', "export default { name: 'T', theme: './theme/index.js', output: '_site' };\n");
  write('theme/index.js', 'export default { blocks: {}, staticDir: "static", renderPage: (page, ctx) => ctx.html`<title>${page.title}</title>` };\n');
  write('content/pages/index.json', '{"title":"Start","status":"published"}\n');
  write('content/pages/404.json', '{"title":"Nicht gefunden","status":"published"}\n');
  write('content/pages/kontakt.json', '{"title":"Kontakt","status":"published"}\n');
  write('content/settings/site.json', '{"url":"https://real-site.example"}\n');
  write('content/forms/contact.json', '{"receive":true}\n');
  write('content/settings/redirects.json', '{"redirects":[{"from":"/old.v1/*","to":"/new/:splat","status":302}]}\n');
  write('static/api/werft-info.html', '<title>Werft info</title>');
  write('_site-secret/secret.txt', 'secret');
  for (const file of ['a.woff2', 'a.WOFF', 'a.ttf', 'a.otf', 'a.css', 'a.woff2.html']) write(`static/fonts/${file}`, 'x');
  execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: root });
  execFileSync('git', ['add', 'content'], { cwd: root });
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@test', 'commit', '--quiet', '-m', 'init'], { cwd: root });
  ({ server } = await serve({ dir: root, port: 0, secret: 'x'.repeat(32), log: () => {} }));
  base = `http://127.0.0.1:${server.address().port}`;
});

function request(path, { method = 'GET', headers = {}, chunks = [] } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(base, { path, method, headers }, (res) => {
      res.resume();
      resolve(res);
    });
    req.on('error', reject);
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

test('form redirects use the configured site origin despite a foreign Host and referer', async () => {
  const res = await request('/api/werft/forms/contact', {
    method: 'POST', headers: { host: 'other.example', referer: 'http://other.example/landing', 'content-type': 'application/x-www-form-urlencoded' },
    chunks: ['_redirect=/thanks&message=hi'],
  });
  assert.deepEqual([res.statusCode, res.headers.location], [303, 'https://real-site.example/thanks']);
});

test('a directory redirect keeps a single leading slash after normalizing the path', async () => {
  const res = await request('/a/..//admin');
  assert.deepEqual([res.statusCode, res.headers.location], [301, '/admin/']);
});

test('limits chunked control requests while reading from the socket', async () => {
  const res = await request('/api/werft/session', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    chunks: ['{"pad":"', 'x'.repeat(65536), '"}'],
  });
  assert.equal(res.statusCode, 413);
});

test('limits chunked forms and saves while reading from the socket', async () => {
  const form = await request('/api/werft/forms/contact', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    chunks: ['message=hi&_ignored=', 'x'.repeat(64 * 1024)],
  });
  assert.equal(form.statusCode, 413);
  const save = await request('/api/werft/api/v1/repos/werft/site/contents', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    chunks: Array(37).fill(Buffer.alloc(1024 * 1024, 32)),
  });
  assert.equal(save.statusCode, 413);
});
after(() => {
  server?.close();
  fs.rmSync(root, { recursive: true, force: true });
});

test('sends e-mail only through a driver: werft dev passes log, werft serve none', async () => {
  const status = async (url) => (await (await fetch(`${url}/api/werft/status`)).json()).mail;
  assert.equal(await status(base), !!process.env.WERFT_MAIL, 'werft serve: only what WERFT_MAIL names');
  const dev = await serve({ dir: root, port: 0, secret: 'x'.repeat(32), mail: 'log', log: () => {} });
  try { assert.equal(await status(`http://127.0.0.1:${dev.server.address().port}`), true); } finally { dev.close(); }
});

test('serves the site and nothing beside its output directory', async () => {
  assert.equal(await (await fetch(`${base}/`)).text(), '<title>Start</title>');
  const sibling = await fetch(`${base}/%2e%2e%2f_site-secret/secret.txt`);
  assert.equal(sibling.status, 404);
  fs.symlinkSync(path.join(root, '_site-secret'), path.join(root, '_site/linked'));
  assert.equal((await fetch(`${base}/linked/secret.txt`)).status, 404, 'no way out through a symbolic link');
});

test('the site\'s fonts load in sandboxed previews, nothing else is opened to other origins', async () => {
  const origin = { headers: { origin: 'null' } };
  for (const [file, type] of [['a.woff2', 'font/woff2'], ['a.WOFF', 'font/woff'], ['a.ttf', 'font/ttf'], ['a.otf', 'font/otf']]) {
    const { statusCode, headers } = await request(`/fonts/${file}`, origin);
    assert.deepEqual([statusCode, headers['content-type'], headers['access-control-allow-origin'], headers['access-control-allow-credentials']], [200, type, '*', undefined], file);
  }
  for (const address of ['/', '/fonts/a.css', '/fonts/a.woff2.html', '/fonts/none.woff2', '/admin/', '/admin/editor.js', '/_werft/build.json', '/api/werft/status', '/api/werft/me', '/api/werft/none.woff2']) {
    assert.equal((await request(address, origin)).headers['access-control-allow-origin'], undefined, address);
  }
});

test('rejects malformed URLs with 400 and ignores a malformed Host header', async () => {
  assert.equal((await fetch(`${base}/%ZZ`)).status, 400);
  assert.equal((await fetch(`${base}/%00`)).status, 400);
  assert.equal((await fetch(`${base}/api/werft/%ZZ`)).status, 400);
  const status = await new Promise((resolve, reject) => {
    http.get(base, { headers: { host: '[' } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(status, 200);
});

test('serves the supplied output directory in production mode', async (t) => {
  const instance = await serve({ dir: root, out: 'other-build', port: 0, secret: 'x'.repeat(32), log: () => {} });
  t.after(() => instance.close());
  assert.equal(fs.readFileSync(path.join(root, 'other-build/index.html'), 'utf8'), '<title>Start</title>');
  fs.writeFileSync(path.join(root, 'other-build/index.html'), '<title>Other build</title>');
  assert.equal(await (await fetch(instance.url)).text(), '<title>Other build</title>');
});

test('the site is never missing while a rebuild replaces it', async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-swap-'));
  const site = await serve({ dir: root, port: 0, secret: 'x'.repeat(32), log: () => {}, out });
  t.after(() => {
    site.close();
    fs.rmSync(out, { recursive: true, force: true });
  });
  const statuses = new Set();
  let building = true;
  const visitors = Array.from({ length: 4 }, async () => {
    while (building) {
      const response = await fetch(`http://127.0.0.1:${site.server.address().port}/admin/csv.js`);
      await response.arrayBuffer();
      statuses.add(response.status);
    }
  });
  for (let i = 0; i < 8; i++) await site.rebuild('test');
  building = false;
  await Promise.all(visitors);
  assert.deepEqual([...statuses], [200]);
});

test('a request for a new image during its build sees the image once it is ready', async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-new-image-'));
  const site = await serve({ dir: root, port: 0, secret: crypto.randomUUID(), log: () => {}, out });
  t.after(async () => {
    await site.close();
    fs.rmSync(path.join(root, 'static/recent.gif'), { force: true });
    fs.rmSync(out, { recursive: true, force: true });
  });
  const image = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64');
  write('static/recent.gif', image);
  const building = site.rebuild('new image');
  const response = await fetch(new URL('/recent.gif', site.url));
  await building;
  assert.equal(response.status, 200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), image);
  assert.equal((await fetch(new URL('/missing.gif', site.url))).status, 404);
});

test('dev ignores writes to a relative output override', async (t) => {
  const logs = [];
  const instance = await serve({
    dir: root, out: 'dev-build', port: 0, secret: 'x'.repeat(32), dev: true, log: (line) => logs.push(line),
  });
  t.after(() => instance.close());
  assert.match(await (await fetch(instance.url)).text(), /<title>Start<\/title>/);
  assert.ok(fs.existsSync(path.join(root, 'dev-build/index.html')));
  await delay(400);
  assert.equal(logs.filter((line) => line.startsWith('Built ')).length, 1, logs.join('\n'));
});

test('answers an unknown address with the nearest 404 page and status 404', async () => {
  for (const address of ['/fehlt.html', '/tief/unten/fehlt']) {
    const response = await fetch(`${base}${address}`);
    assert.deepEqual([response.status, response.headers.get('content-type'), await response.text()], [404, 'text/html; charset=utf-8', '<title>Nicht gefunden</title>'], address);
  }
  fs.mkdirSync(path.join(root, '_site/en'), { recursive: true });
  fs.writeFileSync(path.join(root, '_site/en/404.html'), 'Not found here');
  const english = await fetch(`${base}/en/missing/page.html`);
  assert.deepEqual([english.status, await english.text()], [404, 'Not found here']);
  assert.equal((await fetch(`${base}/404.html`)).status, 200, 'the page itself is a page');
});

test('a page lives at its clean address, and its old .html address redirects there', async () => {
  const page = await fetch(`${base}/kontakt/`);
  assert.deepEqual([page.status, await page.text()], [200, '<title>Kontakt</title>']);
  for (const [address, location] of [['/kontakt.html', '/kontakt/'], ['/kontakt', '/kontakt/']]) {
    const response = await fetch(`${base}${address}`, { redirect: 'manual' });
    assert.deepEqual([response.status, response.headers.get('location')], [301, location], address);
  }
});

test('wildcard redirects capture the same path in Node and the Apache output', async () => {
  for (const splat of ['docs/a.html', '', '$&']) {
    const response = await fetch(`${base}/old.v1/${splat}`, { redirect: 'manual' });
    assert.deepEqual([response.status, response.headers.get('location')], [302, `/new/${splat}`]);
  }
  assert.equal((await fetch(`${base}/old-v1/docs/a.html`, { redirect: 'manual' })).status, 404);
  assert.match(fs.readFileSync(path.join(root, '_site/.htaccess'), 'utf8'), /^RedirectMatch 302 \^\/old\\\.v1\/\(\.\*\)\$ \/new\/\$1$/m);
});

test('static paths sharing the gateway prefix are served as files', async () => {
  const response = await fetch(`${base}/api/werft-info.html`);
  assert.deepEqual([response.status, await response.text()], [200, '<title>Werft info</title>']);
  assert.equal((await fetch(`${base}/api/werft/status`)).status, 200);
});

test('scheduled builds run on IPv6 and wildcard binds', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T00:00:00Z') });
  const git = (...args) => execFileSync('git', args, { cwd: root });
  for (const [index, host, loopback] of [[1, '::1', '[::1]'], [2, '0.0.0.0', '127.0.0.1'], [3, '::', '[::1]']]) {
    const slug = `scheduled-${index}`;
    const file = `content/pages/${slug}.json`;
    const publish = Date.now() + 60_000;
    write(file, JSON.stringify({ title: slug, status: 'published', publish_date: new Date(publish).toISOString() }));
    git('add', file);
    git('-c', 'user.name=T', '-c', 'user.email=t@test', 'commit', '--quiet', '-m', slug);
    const instance = await serve({ dir: root, out: slug, port: 0, host, tickMinutes: 0.005, secret: 'x'.repeat(32), log: () => {} });
    try {
      const url = `http://${loopback}:${instance.server.address().port}/${slug}/`;
      assert.equal(new URL(instance.url).hostname, host.includes(':') ? `[${host}]` : host);
      assert.equal((await fetch(url)).status, 404);
      t.mock.timers.setTime(publish);
      const deadline = performance.now() + 5000;
      while (true) {
        const response = await fetch(url);
        const text = await response.text();
        if (response.status === 200) {
          assert.equal(text, `<title>${slug}</title>`);
          break;
        }
        assert.ok(performance.now() < deadline, `Scheduled page was not built on ${host}`);
        await delay(25);
      }
    } finally { await instance.close(); }
  }
});

test('dev rebuilds and signals browsers after source edits, including recovery from a broken theme', async (t) => {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-dev-'));
  let dev;
  t.after(() => {
    dev?.close();
    fs.rmSync(site, { recursive: true, force: true });
  });
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(site, file)), { recursive: true });
    fs.writeFileSync(path.join(site, file), text);
  };
  const config = (output, content = 'data', mediaMaxBytes = 32) => `export default {
    theme: './theme/index.js', output: '${output}', content: '${content}',
    mediaDirs: ['assets'], mediaMaxBytes: ${mediaMaxBytes}, languages: ['de', 'en'],
  };`;
  put('package.json', '{"type":"module"}');
  put('werft.config.js', config('_site'));
  put('theme/index.js', "import { renderPage } from './layout.js'; export default { renderPage, staticDir: 'static' };");
  const layout = (suffix) => `const instance = crypto.randomUUID(); export const renderPage = (page, ctx) => ctx.html\`<title>\${page.title} ${suffix}</title><!-- instance:\${instance} -->\`;`;
  put('theme/layout.js', 'export const renderPage = ;');
  put('static/style.css', 'body { color: red }');
  put('data/pages/index.json', '{"title":"Start","status":"published"}');
  execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: site });
  put('new-data/pages/index.json', '{"title":"Start","status":"published"}');
  put('new-data/en/forms/contact.json', '{"title":"Contact","receive":true}');
  put('.werft/users.json', serializeUsers([{ email: 'admin@test', name: 'Ada', role: 'administrator', password: await hashPassword('admin-password', 1000) }]));
  execFileSync('git', ['add', '.'], { cwd: site });
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@test', 'commit', '--quiet', '-m', 'init'], { cwd: site });
  const logs = [];
  dev = await serve({ dir: site, port: 0, secret: 'x'.repeat(32), dev: true, log: (line) => logs.push(line) });
  const url = `http://127.0.0.1:${dev.server.address().port}`;
  const get = async (address = '/') => (await fetch(url + address)).text();
  const events = await fetch(url + '/_werft/dev/events', { signal: AbortSignal.timeout(10000) });
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  async function next() {
    while (!pending.includes('\n\n')) {
      const { value, done } = await reader.read();
      assert.ok(!done, 'the reload stream ended');
      pending += value;
    }
    const end = pending.indexOf('\n\n');
    const state = JSON.parse(pending.slice('data: '.length, end));
    pending = pending.slice(end + 2);
    return state;
  }
  try {
    assert.match(events.headers.get('content-type'), /text\/event-stream/);
    assert.match((await next()).error, /Unexpected token/);
    const unavailable = await fetch(url + '/');
    assert.equal(unavailable.status, 503);
    assert.match(await unavailable.text(), /dev\/client\.js/);
    put('theme/layout.js', layout('before'));
    const initial = await next();
    assert.equal(initial.error, null);
    assert.match(await get(), /<title>Start before<\/title>/);
    assert.match(await get(), new RegExp(`data-view="page" data-revision="${initial.page}"`));
    assert.match(await get('/admin/'), new RegExp(`data-view="admin" data-revision="${initial.admin}"`));
    assert.doesNotMatch(fs.readFileSync(path.join(site, '_site/index.html'), 'utf8'), /dev\/client/);

    put('theme/layout.js', 'export const renderPage = ;');
    const broken = await next();
    assert.match(broken.error, /Unexpected token/);
    assert.equal(broken.page, initial.page);
    assert.match(await get(), /<title>Start before<\/title>/);
    assert.ok(logs.some((line) => line.startsWith('Build failed:')));

    put('theme/replacement.js', layout('after'));
    fs.renameSync(path.join(site, 'theme/replacement.js'), path.join(site, 'theme/layout.js'));
    const repaired = await next();
    assert.equal(repaired.error, null);
    assert.notEqual(repaired.page, initial.page);
    assert.notEqual(repaired.admin, initial.admin);
    assert.match(await get(), /<title>Start after<\/title>/);

    // Both the new directory and a later edit inside it must reach the running site.
    put('static/styles/nested/color.css', 'body { color: blue }');
    await next();
    assert.equal(await get('/styles/nested/color.css'), 'body { color: blue }');
    put('static/styles/nested/color.css', 'body { color: red }');
    await next();
    assert.equal(await get('/styles/nested/color.css'), 'body { color: red }');

    put('static/style.css', 'body { color: green }');
    const styled = await next();
    assert.equal(await get('/style.css'), 'body { color: green }');
    const instance = async () => (await get()).match(/<!-- instance:[\w-]+ -->/)?.[0];
    const themeInstance = await instance();
    assert.ok(themeInstance);

    put('data/pages/index.json', '{"title":"Changed","status":"published"}');
    const edited = await next();
    assert.match(await get(), /<title>Changed after<\/title>/);
    assert.equal(edited.admin, styled.admin);
    assert.equal(await instance(), themeInstance);

    await dev.rebuild('scheduled publication');
    assert.equal((await next()).admin, styled.admin);
    assert.equal(await instance(), themeInstance);

    put('werft.config.js', config('public', 'new-data', 8));
    await next();
    assert.equal((await fetch(url + '/admin/')).status, 200);
    assert.ok(fs.existsSync(path.join(site, 'public/index.html')));

    const post = (route, body, token) => fetch(url + '/api/werft' + route, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token && { authorization: `token ${token}` }) },
      body: JSON.stringify(body),
    });
    const session = await post('/session', { email: 'admin@test', password: 'admin-password' });
    assert.equal(session.status, 200);
    const { access_token: token } = await session.json();
    const saved = await post('/api/v1/repos/werft/site/contents', {
      files: [{ operation: 'create', path: 'assets/large.pdf', content: Buffer.from('%PDF-1.4 ').toString('base64') }],
    }, token);
    assert.equal(saved.status, 413);
    const submitted = await post('/forms/contact', { email: 'visitor@test' });
    assert.equal(submitted.status, 201);
    const listed = await fetch(url + '/api/werft/submissions', { headers: { authorization: `token ${token}` } });
    assert.equal(listed.status, 200);
    assert.equal((await listed.json()).forms[0].title, 'Contact');
    assert.equal((await fetch(base + '/_werft/dev/events')).status, 404);
  } finally {
    await reader.cancel();
  }
});
