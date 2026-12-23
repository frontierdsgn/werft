// The announcement near the top of a site: fields.announcement() in the theme's settings, switched
// on and off in the editor, and ctx.announcement() in its page frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './admin-imports.js';
import { build, html, fields } from '../lib/index.js';
import { localize } from '../lib/content.js';
import { check } from '../lib/check.js';
import { schema, validateFields, refusedForEditors } from '../lib/schema.js';

const { pageRenderer, unmark } = await import('../admin/visual-map.js');

const memoryStore = (files) => ({
  list: async (dir) => Object.keys(files).filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)).sort(),
  readText: async (path) => { if (!(path in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files[path]; },
});
const json = (data) => JSON.stringify(data);
const theme = {
  blocks: {},
  settingsFields: [fields.announcement({ edit: 'editor' })],
  postType: { name: 'news', label: 'News', singular: 'News', fields: [], url: (post) => `news/${post.slug}.html` },
  renderPage: (page, ctx) => html`<header></header>${ctx.announcement()}<main></main>`,
  renderPost: (post, ctx) => html`<header></header>${ctx.announcement()}<main></main>`,
};
const OFF = '<header></header><main></main>';
const media = { 'assets/img/logo.png': { width: 400, height: 200 } };
const full = {
  enabled: true, heading: 'Sommerfest & mehr', date_line: 'Sonntag, 14. Juni, 15 Uhr', text: 'Mit **Musik** im [Hof](anfahrt.html).',
  image: { src: 'assets/img/logo.png', alt: 'Logo' }, link: { label: 'Zum Programm', url: 'programm.html' },
};
const built = async (announcement, { site = {}, files = {}, use = theme } = {}) => {
  const page = json({ title: 'Seite' });
  const { files: out } = await build({
    site: { mediaDirs: ['assets/img', 'assets/files'], ...site }, theme: use, media,
    store: memoryStore({
      'content/settings/site.json': json({ title: 'Haus', ...(announcement !== undefined && { announcement }) }),
      'content/pages/index.json': page, 'content/pages/programm.json': page, 'content/pages/anfahrt.json': page, 'content/news/neu.json': page, ...files,
    }),
  });
  return Object.fromEntries(out.map((f) => [f.path, f.text]));
};
const hrefs = (page) => [...page.matchAll(/ href="([^"]*)"/g)].map((m) => m[1]);

test('an announcement that is on appears on the page with its image, texts and link', async () => {
  const out = await built(full);
  assert.equal(out['index.html'], '<header></header><aside class="werft-announcement" aria-labelledby="werft-announcement-heading">'
    + '<img src="assets/img/logo.png" alt="Logo" width="400" height="200" loading="eager" decoding="async" class="werft-announcement-image">'
    + '<div class="werft-announcement-body"><h2 class="werft-announcement-heading" id="werft-announcement-heading">Sommerfest &amp; mehr</h2>'
    + '<p class="werft-announcement-date">Sonntag, 14. Juni, 15 Uhr</p>'
    + '<div class="werft-announcement-text"><p>Mit <strong>Musik</strong> im <a href="anfahrt/">Hof</a>.</p></div>'
    + '<p class="werft-announcement-link"><a href="programm/">Zum Programm</a></p></div></aside><main></main>');
});

test('an announcement that is off, missing or empty leaves nothing on the page', async () => {
  const off = [
    undefined, null, {}, 'x', { ...full, enabled: false }, { ...full, enabled: undefined }, { ...full, enabled: 'false' },
    { enabled: true }, { enabled: true, heading: ' ', text: '', image: {}, link: { label: 'Mehr', url: 'programm.html' }, date_line: 'Morgen' },
  ];
  for (const announcement of off) {
    const out = await built(announcement);
    for (const file of ['index.html', 'programm/index.html', 'news/neu/index.html']) assert.equal(out[file], OFF, `${file}: ${json(announcement)}`);
  }
  // A theme with markup of its own around it writes that only while there is an announcement.
  const wrapping = { ...theme, renderPage: (page, ctx) => { const notice = ctx.announcement(); return html`${notice && html`<div class="wrap">${notice}</div>`}<main></main>`; } };
  assert.equal((await built({ ...full, enabled: false }, { use: wrapping }))['index.html'], '<main></main>');
  assert.match((await built(full, { use: wrapping }))['index.html'], /^<div class="wrap"><aside /);
});

