// The editor's link dialog (admin/links.js): what it stores for a phone number, an e-mail address
// and another website, which kind an existing link is, and that every value it stores (pages,
// posts, documents, anchors, tel:, mailto:, https:) is one the build resolves and werft check passes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, html, fields } from '../lib/index.js';
import { schema } from '../lib/schema.js';
import { check } from '../lib/check.js';
import { phoneLink, emailLink, webLink, linkKind, matchTargets } from '../admin/links.js';
import { retargetLink, retargetLinks } from '../admin/rename.js';

test('a phone number is stored as tel: without spaces or separators', () => {
  const stored = {
    '030 1234567': 'tel:0301234567',
    '+49 30 123 456-7': 'tel:+49301234567',
    '+49 (0)30 1234567': 'tel:+49301234567',
    '0049 30/12 34 56': 'tel:+4930123456',
    '(030) 12.34.56': 'tel:030123456',
    ' tel:+43 1 234 ': 'tel:+431234',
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

test('link fields and menu items are chosen in the link dialog', () => {
  assert.equal(fields.link().fields.find((f) => f.name === 'url').link, true);
  const theme = { blocks: {}, menus: { main: 'Haupt' }, renderPage: () => html`` };
  const menus = schema({ site: {}, theme }).collections.find((c) => c.name === 'settings').files.find((f) => f.name === 'menus');
  const urlFields = JSON.stringify(menus.fields).match(/"name":"url"[^}]*/g);
  assert.ok(urlFields.length && urlFields.every((f) => f.includes('"link":true')), urlFields.join('\n'));
});

const memoryStore = (files) => ({
  list: async (dir) => Object.keys(files).filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)).sort(),
  readText: async (path) => { if (!(path in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files[path]; },
});
const json = (data) => JSON.stringify(data);

test('every value the dialog stores leads to its target from a page in a folder, and werft check passes', async () => {
  const tel = phoneLink('+49 30 1234567');
  const mail = emailLink('info@beispiel.de');
  const web = webLink('www.beispiel.de');
  const body = `[Kontakt](kontakt.html) [Fest](termine/fest.html) [Preise](assets/files/preise.pdf) [Anfrage](#anfrage) [Anrufen](${tel}) [Schreiben](${mail}) [Web](${web})`;
  const links = ['kontakt.html', 'termine/fest.html', 'assets/files/preise.pdf', '#anfrage', tel, mail, web].map((url) => ({ label: url, url }));
  const files = {
    'content/pages/index.json': json({ title: 'Start', status: 'published', sections: [] }),
    'content/pages/kontakt.json': json({ title: 'Kontakt', status: 'published', sections: [] }),
    'content/pages/tagen.json': json({ title: 'Tagen', status: 'published', sections: [] }),
    'content/pages/preise.json': json({ title: 'Preise', status: 'published', parent: 'tagen', sections: [{ type: 'text', body, links }] }),
    'content/events/fest.json': json({ title: 'Fest', status: 'published' }),
    'content/settings/site.json': json({ title: 'Salon' }),
  };
  const theme = {
    blocks: { text: { label: 'Text', fields: [fields.markdown('body', 'Text'), fields.list('links', 'Links', [fields.link()])],
      render: (s, ctx) => html`<section id="anfrage">${ctx.md(s.body)}${s.links.map((l) => html`<a href="${ctx.url(l.url)}">${l.label}</a>`)}</section>` } },
    postType: { name: 'events', label: 'Termine', singular: 'Termin', fields: [], url: (post) => `termine/${post.slug}.html` },
    renderPage: (p, ctx) => html`${ctx.blocks(p.sections)}`,
    renderPost: (post) => html`<h1>${post.title}</h1>`,
  };
  const result = await build({ site: { mediaDirs: ['assets/files'] }, theme, store: memoryStore(files), now: new Date('2026-06-01'), media: {} });
  const page = result.files.find((f) => f.path === 'tagen/preise/index.html').text;
  const hrefs = [...page.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
  const expected = ['../../kontakt/', '../../termine/fest/', '../../assets/files/preise.pdf', '#anfrage', 'tel:+49301234567', 'mailto:info@beispiel.de', 'https://www.beispiel.de'];
  assert.deepEqual(hrefs, [...expected, ...expected], 'rich text and link fields');
  const { findings } = check({ files: [...result.files.map((f) => ({ path: f.path, size: f.text.length, text: f.text })), { path: 'assets/files/preise.pdf', size: 1 }], redirects: result.redirects });
  assert.deepEqual(findings.filter((f) => f.rule === 'broken-link'), []);

  // A page link chosen in the dialog follows the page's rename, in the text and in the field.
  const renamed = retargetLinks(JSON.parse(files['content/pages/preise.json']), retargetLink('kontakt', 'anfahrt'));
  assert.ok(renamed.changed);
  assert.match(renamed.data.sections[0].body, /^\[Kontakt\]\(anfahrt\.html\) \[Fest\]/);
  assert.equal(renamed.data.sections[0].links[0].url, 'anfahrt.html');
});
