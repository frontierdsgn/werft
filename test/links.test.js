// The editor's link dialog (admin/links.js): what it stores for a phone number, an e-mail address
// and another website, which kind an existing link is, and that every value it stores (pages,
// posts, documents, anchors, tel:, mailto:, https:) is one the build resolves and werft check passes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { build, html, fields, markdown } from '../lib/index.js';
import { schema } from '../lib/schema.js';
import { check } from '../lib/check.js';

// The admin imports `werft` and `werft/content`, which its import map points at the copied lib/;
// here they are lib/.
registerHooks({ resolve: (specifier, context, next) => next(/^werft(\/|$)/.test(specifier)
  ? new URL(`../lib/${specifier === 'werft' ? 'index' : specifier.slice(6)}.js`, import.meta.url).href : specifier, context) });
const { phoneLink, emailLink, webLink, linkKind, linkValue, matchTargets, entryTargets } = await import('../admin/links.js');
const { toMarkdown, storedLinks } = await import('../admin/visual-rich.js');
const { retargetLink, retargetLinks } = await import('../admin/rename.js');

test('a phone number is stored as tel: without spaces or separators', () => {
  const stored = {
    '030 1234567': 'tel:0301234567',
    '+49 30 123 456-7': 'tel:+49301234567',
    '+49 (0)30 1234567': 'tel:+49301234567',
    '0049 30/12 34 56': 'tel:+4930123456',
    '(030) 12.34.56': 'tel:030123456',
    ' tel:+43 1 234 ': 'tel:+431234',
    'tel: +49 30 123': 'tel:+4930123',
    '0049 (0)30 123456': 'tel:+4930123456',
    '00 49 30 123456': 'tel:+4930123456',
  };
  for (const [typed, href] of Object.entries(stored)) assert.equal(phoneLink(typed), href, typed);
  for (const wrong of ['', '12', 'Mo–Fr 030 123', 'javascript:alert(1)', '030 123 ext. 4', '1+2', '+49 30 12345678901234567890']) assert.equal(phoneLink(wrong), null, wrong);
});

test('an e-mail address is stored as mailto:, anything else is refused', () => {
  assert.equal(emailLink(' info@beispiel.de '), 'mailto:info@beispiel.de');
  assert.equal(emailLink('mailto:Anna.Muster+web@mail.beispiel.at'), 'mailto:Anna.Muster+web@mail.beispiel.at');
  for (const wrong of ['', 'info', 'info@beispiel', 'a b@beispiel.de', 'a@b.de, c@d.de', 'info@beispiel.de?subject=x', 'javascript:alert(1)//@x.de']) assert.equal(emailLink(wrong), null, wrong);
});

test('another website is stored with https://; other schemes and site paths are refused', () => {
  const stored = {
    'https://beispiel.de/seite?x=1#y': 'https://beispiel.de/seite?x=1#y',
    'http://beispiel.de': 'http://beispiel.de',
    'www.beispiel.de': 'https://www.beispiel.de',
    'beispiel.de/seite': 'https://beispiel.de/seite',
    'shop.beispiel.co.uk': 'https://shop.beispiel.co.uk',
    '//beispiel.de/x': 'https://beispiel.de/x',
  };
  for (const [typed, href] of Object.entries(stored)) assert.equal(webLink(typed), href, typed);
  for (const wrong of ['', 'javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox', 'file:///etc/passwd',
    'ftp://beispiel.de', 'kontakt.html', 'preise.pdf', 'kontakt/', '#anfrage', 'https://', 'https://bei spiel.de', 'beispiel']) assert.equal(webLink(wrong), null, wrong);
});

test('every address the dialog applies is checked, also one that was there before', () => {
  for (const [kind, unsafe] of [['web', 'javascript:alert(1)'], ['web', 'data:text/html,x'], ['web', 'vbscript:msgbox'], ['web', 'kontakt/'], ['phone', 'javascript:1'], ['email', 'javascript:a@b.de']]) {
    assert.equal(linkValue(kind, unsafe), null, `${kind} ${unsafe}`);
  }
  assert.equal(linkValue('web', 'https://beispiel.de'), 'https://beispiel.de');
  assert.equal(linkValue('phone', 'tel:+4930123'), 'tel:+4930123');
  assert.equal(linkValue('email', 'mailto:a@b.de'), 'mailto:a@b.de');
});

// A stand-in for the browser's elements, as toMarkdown() reads them.
const text = (data) => ({ nodeType: 3, data });
const element = (localName, attributes, ...childNodes) => ({ nodeType: 1, localName, childNodes, getAttribute: (name) => attributes[name] ?? null, querySelector: () => null });

