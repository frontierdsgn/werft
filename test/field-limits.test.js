// Field limits: theme field options, native RegExp patterns, visible character counting,
// ISO date bounds, broken theme limits, editor limit helpers (both locales), and `werft check`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';
import { fields } from '../lib/index.js';
import { validateField, validateFields, schemaForContent, visibleLength, fieldLimits, allowsSection, canShiftSections } from '../lib/schema.js';
import { checkContent } from '../lib/check.js';
import { setLocale } from '../admin/i18n.js';
import { lengthStatus, listStatus, fieldIssues, collectSaveErrors, saveBlockedMessage } from '../admin/limits.js';

const cli = fileURLToPath(new URL('../bin/werft.js', import.meta.url));
const werft = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });

function validate(value, defs, options) {
  const found = [];
  validateFields(value, defs, (at, message, detail) => found.push({ path: at.join('.'), message, kind: detail?.kind, severity: detail?.severity, detail }), options);
  return found;
}

test('field builders pass limit options through without altering link/picture children', () => {
  const heading = fields.string('heading', 'Überschrift', { required: true, maxLength: 60, recommendedLength: 40, pattern: '^[A-ZÄÖÜ]', patternHint: 'Mit Großbuchstaben beginnen.' });
  assert.equal(heading.required, true);
  assert.equal(heading.maxLength, 60);
  assert.equal(heading.recommendedLength, 40);
  assert.equal(heading.pattern, '^[A-ZÄÖÜ]');
  assert.equal(heading.patternHint, 'Mit Großbuchstaben beginnen.');

  const price = fields.number('price', 'Preis', { min: 0, max: 999 });
  assert.deepEqual([price.min, price.max], [0, 999]);

  const eventDate = fields.date('date', 'Datum', { min: '2026-01-01', max: '2026-12-31' });
  assert.deepEqual([eventDate.min, eventDate.max], ['2026-01-01', '2026-12-31']);

  const cards = fields.list('cards', 'Karten', [fields.string('title', 'Titel')], { minItems: 1, maxItems: 3 });
  assert.deepEqual([cards.minItems, cards.maxItems], [1, 3]);

  // Helper fields keep their original child definitions even when the parent is required.
  const reqPic = fields.picture('hero', 'Bild', { required: true });
  assert.equal(reqPic.required, true);
  assert.equal(reqPic.fields.find((f) => f.name === 'src').required, undefined);

  const reqLink = fields.link('cta', 'Link', { required: true });
  assert.equal(reqLink.required, true);
  assert.equal(reqLink.fields.find((f) => f.name === 'label').required, undefined);
  assert.equal(reqLink.fields.find((f) => f.name === 'url').required, undefined);
});

test('native RegExp patterns support escapes in character classes, lookaheads and repeated /g checks', () => {
  const defs = [
    fields.string('zip', 'PLZ', { pattern: '^[\\d]+$', patternHint: 'Nur Ziffern.' }),
    fields.string('phone', 'Telefon', { pattern: '^[\\d\\s+()-]+$', patternHint: 'Gültige Telefonnummer.' }),
    fields.string('slug', 'Slug', { pattern: '^[\\w-]+$' }),
    fields.string('code', 'Code', { pattern: /^(?=.*\d)[a-z0-9]+$/g }),
  ];

  assert.deepEqual(validate({ zip: '123', phone: '+49 30 123', slug: 'a-b', code: 'ab1' }, defs), []);
  // Calling twice with a /g RegExp must not skip matches via stateful lastIndex.
  assert.deepEqual(validate({ zip: '123', phone: '+49 30 123', slug: 'a-b', code: 'ab1' }, defs), []);
  assert.deepEqual(validate({ zip: '12a', phone: 'abc', slug: 'a b', code: 'abc' }, defs).map((f) => [f.path, f.kind]), [
    ['zip', 'pattern'],
    ['phone', 'pattern'],
    ['slug', 'pattern'],
    ['code', 'pattern'],
  ]);
});