test('each part of an announcement may be left out', async () => {
  const heading = (await built({ enabled: true, heading: 'Geschlossen' }))['index.html'];
  assert.equal(heading, '<header></header><aside class="werft-announcement" aria-labelledby="werft-announcement-heading"><div class="werft-announcement-body">'
    + '<h2 class="werft-announcement-heading" id="werft-announcement-heading">Geschlossen</h2></div></aside><main></main>');
  const image = (await built({ enabled: true, image: full.image }))['index.html'];
  assert.match(image, /<aside class="werft-announcement"><img /, 'no heading to name it');
  assert.deepEqual(hrefs((await built({ enabled: true, heading: 'A', link: { label: 'Ohne Adresse' } }))['index.html']), []);
  assert.match((await built({ enabled: true, heading: 'A', link: { url: 'https://example.org/', new_window: true } }))['index.html'],
    /<a href="https:\/\/example\.org\/" target="_blank" rel="noopener">https:\/\/example\.org\/<\/a>/);
  const unsafe = (await built({ enabled: true, heading: '<b>', link: { label: 'X', url: 'javascript:alert(1)' } }))['index.html'];
  assert.ok(!unsafe.includes('javascript:') && !unsafe.includes('<b>'));
  for (const alt of [{ toString: 'x' }, ['x'], 5, null]) assert.match((await built({ enabled: true, image: { ...full.image, alt } }))['index.html'], /<img [^>]*alt=""/, `alternative text ${json(alt)}`);
  const styled = { ...theme, renderPage: (page, ctx) => ctx.announcement({ class: 'notice' }) };
  assert.match((await built(full, { use: styled }))['index.html'], /^<aside class="werft-announcement notice"/);
});

test('werft check accepts an announcement above the main heading and names an image without alternative text', async () => {
  const page = { ...theme, renderPage: (p, ctx) => html`<!doctype html><html lang="de"><body>${ctx.announcement()}<main><h1>${p.title}</h1></main></body></html>` };
  const findings = async (announcement) => {
    const text = (await built(announcement, { use: page }))['index.html'];
    return check({ files: [{ path: 'index.html', size: text.length, text }, ...['assets/img/logo.png', 'programm/index.html', 'anfahrt/index.html'].map((path) => ({ path, size: 1 }))] }).findings.map((f) => f.rule);
  };
  assert.deepEqual(await findings(full), []);
  assert.deepEqual(await findings({ ...full, image: { src: 'assets/img/logo.png' } }), ['empty-alt']);
});

const TEMPLATES = [{ id: 'banner', label: 'Schmales Band' }, { id: 'card', label: 'Karte mit Bild' }, { id: 'plain' }];
const withTemplates = { ...theme, settingsFields: [fields.announcement({ edit: 'editor', templates: TEMPLATES })] };

test('a theme with templates marks the announcement with the chosen one, else the first', async () => {
  const templateIn = async (template) => /<aside class="werft-announcement" data-template="([^"]*)"/.exec((await built({ ...full, template }, { use: withTemplates }))['index.html'])?.[1];
  assert.equal(await templateIn('card'), 'card');
  for (const template of [undefined, '', null, 'gone', 'constructor', 5, ['card']]) assert.equal(await templateIn(template), 'banner', json(template));
  assert.equal((await built({ ...full, template: 'card', enabled: false }, { use: withTemplates }))['index.html'], OFF);

  // The theme's own markup can follow the choice.
  const own = { ...withTemplates, renderPage: (page, ctx) => { const notice = ctx.announcement(); return html`${notice && html`<div class="${notice.template}">${notice}</div>`}`; } };
  assert.match((await built({ ...full, template: 'card' }, { use: own }))['index.html'], /^<div class="card"><aside /);
});

