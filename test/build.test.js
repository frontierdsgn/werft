// The static build: files it writes beside the pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, createContext, fields } from '../lib/index.js';

const memoryStore = (files) => ({
  list: async (dir) => Object.keys(files).filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)),
  readText: async (path) => { if (!(path in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files[path]; },
});

test('themes can publish a file field as a download on a nested page', async () => {
  const field = fields.file('download', 'Download', { accept: 'application/pdf', poster: true });
  assert.deepEqual(field, { name: 'download', label: 'Download', widget: 'file', accept: 'application/pdf', poster: true });
  const pdf = 'assets/files/guide.pdf';
  const poster = 'assets/img/cover.jpg';
  const document = '%PDF-1.4';
  const store = memoryStore({
    'content/pages/downloads.json': JSON.stringify({ download: { src: `/site/${pdf}`, title: 'Guide', size: 1, type: 'application/octet-stream', poster: `/site/${poster}` } }),
    [pdf]: document,
    'assets/files/ignore.html': '<p>not a document</p>',
  });
  store.readBytes = async () => assert.fail('document bytes should not be needed when the store supplies file sizes');
  store.size = async (path) => (await store.readText(path)).length;
  const theme = { renderPage(page, ctx) {
    const file = ctx.file(page.download);
    assert.equal(ctx.file(), undefined);
    assert.deepEqual(file, { src: `../${pdf}`, title: 'Guide', size: document.length, type: 'application/pdf', poster: `../${poster}` });
    assert.deepEqual(ctx.file(pdf), { src: `../${pdf}`, title: 'guide.pdf', size: document.length, type: 'application/pdf' });
    return ctx.html`<a href="${file.src}" download>${file.title}</a>`;
  } };
  const { files, copies } = await build({ site: { base: 'site', mediaDirs: ['assets/img', 'assets/files'] }, theme, store });
  const text = (path) => files.find((f) => f.path === `site/${path}`).text;
  assert.equal(text('downloads/index.html'), `<a href="../${pdf}" download>Guide</a>`);
  assert.deepEqual(JSON.parse(text('_werft/media.json')), { [pdf]: { type: 'application/pdf', size: document.length } });
  assert.ok(copies.some(({ from, to }) => from === 'assets/files' && to === 'site/assets/files'));
});

test('redirects with * work on Cloudflare and on Apache', async () => {
  const redirects = [
    { from: '/alt.html', to: '/neu.html' },
    { from: '/classic/*', to: 'https://salon.example/:splat', status: 302 },
  ];
  const store = memoryStore({ 'content/settings/redirects.json': JSON.stringify({ redirects }) });
  const { files } = await build({ site: {}, theme: { renderPage: () => ({ value: '' }) }, store, media: {} });
  const text = (path) => files.find((f) => f.path === path).text;
  assert.equal(text('_redirects'), '/alt.html /neu.html 301\n/classic/* https://salon.example/:splat 302\n');
  assert.equal(text('.htaccess'), 'Redirect 301 /alt.html /neu.html\nRedirectMatch 302 ^/classic/(.*)$ https://salon.example/$1\n');
});