test('visibleLength counts grapheme clusters and visible richtext without Markdown syntax or link targets', () => {
  const plain = fields.string('title', 'Titel', { maxLength: 1 });
  const rich = fields.markdown('body', 'Text', { maxLength: 4 });

  // Single grapheme cluster (emoji and ZWJ sequence) counts as 1.
  assert.equal(visibleLength('😀', plain), 1);
  assert.equal(visibleLength('👨‍👩‍👧‍👦', plain), 1);
  assert.deepEqual(validate({ title: '😀' }, [plain]), []);
  assert.deepEqual(validate({ title: '😀😀' }, [plain]).map((f) => [f.kind, f.detail.length]), [['maxLength', 2]]);

  // Richtext counts visible characters, not Markdown markers, URLs or HTML character references.
  assert.equal(visibleLength('**abc**', rich), 3);
  assert.equal(visibleLength('[Hier](https://example.com/very/long/path)', rich), 4);
  assert.equal(visibleLength('A & B', rich), 5);
  assert.equal(visibleLength('A &eacute; B', rich), 5);
  assert.equal(visibleLength('A &auml; &ouml; &uuml; &szlig; B', rich), 11);
  assert.equal(visibleLength('A &#233; &#xE9; B', rich), 7);
  assert.equal(visibleLength('A &amp; &nbsp; &lt; B', rich), 9);
  assert.equal(visibleLength('A &Auml; &mdash; B', rich), 7);
  assert.equal(visibleLength('A &constructor; B', rich), 17);
  assert.deepEqual(validate({ body: 'A &eacute; B' }, [fields.markdown('body', 'Text', { maxLength: 5 })]), []);
  assert.deepEqual(validate({ body: '**abc**' }, [rich]), []);
  assert.deepEqual(validate({ body: '[Hier](https://example.com/very/long/path)' }, [rich]), []);
  assert.deepEqual(validate({ body: '[Hallo](https://example.com)' }, [rich]).map((f) => [f.kind, f.detail.length]), [['maxLength', 5]]);

  // Editor live counter uses the exact same visibleLength helper.
  setLocale('de');
  assert.deepEqual(lengthStatus('😀', plain, visibleLength), { text: 'noch 0 Zeichen', state: 'ok' });
  assert.deepEqual(lengthStatus('[Hier](https://example.com/a/b/c)', rich, visibleLength), { text: 'noch 0 Zeichen', state: 'ok' });
  assert.deepEqual(lengthStatus('**abcde**', rich, visibleLength), { text: '1 Zeichen zu viel', state: 'error' });
});

