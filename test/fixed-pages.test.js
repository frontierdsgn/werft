// The theme's `fixedPages`: editors change what the sections of a page hold, nothing else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { denial } from '../gateway/roles.js';
import { gatewaySite } from '../gateway/core.js';
import { schema, withinFixedPage, allowsSection, canShiftSections, isFixedSection } from '../lib/schema.js';
import { fields } from '../lib/index.js';
import { replaceEverywhere } from '../lib/images.js';

const theme = {
  fixedPages: true, renderPage() {},
  blocks: {
    text: { label: 'Text', fields: [fields.string('heading', 'Überschrift'), fields.list('items', 'Liste', [fields.string('name', 'Name')])] },
    lines: { label: 'Linien', fields: [] },
  },
};
const config = { contentDir: 'content', mediaDirs: ['img'], languages: ['de', 'en'] };
const site = gatewaySite(config, theme);
const editor = { email: 'e@test', role: 'editor' };
const admin = { email: 'a@test', role: 'administrator' };
const path = 'content/pages/index.json';
const before = { title: 'Start', status: 'published', template: 'start', sections: [
  { type: 'text', template_slot: 0, heading: 'Alt', items: [{ name: 'a' }] }, { type: 'lines', template_slot: 1 }] };
const change = (edit, more = {}) => {
  const after = structuredClone(before);
  edit(after);
  return { operation: 'update', path, before: JSON.stringify(before), text: JSON.stringify(after), ...more };
};

test('an editor changes the fields of the sections', () => {
  for (const edit of [
    (p) => { p.sections[0].heading = 'Neu'; }, (p) => { delete p.sections[0].heading; },
    (p) => { p.sections[0].items.push({ name: 'b' }); }, (p) => { p.sections[0].items = []; }, () => {},
  ]) assert.equal(denial(editor, change(edit), site), null);
  assert.equal(denial(editor, change((p) => { p.sections[0].heading = 'New'; }, { path: 'content/en/pages/index.json' }), site), null);
});

test('an editor changes nothing else of a page, an administrator does', () => {
  const refused = [
    (p) => { p.title = 'Neu'; }, (p) => { p.status = 'draft'; }, (p) => { delete p.status; }, (p) => { p.seo = { title: 'x' }; },
    (p) => { p.template = 'other'; }, (p) => { p.sections.reverse(); }, (p) => { p.sections.pop(); }, (p) => { delete p.sections; },
    (p) => { p.sections.push({ type: 'text' }); }, (p) => { p.sections[1].type = 'text'; }, (p) => { p.sections[0].template_slot = 5; },
    (p) => { p.sections[0].unpublish_date = '2026-01-01'; }, (p) => { p.sections[1].heading = 'x'; }, (p) => { p.sections[0] = null; },
    (p) => { p.sections = {}; },
  ];
  for (const edit of refused) {
    assert.equal(denial(editor, change(edit), site), 'denied.pageFrame', String(edit));
    assert.equal(denial(admin, change(edit), site), null);
  }
  assert.equal(denial(editor, { ...change(() => {}), text: '{' }, site), 'denied.pageFrame');
  assert.equal(denial(editor, { ...change(() => {}), before: '{' }, site), 'denied.pageFrame');
});

test('pages, patterns and forms are added, deleted and renamed by administrators', () => {
  for (const c of [{ operation: 'create', path: 'content/pages/neu.json', text: '{}' }, { operation: 'delete', path, before: '{}' },
    { operation: 'create', path: 'content/en/pages/index.json', text: '{}' }, { operation: 'update', path, text: '{}' },
    { operation: 'update', path: 'content/patterns/a.json', before: '{}', text: '{}' }, { operation: 'update', path: 'content/forms/a.json', before: '{}', text: '{}' }]) {
    assert.equal(denial(editor, c, site), 'denied.adminsOnly', JSON.stringify(c));
    assert.equal(denial(admin, c, site), null);
  }
  assert.equal(denial(editor, { operation: 'create', path: 'img/a.webp' }, site), null, 'media stays open');
  assert.equal(denial(editor, { operation: 'create', path: 'content/pages/neu.json', text: '{}' }, gatewaySite(config, { ...theme, fixedPages: undefined })), null, 'only where the theme asks for it');
});

test('the editor offers the sections as they are', () => {
  const options = { site: config, theme, editable: ['content', 'post', 'media'] };
  const { collections } = schema({ ...options, role: 'editor' });
  assert.deepEqual(collections.map((c) => c.name), ['pages']);
  const [sections, ...others] = collections[0].fieldsFor(before);
  assert.equal(others.length, 0);
  assert.ok(isFixedSection(sections, before.sections[0]));
  assert.ok(!allowsSection(sections, 'text') && !canShiftSections(sections, before.sections, 0, 1));
  assert.deepEqual(sections.types.find((t) => t.name === 'lines').fields, []);
  assert.deepEqual(sections.types.find((t) => t.name === 'pattern').fields, []);
  assert.ok(schema({ ...options, role: 'administrator' }).collections.find((c) => c.name === 'pages').fieldsFor(before).length > 1);
});

test('replacing a picture everywhere stays within what the editor may change', () => {
  const [from, to] = ['img/a.webp', 'img/b.webp'];
  const page = { ...before, seo: { image: from }, sections: [{ type: 'text', heading: from }, before.sections[1]] };
  const entries = [['content/pages/index.json', page], ['content/pages/lines.json', { sections: [{ type: 'lines', image: from }] }],
    ['content/patterns/a.json', { sections: [{ type: 'text', heading: from }] }], ['content/forms/a.json', { image: from }], ['content/posts/a.json', { image: from }]];
  const replace = (list) => replaceEverywhere(list, from, to, { allow: (p, data, next) => withinFixedPage(p.split('/').at(-2), data, next, site.fixedPages) });
  const { changed, left } = replace(entries);
  assert.ok(left, 'the old file stays');
  assert.deepEqual(changed.map(([p]) => p), ['content/pages/index.json', 'content/posts/a.json']);
  const next = changed[0][1];
  assert.deepEqual([next.sections[0].heading, next.seo.image], [to, from]);
  assert.equal(denial(editor, { operation: 'update', path, before: JSON.stringify(page), text: JSON.stringify(next) }, site), null);
  assert.equal(replace([['content/pages/index.json', { ...page, seo: undefined }]]).left, false);
});
