// The visual editor: which texts of a page it can mark for editing in place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { html } from '../lib/index.js';

// The admin imports `werft`, which its import map points at the copied lib/; here it is lib/.
const lib = new URL('../lib/index.js', import.meta.url).href;
registerHooks({ resolve: (specifier, context, next) => next(specifier === 'werft' ? lib : specifier, context) });
const { pageRenderer, editableOn, textOf, unmark, documentRect } = await import('../admin/visual-map.js');

const theme = {
  blocks: {
    intro: {
      label: 'Intro',
      // The heading also names the anchor; the link's style picks a class.
      render: (s, ctx) => html`<section id="${s.heading.toLowerCase().replace(/[^a-z]+/g, '-')}"><h2>${s.heading}</h2>${ctx.md(s.body)}
        <a class="${s.link.style === 'button' ? 'button' : 'text'}" href="${s.link.url}">${s.link.label}</a></section>`,
    },
  },
  renderPage: (page, ctx) => html`<!doctype html><html><head><title>${page.title}</title></head><body><main>${ctx.blocks(page.sections)}</main>
    <footer>${ctx.settings.footer}</footer></body></html>`,
};
const content = () => ({
  pages: [{ slug: 'index', title: 'Start', sections: [
    { type: 'intro', heading: 'Willkommen', body: 'Ein **Raum** am Wasser.', link: { label: 'Anfragen', url: 'kontakt.html', style: 'button' } },
    { type: 'intro', heading: 'Garten', body: 'Grün.', link: { label: 'Mehr', url: 'garten.html', style: 'text' } },
  ] }],
  posts: [], patterns: [], forms: [], settings: { footer: 'Am Fluss' }, menus: {}, redirects: [],
});

test('every text the theme only shows is marked, and the marked page is the page', () => {
  const result = pageRenderer({ site: {}, theme })(content(), 'index');
  const marked = result.texts.map((t) => `${t.source} ${t.path.join('.')}`);
  for (const path of ['page:index title', 'page:index sections.0.body', 'page:index sections.0.link.label', 'page:index sections.0.link.url', 'settings footer']) {
    assert.ok(marked.includes(path), path);
  }
  // Without its markers the page is exactly what the site publishes, with each section between comments.
  const unmarked = unmark(result.html);
  assert.match(unmarked, /<!--werft-section:0--><section id="willkommen">/);
  assert.match(unmarked, /<!--\/werft-section--><!--werft-section:1--><section id="garten">/);
  assert.match(unmarked, /<a class="button" href="kontakt.html">Anfragen<\/a>/);
});

test('texts the theme compares or turns into names stay unmarked', () => {
  const result = pageRenderer({ site: {}, theme })(content(), 'index');
  const marked = new Set(result.texts.map((t) => t.path.join('.')));
  // A marked heading would change the anchor, a marked style would lose the button class.
  assert.ok(!marked.has('sections.0.heading'));
  assert.ok(!marked.has('sections.0.link.style'));
  assert.ok(result.all.some((t) => t.path.join('.') === 'sections.0.heading'));
});

test('the signed-in role leaves out what it cannot change', () => {
  const result = pageRenderer({ site: {}, theme, editable: (source) => source !== 'settings' })(content(), 'index');
  assert.ok(!result.texts.some((t) => t.source === 'settings'));
  assert.ok(result.texts.some((t) => t.source === 'page:index'));
});

test('on the page, settings and menus follow the role and the fields the theme opens', () => {
  const field = (source, path) => (path[0] === 'phone' ? { name: 'phone' } : null);
  const admin = editableOn({ can: () => true, fieldAt: () => null });
  assert.ok(admin('settings', ['undeclared']) && admin('menus', ['main', 'items', 0, 'label']), 'administrators keep every rendered setting');
  const editor = editableOn({ can: (kind) => ['content', 'post', 'media'].includes(kind), fieldAt: field });
  assert.ok(editor('settings', ['phone']));
  assert.ok(!editor('settings', ['tracking']) && !editor('menus', ['main', 'label']));
  assert.ok(editor('page:index', ['title']));
  // The page's own data goes to the field lookup, so the editor needs not read the entry again.
  const roots = [];
  const theme = { blocks: {}, renderPage: (page, ctx) => ctx.html`<p>${ctx.settings.phone}</p>` };
  pageRenderer({ site: {}, theme, editable: editableOn({ can: () => false, fieldAt: (source, path, root) => roots.push([source, root]) }) })(
    { pages: [{ slug: 'index', sections: [] }], patterns: [], forms: [], settings: { phone: '1' }, menus: {} }, 'index');
  assert.deepEqual(roots, [['settings', { phone: '1' }]]);
});