test('validateFields enforces required (including legacy null), bounds, dates and list limits', () => {
  const defs = [
    fields.string('heading', 'Überschrift', { required: true, maxLength: 20, recommendedLength: 10 }),
    fields.string('zip', 'PLZ', { pattern: '^\\d{5}$', patternHint: 'Bitte fünf Ziffern eingeben.' }),
    fields.number('seats', 'Plätze', { required: true, min: 0, max: 50 }),
    fields.date('day', 'Tag', { min: '2026-01-01', max: '2026-12-31' }),
    fields.datetime('starts', 'Beginn', { min: '2026-06-01', max: '2026-06-30' }),
    fields.list('cards', 'Karten', [fields.string('title', 'Titel', { required: true })], { minItems: 1, maxItems: 2 }),
    fields.object('box', 'Box', [fields.string('label', 'Text')], { required: true }),
    fields.file('doc', 'Dokument', { required: true }),
    fields.boolean('agree', 'Einverstanden', { required: true }),
    fields.terms('tags', 'Schlagworte', { minItems: 1, maxItems: 2 }),
  ];

  // Valid content (including 0 for number and empty optional zip).
  assert.deepEqual(validate({
    heading: 'Hallo Welt',
    zip: '',
    seats: 0,
    day: '2026-11-14',
    starts: '2026-06-30T23:59:00Z',
    cards: [{ title: 'A' }],
    box: { label: 'OK' },
    doc: { src: 'assets/img/a.pdf', title: 'PDF', size: 10, type: 'application/pdf' },
    agree: true,
    tags: ['eins'],
  }, defs), []);

  // Soft recommendedLength produces a warning only (no maxLength error).
  const soft = validate({
    heading: 'Länger als zehn',
    seats: 5,
    cards: [{ title: 'A' }],
    box: { label: 'OK' },
    doc: { src: 'assets/img/a.pdf' },
    agree: true,
    tags: ['eins'],
  }, defs);
  assert.deepEqual(soft.map((f) => [f.path, f.kind, f.severity]), [['heading', 'recommendedLength', 'warning']]);

  // Hard violations, including normalized datetime bounds.
  const hard = validate({
    heading: 'Diese Überschrift ist deutlich zu lang',
    zip: '1234',
    seats: -1,
    day: '2025-12-31',
    starts: '2026-07-01T00:00:00Z',
    cards: [{ title: 'A' }, { title: '' }, { title: 'C' }],
    box: {},
    doc: { src: '' },
    agree: false,
    tags: ['a', 'b', 'c'],
  }, defs);
  assert.deepEqual(hard.map((f) => [f.path, f.kind, f.severity]), [
    ['heading', 'maxLength', 'error'],
    ['zip', 'pattern', 'error'],
    ['seats', 'min', 'error'],
    ['day', 'minDate', 'error'],
    ['starts', 'maxDate', 'error'],
    ['cards', 'maxItems', 'error'],
    ['cards.1.title', 'required', 'error'],
    ['box', 'required', 'error'],
    ['doc', 'required', 'error'],
    ['agree', 'required', 'error'],
    ['tags', 'maxItems', 'error'],
  ]);
  assert.equal(hard.find((f) => f.path === 'zip').message, 'Bitte fünf Ziffern eingeben.');

  // Normalized date-only bound on datetime is shared between fieldLimits and validator detail.
  const startsField = defs.find((f) => f.name === 'starts');
  assert.equal(fieldLimits(startsField).maxDate.iso, '2026-06-30T23:59:59.999Z');
  assert.equal(hard.find((f) => f.path === 'starts').detail.ms, fieldLimits(startsField).maxDate.ms);

  // Calendar dates are validated strictly (no rollover into March) and ISO-only (no d.m.yyyy).
  assert.deepEqual(validate({ day: '2026-02-30' }, [fields.date('day', 'Tag', { min: '2026-01-01' })]).map((f) => f.kind), ['date']);
  assert.deepEqual(validate({ starts: '2026-02-30T10:00:00Z' }, [startsField]).map((f) => f.kind), ['date']);
  assert.deepEqual(validate({ day: '14.11.2026' }, [fields.date('day', 'Tag', { min: '2026-01-01' })]).map((f) => f.kind), ['date']);

  // Legacy null in a required field or minItems list reports a limit violation, not a plain type error.
  const nullMissing = validate({ heading: null, cards: null }, [
    fields.string('heading', 'Überschrift', { required: true }),
    fields.list('cards', 'Karten', [fields.string('t', 'T')], { minItems: 1 }),
  ]);
  assert.deepEqual(nullMissing.map((f) => [f.path, f.kind]), [
    ['heading', 'required'],
    ['cards', 'minItems'],
  ]);
  const blockedOnNull = collectSaveErrors([{
    path: 'content/pages/index.json',
    source: 'page:index',
    entryTitle: 'Start',
    data: { heading: null },
    fields: [fields.string('heading', 'Überschrift', { required: true })],
  }], validateFields);
  assert.deepEqual(blockedOnNull.map((e) => [e.fieldPath, e.detail.kind]), [[['heading'], 'required']]);

  // Partial translated settings: omitted keys inherit, explicit null fails required, over-limit fails.
  const partialDefs = [
    fields.string('phone', 'Telefon', { required: true, maxLength: 10 }),
    fields.string('note', 'Hinweis', { maxLength: 10 }),
  ];
  assert.deepEqual(validate({ note: 'kurz' }, partialDefs, { partial: true }), []);
  assert.deepEqual(validate({ phone: null, note: 'viel zu langer Text' }, partialDefs, { partial: true }).map((f) => [f.path, f.kind]), [
    ['phone', 'required'],
    ['note', 'maxLength'],
  ]);
});

