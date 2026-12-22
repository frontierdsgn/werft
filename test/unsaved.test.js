// What changed in an entry since it was saved (admin/unsaved.js): the changes in the order of the
// entry, named with the schema's labels, their values in words, word differences, and what the page
// and the panel mark.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schema } from '../lib/schema.js';
import { fields } from '../lib/index.js';
import { setLocale } from '../admin/i18n.js';
import { entryChanges, describeChanges, placeName, valueText, valueLines, wordDiff, markedTargets, formMarks, same, orderedAs } from '../admin/unsaved.js';

setLocale('de');
const theme = {
  blocks: {
    text: { label: 'Text', fields: [fields.string('heading', 'Überschrift'), fields.markdown('body', 'Text')] },
    stations: { label: 'Stationen', fields: [fields.string('heading', 'Überschrift'), fields.list('items', 'Stationen', [fields.string('name', 'Name'), fields.picture()])] },
  },
};
const pages = schema({ site: { name: 'S' }, theme }).collections.find((c) => c.name === 'pages');
const pageFields = (root) => pages.fieldsFor(root);
const describe = (before, after) => describeChanges(entryChanges(before, after), { fields: pageFields, before, after });
const texts = (before, after) => describe(before, after).map((c) => c.text);

const saved = {
  title: 'Willkommen',
  status: 'published',
  sections: [
    { type: 'text', heading: 'Hallo', body: 'Ein **kurzer** Text.' },
    { type: 'stations', heading: 'Weg', items: [
      { name: 'Anleger', image: { src: '/assets/img/a.jpg', alt: 'Steg', caption: 'Der Steg' } },
      { name: 'Brücke', image: { src: '/assets/img/b.jpg', alt: 'Brücke' } },
    ] },
    { type: 'text', heading: 'Kontakt', body: 'Rufen Sie an.' },
  ],
};
const edit = (fn) => { const copy = structuredClone(saved); fn(copy); return copy; };

test('nothing changed: no changes, also when only empty fields and `false`s differ', () => {
  assert.deepEqual(entryChanges(saved, structuredClone(saved)), []);
  const padded = edit((p) => { p.seo = { title: '', noindex: false }; p.sections[0].hidden = false; p.sections[2].body_extra = ''; });
  assert.deepEqual(entryChanges(saved, padded), []);
});

test('a changed field is named with the labels of its place', () => {
  assert.deepEqual(texts(saved, edit((p) => { p.title = 'Hallo'; })), ['Titel']);
  const caption = edit((p) => { p.sections[1].items[1].image.caption = 'Über den Kanal'; });
  assert.deepEqual(texts(saved, caption), ['Abschnitte › 2. Stationen › Stationen › 2. Eintrag › Bild › Bildunterschrift']);
  const [change] = describe(saved, caption);
  assert.deepEqual(change.path, ['sections', 1, 'items', 1, 'image', 'caption']);
  assert.equal(change.before, undefined);
  assert.equal(change.after, 'Über den Kanal');
  assert.equal(change.field.label, 'Bildunterschrift');
  assert.deepEqual(texts(saved, edit((p) => { p.seo = { title: 'Start' }; })), ['Suchmaschinen (SEO) › Titel im Browser und in Suchmaschinen']);
});

test('sections added, removed and moved are named so, in the order of the page', () => {
  const added = edit((p) => p.sections.splice(1, 0, { type: 'text', heading: 'Neu' }));
  assert.deepEqual(texts(saved, added), ['Hinzugefügt: Abschnitte › 2. Text']);
  const removed = edit((p) => p.sections.splice(1, 1));
  assert.deepEqual(texts(saved, removed), ['Entfernt: Abschnitte › 2. Stationen']);
  assert.deepEqual(describe(saved, removed)[0].path, ['sections', 1], 'a removed entry keeps its old place');
  const moved = edit((p) => p.sections.push(p.sections.shift()));
  assert.deepEqual(texts(saved, moved), ['Verschoben: Abschnitte › 3. Text (vorher an 1. Stelle)']);
});