test('a theme without templates offers no choice and ignores a stored one', async () => {
  const plain = await built(full);
  assert.ok(!plain['index.html'].includes('data-template'));
  const stored = await built({ ...full, template: 'card' });
  for (const file of ['index.html', 'programm/index.html', 'news/neu/index.html']) assert.equal(stored[file], plain[file], file);
  assert.deepEqual(fields.announcement({ templates: [] }), fields.announcement());
  assert.ok(!fields.announcement().fields.some((f) => f.name === 'template'));
});

test('the editor chooses among the templates by their labels, the first at first', () => {
  const [announcement] = withTemplates.settingsFields;
  const choice = announcement.fields[1];
  assert.deepEqual([choice.name, choice.widget, choice.default], ['template', 'select', 'banner']);
  assert.deepEqual(choice.options, [{ label: 'Schmales Band', value: 'banner' }, { label: 'Karte mit Bild', value: 'card' }, { label: 'plain', value: 'plain' }]);
  const findings = (template) => {
    const found = [];
    validateFields({ announcement: { ...full, ...(template !== undefined && { template }) } }, [announcement], (path) => found.push(path.join('.')));
    return found;
  };
  assert.deepEqual([undefined, '', 'card'].flatMap(findings), []);
  assert.deepEqual(findings('gone'), ['announcement.template']);
  assert.equal(refusedForEditors({ announcement: full }, { announcement: { ...full, template: 'card' } }, withTemplates.settingsFields), null);
});

test('links in an announcement lead to the same page from every page', async () => {
  for (const [url, home, page, post] of [
    ['programm.html', 'programm/', '../programm/', '../../programm/'],
    ['programm.html?a=1#zeit', 'programm/?a=1#zeit', '../programm/?a=1#zeit', '../../programm/?a=1#zeit'],
    ['programm/', 'programm/', '../programm/', '../../programm/'],
    ['news/neu.html', 'news/neu/', '../news/neu/', './'],
    ['assets/files/plan.pdf', 'assets/files/plan.pdf', '../assets/files/plan.pdf', '../../assets/files/plan.pdf'],
    [' //[ungültig', '//[ungültig', '//[ungültig', '//[ungültig'],
    ['?tag=1', './?tag=1', '../?tag=1', '../../?tag=1'],
    ['#zeit', '#zeit', '#zeit', '#zeit'],
    ['tel:+4930123', 'tel:+4930123', 'tel:+4930123', 'tel:+4930123'],
  ]) {
    const out = await built({ enabled: true, heading: 'A', text: `<a href="${url}">B</a>`, link: { label: 'C', url } });
    assert.deepEqual(['index.html', 'anfahrt/index.html', 'news/neu/index.html'].map((f) => hrefs(out[f])), [[home, home], [page, page], [post, post]], url);
  }
});

test('a relative address in an announcement never turns into one with a scheme', async () => {
  for (const url of ['./javascript:alert(1)', 'x/../javascript:alert(1)', './/javascript:alert(1)', './JavaScript&colon;alert(1)', './data:text/html,x', 'assets/img/../../javascript:alert(1)']) {
    const out = await built({ enabled: true, heading: 'A', text: `[B](${url})`, link: { label: 'C', url } });
    for (const file of ['index.html', 'anfahrt/index.html', 'news/neu/index.html']) {
      assert.equal(hrefs(out[file]).length, 2, `${file}: ${url}`);
      for (const href of hrefs(out[file])) assert.equal(new URL(href.replace(/&(amp|colon);/g, (m, name) => ({ amp: '&', colon: ':' })[name]), 'https://haus.example/a/b/').origin, 'https://haus.example', `${file}: ${url} → ${href}`);
    }
  }
});