test('broken theme limits report findings in werft check and are skipped safely in the editor', (t) => {
  const brokenPattern = fields.string('code', 'Kennung', { pattern: '[' });
  const brokenDate = fields.date('when', 'Datum', { min: '2026-02-30' });
  const validRequired = fields.string('heading', 'Überschrift', { required: true });

  // Editor helpers never throw on broken theme limits and still enforce valid limits.
  assert.deepEqual(fieldIssues('abc', brokenPattern, validateField).errors, []);
  assert.deepEqual(fieldIssues('2026-05-01', brokenDate, validateField).errors, []);
  const errors = collectSaveErrors([{
    path: 'content/pages/index.json',
    source: 'page:index',
    entryTitle: 'Start',
    data: { code: 'abc', when: '2026-05-01', heading: '' },
    fields: [brokenPattern, brokenDate, validRequired],
  }], validateFields);
  assert.deepEqual(errors.map((e) => e.fieldPath), [['heading']]);

  // werft check reports broken theme limits as schema findings naming the field, without crashing.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-broken-limits-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  write('werft.config.js', "export default { name: 'T', theme: './theme/index.js', mediaDirs: ['assets/img'], output: '_site' };\n");
  write('theme/index.js', `import { fields } from ${JSON.stringify(fileURLToPath(new URL('../lib/index.js', import.meta.url)))};
export default {
  blocks: {
    card: {
      label: 'Karte',
      fields: [
        fields.string('code', 'Kennung', { pattern: '[' }),
        fields.date('when', 'Datum', { min: '2026-02-30' }),
      ],
      render: (s, ctx) => ctx.html\`<section></section>\`,
    },
  },
  renderPage: (page, ctx) => ctx.html\`<!doctype html><html lang="de"><head><title>\${page.title}</title></head><body><h1>\${page.title}</h1>\${ctx.blocks(page.sections)}</body></html>\`,
};
`);
  write('content/pages/index.json', JSON.stringify({ title: 'Start', status: 'published', sections: [] }));
  const result = werft('check', root);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /error schema: Das Feld „Kennung“ hat ein ungültiges Muster.*\n {2}at \.\/theme\/index\.js \(blocks\.card\.code\)/);
  assert.match(result.stdout, /error schema: Das Feld „Datum“ hat ein ungültiges Mindestdatum.*\n {2}at \.\/theme\/index\.js \(blocks\.card\.when\)/);
});

