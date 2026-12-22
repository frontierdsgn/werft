// `werft check`: each rule on a build held in memory, then the command on a site on disk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, checkContent } from '../lib/check.js';
import { build, fields, html } from '../lib/index.js';

const cli = fileURLToPath(new URL('../bin/werft.js', import.meta.url));

// A build: { path: text } for HTML and CSS, { path: size } for other files.
const files = (map) => Object.entries(map).map(([p, v]) => (typeof v === 'number' ? { path: p, size: v } : { path: p, size: v.length, text: v }));
const run = (map, options = {}) => {
  const result = check({ files: files(map), ...options });
  // These fixtures are HTML fragments for tests of other rules.
  return { ...result, findings: result.findings.filter(({ rule }) => rule !== 'missing-lang' && rule !== 'heading-order') };
};
const rules = (result) => result.findings.map((f) => `${f.file}:${f.line}:${f.column} ${f.severity} ${f.rule}`);

test('schema checks template slots and allowed sections in pages, posts and patterns', () => {
  const text = { type: 'text' };
  const hero = { type: 'hero' };
  const fixed = { ...text, template_slot: 1 };
  const closing = { ...hero, template_slot: 3 };
  const postFields = [fields.string('title', 'Title')];
  const theme = {
    blocks: { text: {}, hero: {} },
    templates: {
      article: { sections: [text, text, text, hero], fixed: [1, 3], allowed: ['text'] },
      withHeader: { sections: [hero, text], fixed: [0], allowed: ['text'] },
    },
    patterns: { allowed: ['text'] },
    postTypes: [
      { name: 'news', fields: postFields, allowed: ['hero'] },
      { name: 'notes', fields: postFields, allowed: [] },
    ],
  };
  const findings = (folder, value) => checkContent({
    site: { languages: ['de', 'en'] }, theme,
    sources: [{ path: `content/en/${folder}/entry.json`, text: JSON.stringify({ title: 'Title', status: 'draft', ...value }) }],
  }).map(({ field, message }) => [field, message]);
  const disallowed = 'Dieser Abschnitt ist hier nicht erlaubt.';
  const checkPage = (sections, template = 'article') => findings('pages', { template, sections });
  const header = { ...hero, template_slot: 0 };
  assert.deepEqual(checkPage([header, text], 'withHeader'), []);
  assert.deepEqual(checkPage([text, header], 'withHeader'), [['sections[1]', 'Der erste feste Abschnitt muss ganz oben stehen.']]);
  assert.deepEqual(checkPage([fixed, text, closing, text]), []);
  assert.deepEqual(checkPage([text, fixed, text, text, closing]), []);
  assert.deepEqual(checkPage([text, fixed, closing, hero]), [['sections[3].type', disallowed]]);
  assert.deepEqual(checkPage([text, fixed, { type: 'pattern', pattern: 'reuse' }, closing]), [['sections[2].type', disallowed]]);
  for (const sections of [undefined, [closing], [text, text, closing]]) {
    assert.match(checkPage(sections)[0][1], /feste Abschnitt aus der Vorlage fehlt/);
  }
  assert.match(checkPage([closing, fixed])[0][1], /falschen Reihenfolge/);
  assert.match(checkPage([fixed, fixed, closing])[0][1], /nur einmal/);
  assert.match(checkPage([{ ...hero, template_slot: 1 }, closing])[0][1], /passt nicht/);
  assert.deepEqual(checkPage([fixed, closing], 'missing'), [['template', 'Diese Seitenvorlage gibt es in diesem Design nicht.']]);
  assert.deepEqual(findings('pages', { sections: [hero, text] }), []);
  assert.deepEqual(findings('news', { sections: [hero] }), []);
  assert.deepEqual(findings('news', { sections: [text] }), [['sections[0].type', disallowed]]);
  assert.deepEqual(findings('notes', { sections: [hero] }), [['sections[0].type', disallowed]]);
  const pattern = (sections) => checkContent({
    site: {}, theme, sources: [{ path: 'content/patterns/reuse.json', text: JSON.stringify({ title: 'Pattern', sections }) }],
  });
  assert.deepEqual(pattern([text]), []);
  assert.equal(pattern([hero])[0].message, disallowed);
});