test('rich text keeps a link\'s address and window as written in Markdown', () => {
  const paragraph = (...nodes) => toMarkdown({ childNodes: [element('p', {}, ...nodes)] });
  const kept = {
    'https://example.com/a)b': '[x](<https://example.com/a)b>)',
    'https://example.com/a(b)': '[x](<https://example.com/a(b)>)',
    'assets/files/a b.pdf': '[x](<assets/files/a b.pdf>)',
    'kontakt.html#anfrage': '[x](kontakt.html#anfrage)',
  };
  for (const [href, written] of Object.entries(kept)) {
    const md = paragraph(element('a', { href }, text('x')));
    assert.equal(md, written, href);
    assert.equal(storedLinks(md)[0].href, href, `${href} comes back as written`);
  }
  const blank = paragraph(text('Mehr '), element('a', { href: 'https://beispiel.de/?a=1&b=2', target: '_blank', rel: 'noopener' }, element('strong', {}, text('hier'))));
  assert.equal(blank, 'Mehr <a href="https://beispiel.de/?a=1&amp;b=2" target="_blank" rel="noopener">**hier**</a>');
  assert.equal(markdown(blank), '<p>Mehr <a href="https://beispiel.de/?a=1&amp;b=2" target="_blank" rel="noopener"><strong>hier</strong></a></p>');
  assert.deepEqual(storedLinks(blank), [{ href: 'https://beispiel.de/?a=1&b=2', target: '_blank', rel: 'noopener' }]);
});

test('a new window is only target="_blank" together with rel="noopener"', () => {
  assert.equal(markdown('<a href="https://x.de" target="_blank" rel="noopener">a</a>'), '<p><a href="https://x.de" target="_blank" rel="noopener">a</a></p>');
  for (const partial of ['target="_blank"', 'rel="noopener"', 'target="_top" rel="noopener"', 'target="_blank" rel="opener"', 'target="_blank" rel="noopener" rel="x"']) {
    assert.equal(markdown(`<a href="https://x.de" ${partial}>a</a>`), '<p><a href="https://x.de">a</a></p>', partial);
  }
});

test('on the page, links are edited with the address the content stores', () => {
  assert.deepEqual(storedLinks('[Kontakt](kontakt.html) und [Preise](assets/img/preise.pdf), **[mehr](https://x.de)**'),
    [{ href: 'kontakt.html' }, { href: 'assets/img/preise.pdf' }, { href: 'https://x.de' }]);
});

test('an existing link opens as its kind', () => {
  const targets = [{ kind: 'page', value: 'kontakt.html', label: 'Kontakt' }, { kind: 'page', value: 'termine/fest.html', label: 'Sommerfest' },
    { kind: 'document', value: 'assets/files/preise.pdf', label: 'preise.pdf' }, { kind: 'anchor', value: '#anfrage', label: 'Anfrage' }];
  const kinds = {
    'kontakt.html': 'page', 'termine/fest.html': 'page', 'assets/files/preise.pdf': 'document', '#anfrage': 'anchor', '#fehlt': 'anchor',
    'tel:+49301234567': 'phone', 'MAILTO:info@beispiel.de': 'email', 'https://beispiel.de': 'web', 'kontakt/': 'web', '/alt.html': 'web', '': 'page',
  };
  for (const [href, kind] of Object.entries(kinds)) assert.equal(linkKind(href, targets), kind, href);
  assert.deepEqual(matchTargets(targets, 'SOMMER').map((t) => t.value), ['termine/fest.html'], 'search ignores case');
  assert.deepEqual(matchTargets([{ kind: 'page', value: 'raeume.html', label: 'Räume' }], 'raume').length, 1, 'and accents');
  assert.deepEqual(matchTargets(targets, 'preise pdf').map((t) => t.value), ['assets/files/preise.pdf'], 'every word, in the label or the value');
  assert.equal(matchTargets(targets, '').length, targets.length);
});

test('link fields and menu items are chosen in the link dialog and keep a new window', () => {
  assert.equal(fields.link().fields.find((f) => f.name === 'url').link, true);
  assert.equal(fields.link().fields.find((f) => f.name === 'new_window').widget, 'hidden');
  const theme = { blocks: {}, menus: { main: 'Haupt' }, renderPage: () => html`` };
  const menus = schema({ site: {}, theme }).collections.find((c) => c.name === 'settings').files.find((f) => f.name === 'menus');
  const urlFields = JSON.stringify(menus.fields).match(/"name":"url"[^}]*/g);
  assert.ok(urlFields.length && urlFields.every((f) => f.includes('"link":true')), urlFields.join('\n'));
  assert.equal(JSON.stringify(menus.fields).match(/"name":"new_window"/g)?.length, urlFields.length, 'each menu item keeps its window');
});