test('a language shows its own texts and can switch the announcement off for itself', async () => {
  const page = json({ title: 'Page' });
  const inEnglish = async (announcement, own, urls) => built(announcement, {
    site: { languages: ['de', 'en'], ...(urls && { urls }) },
    files: { 'content/en/pages/index.json': page, 'content/en/pages/programm.json': page, 'content/en/settings/site.json': json(own ? { announcement: own } : {}) },
  });
  const translated = await inEnglish(full, { heading: 'Summer party', text: '[Yard](anfahrt.html)' });
  assert.match(translated['en/index.html'], />Summer party</);
  assert.match(translated['index.html'], />Sommerfest &amp; mehr</);
  assert.deepEqual(hrefs(translated['en/index.html']), ['../anfahrt/', 'programm/'], 'a page English lacks: the German one');
  assert.deepEqual(hrefs((await inEnglish(full, null, 'html'))['en/index.html']), ['../anfahrt.html', 'programm.html']);
  const germanOnly = await inEnglish(full, { enabled: false });
  assert.equal(germanOnly['en/index.html'], OFF);
  assert.notEqual(germanOnly['index.html'], OFF);
  assert.equal((await inEnglish({ ...full, enabled: false }, { heading: 'Summer party' }))['en/index.html'], OFF, 'off in the first language: off in the others');
  // Also where the other language's own file switches it on.
  const on = { ...full, heading: 'Summer party' };
  assert.match((await inEnglish(full, on))['en/index.html'], />Summer party</);
  for (const first of [{ ...full, enabled: false }, { ...full, enabled: undefined }, undefined]) {
    const out = await inEnglish(first, on);
    for (const file of ['index.html', 'programm/index.html', 'news/neu/index.html', 'en/index.html', 'en/programm/index.html']) assert.equal(out[file], OFF, `${file}: ${json(first)}`);
  }
});

test('the editor offers the announcement with a switch that is off at first, to editors where the theme opens it', () => {
  const settings = (role, t = theme) => schema({ site: {}, theme: t, role, editable: role === 'editor' ? ['content'] : undefined })
    .collections.find((c) => c.name === 'settings')?.files.find((f) => f.name === 'site').fields.find((f) => f.name === 'announcement');
  const field = settings('editor');
  assert.deepEqual(field.fields.map((f) => f.name), ['enabled', 'heading', 'date_line', 'text', 'image', 'link']);
  assert.equal(field.fields[0].widget, 'boolean');
  assert.equal(field.fields[0].default, undefined);
  assert.equal(settings('editor', { ...theme, settingsFields: [fields.announcement()] }), undefined, 'administrators only unless opened');

  const findings = [];
  for (const announcement of [undefined, {}, { enabled: false }, full]) validateFields({ announcement }, [field], (path, message) => findings.push(message));
  assert.deepEqual(findings, [], 'nothing has to be filled in');

  const before = { title: 'Haus', announcement: full };
  const after = { title: 'Haus', announcement: { ...full, enabled: false } };
  assert.equal(refusedForEditors(before, after, theme.settingsFields), null);
  assert.deepEqual(refusedForEditors(before, after, [fields.announcement()]), ['Ankündigung oben auf der Website', 'Ankündigung anzeigen']);
});

test('the editor\'s page shows the announcement with its texts to edit in place, and nothing while it is off', () => {
  const draw = (announcement) => pageRenderer({ site: { mediaDirs: ['assets/img'] }, theme, media })(
    { pages: [{ slug: 'index', title: 'Start' }], posts: [], patterns: [], forms: [], menus: {}, settings: { announcement } }, 'index');
  const on = draw(full);
  const marked = on.texts.map((t) => t.path.join('.'));
  assert.ok(['announcement.heading', 'announcement.date_line', 'announcement.text', 'announcement.link.label'].every((path) => marked.includes(path)), marked.join());
  assert.match(unmark(on.html), /<aside class="werft-announcement"/);
  assert.equal(unmark(draw({ ...full, enabled: false }).html), OFF);

  // In another language too: off in the first language is off there, as on the site.
  const english = (enabled) => {
    const site = { mediaDirs: ['assets/img'], languages: ['de', 'en'] };
    const of = (announcement) => ({ pages: [{ slug: 'index', title: 'Start' }], posts: [], patterns: [], forms: [], menus: {}, settings: { announcement } });
    return unmark(pageRenderer({ site, theme, media })(localize({ ...of({ ...full, enabled }), languages: { en: of({ enabled: true }) } }, { site, lang: 'en' }), 'index').html);
  };
  assert.match(english(true), /<aside class="werft-announcement"/);
  assert.equal(english(false), OFF);
});
