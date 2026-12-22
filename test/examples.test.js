// The examples "Abschnitt hinzufügen" offers (admin/examples.js): in the language being edited.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sectionExamples } from '../admin/examples.js';

// In the order the repository lists them: content/en/… stands before content/pages/….
const files = new Map(Object.entries({
  'content/en/pages/index.json': { data: { sections: [{ type: 'hero', heading: 'One room' }, { type: 'quote', text: 'Only English' }] } },
  'content/en/patterns/contact.json': { data: { sections: [{ type: 'band', heading: 'Kontakt' }] } },
  'content/fr/pages/index.json': { data: { sections: [{ type: 'hero', heading: 'Une salle' }] } },
  'content/pages/gone.json': { data: null },
  'content/pages/index.json': { data: { sections: [{ type: 'hero', heading: 'Ein Raum', unpublish_date: '2026-01-01', template_slot: 'top' }, { type: 'pattern', pattern: 'contact' }] } },
  'content/patterns/contact.json': { data: { sections: [{ type: 'band', heading: 'Kontakt' }, { type: 'hero', heading: 'Zweiter' }] } },
  'content/events/fest.json': { data: { sections: [{ type: 'poster' }] } },
}));
const DIRS = { de: 'content', en: 'content/en', fr: 'content/fr' };
const of = (order, skip) => Object.fromEntries([...sectionExamples(files, order.map((lang) => ({ lang, dir: DIRS[lang] })), skip)]
  .map(([type, { section, lang }]) => [type, [lang, section.heading ?? section.text]]));

test('each language gets its own examples, whatever order the files come in', () => {
  assert.deepEqual(of(['de', 'en', 'fr']), { hero: ['de', 'Ein Raum'], band: ['de', 'Kontakt'], quote: ['en', 'Only English'] });
  assert.deepEqual(of(['en', 'de', 'fr']).hero, ['en', 'One room']);
});

test('what the language lacks comes from the default language, then from another one, and says so', () => {
  const french = of(['fr', 'de', 'en']);
  assert.deepEqual(french, { hero: ['fr', 'Une salle'], band: ['de', 'Kontakt'], quote: ['en', 'Only English'] });
});

test('an untranslated copy is no example of the language it was copied into', () => {
  assert.deepEqual(of(['en', 'de'], (path) => path === 'content/en/patterns/contact.json').band, ['de', 'Kontakt']);
});

test('an example carries neither its end date nor its place in a template, and the entry keeps both', () => {
  const { section } = sectionExamples(files, [{ lang: 'de', dir: 'content' }]).get('hero');
  assert.deepEqual(section, { type: 'hero', heading: 'Ein Raum' });
  assert.equal(files.get('content/pages/index.json').data.sections[0].template_slot, 'top');
});

test('a site in one language', () => {
  assert.deepEqual([...sectionExamples(files, [{ lang: undefined, dir: 'content' }]).keys()], ['hero', 'band']);
});
