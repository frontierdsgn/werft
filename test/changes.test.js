// What the editor says about saving (admin/changes.js): the state beside "Speichern", the count on
// the button, new form submissions, and a text typed on the page cut to its field's limit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveState, changeCount, newSince, cutToLength } from '../admin/changes.js';

test('the state beside Speichern: saving, unsaved, then the save\'s progress beside its own entries only', () => {
  const live = { state: 'publishing', paths: ['content/pages/index.json'] };
  assert.equal(saveState({ saving: true, dirty: true, live, shown: 'content/pages/index.json' }), 'saving');
  assert.equal(saveState({ dirty: true, live, shown: 'content/pages/index.json' }), 'unsaved');
  assert.equal(saveState({ live, shown: 'content/pages/index.json' }), 'publishing');
  assert.equal(saveState({ live: { ...live, state: 'online' }, shown: 'content/pages/index.json' }), 'online');
  assert.equal(saveState({ live: { ...live, state: 'stopped' }, shown: 'content/pages/index.json' }), 'stopped');
  assert.equal(saveState({ live, shown: 'content/pages/kontakt.json' }), 'saved', 'another entry does not claim the save');
  assert.equal(saveState({ live: { ...live, state: null }, shown: 'content/pages/index.json' }), 'saved', 'a state the host cannot tell');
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
  assert.equal(newSince(forms, null), 3);
  assert.equal(newSince(forms, '2026-11-29T12:00:00Z'), 1);
  assert.equal(newSince(forms, '2026-11-30T10:00:00Z'), 0, 'one received at the moment looked at is not new');
  assert.equal(newSince([], null), 0);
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