test('a clean build has no findings', () => {
  const result = run({
    'index.html': '<a href="kontakt.html#form">K</a><a href="./">Start</a><a href="team/">Team</a><a href="team">Team</a><a href="/kontakt.html?x=1">K</a><a href="#top">Top</a><a href="#">Nichts</a>'
      + '<a href="https://example.org/missing.html">Ext</a><a href="mailto:a@b.de">M</a><a href="tel:+49">T</a><a href="//cdn.example/x.js">C</a>'
      + '<img src="assets/img/a.jpg" alt="Fähre" srcset="assets/img/a.jpg 1x, assets/img/a%20b.jpg 2x"><img src="data:image/png;base64,AAAA" alt="">'.replace('alt=""', 'alt="" role="presentation"')
      + '<link rel="stylesheet" href="assets/site.css"><link rel="canonical" href="https://example.org/"><script src="assets/site.js"></script>'
      + '<form method="post" action="/api/werft/forms/anfrage"></form><a href="/api/werft/tick">Tick</a><div style="background:url(\'assets/img/a.jpg\')"></div>'
      + '<img src="assets/img/a.jpg" alt="x" srcset="data:image/gif;base64,R0lGODlh,AAAA 1x, https://cdn.example/w_400,h_300/a.jpg 400w">'
      + '<a href="kontakt.html#:~:text=Telefon">Text</a><a href="kontakt.html#form:~:text=Telefon">Text</a><link rel="alternate" hreflang="de" href="./"><iframe src="team/"></iframe><map><area href="kontakt.html" alt="K"></map><a href="blog/eintrag.html">Blog</a>',
    'kontakt.html': '<section id="form"></section>',
    'team/index.html': '<p>Team</p>',
    'assets/site.css': '/* url(gone.png) */ body { background: url(img/a.jpg) } .x { mask: url("#m") }',
    'assets/site.js': 'x',
    'assets/img/a.jpg': 10,
    'assets/img/a b.jpg': 10,
  }, { redirects: [{ from: '/blog/:slug', to: '/kontakt.html' }, { from: '/alt/:slug', to: '/neu/:slug' }] });
  assert.deepEqual(result.findings, []);
  assert.equal(result.pages, 3);
});

test('broken-link: a link to a page or file that is not in the build, with file, line and column', () => {
  const result = run({
    'index.html': '<!doctype html>\n<nav>\n  <a href="preise.html">Preise</a> <a href="../../x.html">X</a> <a href="kontakt">K</a></nav>',
    'kontakt.html': '',
  });
  assert.deepEqual(rules(result), ['index.html:3:6 error broken-link', 'index.html:3:39 error broken-link', 'index.html:3:68 error broken-link']);
  assert.match(result.findings[0].message, /"preise\.html": there is no preise\.html in the build/);
  assert.match(result.findings[1].message, /leads above the root of the site/);
  assert.match(result.findings[2].message, /kontakt\.html exists, but only some hosts serve it without "\.html"/);
  const others = run({ 'index.html': '<link rel="alternate" hreflang="en" href="en/"><iframe src="karte.html"></iframe><map><area href="raum.html" alt="Raum"></map>' });
  assert.deepEqual(others.findings.map((f) => `${f.rule} ${f.message.split('"')[1]}`), ['broken-link en/', 'broken-link karte.html', 'broken-link raum.html']);
});

test('broken-link: redirects are followed and checked', () => {
  const redirects = [{ from: '/alt/*', to: '/neu/:splat' }, { from: '/preise.html', to: '/kontakt.html' }, { from: '/team.html', to: '/mitarbeiter.html' }];
  const result = run({ 'index.html': '<a href="alt/seite.html">A</a><a href="preise.html">P</a>', 'kontakt.html': '' }, { redirects });
  assert.deepEqual(rules(result), ['_redirects:3:1 error broken-link']);
  assert.match(result.findings[0].message, /from \/team\.html leads to \/mitarbeiter\.html/);
});

test('broken-anchor: a link to an id that is not on its page', () => {
  const result = run({
    'index.html': '<h2 id="angebot">A</h2><a href="#angebot">ok</a><a href="#anfahrt">Anfahrt</a><a href="kontakt.html#formular">K</a><a href="kontakt.html#alt">alt</a>',
    'kontakt.html': '<a name="alt"></a><form id="anfrage"></form>',
  });
  assert.deepEqual(rules(result), ['index.html:1:52 error broken-anchor', 'index.html:1:82 error broken-anchor']);
  assert.match(result.findings[1].message, /kontakt\.html has no element with id "formular"/);
});

