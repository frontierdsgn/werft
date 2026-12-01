// The admin: the schema derived from the site and theme, and the comparison of versions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schema } from '../lib/schema.js';
import { fields } from '../lib/index.js';
import { versionDiff } from '../admin/diff.js';

test('a theme without menus gets no menu settings', () => {
  // The editor would offer an empty "Menüs" form.
  const files = (theme) => schema({ site: { name: 'S' }, theme }).collections.find((c) => c.name === 'settings').files.map((f) => f.name);
  assert.deepEqual(files({ blocks: {} }), ['site', 'redirects']);
  assert.deepEqual(files({ blocks: {}, menus: { main: 'Hauptmenü' } }), ['site', 'menus', 'redirects']);
});

test('menu settings offer sub-items up to the depth each location allows', () => {
  const theme = { blocks: {}, menus: { main: 'Hauptmenü', footer: { label: 'Fußmenü', depth: 2 }, legal: { label: 'Rechtliches', depth: 0 } } };
  const { fields } = schema({ site: {}, theme }).collections.find((c) => c.name === 'settings').files.find((f) => f.name === 'menus');
  const levels = (location) => {
    const labels = [];
    for (let items = location.fields.find((f) => f.name === 'items'); items; items = items.fields.find((f) => f.name === 'items')) {
      assert.equal(items.widget, 'list');
      assert.equal(items.required, false);
      assert.deepEqual(items.fields.slice(0, 2).map((f) => f.name), ['label', 'url']);
      labels.push(items.label);
    }
    return labels;
  };
  assert.deepEqual(fields.map((f) => f.label), ['Hauptmenü', 'Fußmenü', 'Rechtliches']);
  assert.deepEqual(fields.map(levels), [['Einträge', 'Unterpunkte'], ['Einträge', 'Unterpunkte', 'Unterpunkte'], ['Einträge']]);
});

test('the status field offers only the statuses the user may save', () => {
  // A contributor who picks "Veröffentlicht" is refused by the gateway after filling in the form.
  const theme = { blocks: {}, postType: { name: 'events', label: 'E', singular: 'E', fields: [] } };
  const options = (statuses) => schema({ site: { name: 'S' }, theme, editable: ['post'], statuses })
    .collections.find((c) => c.name === 'events').fields.find((f) => f.name === 'status').options.map((o) => o.value);
  assert.deepEqual(options(['draft', 'pending']), ['draft', 'pending']);
  assert.deepEqual(options(undefined), ['draft', 'pending', 'published']);
});

test('versions are compared by content, not by key order or unset booleans', () => {
  // Older saves wrote keys in another order and added "noindex": false; neither is a change.
  const before = '{\n  "title": "Kontakt",\n  "seo": { "description": "Adresse" },\n  "status": "published"\n}\n';
  const after = '{\n  "title": "Kontakt neu",\n  "status": "published",\n  "seo": {\n    "description": "Adresse",\n    "noindex": false\n  }\n}\n';
  const changes = versionDiff(before, after).filter(([kind]) => kind !== ' ');
  assert.deepEqual(changes, [['-', '  "title": "Kontakt",'], ['+', '  "title": "Kontakt neu",']]);
  assert.equal(versionDiff(after, after.replace('"noindex": false', '"noindex": true')).filter(([kind]) => kind !== ' ').length, 2, 'a boolean set to true is a change');
});

test('editors see only the settings and menus the theme opens to them', () => {
  const theme = {
    blocks: {},
    menus: { main: { label: 'Hauptmenü', edit: 'editor' }, footer: 'Fußmenü' },
    settingsFields: [
      fields.string('title', 'Titel', { edit: 'editor' }),
      fields.string('phone', 'Telefon', { edit: 'editor' }),
      fields.string('tracking', 'Statistik-Code', { show: 'administrator' }),
      fields.object('footer', 'Fußzeile', [fields.string('text', 'Text', { edit: 'editor' }), fields.string('code', 'Code')]),
      fields.organization({ edit: 'editor' }),
      fields.list('links', 'Links', [fields.string('url', 'Adresse', { show: 'administrator' })], { edit: 'editor' }),
    ],
  };
  const files = (role, editable) => schema({ site: { name: 'S' }, theme, role, editable }).collections.find((c) => c.name === 'settings')?.files;
  const names = (list) => list.map((f) => (f.fields ? `${f.name}(${names(f.fields)})` : f.name)).join(' ');
  const editor = files('editor', ['content', 'post', 'media']);
  assert.deepEqual(editor.map((f) => f.name), ['site', 'menus'], 'no redirects');
  const [site, menus] = editor.map((f) => f.fields);
  assert.equal(names(site.filter((f) => f.name !== 'organization')), 'title phone footer(text)', 'a list with a field kept for administrators stays theirs');
  assert.ok(site.find((f) => f.name === 'organization').fields.some((f) => f.name === 'phone'));
  assert.deepEqual(menus.map((f) => [f.name, f.label]), [['main', 'Hauptmenü']]);
  const admin = files('administrator', undefined);
  assert.ok(['title', 'tracking', 'links'].every((name) => admin[0].fields.some((f) => f.name === name)), 'administrators see everything');
  assert.deepEqual(admin[0].fields.filter((f) => f.name === 'title').map((f) => f.label), ['Titel']);
  assert.deepEqual(admin[1].fields.map((f) => f.label), ['Hauptmenü', 'Fußmenü']);
  assert.equal(files('author', ['post']), undefined, 'other roles see no settings');
  assert.equal(schema({ site: { name: 'S' }, theme: { blocks: {}, menus: { main: 'Hauptmenü' }, settingsFields: [fields.string('phone', 'Telefon')] }, role: 'editor', editable: ['content'] }).collections.find((c) => c.name === 'settings'), undefined, 'a theme that opens nothing shows editors no settings');
});