test('an edited section is followed when sections before it are removed or added', () => {
  const next = edit((p) => { p.sections.splice(0, 1); p.sections[1].heading = 'Kontakt und Anfahrt'; p.sections.unshift({ type: 'stations', heading: 'Neu' }); });
  assert.deepEqual(texts(saved, next), [
    'Entfernt: Abschnitte › 1. Text',
    'Hinzugefügt: Abschnitte › 1. Stationen',
    'Abschnitte › 3. Text › Überschrift',
  ]);
  // A section of another type is never taken for the edited one.
  const replaced = edit((p) => { p.sections[2] = { type: 'stations', heading: 'Kontakt' }; });
  assert.deepEqual(texts(saved, replaced), ['Entfernt: Abschnitte › 3. Text', 'Hinzugefügt: Abschnitte › 3. Stationen']);
  // Moved and changed: both are said.
  const both = edit((p) => { const [first] = p.sections.splice(0, 1); first.heading = 'Hallo!'; p.sections.push(first); });
  assert.deepEqual(texts(saved, both), ['Verschoben: Abschnitte › 3. Text (vorher an 1. Stelle)', 'Abschnitte › 3. Text › Überschrift']);
  // Two sections that swap places while both are edited are still the same two sections.
  const swapped = edit((p) => { p.sections = [p.sections[1], p.sections[0]]; p.sections[0].heading = 'Unser Weg'; p.sections[1].heading = 'Hallo!'; });
  assert.deepEqual(texts({ ...saved, sections: saved.sections.slice(0, 2) }, swapped), [
    'Abschnitte › 1. Stationen › Überschrift', 'Verschoben: Abschnitte › 2. Text (vorher an 1. Stelle)', 'Abschnitte › 2. Text › Überschrift',
  ]);
  // Also when the change is deeper inside a section (an image's caption).
  const pictures = { sections: [{ type: 'text', heading: 'A', body: 'B' }, { type: 'picture', image: { src: 'a.jpg', alt: 'Steg', caption: 'Alt' } }] };
  const pictureTheme = { blocks: { ...theme.blocks, picture: { label: 'Bild', fields: [fields.picture('image', 'Bild')] } } };
  const pictureFields = (root) => schema({ site: {}, theme: pictureTheme }).collections.find((c) => c.name === 'pages').fieldsFor(root);
  const reordered = { sections: [{ type: 'picture', image: { src: 'a.jpg', alt: 'Steg', caption: 'Neu' } }, { type: 'text', heading: 'C', body: 'B' }] };
  assert.deepEqual(describeChanges(entryChanges(pictures, reordered), { fields: pictureFields, before: pictures, after: reordered }).map((c) => c.text), [
    'Abschnitte › 1. Bild › Bild › Bildunterschrift', 'Verschoben: Abschnitte › 2. Text (vorher an 1. Stelle)', 'Abschnitte › 2. Text › Überschrift',
  ]);
});

test('fields the editor does not show are left out, a section of an unknown type is named by its type', () => {
  const before = { ...saved, template: 'a' };
  assert.deepEqual(texts(saved, before), []);
  const unknown = edit((p) => { p.sections.push({ type: 'gallery', heading: 'Bilder' }); });
  assert.deepEqual(texts(saved, unknown), ['Hinzugefügt: Abschnitte › 4. gallery']);
});