test('editor limit helpers format counters, block only declared limits, and localize messages', () => {
  const heading = fields.string('heading', 'Überschrift', { required: true, maxLength: 20, recommendedLength: 12 });
  const softOnly = fields.string('teaser', 'Teaser', { recommendedLength: 10 });
  const seats = fields.number('seats', 'Plätze', { min: 1 });
  const cards = fields.list('cards', 'Karten', [fields.string('title', 'Titel')], { minItems: 1, maxItems: 3 });

  setLocale('de');
  assert.deepEqual(lengthStatus('12345678', heading, visibleLength), { text: 'noch 12 Zeichen', state: 'ok' });
  assert.deepEqual(lengthStatus('1234567890123456789', heading, visibleLength), { text: '7 Zeichen über der Empfehlung · noch 1 Zeichen', state: 'warning' });
  assert.deepEqual(lengthStatus('123456789012345678901', heading, visibleLength), { text: '1 Zeichen zu viel', state: 'error' });
  assert.deepEqual(lengthStatus('12345', softOnly, visibleLength), { text: 'noch 5 Zeichen empfohlen', state: 'ok' });
  assert.deepEqual(lengthStatus('123456789012', softOnly, visibleLength), { text: '2 Zeichen über der Empfehlung', state: 'warning' });
  assert.deepEqual(listStatus(2, cards), { text: '2 von 1–3 Einträgen', state: 'ok' });
  assert.deepEqual(listStatus(4, cards), { text: '4 von 1–3 Einträgen', state: 'error' });

  // Untouched empty required field is hidden until includeEmpty: true, while over-limit shows immediately.
  assert.equal(fieldIssues('', heading, validateField, { includeEmpty: false }).errors.length, 0);
  assert.equal(fieldIssues('', heading, validateField, { includeEmpty: true }).errors.length, 1);
  assert.equal(fieldIssues('x'.repeat(25), heading, validateField, { includeEmpty: false }).errors.length, 1);

  const site = { name: 'S', content: 'content' };
  const theme = { blocks: { hero: { label: 'Hero', fields: [heading, softOnly, seats, cards] } } };
  const pageFields = schemaForContent({ site, theme })('content/pages/index.json').fields;

  // Soft warning, unknown legacy key, and plain type mismatch ("3" in number) do NOT block saving.
  const nonBlocking = collectSaveErrors([{
    path: 'content/pages/index.json',
    source: 'page:index',
    entryTitle: 'Start',
    data: { title: 'Start', oldLegacyKey: 'x', sections: [{ type: 'hero', heading: 'OK', teaser: 'länger als zehn', seats: '3', cards: [{ title: '1' }] }] },
    fields: pageFields,
  }], validateFields);
  assert.deepEqual(nonBlocking, []);

  // Hard limit violations across two entries: prefers current entry and builds one message naming entry and field.
  const errors = collectSaveErrors([
    {
      path: 'content/pages/about.json',
      source: 'page:about',
      entryTitle: 'Über uns',
      data: { title: 'Über uns', sections: [{ type: 'hero', heading: '', cards: [{ title: '1' }] }] },
      fields: pageFields,
    },
    {
      path: 'content/pages/index.json',
      source: 'page:index',
      entryTitle: 'Start',
      data: { title: 'Start', sections: [{ type: 'hero', heading: 'Diese Überschrift ist zu lang', cards: [] }] },
      fields: pageFields,
    },
  ], validateFields);
  assert.equal(errors.length, 3);
  const blockedDe = saveBlockedMessage(errors, 'content/pages/index.json');
  assert.equal(blockedDe.first.path, 'content/pages/index.json');
  assert.deepEqual(blockedDe.first.fieldPath, ['sections', 0, 'heading']);
  assert.equal(blockedDe.text, 'Nicht gespeichert: „Start“ – Überschrift: Höchstens 20 Zeichen (aktuell 29). (und 2 weitere Felder)');

  setLocale('en');
  try {
    assert.deepEqual(lengthStatus('12345678', heading, visibleLength), { text: '12 characters left', state: 'ok' });
    assert.deepEqual(lengthStatus('123456789012345678901', heading, visibleLength), { text: '1 character too many', state: 'error' });
    const errorsEn = collectSaveErrors([{
      path: 'content/pages/index.json',
      source: 'page:index',
      entryTitle: 'Home',
      data: { title: 'Home', sections: [{ type: 'hero', heading: '', cards: [{ title: '1' }] }] },
      fields: pageFields,
    }], validateFields);
    assert.equal(saveBlockedMessage(errorsEn, 'content/pages/index.json').text, 'Not saved: “Home” – Überschrift: This field is required.');
  } finally {
    setLocale('de');
  }
});