test('a page without sections opens', () => {
  const data = content();
  delete data.pages[0].sections;
  const result = pageRenderer({ site: {}, theme })(data, 'index');
  assert.match(unmark(result.html), /<main><\/main>/);
});

test('the editor renders placeholders for removed sections on a page and in a shared pattern', () => {
  const data = content();
  data.pages[0].sections.unshift({ type: 'removed', text: 'Keep this text' }, { type: 'pattern', pattern: 'shared' });
  data.patterns.push({ slug: 'shared', sections: [{ type: 'constructor' }] });
  const result = pageRenderer({ site: {}, theme })(data, 'index');
  assert.match(result.html, /<!--werft-section:0--><p class="ve-unknown-section">Dieser Abschnitt wird nicht mehr angezeigt<\/p><!--\/werft-section-->/);
  assert.match(result.html, /<!--werft-section:1--><p class="ve-unknown-section">Dieser Abschnitt wird nicht mehr angezeigt<\/p><!--\/werft-section-->/);
  assert.match(result.html, /<!--werft-section:2--><section id="willkommen">/);
  assert.deepEqual(data.pages[0].sections[0], { type: 'removed', text: 'Keep this text' });
});

test('an emptied text stays marked where the theme still renders its element, and only there', () => {
  const blank = {
    renderPage: (page, ctx) => html`<!doctype html><html><body><main><h1>${page.title}</h1>${page.subtitle ? html`<p class="sub">${page.subtitle}</p>` : ''}<a class="button">${page.button}</a></main></body></html>`,
  };
  const data = { pages: [{ slug: 'index', title: '', subtitle: '', button: '' }], posts: [], patterns: [], forms: [], settings: {}, menus: {}, redirects: [] };
  const result = pageRenderer({ site: {}, theme: blank })(data, 'index');
  const marked = new Set(result.texts.map((t) => t.path.join('.')));
  // The heading and the button keep their element when empty, so they stay editable on the page.
  assert.ok(marked.has('title'));
  assert.ok(marked.has('button'));
  // The theme leaves the subtitle out when it is empty: marking it would add an element.
  assert.ok(!marked.has('subtitle'));
  assert.equal(unmark(result.html), '<!doctype html><html><body><main><h1></h1><a class="button"></a></main></body></html>');
});

test('textOf keeps breaks between lines from contenteditable paste', () => {
  const text = (data) => ({ nodeType: 3, data });
  const element = (localName, ...childNodes) => ({ nodeType: 1, localName, childNodes });
  assert.equal(textOf(element('h2', text('First'), element('div', text('second'), element('br'), text('third')), text('last'))),
    'First\nsecond\nthird\nlast');
  assert.equal(textOf(element('h2', element('div', text('First')), element('div', element('br')), element('div', text('last')))),
    'First\n\nlast');
});

test('documentRect maps elements to document coordinates independent of scroll', () => {
  const element = (left, top, width, height) => ({
    isConnected: true,
    getBoundingClientRect() { return { left, top, width, height, right: left + width, bottom: top + height }; },
  });
  const first = element(20, 120, 400, 180);
  const second = element(10, 300, 360, 40);
  const hidden = element(0, -500, 0, 0);
  const detached = { isConnected: false };
  // At scrollY = 0, overlay host is at (0, 0).
  assert.deepEqual(documentRect([first, second, hidden, detached], { left: 0, top: 0 }), { left: 10, top: 120, width: 410, height: 220 });
  // After scrolling down 250 px, both the elements and the overlay host shift by -250 px; the document rect is unchanged.
  assert.deepEqual(
    documentRect([element(20, 120 - 250, 400, 180), element(10, 300 - 250, 360, 40)], { left: 0, top: -250 }),
    { left: 10, top: 120, width: 410, height: 220 },
  );
  // Without an origin, returns viewport coordinates.
  assert.deepEqual(documentRect([first]), { left: 20, top: 120, width: 400, height: 180 });
  assert.equal(documentRect([hidden, detached], { left: 0, top: 0 }), null);
});