test('untranslated-link: a language page links to its version of a page it does not have', () => {
  const site = { languages: ['de', 'en'] };
  const result = run({
    'index.html': '', 'impressum.html': '', 'en/index.html': '<a href="/en/impressum.html">Imprint</a><a href="../impressum.html">ok</a><a href="/en/fehlt.html">x</a>',
  }, { site });
  assert.deepEqual(rules(result), ['en/index.html:1:4 error untranslated-link', 'en/index.html:1:78 error broken-link']);
  assert.match(result.findings[0].message, /leads to en\/impressum\.html, a page "en" does not have; the "de" page is impressum\.html\. Write the link relative to the page \("impressum\.html"\)/);
  const nested = run({ 'impressum.html': '', 'en/termine/a.html': '<a href="/en/impressum.html">Imprint</a>' }, { site });
  assert.match(nested.findings[0].message, /\("\.\.\/impressum\.html"\)/);
  // Deeper pages, folders and relative links the build does not rewrite: the default language's address itself.
  const deeper = run({ 'termine/x.html': '', 'team/index.html': '', 'en/index.html': '<a href="/en/termine/x.html">x</a><a href="/en/team/">Team</a><iframe src="impressum.html"></iframe>', 'impressum.html': '' }, { site });
  assert.deepEqual(deeper.findings.map((f) => f.message.match(/\. (Link "[^"]*")/)?.[1]), ['Link "/termine/x.html"', 'Link "/team/"', 'Link "/impressum.html"']);
  // Below a base path, too.
  const below = run({ 'salon/impressum.html': '', 'salon/en/index.html': '<a href="/salon/en/impressum.html">Imprint</a>' }, { site: { ...site, base: 'salon' } });
  assert.deepEqual(rules(below), ['salon/en/index.html:1:4 error untranslated-link']);
});

test('untranslated-link: links the build leads to the default language pass, others are found', async () => {
  const store = (map) => ({
    list: async (dir) => Object.keys(map).filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)),
    readText: async (p) => { if (!(p in map)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return map[p]; },
  });
  const site = { name: 'S', languages: ['de', 'en'] };
  const theme = {
    blocks: {},
    menus: { footer: 'Fuß' },
    renderPage: (page, ctx) => html`<title>${page.title}</title>${ctx.menu('footer').items.map((i) => html`<a href="${i.url}">${i.label}</a>`)}<a href="/${ctx.lang === 'de' ? '' : `${ctx.lang}/`}impressum.html">Impressum</a>`,
  };
  const page = (title) => JSON.stringify({ title, status: 'published' });
  const result = await build({ site, theme, media: {}, store: store({
    'content/pages/index.json': page('Start'), 'content/pages/impressum.json': page('Impressum'), 'content/en/pages/index.json': page('Home'),
    'content/settings/menus.json': JSON.stringify({ footer: { items: [{ label: 'Impressum', url: 'impressum.html' }] } }),
  }) });
  const { findings } = run(Object.fromEntries(result.files.map(({ path, text }) => [path, text])), { site, redirects: result.redirects });
  assert.deepEqual(findings.map((f) => `${f.file} ${f.rule} ${f.message}`), ['en/index.html untranslated-link "/en/impressum.html" leads to en/impressum.html, a page "en" does not have; the "de" page is impressum/index.html. Write the link relative to the page ("impressum.html") so the build leads there, or translate the page.'],
    'with clean addresses the page\'s old address /impressum.html redirects to it');
});

test('missing-file: images, sources, stylesheets, scripts and CSS references that are not in the build', () => {
  const result = run({
    'index.html': '<img src="assets/img/weg.jpg" alt="x"><picture><source srcset="assets/img/a.webp 1x), assets/img/b.webp 2x"></picture>'
      + '<link rel="stylesheet" href="assets/fehlt.css"><script src="assets/fehlt.js"></script><div style="background-image: url(assets/img/bg.jpg)"></div>'
      + '<style>\n.hero { background: url("assets/img/hero.jpg") }</style><video src="v.mp4" poster="assets/img/poster.jpg"></video>',
    'assets/site.css': '@import "fonts.css";\n@font-face { src: url(../fonts/inter.woff2) }',
    'assets/img/a.webp': 1,
  });
  assert.deepEqual(result.findings.map((f) => `${f.file}:${f.line} ${f.rule} ${f.message.split('"')[1]}`), [
    'assets/site.css:1 missing-file fonts.css',
    'assets/site.css:2 missing-file ../fonts/inter.woff2',
    'index.html:1 missing-file assets/img/weg.jpg',
    'index.html:1 missing-file assets/img/b.webp',
    'index.html:1 missing-file assets/fehlt.css',
    'index.html:1 missing-file assets/fehlt.js',
    'index.html:1 missing-file assets/img/bg.jpg',
    'index.html:2 missing-file assets/img/hero.jpg',
    'index.html:2 missing-file v.mp4',
    'index.html:2 missing-file assets/img/poster.jpg',
  ]);
});

test('missing-alt and empty-alt: images without alt text', () => {
  const result = run({
    'index.html': '<img src="a.jpg"><img src="a.jpg" alt=""><img src="a.jpg" alt=" "><img src="a.jpg" alt="" role="presentation"><img src="a.jpg" alt="" aria-hidden="true"><img id="lightbox" alt=""><img src="a.jpg" alt="Fähre">',
    'a.jpg': 1,
  });
  assert.deepEqual(rules(result), ['index.html:1:1 error missing-alt', 'index.html:1:18 warning empty-alt', 'index.html:1:42 warning empty-alt']);
  assert.match(result.findings[1].message, /fill in "Alternativtext" in the editor/);
});

test('large-file: files above check.maxFileSize, not counting the admin and _werft', () => {
  const map = { 'index.html': '', 'assets/img/foto.jpg': 10_000_000, 'assets/img/klein.jpg': 999_999, 'admin/vendor/big.js': 5_000_000, '_werft/media.json': 2_000_000 };
  assert.deepEqual(rules(run(map)), ['assets/img/foto.jpg:null:null warning large-file']);
  assert.match(run(map).findings[0].message, /^10\.0 MB, more than 1\.0 MB/);
  assert.deepEqual(rules(run(map, { site: { check: { maxFileSize: 500_000 } } })).length, 2);
});

test('check in werft.config.js: rules change a level, ignore leaves paths out, mistakes are refused', () => {
  const map = { 'index.html': '<img src="a.jpg" alt=""><a href="weg.html">x</a>', 'alt/seite.html': '<a href="nirgends.html">x</a>', 'a.jpg': 1 };
  const result = run(map, { site: { check: { rules: { 'empty-alt': 'error', 'broken-link': 'warning' }, ignore: ['alt/'] } } });
  assert.deepEqual(rules(result), ['index.html:1:1 error empty-alt', 'index.html:1:28 warning broken-link']);
  assert.deepEqual(rules(run(map, { site: { check: { rules: { 'broken-link': 'off', 'empty-alt': 'off' } } } })), []);
  assert.throws(() => run(map, { site: { check: { rules: { 'dead-link': 'error' } } } }), /unknown rule "dead-link"/);
  assert.throws(() => run(map, { site: { check: { rules: { 'empty-alt': 'fatal' } } } }), /must be 'error', 'warning', 'off'/);
  assert.throws(() => run(map, { site: { check: { maxFileSize: '1 MB' } } }), /maxFileSize must be a number of bytes/);
  assert.throws(() => run(map, { site: { check: { rules: 'strict' } } }), /check\.rules must be an object/);
  assert.throws(() => run(map, { site: { check: 'strict' } }), /check must be an object/);
  assert.throws(() => run(map, { site: { check: { rule: {} } } }), /unknown key "rule"/);
  assert.equal(run(map, { site: { check: { rules: null, ignore: null, maxFileSize: null } } }).findings.length, 3, 'null leaves the default');
});

test('a finding names where its address is written in the content or theme', () => {
  const sources = [
    { path: 'content/settings/menus.json', text: '{\n  "main": {\n    "items": [{ "url": "preise.html" }]\n  }\n}' },
    { path: 'theme/index.js', text: "html`<link href=\"${ctx.url('assets/css/site.css')}\">`" },
  ];
  const result = run({ 'en/index.html': '<a href="preise.html">P</a><link rel="stylesheet" href="../assets/css/site.css">' }, { sources, site: { languages: ['de', 'en'] } });
  assert.deepEqual(result.findings.map((f) => f.sources), [['content/settings/menus.json:3'], ['theme/index.js:1']]);
});

// A site on disk with a broken link from its menu, an image that is missing and one without alt text.
function site(t, { content = {}, config = '', theme = '' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-check-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  write('werft.config.js', `export default { name: 'T', theme: './theme/index.js', mediaDirs: ['assets/img'], output: '_site'${config} };\n`);
  write('theme/index.js', [
    "const md = (s, ctx) => ctx.md(s);",
    'export default {',
    '  blocks: { text: { label: "Text", fields: [{ name: "body", widget: "richtext" }, { name: "image", widget: "object", fields: [{ name: "src", widget: "image" }, { name: "alt", widget: "string" }] }], render: (s, ctx) => ctx.html`<section>${md(s.body ?? "", ctx)}</section>` } },',
    '  menus: { main: "Haupt" },',
    '  renderPage: (page, ctx) => ctx.html`<html lang="${ctx.lang}"><title>${page.title}</title><h1>${page.title}</h1><nav>${ctx.menu("main").items.map((i) => ctx.html`<a href="${i.url}">${i.label}</a>`)}</nav>${ctx.blocks(page.sections)}</html>`,',
    theme,
    '};',
  ].join('\n'));
  write('assets/img/a.jpg', 'jpg');
  const files = {
    'content/pages/index.json': JSON.stringify({ title: 'Start', status: 'published', sections: [{ type: 'text', body: '![Fähre](assets/img/a.jpg)' }] }, null, 2),
    'content/settings/menus.json': JSON.stringify({ main: { items: [{ label: 'Start', url: 'index.html' }] } }, null, 2),
    ...content,
  };
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  return root;
}
const werft = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

function checkRedirects(t, rules, options = {}) {
  const redirects = rules.map(([from, to]) => ({ from, to, status: 301 }));
  const root = site(t, {
    ...options,
    content: { ...options.content, 'content/settings/redirects.json': JSON.stringify({ redirects }) },
  });
  return werft('check', root, '--strict');
}

test('werft check rejects a redirect loop', (t) => {
  const result = checkRedirects(t, [['/one', '/two'], ['/two', '/one']]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /error broken-link: the redirect from \/one leads in a loop at \/one\n  at _redirects:1:1/);
});

test('werft check reports the missing destination of a redirect chain', (t) => {
  const result = checkRedirects(t, [['/one', '/two'], ['/two', '/missing']]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /error broken-link: the redirect from \/one leads to \/missing, which is not in the build\n  at _redirects:1:1/);
});

test('werft check accepts redirect chains to pages, the gateway, and pattern redirects', (t) => {
  const result = checkRedirects(t, [
    ['/one', '/two'], ['/two', '/index.html'],
    ['/three', '/four'], ['/four', '/api/werft/session'],
    ['/five', '/old/article'], ['/old/*', '/new/:splat'],
    ['/six/', '/seven'], ['/seven', 'https://example.com/'],
    ['/eight', '/six/'],
    ['/nine', '/ten/'], ['/ten', '/index.html'],
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('werft check accepts case-changing redirects to a clean page', (t) => {
  const result = checkRedirects(t, [
    ['/Impressum.html', '/impressum.html'],
    ['/Impressum/', '/impressum/'],
    ['/impressum', '/impressum/'],
  ], {
    config: ", urls: 'clean'",
    content: { 'content/pages/impressum.json': JSON.stringify({ title: 'Impressum', sections: [] }) },
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('werft check follows wildcard and placeholder sources with fixed destinations', (t) => {
  const result = checkRedirects(t, [
    ['/blog/*', '/blog/'],
    ['/news/:slug', '/news/neu'],
  ]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /redirect from \/blog\/\* leads in a loop/);
  assert.match(result.stdout, /redirect from \/news\/:slug leads in a loop/);
});

test('werft check uses the first matching redirect rule', (t) => {
  const result = checkRedirects(t, [
    ['/entry', '/old/article'],
    ['/old/*', '/index.html'],
    ['/old/article', '/entry'],
    ['/old/article', '/missing'],
  ]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /redirect from \/old\/article leads to \/missing/);
  assert.doesNotMatch(result.stdout, /leads in a loop/);
});

test('werft check reports removed blocks and incompatible fields across the stored content', (t) => {
  const root = site(t, {
    config: ", content: 'copy', languages: ['de', 'en']",
    theme: `formFields: [{ name: 'headline', widget: 'string' }],
      postTypes: [{ name: 'posts', fields: [
        { name: 'links', widget: 'list', fields: [{ name: 'url', widget: 'string' }] },
        { name: 'tags', widget: 'relation', multiple: true, required: false },
      ] }],`,
    content: Object.fromEntries(Object.entries({
      'copy/pages/index.json': { title: 'Home', sections: [{ type: 'removed' }, { type: 'text', oldBody: 'Hidden' }] },
      'copy/en/pages/draft.json': { title: 'Draft', status: 'draft', sections: [{ type: 'text', body: true }] },
      'copy/en/patterns/banner.json': { title: 'Banner', sections: [{ type: 'removed' }] },
      'copy/en/forms/contact.json': { receive: false, headline: 7 },
      'copy/posts/story.json': { links: [{ url: {} }], tags: ['one', 2] },
      'copy/settings/site.json': { title: 'Site', oldColour: 'red' },
      'copy/en/settings/site.json': { lang: 'en', title_suffix: null },
      'copy/en/settings/menus.json': { main: { items: [{ label: 'Home', url: 6 }] }, oldMenu: {} },
      'copy/old-posts/story.json': {},
    }).map(([file, value]) => [file, JSON.stringify(value)])),
  });
  const result = werft('check', root);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /error schema: Den Abschnitt „removed“ gibt es in diesem Design nicht\./);
  assert.match(result.stdout, /11 errors, 0 warnings in 0 pages and 0 files, checked in \d+ ms/);
  assert.deepEqual(result.stdout.split('\n').filter((line) => line.startsWith('  at ')), [
    '  at copy/en/forms/contact.json (headline)',
    '  at copy/en/pages/draft.json (sections[0].body)',
    '  at copy/en/patterns/banner.json (sections[0].type)',
    '  at copy/en/settings/menus.json (oldMenu)',
    '  at copy/en/settings/menus.json (main.items[0].url)',
    '  at copy/old-posts/story.json',
    '  at copy/pages/index.json (sections[0].type)',
    '  at copy/pages/index.json (sections[1].oldBody)',
    '  at copy/posts/story.json (links[0].url)',
    '  at copy/posts/story.json (tags[1])',
    '  at copy/settings/site.json (oldColour)',
  ]);
});

test('werft check accepts empty fields and a new section as the editor saves them', (t) => {
  const root = site(t, { content: {
    'content/pages/index.json': JSON.stringify({ title: 'Home', sections: [
      { type: 'text' },
      { type: 'text', body: '', image: { src: '', alt: '' } },
    ] }),
  } });
  const result = werft('check', root, '--strict');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /0 errors, 0 warnings in 1 pages/);
});

test('werft check validates dates without bounds, including built-in scheduling fields', (t) => {
  const page = 'content/pages/index.json';
  const pattern = 'content/patterns/banner.json';
  const post = 'content/posts/story.json';
  const local = '2099-06-15T12:30';
  const utc = new Date(local).toISOString();
  const data = {
    [page]: { title: 'Home', status: 'published', unpublish_date: utc, sections: [
      { type: 'event', day: '2028-02-29', starts: local, unpublish_date: utc },
    ] },
    [pattern]: { title: 'Banner', unpublish_date: local, sections: [{ type: 'event', unpublish_date: utc }] },
    [post]: { title: 'Story', status: 'published', unpublish_date: utc },
  };
  const root = site(t, {
    content: Object.fromEntries(Object.entries(data).map(([file, value]) => [file, JSON.stringify(value)])),
    theme: `blocks: { event: { fields: [
      { name: 'day', widget: 'datetime', type: 'date' },
      { name: 'starts', widget: 'datetime' },
    ], render: () => '' } },
    postTypes: [{ name: 'posts', fields: [{ name: 'title', widget: 'string' }] }],`,
  });
  const valid = werft('check', root, '--strict');
  assert.equal(valid.status, 0, valid.stdout + valid.stderr);

  data[page].unpublish_date = 'not-a-date';
  Object.assign(data[page].sections[0], { day: '2027-02-29', starts: '2099-06-15T25:30', unpublish_date: 'not-a-date' });
  data[pattern].unpublish_date = 'not-a-date';
  data[pattern].sections[0].unpublish_date = 'not-a-date';
  data[post].unpublish_date = 'not-a-date';
  for (const [file, value] of Object.entries(data)) fs.writeFileSync(path.join(root, file), JSON.stringify(value));
  const invalid = werft('check', root, '--strict');
  assert.equal(invalid.status, 1, invalid.stdout + invalid.stderr);
  assert.deepEqual([...invalid.stdout.matchAll(/error schema: Hier muss ein gültiges Datum stehen\.\n  at (.*)/g)]
    .map(([, location]) => location).sort(), [
    `${page} (sections[0].day)`,
    `${page} (sections[0].starts)`,
    `${page} (sections[0].unpublish_date)`,
    `${page} (unpublish_date)`,
    `${pattern} (sections[0].unpublish_date)`,
    `${pattern} (unpublish_date)`,
    `${post} (unpublish_date)`,
  ]);
});

test('werft check accepts a saved file field and reports malformed metadata', (t) => {
  const document = '%PDF-1.4';
  const page = 'content/pages/index.json';
  const data = { title: 'Home', sections: [{
    type: 'download', file: { src: '/assets/img/guide.pdf', title: '', size: document.length, type: 'application/pdf', poster: '/assets/img/a.jpg' },
  }] };
  const root = site(t, {
    content: { [page]: JSON.stringify(data), 'assets/img/guide.pdf': document },
    theme: 'blocks: { download: { fields: [{ name: "file", widget: "file" }], render: (s, ctx) => ctx.html`<a href="${ctx.file(s.file).src}">${ctx.file(s.file).title}</a>` } },',
  });
  const result = werft('check', root, '--strict');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  data.sections[0].file.size = 'large';
  fs.writeFileSync(path.join(root, page), JSON.stringify(data));
  const invalid = werft('check', root);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stdout, /\(sections\[0\]\.file\.size\)/);
});

test('werft check skips a removed block during its temporary build with schema warnings or off', (t) => {
  const content = { 'content/pages/index.json': JSON.stringify({ title: 'Home', sections: [{ type: 'gone' }] }) };
  const warning = site(t, { content, config: ", check: { rules: { schema: 'warning' } }" });
  const result = werft('check', warning);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /warning schema: Den Abschnitt „gone“ gibt es in diesem Design nicht\.\n  at content\/pages\/index\.json \(sections\[0\]\.type\)/);
  assert.match(result.stdout, /0 errors, 1 warning in 1 pages/);
  assert.equal(werft('check', warning, '--strict').status, 1);
  assert.match(werft('build', warning).stderr, /Unknown block type "gone" on index/);

  const off = werft('check', site(t, { content, config: ", check: { rules: { schema: 'off' } }" }), '--strict');
  assert.equal(off.status, 0, off.stdout + off.stderr);
  assert.match(off.stdout, /0 errors, 0 warnings in 1 pages/);
});

test('schema severity follows check.rules and --strict', (t) => {
  const content = { 'content/pages/index.json': JSON.stringify({ title: 'Home', parent: 'overview', oldTitle: 'Home' }) };
  const warning = site(t, { content, config: ", check: { rules: { schema: 'warning' } }" });
  const result = werft('check', warning);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /warning schema: .*\n  at content\/pages\/index\.json \(oldTitle\)/);
  assert.match(result.stdout, /0 errors, 1 warning in 1 pages/);
  assert.equal(werft('check', warning, '--strict').status, 1);
  const off = werft('check', site(t, { content, config: ", check: { rules: { schema: 'off' } }" }), '--strict');
  assert.equal(off.status, 0, off.stdout + off.stderr);
  assert.match(off.stdout, /0 errors, 0 warnings in 1 pages/);
});

test('werft check builds the site elsewhere, prints each problem once with its places and fails on errors', (t) => {
  // With werft 0.5's addresses, where every page lies in one folder.
  const root = site(t, { config: ", urls: 'html'", content: {
    'content/settings/menus.json': JSON.stringify({ main: { items: [{ label: 'Start', url: 'index.html' }, { label: 'Preise', url: 'preise.html' }] } }, null, 2),
    'content/pages/team.json': JSON.stringify({ title: 'Team', status: 'published', sections: [{ type: 'text', body: '![](assets/img/a.jpg) ![Weg](assets/img/weg.jpg)' }] }, null, 2),
  } });
  const result = werft('check', root);
  assert.equal(result.status, 1, result.stderr);
  const lines = result.stdout.trim().split('\n');
  assert.deepEqual(lines.slice(0, -1), [
    'error broken-link: "preise.html": there is no preise.html in the build',
    '  at index.html:1:89, team.html:1:87',
    '  written in content/settings/menus.json:10',
    'warning empty-alt: the image "assets/img/a.jpg" has no alt text: fill in "Alternativtext" in the editor, or mark it as decoration with role="presentation"',
    '  at team.html:1:134',
    '  written in content/pages/index.json:7, content/pages/team.json:7',
    'error missing-file: "assets/img/weg.jpg": there is no assets/img/weg.jpg in the build',
    '  at team.html:1:175',
    '  written in content/pages/team.json:7',
  ]);
  assert.match(lines.at(-1), /^3 errors, 1 warning in 2 pages and \d+ files, checked in \d+ ms$/);
  assert.ok(!fs.existsSync(path.join(root, '_site')), 'the site\'s output directory is left alone');
});

test('werft check passes with warnings only, and --strict fails on them', (t) => {
  const root = site(t, { content: {
    'content/pages/index.json': JSON.stringify({ title: 'Start', status: 'published', sections: [{ type: 'text', body: '![](assets/img/a.jpg)' }] }),
  } });
  const result = werft('check', root);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /0 errors, 1 warning in 1 pages/);
  assert.equal(werft('check', '--strict', root).status, 1);
  assert.equal(werft('check', root, '--strict').status, 1);
});

test('werft check counts build warnings and --strict fails on them', (t) => {
  const redirects = Array.from({ length: 2001 }, (_, index) => ({ from: `/old-${index}`, to: '/' }));
  const root = site(t, { content: {
    'content/settings/redirects.json': JSON.stringify({ redirects }),
  } });

  const result = werft('check', root);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /^werft: warning: \d+ plain redirects: Cloudflare Pages reads only the first 2,000 of them\.$/m);
  assert.match(result.stdout, /^0 errors, 1 warning in /m);

  const strict = werft('check', root, '--strict');
  assert.equal(strict.status, 1, strict.stdout + strict.stderr);
  assert.equal(strict.stderr, result.stderr);
  assert.match(strict.stdout, /^0 errors, 1 warning in /m);
});

test('werft check stops on a mistake in check of werft.config.js', (t) => {
  const root = site(t, { config: ", check: { rules: { 'empty-alt': 'loud' } }" });
  const result = werft('check', root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /check\.rules\["empty-alt"\] must be/);
});

test('werft check names the first places of a problem on many pages and counts the rest', (t) => {
  const pages = Object.fromEntries(['a', 'b', 'c', 'd'].map((slug) => [`content/pages/${slug}.json`, JSON.stringify({ title: slug, status: 'published' })]));
  const root = site(t, { config: ", urls: 'html'", content: { ...pages, 'content/settings/menus.json': JSON.stringify({ main: { items: [{ label: 'Preise', url: 'preise.html' }] } }) } });
  const lines = werft('check', root).stdout.split('\n');
  assert.deepEqual(lines.slice(0, 2), ['error broken-link: "preise.html": there is no preise.html in the build', '  at a.html:1:51, b.html:1:51, c.html:1:51 and 2 more']);
});

test('the directory after a flag without a value is not taken for its value', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-flag-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const [elsewhere, dir] = [path.join(root, 'elsewhere'), path.join(root, 'site')];
  fs.mkdirSync(elsewhere);
  const result = spawnSync(process.execPath, [cli, 'user', 'add', 'a@example.org', '--password-prompt', dir, '--iterations', '1000'], { cwd: elsewhere, encoding: 'utf8', env: { ...process.env, WERFT_PASSWORD: 'x'.repeat(12) } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(fs.readFileSync(path.join(dir, '.werft/users.json'), 'utf8'), /a@example\.org/);
});

test('werft check warns about accessibility and points to the rendered HTML and source', (t) => {
  const root = site(t, {
    content: {
      'content/pages/index.json': JSON.stringify({ title: 'Start', status: 'published', sections: [
        { type: 'text', body: '### Kontakt\n\n[hier](#top)' },
      ] }, null, 2),
    },
    theme: `renderPage: (page, ctx) => ctx.html\`<html lang="">
      <h1>Start</h1>
      \${ctx.blocks(page.sections)}
      <h1>Noch eine Hauptüberschrift</h1>
      <input placeholder="Name">
      <a href="#top">&nbsp;</a>
      <button><svg aria-hidden="true"></svg></button>
      </html>\`,`,
  });
  const result = werft('check', root);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual([...result.stdout.matchAll(/^warning ([\w-]+):/gm)].map((m) => m[1]), [
    'missing-lang', 'heading-order', 'vague-link-text', 'heading-order', 'unlabelled-control', 'empty-link', 'unnamed-button',
  ]);
  assert.match(result.stdout, /heading <h3> skips a level after <h1>\n  at index\.html:\d+:\d+\n  written in content\/pages\/index\.json:7/);
  assert.match(result.stdout, /vague-link-text: .*\n  at index\.html:\d+:\d+\n  written in content\/pages\/index\.json:7/);
  assert.match(result.stdout, /unlabelled-control: .*\n  at index\.html:\d+:\d+\n  written in theme\/index\.js:10/);
  assert.match(result.stdout, /0 errors, 7 warnings/);
  assert.equal(werft('check', root, '--strict').status, 1);
});

test('werft check accepts named elements, regional languages and headings that go back up', (t) => {
  const root = site(t, {
    theme: `renderPage: (page, ctx) => ctx.html\`<html lang="en-GB">
      <h1>Start</h1><h2>Contact</h2><h3>Phone</h3><h2>Hours</h2>
      <label for="email">Email</label><input id="email">
      <label>Message <textarea></textarea></label>
      <span id="option">Option</span><select aria-labelledby="missing option"></select>
      <input type="hidden"><input type="submit">
      <button aria-label="Close"><svg></svg></button>
      <button><span>Send</span></button>
      <a href="#top"><img src="assets/img/a.jpg" alt="Home"></a>
      <a href="#top">Hier</a><a href="#top" aria-label="Opening hours">Click here</a>
      <template><h1>Template</h1><button></button></template>
      <div hidden><h6>Hidden</h6><input></div>
      </html>\`,`,
  });
  const result = werft('check', root, '--strict');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /0 errors, 0 warnings/);
});

test('werft check can disable a missing heading and promote a vague link in its own language', (t) => {
  const root = site(t, {
    config: ", check: { rules: { 'heading-order': 'off', 'vague-link-text': 'error' } }",
    theme: `renderPage: (page, ctx) => ctx.html\`<html lang="de"><a href="#top" lang="en">CLICK HERE!</a></html>\`,`,
  });
  const result = werft('check', root);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /^error vague-link-text:/);
  assert.match(result.stdout, /1 error, 0 warnings/);

  const missing = site(t, {
    theme: `renderPage: (page, ctx) => ctx.html\`<html lang="de"><h2>Kontakt</h2></html>\`,`,
  });
  assert.match(werft('check', missing).stdout, /^warning heading-order: give the page one main heading/);
});

test('werft check accepts names from icons inside links and buttons', (t) => {
  const root = site(t, {
    theme: `renderPage: (page, ctx) => ctx.html\`<html lang="de">
      <h1>Start</h1>
      <button><svg role="img" aria-label="Schließen"></svg></button>
      <span id="start-icon" hidden>Zum Anfang</span>
      <a href="#top"><svg role="img" aria-labelledby="start-icon"></svg></a>
      <button><svg role="img"><title>Öffnen</title></svg></button>
      </html>\`,`,
  });
  const result = werft('check', root, '--strict');
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('content check warns when a page ends at or before publication', () => {
  const publish_date = '2028-06-01T12:00:00Z';
  const findings = (unpublish_date) => checkContent({
    site: {}, theme: { blocks: {} },
    sources: [{
      path: 'content/pages/index.json',
      text: JSON.stringify({ title: 'Start', status: 'published', publish_date, unpublish_date }),
    }],
  }).map(({ field, severity }) => [field, severity]);
  for (const end of ['2028-05-01T12:00:00Z', publish_date]) {
    assert.deepEqual(findings(end), [['unpublish_date', 'warning']]);
  }
  assert.deepEqual(findings('2028-07-01T12:00:00Z'), []);
});

test('content check rejects names reserved by form processing', () => {
  const names = ['_redirect', ' _gotcha ', '_x', 'cf-turnstile-response', '', 'user_name'];
  const findings = checkContent({
    site: {}, theme: { blocks: {}, formFields: [] },
    sources: [{
      path: 'content/forms/contact.json',
      text: JSON.stringify({ title: 'Contact', fields: names.map((name) => ({ type: 'text', label: 'Text', name, required: false })) }),
    }],
  });
  assert.deepEqual(findings.map(({ severity, field }) => [severity, field]), names.slice(0, 4).map((_, i) => ['error', `fields[${i}].name`]));
});

test('schema checks the tools a theme adds to the editor', () => {
  const theme = { blocks: {}, tools: [
    { id: 'gut', label: 'Gut', render() {} },
    { id: 'ohne-ansicht', label: 'Ohne Ansicht' },
    { id: 'Falsche Kennung', label: 'X', render() {} },
  ] };
  const findings = checkContent({ site: {}, theme, sources: [] });
  assert.equal(findings.length, 2, JSON.stringify(findings));
  assert.ok(findings.every((f) => f.severity === 'error'));
  assert.match(findings[0].message, /tools\[1\] "ohne-ansicht" needs a render/);
  assert.match(findings[1].message, /tools\[2\] needs an id/);
});
