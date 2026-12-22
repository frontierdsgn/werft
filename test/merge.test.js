// Two people's changes to the same entry put together (admin/merge.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './admin-imports.js';

const { mergeEntry } = await import('../admin/merge.js');
const base = { title: 'Start', seo: { title: 'A', description: 'B' }, sections: [{ type: 'text', body: 'eins' }, { type: 'text', body: 'zwei' }] };
const edit = (change) => { const copy = structuredClone(base); change(copy); return copy; };

test('changes in different places are both kept', () => {
  const mine = edit((d) => { d.title = 'Meins'; d.sections[0].body = 'eins neu'; });
  const theirs = edit((d) => { d.seo.description = 'Neu'; d.sections[1].body = 'zwei neu'; d.status = 'draft'; });
  const { data, overlaps } = mergeEntry(base, mine, theirs);
  assert.deepEqual(overlaps, []);
  assert.deepEqual(data, { title: 'Meins', seo: { title: 'A', description: 'Neu' }, sections: [{ type: 'text', body: 'eins neu' }, { type: 'text', body: 'zwei neu' }], status: 'draft' });
});

test('the same place changed twice keeps mine and names the place', () => {
  const { data, overlaps } = mergeEntry(base, edit((d) => { d.title = 'Meins'; }), edit((d) => { d.title = 'Ihres'; }));
  assert.equal(data.title, 'Meins');
  assert.deepEqual(overlaps, [['title']]);
  assert.deepEqual(mergeEntry(base, edit((d) => { d.title = 'Gleich'; }), edit((d) => { d.title = 'Gleich'; })).overlaps, []);
});

test('sections moved, added or removed on one side only come through; on both sides mine stand', () => {
  const added = edit((d) => { d.sections.unshift({ type: 'text', body: 'null' }); });
  const typed = edit((d) => { d.sections[0].body = 'eins neu'; });
  assert.deepEqual(mergeEntry(base, edit((d) => { d.title = 'X'; }), added).data.sections, added.sections);
  const both = mergeEntry(base, typed, added);
  assert.deepEqual(both.data.sections, typed.sections, 'never a mix of two orders');
  assert.deepEqual(both.overlaps, [['sections']]);
});

test('a removed field stays removed, unless the other side changed it', () => {
  const without = edit((d) => { delete d.seo; });
  assert.ok(!('seo' in mergeEntry(base, without, edit((d) => { d.title = 'X'; })).data));
  assert.ok(!('seo' in mergeEntry(base, edit((d) => { d.title = 'X'; }), without).data));
  assert.deepEqual(mergeEntry(base, without, edit((d) => { d.seo.title = 'Neu'; })).overlaps, [['seo']]);
});