test('settings, menus and other entries are named the same way', () => {
  const menus = schema({ site: {}, theme: { blocks: {}, menus: { main: 'Hauptmenü' } } }).collections.find((c) => c.name === 'settings').files.find((f) => f.name === 'menus');
  const before = { main: { items: [{ label: 'Start', url: 'index.html' }, { label: 'Kontakt', url: 'kontakt.html' }] } };
  const after = { main: { items: [{ label: 'Start', url: 'index.html' }, { label: 'Anfahrt', url: 'kontakt.html' }] } };
  const changes = describeChanges(entryChanges(before, after), { fields: () => menus.fields, before, after });
  assert.deepEqual(changes.map((c) => c.text), ['Hauptmenü › Einträge › 2. Eintrag › Text']);
  assert.deepEqual(placeName([], ['unbekannt', 0], {}), ['unbekannt', '1. Eintrag'], 'a field the schema lacks is named by its key');
  // Lists of plain values: a changed value is a change of its entry.
  const tags = describeChanges(entryChanges({ tags: ['a', 'b'] }, { tags: ['a', 'c'] }), { fields: () => [fields.list('tags', 'Schlagwörter', fields.string('tag', 'Wort'))], before: {}, after: {} });
  assert.deepEqual(tags.map((c) => [c.text, c.before, c.after]), [['Schlagwörter › 2. Eintrag', 'b', 'c']]);
});

test('values in words: yes and no, empty, an option\'s label, a section as its filled fields', () => {
  const status = pages.fields.find((f) => f.name === 'status');
  assert.equal(valueText('draft', status), 'Entwurf');
  assert.equal(valueText(undefined, { widget: 'boolean' }), 'Nein');
  assert.equal(valueText(true, null), 'Ja');
  assert.equal(valueText('', { widget: 'string' }), '(leer)');
  assert.equal(valueText(['a', 'b'], null), 'a, b');
  const section = pages.fields.find((f) => f.name === 'sections').types.find((ty) => ty.name === 'stations');
  assert.deepEqual(valueLines(saved.sections[1], section).map((l) => `${l.label}: ${l.text}`), [
    'Überschrift: Weg',
    'Stationen › 1. Eintrag › Name: Anleger',
    'Stationen › 1. Eintrag › Bild › Datei: /assets/img/a.jpg',
    'Stationen › 1. Eintrag › Bild › Alternativtext: Steg',
    'Stationen › 1. Eintrag › Bild › Bildunterschrift: Der Steg',
    'Stationen › 2. Eintrag › Name: Brücke',
    'Stationen › 2. Eintrag › Bild › Datei: /assets/img/b.jpg',
    'Stationen › 2. Eintrag › Bild › Alternativtext: Brücke',
  ]);
});

test('word differences mark the removed and the new words on each side, spaces aside', () => {
  assert.deepEqual(wordDiff('Rufen Sie uns an.', 'Rufen Sie gern bei uns an.'), {
    before: [[false, 'Rufen Sie uns an.']],
    after: [[false, 'Rufen Sie '], [true, 'gern bei '], [false, 'uns an.']],
  });
  assert.deepEqual(wordDiff('Start', 'Start und Willkommen'), { before: [[false, 'Start']], after: [[false, 'Start '], [true, 'und Willkommen']] });
  assert.deepEqual(wordDiff('Beispielbild – ersetzbar.', 'Ein neues Beispielbild, ersetzbar.'), {
    before: [[true, 'Beispielbild – '], [false, 'ersetzbar.']],
    after: [[true, 'Ein neues Beispielbild, '], [false, 'ersetzbar.']],
  });
  assert.deepEqual(wordDiff(undefined, 'neu'), { before: [], after: [[true, 'neu']] });
  assert.deepEqual(wordDiff('gleich', 'gleich'), { before: [[false, 'gleich']], after: [[false, 'gleich']] });
});

test('the page marks the changed text, else the list entry or section around it', () => {
  const targets = [
    { path: ['sections', 0] }, { path: ['sections', 0, 'heading'] },
    { path: ['sections', 1] }, { path: ['sections', 1, 'items', 0] }, { path: ['sections', 1, 'items', 0, 'name'] }, { path: ['sections', 1, 'items', 1] },
    { path: ['sections', 2] },
  ];
  const marked = (after) => [...markedTargets(targets, entryChanges(saved, after))].map((i) => targets[i].path.join('.')).sort();
  assert.deepEqual(marked(edit((p) => { p.sections[0].heading = 'Hi'; })), ['sections.0.heading']);
  assert.deepEqual(marked(edit((p) => { p.sections[0].body = 'Neu'; })), ['sections.0'], 'a field without a place on the page: its section');
  assert.deepEqual(marked(edit((p) => { p.sections[1].items[0].image.alt = 'Holz'; })), ['sections.1.items.0']);
  assert.deepEqual(marked(edit((p) => { p.sections[1].items.splice(0, 1); })), ['sections.1'], 'a removed entry: what held it');
  assert.deepEqual(marked(edit((p) => { p.sections.push(p.sections.shift()); })), ['sections.2'], 'a moved section, not its texts');
  assert.deepEqual(marked(saved), []);
});