test('werft check reports hard field limit violations as errors and recommendedLength as a warning', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-limits-check-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };

  write('werft.config.js', "export default { name: 'T', theme: './theme/index.js', mediaDirs: ['assets/img'], output: '_site' };\n");
  write('theme/index.js', `import { fields } from ${JSON.stringify(fileURLToPath(new URL('../lib/index.js', import.meta.url)))};
export default {
  blocks: {
    card: {
      label: 'Karten',
      fields: [
        fields.string('heading', 'Überschrift', { required: true, maxLength: 20, recommendedLength: 10 }),
        fields.string('code', 'Code', { pattern: '^[A-Z]{2}-\\\\d{3}$', patternHint: 'Format wie AB-123.' }),
        fields.number('count', 'Anzahl', { min: 1, max: 5 }),
        fields.date('when', 'Datum', { min: '2026-01-01', max: '2026-12-31' }),
        fields.list('items', 'Einträge', [fields.string('label', 'Text', { required: true })], { minItems: 1, maxItems: 2 }),
      ],
      render: (s, ctx) => ctx.html\`<section><h2>\${s.heading}</h2></section>\`,
    },
  },
  renderPage: (page, ctx) => ctx.html\`<!doctype html><html lang="de"><head><title>\${page.title}</title></head><body><h1>\${page.title}</h1>\${ctx.blocks(page.sections)}</body></html>\`,
};
`);
  write('content/pages/index.json', JSON.stringify({
    title: 'Start',
    status: 'published',
    sections: [{
      type: 'card',
      heading: 'Eine viel zu lange Überschrift',
      code: 'falsch',
      count: 9,
      when: '2025-05-01',
      items: [{ label: 'Eins' }, { label: 'Zwei' }, { label: 'Drei' }],
    }],
  }, null, 2));

  const failed = werft('check', root);
  assert.equal(failed.status, 1, failed.stdout + failed.stderr);
  assert.match(failed.stdout, /error schema: Höchstens 20 Zeichen \(aktuell 30\)\.\n {2}at content\/pages\/index\.json \(sections\[0\]\.heading\)/);
  assert.match(failed.stdout, /error schema: Format wie AB-123\.\n {2}at content\/pages\/index\.json \(sections\[0\]\.code\)/);
  assert.match(failed.stdout, /error schema: Höchstens 5\.\n {2}at content\/pages\/index\.json \(sections\[0\]\.count\)/);
  assert.match(failed.stdout, /error schema: Frühestens 2026-01-01\.\n {2}at content\/pages\/index\.json \(sections\[0\]\.when\)/);
  assert.match(failed.stdout, /error schema: Höchstens 2 Einträge \(aktuell 3\)\.\n {2}at content\/pages\/index\.json \(sections\[0\]\.items\)/);

  // Fix hard limits, leave recommendedLength exceeded -> warning only (exit 0, --strict exit 1).
  write('content/pages/index.json', JSON.stringify({
    title: 'Start',
    status: 'published',
    sections: [{
      type: 'card',
      heading: 'Länger als zehn',
      code: 'AB-123',
      count: 3,
      when: '2026-06-15',
      items: [{ label: 'Eins' }],
    }],
  }, null, 2));

  const warn = werft('check', root);
  assert.equal(warn.status, 0, warn.stdout + warn.stderr);
  assert.match(warn.stdout, /warning schema: Empfohlen sind höchstens 10 Zeichen \(aktuell 15\)\.\n {2}at content\/pages\/index\.json \(sections\[0\]\.heading\)/);
  assert.match(warn.stdout, /0 errors, 1 warning in 1 pages/);
  assert.equal(werft('check', root, '--strict').status, 1);

  // Within recommendedLength too -> completely clean.
  write('content/pages/index.json', JSON.stringify({
    title: 'Start',
    status: 'published',
    sections: [{
      type: 'card',
      heading: 'Kurz',
      code: 'AB-123',
      count: 3,
      when: '2026-06-15',
      items: [{ label: 'Eins' }],
    }],
  }, null, 2));
  const clean = werft('check', root, '--strict');
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /0 errors, 0 warnings in 1 pages/);

  // checkContent honors check.rules.schema: 'off' for recommendedLength too.
  const themeObj = { blocks: { card: { label: 'K', fields: [fields.string('h', 'H', { recommendedLength: 3 })] } } };
  const sources = [{ path: 'content/pages/index.json', text: JSON.stringify({ title: 'S', sections: [{ type: 'card', h: 'longer' }] }) }];
  assert.equal(checkContent({ site: { check: { rules: { schema: 'off' } } }, theme: themeObj, sources }).length, 0);
  assert.equal(checkContent({ site: {}, theme: themeObj, sources })[0].severity, 'warning');
});

