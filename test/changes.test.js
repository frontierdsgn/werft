// What the editor says about saving (admin/changes.js): the state beside "Speichern", the count on
// the button, new form submissions, and a text typed on the page cut to its field's limit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveState, changeCount, offersSubmissions, newSubmissions, readSeen, markSeen, cutToLength } from '../admin/changes.js';

test('the state beside Speichern tracks the whole save', () => {
  const live = { state: 'publishing' };
  assert.equal(saveState({ saving: true, dirty: true, live }), 'saving');
  assert.equal(saveState({ dirty: true, live }), 'unsaved');
  assert.equal(saveState({ live }), 'publishing');
  assert.equal(saveState({ live: { state: 'online' } }), 'online');
  assert.equal(saveState({ live: { state: 'stopped' } }), 'stopped');
  assert.equal(saveState({ live: { state: null } }), 'saved', 'a state the host cannot tell');
  assert.equal(saveState({}), 'saved');
});

test('Speichern counts the changed entries and files, at least one when anything changed', () => {
  assert.equal(changeCount([], false), 0);
  assert.equal(changeCount([{}, {}], true), 2);
  assert.equal(changeCount([], true), 1);
});

test('new submissions: those received after the last look, all of them before the first', () => {
  const forms = [
    { slug: 'anfrage', submissions: [{ received_at: '2026-11-30T10:00:00Z' }, { received_at: '2026-11-29T10:00:00Z' }] },
    { slug: 'newsletter', submissions: [{ received_at: '2026-11-28T10:00:00Z' }] },
    { slug: 'leer' },
  ];
  // An earlier version kept the time by itself.
  assert.equal(newSubmissions(forms, readSeen(null)), 3);
  assert.equal(newSubmissions(forms, readSeen('2026-11-29T12:00:00Z')), 1);
  assert.equal(newSubmissions(forms, readSeen('2026-11-30T10:00:00Z')), 0, 'one received at the moment looked at is not new');
  assert.equal(newSubmissions([], readSeen(null)), 0);
  assert.equal(newSubmissions(forms, readSeen('{')), 3, 'what cannot be read counts as never looked');
});

test('looking at one form\'s submissions leaves the other forms\' new', () => {
  const forms = [
    { slug: 'anfrage', submissions: [{ received_at: '2026-11-30T10:00:00Z' }] },
    { slug: 'newsletter', submissions: [{ received_at: '2026-11-28T10:00:00Z' }] },
  ];
  const one = readSeen(JSON.stringify(markSeen(readSeen(null), 'anfrage', new Date('2026-12-01T00:00:00Z'))));
  assert.equal(newSubmissions(forms, one), 1);
  assert.equal(newSubmissions(forms, markSeen(one, null, new Date('2026-12-01T00:00:00Z'))), 0);
});

test('a text typed on the page is cut to the field\'s limit as the field counts it', () => {
  const chars = (v) => [...v].length;
  assert.equal(cutToLength('Willkommen', 80, chars), 'Willkommen');
  assert.equal(cutToLength('X'.repeat(206), 80, chars), 'X'.repeat(80));
  assert.equal(cutToLength('Grüße 👋🏽 aus Köln', 7, chars), [...'Grüße 👋🏽 aus Köln'].slice(0, 7).join(''));
  assert.equal(cutToLength('abc', undefined, chars), 'abc', 'no limit');
  // Counted as rendered: markup does not count.
  const visible = (v) => v.replace(/\*\*/g, '').length;
  assert.equal(cutToLength('**fett** und mehr', 8, visible), '**fett** und');
});

test('"Einsendungen" is offered for forms that take submissions, and while some are kept', () => {
  const files = new Map(Object.entries({
    'content/en/forms/anfrage.json': { data: { receive: true } }, // a translation does not decide
    'content/en/forms/only-en.json': { data: { receive: true } },
    'content/forms/anfrage.json': { data: { action: 'mailto:a@b.example' } },
    'content/forms/weg.json': { data: null },
    'content/pages/index.json': { data: { receive: true } },
  }));
  const offered = (options, slug) => offersSubmissions({ files, dirs: ['content', 'content/en'], inbox: [], ...options }, slug);
  const mailto = new Map([...files].filter(([path]) => !path.includes('only-en')));
  assert.equal(offered({}), true);
  assert.deepEqual([offered({}, 'only-en'), offered({}, 'anfrage'), offered({}, 'weg')], [true, false, false]);
  assert.equal(offered({ files: mailto }), false);
  assert.equal(offered({ files: mailto, inbox: null }), false, 'not read yet');
  // Records from when the form took them, or from a form that is gone.
  const kept = [{ slug: 'anfrage', submissions: [{ id: 'anfrage/1' }] }, { slug: 'leer' }];
  assert.deepEqual([offered({ files: mailto, inbox: kept }), offered({ files: mailto, inbox: kept }, 'anfrage'), offered({ files: mailto, inbox: kept }, 'leer')], [true, true, false]);
  assert.equal(offered({ files: new Map(), inbox: kept }), true);
  // Whether some are kept could not be read: better offered than hidden.
  assert.deepEqual([offered({ files: mailto, inbox: false }), offered({ files: new Map(), inbox: false })], [true, false]);
});
