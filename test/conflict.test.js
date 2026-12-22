// What an entry becomes when two people changed it (admin/conflict.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergePlan, resolveConflicts } from '../admin/conflict.js';

const saved = { title: 'Start', seo: { description: 'Alt' } };
const files = (data) => new Map([['p', { sha: '1', saved: JSON.stringify(saved), data }]]);
const theirs = { title: 'Start', seo: { description: 'Ihre' } };

test('puts both together; a place both changed keeps mine and is named', () => {
  const [apart] = mergePlan([{ path: 'p', sha: '2', data: theirs }], files({ ...saved, title: 'Meins' }));
  assert.deepEqual(apart, { path: 'p', sha: '2', theirs, merged: { title: 'Meins', seo: { description: 'Ihre' } }, overlaps: [] });
  const [both] = mergePlan([{ path: 'p', sha: '2', data: theirs }], files({ ...saved, seo: { description: 'Meine' } }));
  assert.deepEqual([both.merged.seo.description, both.overlaps], ['Meine', [['seo', 'description']]]);
});

test('an entry one side deleted keeps this side\'s and says so', () => {
  const mine = { ...saved, title: 'Meins' };
  assert.deepEqual(mergePlan([{ path: 'p', data: null }], files(mine))[0], { path: 'p', sha: undefined, theirs: null, merged: mine, overlaps: [[]] });
  assert.deepEqual(mergePlan([{ path: 'p', sha: '2', data: theirs }], files(null))[0].merged, null);
  assert.deepEqual(mergePlan([{ path: 'p', data: null }], files(null))[0].overlaps, []);
});

test('takes nothing before the answer, and nothing at all for "Später" or without a connection', async () => {
  const run = async (answer, readSaved = async () => [{ path: 'p', sha: '2', data: theirs }]) => {
    const taken = [];
    const texts = [];
    await resolveConflicts(['p'], {
      files: files({ ...saved, title: 'Meins' }), readSaved, nameOf: () => 'Start', placesOf: () => [], toast: () => {},
      confirmDialog: async (title, text) => { texts.push(text); return answer; }, take: (entries) => taken.push(...entries),
    });
    return { taken, texts };
  };
  assert.deepEqual((await run(false)).taken, []);
  assert.deepEqual((await run('other')).taken, [{ path: 'p', sha: '2', saved: theirs, data: theirs }]);
  assert.equal((await run(true)).taken[0].data.title, 'Meins');
  assert.deepEqual(await run(true, async () => { throw new Error('offline'); }), { taken: [], texts: [] });
});