const memoryStore = (files) => ({
  list: async (dir) => Object.keys(files).filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)).sort(),
  readText: async (path) => { if (!(path in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files[path]; },
});
const json = (data) => JSON.stringify(data);

const page = (title, more = {}) => json({ title, status: 'published', sections: [], ...more });
const theme = {
  // Links in the content as README shows them: Markdown, and a link field's page or post as
  // href="${link.url}"; a media file outside Markdown through ctx.url().
  blocks: { text: { label: 'Text', fields: [fields.markdown('body', 'Text'), fields.list('links', 'Links', [fields.link()]), fields.string('document', 'Dokument')],
    render: (s, ctx) => html`<section id="anfrage">${ctx.md(s.body)}${(s.links ?? []).map((l) => html`<a href="${l.url}">${l.label}</a>`)}${s.document ? html`<a href="${ctx.url(s.document)}">D</a>` : ''}</section>` } },
  postTypes: [
    { name: 'events', label: 'Termine', singular: 'Termin', fields: [], url: (post) => `termine/${post.slug}.html` },
    { name: 'offers', label: 'Angebote', singular: 'Angebot', fields: [], url: (post) => `angebote/${post.slug}/` },
  ],
  renderPage: (p, ctx) => html`<main>${ctx.blocks(p.sections)}</main>`,
  renderPost: (post, ctx) => html`<main>${ctx.blocks(post.sections)}</main>`,
};
const posts = { events: [{ slug: 'fest', title: 'Fest' }, { slug: 'markt', title: 'Markt' }], offers: [{ slug: 'kurs', title: 'Kurs' }, { slug: 'tour', title: 'Tour' }] };
const pages = [{ slug: 'index', title: 'Start' }, { slug: 'kontakt', title: 'Kontakt' }, { slug: 'preise', title: 'Preise' }];
// The values the dialog offers from where an entry is read, by title.
const offered = (where, data = { pages, posts }) => Object.fromEntries(entryTargets(theme, data, where).map((t) => [t.label, t.value]));
// A section that links every offered target in its text and in link fields.
const section = (values, more = {}) => ({ type: 'text', body: Object.entries(values).map(([label, url]) => `[${label}](${url})`).join(' '), links: Object.entries(values).map(([label, url]) => ({ label, url })), ...more });
const hrefs = (result, path) => [...result.files.find((f) => f.path === path).text.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
const brokenLinks = (result, site = {}) => check({ files: [...result.files.map((f) => ({ path: f.path, size: f.text.length, text: f.text })), { path: 'assets/files/preise.pdf', size: 1 }], site, redirects: result.redirects })
  .findings.filter((f) => f.rule === 'broken-link' || f.rule === 'untranslated-link');

test('pages and posts are offered as the build reads links from where the entry is, only post types with pages', () => {
  assert.deepEqual(offered({ file: 'tagen/preise/index.html' }),
    { Fest: 'termine/fest.html', Kontakt: 'kontakt.html', Kurs: '../../angebote/kurs/', Markt: 'termine/markt.html', Preise: 'preise.html', Start: 'index.html', Tour: '../../angebote/tour/' });
  assert.deepEqual(offered({ from: 'termine/fest.html', file: 'termine/fest/index.html' }),
    { Fest: 'fest.html', Kontakt: '../kontakt.html', Kurs: '../../angebote/kurs/', Markt: 'markt.html', Preise: '../preise.html', Start: '../index.html', Tour: '../../angebote/tour/' }, 'on a post\'s page');
  assert.deepEqual(offered({}), { Fest: 'termine/fest.html', Kontakt: 'kontakt.html', Markt: 'termine/markt.html', Preise: 'preise.html', Start: 'index.html' },
    'a post in folder form only where the entry has one file');
  assert.deepEqual(offered({ prefix: 'en/', postPrefix: { events: '', offers: 'en/' } }).Fest, '../termine/fest.html', 'a language that shows the default language\'s posts');
  assert.deepEqual(Object.keys(Object.fromEntries(entryTargets({ ...theme, renderPost: undefined }, { pages, posts }).map((t) => [t.label]))), ['Kontakt', 'Preise', 'Start'], 'no posts without pages of their own');
});

test('every value the dialog stores leads to its target from a page in a folder and from a post to a post, and werft check passes', async () => {
  const tel = phoneLink('+49 30 1234567');
  const mail = emailLink('info@beispiel.de');
  const web = webLink('www.beispiel.de');
  const other = { PDF: 'assets/files/preise.pdf', Anfrage: '#anfrage', Anrufen: tel, Schreiben: mail, Web: web };
  const files = {
    'content/pages/index.json': page('Start'),
    'content/pages/kontakt.json': page('Kontakt'),
    'content/pages/tagen.json': page('Tagen'),
    'content/pages/preise.json': page('Preise', { parent: 'tagen', sections: [section({ ...offered({ file: 'tagen/preise/index.html' }), ...other }, {
      links: section({ ...offered({ file: 'tagen/preise/index.html' }), ...other, PDF: undefined }).links.filter((l) => l.url), document: 'assets/files/preise.pdf' })] }),
    'content/events/fest.json': json({ title: 'Fest', status: 'published', sections: [section(offered({ from: 'termine/fest.html', file: 'termine/fest/index.html' }))] }),
    'content/events/markt.json': json({ title: 'Markt', status: 'published' }),
    'content/offers/kurs.json': json({ title: 'Kurs', status: 'published', sections: [section(offered({ from: 'angebote/kurs/', file: 'angebote/kurs/index.html' }))] }),
    'content/offers/tour.json': json({ title: 'Tour', status: 'published' }),
    'content/settings/site.json': json({ title: 'Salon' }),
  };
  const result = await build({ site: { mediaDirs: ['assets/files'] }, theme, store: memoryStore(files), now: new Date('2026-06-01'), media: {} });
  const targets = ['../../termine/fest/', '../../kontakt/', '../../angebote/kurs/', '../../termine/markt/', './', '../../', '../../angebote/tour/'];
  const fixed = ['../../assets/files/preise.pdf', '#anfrage', 'tel:+49301234567', 'mailto:info@beispiel.de', 'https://www.beispiel.de'];
  assert.deepEqual(hrefs(result, 'tagen/preise/index.html'), [...targets, ...fixed, ...targets, ...fixed.slice(1), '../../assets/files/preise.pdf'],
    'Markdown and link fields on a page in a folder; a document outside Markdown through ctx.url(), as README says');
  const fromPost = ['./', '../../kontakt/', '../../angebote/kurs/', '../markt/', '../../tagen/preise/', '../../', '../../angebote/tour/'];
  assert.deepEqual(hrefs(result, 'termine/fest/index.html'), [...fromPost, ...fromPost], 'from a post to pages and posts');
  assert.deepEqual(hrefs(result, 'angebote/kurs/index.html').slice(0, 7), ['../../termine/fest/', '../../kontakt/', './', '../../termine/markt/', '../../tagen/preise/', '../../', '../tour/'], 'from a post in folder form');
  assert.deepEqual(brokenLinks(result), []);

  // A page link chosen in the dialog follows the page's rename, in the text and in the field.
  const renamed = retargetLinks(JSON.parse(files['content/events/fest.json']), retargetLink('kontakt', 'anfahrt'));
  assert.ok(renamed.changed);
  assert.match(renamed.data.sections[0].body, /\[Kontakt\]\(\.\.\/anfahrt\.html\)/);
  assert.equal(renamed.data.sections[0].links.find((l) => l.label === 'Kontakt').url, '../anfahrt.html');
});

test('in another language, picked pages lead to its pages and shared posts to the default language\'s', async () => {
  const en = { prefix: 'en/', postPrefix: { events: '', offers: '' }, file: 'en/tagen/preise/index.html' };
  const files = {
    'content/pages/index.json': page('Start'),
    'content/pages/kontakt.json': page('Kontakt'),
    'content/pages/tagen.json': page('Tagen'),
    'content/pages/preise.json': page('Preise', { parent: 'tagen' }),
    'content/en/pages/index.json': page('Home'),
    'content/en/pages/kontakt.json': page('Contact'),
    'content/en/pages/tagen.json': page('Meetings'),
    'content/en/pages/preise.json': page('Prices', { sections: [section(offered(en, { pages: [{ slug: 'kontakt', title: 'Contact' }], posts }))] }),
    'content/events/fest.json': json({ title: 'Fest', status: 'published' }),
    'content/events/markt.json': json({ title: 'Markt', status: 'published' }),
    'content/offers/kurs.json': json({ title: 'Kurs', status: 'published' }),
    'content/offers/tour.json': json({ title: 'Tour', status: 'published' }),
    'content/settings/site.json': json({ title: 'Salon' }),
  };
  const result = await build({ site: { languages: ['de', 'en'], mediaDirs: ['assets/files'] }, theme, store: memoryStore(files), now: new Date('2026-06-01'), media: {} });
  const want = ['../../kontakt/', '../../../termine/fest/', '../../../angebote/kurs/', '../../../termine/markt/', '../../../angebote/tour/'];
  assert.deepEqual(hrefs(result, 'en/tagen/preise/index.html'), [...want, ...want], 'English pages, the posts English shares with German');
  assert.deepEqual(brokenLinks(result, { languages: ['de', 'en'] }), []);
});