test('buildForm leaves a legacy non-string date blank without throwing and keeps the stored value until edited', async (t) => {
  const libDir = new URL('../lib/', import.meta.url);
  const hook = registerHooks({
    resolve: (specifier, context, next) => {
      if (specifier === 'werft') return next(new URL('index.js', libDir).href, context);
      if (specifier.startsWith('werft/')) return next(new URL(`${specifier.slice(6)}.js`, libDir).href, context);
      return next(specifier, context);
    },
  });
  t.after(() => hook.deregister());

  const prevDocument = globalThis.document;
  const makeNode = (tag) => {
    const attrs = new Map();
    const listeners = new Map();
    const classes = new Set();
    const node = {
      localName: tag,
      children: [],
      dataset: {},
      classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: (k) => attrs.delete(k),
      getAttribute: (k) => attrs.get(k) ?? null,
      addEventListener: (type, fn) => { (listeners.get(type) ?? listeners.set(type, []).get(type)).push(fn); },
      dispatch: (type) => listeners.get(type)?.forEach((fn) => fn()),
      append(...items) { this.children.push(...items); },
      find(pred) {
        if (pred(this)) return this;
        for (const c of this.children) {
          const hit = c && typeof c === 'object' && c.find?.(pred);
          if (hit) return hit;
        }
        return null;
      },
    };
    return node;
  };
  globalThis.document = { createElement: makeNode };
  t.after(() => { globalThis.document = prevDocument; });

  const { buildForm } = await import('../admin/visual-form.js');
  const legacyDate = {};
  const legacyDateTime = {};
  const holder = { day: legacyDate, starts: legacyDateTime, legacyNum: 123 };
  let changes = 0;

  const form = buildForm([
    fields.date('day', 'Datum', { min: '2026-01-01', max: '2026-12-31' }),
    fields.datetime('starts', 'Beginn', { min: '2026-01-01', max: '2026-12-31' }),
    fields.datetime('legacyNum', 'Alt'),
  ], holder, { onChange: () => { changes++; } });

  const dateInput = form.find((n) => n.localName === 'input' && n.type === 'date');
  const dtInputs = [];
  const walk = (n) => {
    if (n?.localName === 'input' && n.type === 'datetime-local') dtInputs.push(n);
    for (const c of n?.children ?? []) if (c && typeof c === 'object') walk(c);
  };
  walk(form);
  const [dtInput, numDtInput] = dtInputs;
  assert.equal(dateInput.value, '');
  assert.equal(dtInput.value, '');
  assert.equal(numDtInput.value, '');
  assert.equal(dateInput.min, '2026-01-01');
  assert.equal(dateInput.max, '2026-12-31');
  assert.ok(dtInput.min.length === 16 && dtInput.max.length === 16);
  // Stored legacy values remain untouched until the user edits the picker.
  assert.equal(holder.day, legacyDate);
  assert.equal(holder.starts, legacyDateTime);
  assert.equal(holder.legacyNum, 123);
  assert.equal(changes, 0);

  // Editing the picker replaces the legacy value.
  dateInput.value = '2026-06-15';
  dateInput.dispatch('change');
  assert.equal(holder.day, '2026-06-15');
  assert.equal(changes, 1);
});


test('editor section tools use fixed slots and allow edits to pages with outdated templates', () => {
  const hero = { type: 'hero' };
  const text = { type: 'text' };
  const header = { ...hero, template_slot: 0 };
  const footer = { ...hero, template_slot: 2 };
  const path = 'content/pages/article.json';
  const theme = { blocks: { hero: {}, text: {} }, templates: {
    article: { sections: [hero, text, hero], fixed: [0, 2], allowed: ['text'] },
  } };
  const resolve = schemaForContent({ site: {}, theme });
  const page = { title: 'Article', template: 'article', sections: [header, text, text, footer, text] };
  const list = resolve(path, page).fields.find((field) => field.name === 'sections');
  assert.equal(allowsSection(list, 'text'), true);
  assert.equal(allowsSection(list, 'hero'), false);
  assert.equal(canShiftSections(list, page.sections, 1, 2), true);
  assert.equal(canShiftSections(list, page.sections, 1, 0), false);
  assert.equal(canShiftSections(list, page.sections, 4, 2), false);
  assert.equal(canShiftSections(list, page.sections, 3), false);
  assert.equal(canShiftSections(list, page.sections, 2), true);

  const changed = { ...page, sections: [header, hero] };
  const removed = { ...page, template: 'removed' };
  const entries = [changed, removed].map((data) => ({ path, data, fields: resolve(path, data).fields }));
  assert.deepEqual(validate(changed, entries[0].fields).map(({ kind }) => kind), ['fixedSection', 'disallowedSection']);
  assert.deepEqual(validate(removed, entries[1].fields).map(({ kind }) => kind), ['unknownTemplate']);
  assert.deepEqual(collectSaveErrors(entries, validateFields), []);
});