test('https and security headers go into .htaccess and _headers', async () => {
  const redirects = [{ from: '/alt.html', to: '/neu.html' }];
  const store = memoryStore({ 'content/settings/redirects.json': JSON.stringify({ redirects }) });
  const site = { https: true, headers: { 'x-content-type-options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'Permissions-Policy': 'camera=(), microphone=()' } };
  const { files } = await build({ site, theme: { renderPage: () => ({ value: '' }) }, store, media: {} });
  const text = (path) => files.find((f) => f.path === path)?.text;
  assert.equal(text('.htaccess'), [
    '<IfModule mod_rewrite.c>', 'RewriteEngine On', 'RewriteCond %{HTTPS} !=on', 'RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [R=301,L]', '</IfModule>',
    '<IfModule mod_headers.c>', 'Header always set Strict-Transport-Security "max-age=31536000"', 'Header always set X-Content-Type-Options "nosniff"',
    'Header always set Referrer-Policy "strict-origin-when-cross-origin"', 'Header always set Permissions-Policy "camera=(), microphone=()"', '</IfModule>',
    'Redirect 301 /alt.html /neu.html', '',
  ].join('\n'));
  assert.equal(text('_headers'), '/*\n  Strict-Transport-Security: max-age=31536000\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  Permissions-Policy: camera=(), microphone=()\n');
  const only = await build({ site: { headers: { 'Strict-Transport-Security': 'max-age=63072000; includeSubDomains' } }, theme: { renderPage: () => ({ value: '' }) }, store: memoryStore({}), media: {} });
  assert.equal(only.files.find((f) => f.path === '.htaccess').text, '<IfModule mod_headers.c>\nHeader always set Strict-Transport-Security "max-age=63072000; includeSubDomains"\n</IfModule>\n', 'headers without the redirect');
  const csp = await build({ site: { headers: { 'Content-Security-Policy': "default-src 'self'" } }, theme: { renderPage: () => ({ value: '' }) }, store: memoryStore({}), media: {} });
  assert.equal(csp.files.find((f) => f.path === '_headers').text, "/*\n  Content-Security-Policy: default-src 'self'\n/admin/*\n  ! Content-Security-Policy\n", 'the editor keeps working on Cloudflare Pages');
  const none = await build({ site: {}, theme: { renderPage: () => ({ value: '' }) }, store: memoryStore({}), media: {} });
  assert.ok(!none.files.some((f) => ['.htaccess', '_headers'].includes(f.path)), 'nothing without the options');
  await assert.rejects(build({ site: { https: 'false' }, theme: { renderPage: () => ({ value: '' }) }, store: memoryStore({}), media: {} }), /werft: `https` in werft\.config\.js/);
  for (const headers of [{ 'X-Powered-By': 'werft' }, { 'X-Frame-Options': 'DENY" env=x' }, { 'Content-Security-Policy': 'expr=%{REQUEST_URI}' }, { 'X-Frame-Options': 'DENY\nAddHandler php .html' }, { 'X-Frame-Options': '' }, ['X-Frame-Options']]) {
    await assert.rejects(build({ site: { headers }, theme: { renderPage: () => ({ value: '' }) }, store: memoryStore({}), media: {} }), /werft: .*werft\.config\.js/, JSON.stringify(headers));
  }
});

test('posts come newest first by the theme\'s date field, undated posts last by slug', async () => {
  const post = (slug, date) => ({ slug, title: slug, status: 'published', ...(date && { date }) });
  const content = {
    pages: [], patterns: [], forms: [], settings: {}, menus: {}, redirects: [],
    posts: [post('a-old', '2024-01-01'), post('z-none'), post('b-new', '2026-03-01'), post('c-german', '15.06.2025'), post('m-none')],
  };
  const slugs = (theme) => createContext({ site: {}, theme, content }).posts().map((p) => p.slug);
  assert.deepEqual(slugs({ postType: { name: 'events', date: 'date' } }), ['b-new', 'c-german', 'a-old', 'm-none', 'z-none']);
  // A list the editor picked keeps its order.
  assert.deepEqual(createContext({ site: {}, theme: { postType: { date: 'date' } }, content }).posts({ slugs: ['a-old', 'b-new'] }).map((p) => p.slug), ['a-old', 'b-new']);
});

test('without a date field posts are ordered by their publish date', async () => {
  const content = {
    pages: [], patterns: [], forms: [], settings: {}, menus: {}, redirects: [],
    posts: [{ slug: 'a', publish_date: '2025-02-01T09:00:00.000Z' }, { slug: 'b', publish_date: '2025-03-01T09:00:00.000Z' }],
  };
  assert.deepEqual(createContext({ site: {}, theme: { postType: { name: 'news' } }, content, now: new Date('2026-01-01') }).posts().map((p) => p.slug), ['b', 'a']);
});

test('ctx.asset() gives theme stylesheets and scripts a content hash, so a changed file gets a new address', async () => {
  const theme = {
    staticDir: 'theme/static',
    renderPage: (page, ctx) => ({ value: [ctx.asset('assets/css/site.css'), ctx.asset('assets/js/site.js?defer#top'), ctx.asset('assets/fonts/a.woff2'), ctx.asset('assets/img/a.jpg'), ctx.url('assets/css/site.css')].join(' ') }),
  };
  const page = async (css, path = 'index.html') => {
    const files = { 'content/pages/index.json': '{"title":"Start"}', 'content/en/pages/index.json': '{"title":"Home"}', 'theme/static/assets/css/site.css': css, 'theme/static/assets/js/site.js': 'x', 'theme/static/assets/fonts/a.woff2': 'f', 'theme/static/vendor.js': null };
    const store = { ...memoryStore(files), readBytes: async (p) => (p === 'theme/static/vendor.js' ? Promise.reject(Object.assign(new Error('folder'), { code: 'EISDIR' })) : new TextEncoder().encode(files[p])) };
    return (await build({ site: { languages: ['de', 'en'] }, theme, store, media: {} })).files.find((f) => f.path === path).text;
  };
  const [css, js, font, media, plain] = (await page('body{}')).split(' ');
  assert.match(css, /^assets\/css\/site\.css\?v=[0-9a-f]{10}$/);
  assert.match(js, /^assets\/js\/site\.js\?defer&v=[0-9a-f]{10}#top$/);
  assert.deepEqual([font, media, plain], ['assets/fonts/a.woff2', 'assets/img/a.jpg', 'assets/css/site.css'], 'other files and ctx.url() stay as they are');
  assert.equal((await page('body{}')).split(' ')[0], css, 'the same file keeps its address');
  assert.notEqual((await page('body{color:red}')).split(' ')[0], css);
  assert.equal((await page('body{}', 'en/index.html')).split(' ')[0], `../${css}`);
});

test('ctx.asset() on a real static folder skips linked folders and broken links', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { fsStore } = await import('../lib/node.js');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-assets-'));
  try {
    const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
    write('content/pages/index.json', '{"title":"Start"}');
    write('theme/static/site.css', 'body{}');
    write('shared/lib.js', 'x');
    fs.symlinkSync(path.join(root, 'shared'), path.join(root, 'theme/static/vendor.js'));
    fs.symlinkSync(path.join(root, 'missing.css'), path.join(root, 'theme/static/broken.css'));
    const theme = { staticDir: 'theme/static', renderPage: (page, ctx) => ({ value: `${ctx.asset('site.css')} ${ctx.asset('vendor.js/lib.js')}` }) };
    const { files } = await build({ site: {}, theme, store: fsStore(root), media: {} });
    assert.match(files.find((f) => f.path === 'index.html').text, /^site\.css\?v=[0-9a-f]{10} vendor\.js\/lib\.js$/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