test('the panel marks changed fields and the list entries holding them', () => {
  const { fields: changed, items } = formMarks(entryChanges(saved, edit((p) => { p.title = 'X'; p.sections[1].items[1].name = 'Steg'; p.sections[1].items.splice(0, 1); })));
  assert.deepEqual([...changed].sort(), ['["sections",1,"items",0,"name"]', '["sections",1,"items"]', '["title"]']);
  assert.deepEqual([...items].sort(), ['["sections",1,"items",0]', '["sections",1]']);
});

test('the order of fields is no difference, everything else is', () => {
  assert.ok(same({ a: 1, b: { c: [1, { d: 2, e: 3 }] } }, { b: { c: [1, { e: 3, d: 2 }] }, a: 1 }));
  assert.ok(same({ a: 1 }, { a: 1, b: undefined }), 'as JSON writes it');
  for (const [a, b] of [[{ a: 1 }, { a: 1, b: '' }], [{ a: 1, b: null }, { a: 1 }], [[1, 2], [2, 1]], [{}, []], [{ a: undefined, b: 1 }, { a: 1, b: undefined }], [null, {}], ['1', 1], [{ 0: 'a' }, ['a']]]) {
    assert.ok(!same(a, b) && !same(b, a), JSON.stringify([a, b]));
  }
});

test('a text emptied and typed again leaves the file as it was, and an edit beside it changes one line', () => {
  const again = edit((p) => { const { heading } = p.sections[0]; delete p.sections[0].heading; p.sections[0].heading = heading; });
  assert.notEqual(JSON.stringify(again), JSON.stringify(saved));
  assert.ok(same(again, saved));
  assert.equal(JSON.stringify(orderedAs(saved, again)), JSON.stringify(saved));
  // The same section also moved, with another text changed and a field added.
  const more = structuredClone(again);
  more.sections.reverse();
  more.sections[2].body = 'Neu.';
  more.sections[2].note = 'dazu';
  assert.deepEqual(Object.keys(orderedAs(saved, more).sections[2]), ['type', 'heading', 'body', 'note']);
});

test('ordering a file changes nothing but the order of its fields', () => {
  let seed = 7;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const value = (depth) => {
    const kind = random(depth > 2 ? 3 : 5);
    if (kind < 3) return ['', 'text', null, true, 3][random(5)];
    if (kind === 3) return Array.from({ length: random(4) }, () => value(depth + 1));
    return Object.fromEntries(Array.from({ length: random(5) }, () => ['abcdefg'[random(7)], value(depth + 1)]));
  };
  const shuffled = (v) => (Array.isArray(v) ? v.map(shuffled) : v && typeof v === 'object'
    ? Object.fromEntries(Object.entries(v).map((e) => [random(1000), e]).sort((x, y) => x[0] - y[0]).map(([, [k, x]]) => [k, shuffled(x)])) : v);
  // The plain reference: both written with their fields sorted.
  const sorted = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([m], [n]) => (m < n ? -1 : 1))) : x));
  for (let i = 0; i < 3000; i++) {
    const before = value(0), after = random(2) ? shuffled(before) : value(0);
    assert.equal(same(before, after), sorted(before) === sorted(after), `${JSON.stringify(before)} ${JSON.stringify(after)}`);
    const kept = JSON.stringify(after);
    assert.equal(sorted(orderedAs(before, after)), sorted(after));
    assert.equal(JSON.stringify(after), kept, 'the entry itself is left alone');
    assert.equal(JSON.stringify(orderedAs(after, after)), kept);
  }
});
