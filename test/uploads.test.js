// Media files added and deleted in one editor session (admin/uploads.js): what the next save sends
// after a file that was uploaded, saved, and then deleted or replaced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onSite, mediaSaved } from '../admin/uploads.js';

const PATH = 'assets/img/neu.png';
const setup = ({ upload = true, attached = false } = {}) => ({
  uploads: new Map(upload ? [[PATH, { base64: 'eA==', url: 'blob:x', saved: false, attached }]] : []),
  removed: new Set(),
  media: { [PATH]: { size: 1, type: 'image/png' } },
});
// As the editor decides what waits for the next save; `used`: whether an entry shows the file.
const pending = ({ uploads, removed }, used = false) => [
  ...[...uploads].filter(([, u]) => !u.saved && (!u.attached || used)).map(([path]) => `create ${path}`),
  ...[...removed].map((path) => `delete ${path}`),
];

test('a file uploaded, saved, deleted and saved again leaves nothing for the next save', () => {
  for (const attached of [true, false]) {
    const state = setup({ attached });
    assert.equal(onSite(PATH, state), false, 'an upload not saved yet cannot be deleted on the site');
    mediaSaved({ operation: 'create', path: PATH }, state);
    assert.deepEqual([onSite(PATH, state), pending(state)], [true, []]);
    state.removed.add(PATH);
    assert.deepEqual(pending(state), [`delete ${PATH}`]);
    mediaSaved({ operation: 'delete', path: PATH }, state);
    assert.deepEqual([onSite(PATH, state), pending(state)], [false, []]);
    // Undo brings the entry that shows it back: the file goes with it, as a new one.
    assert.deepEqual(pending(state, true), [`create ${PATH}`]);
    mediaSaved({ operation: 'create', path: PATH }, state);
    assert.deepEqual([onSite(PATH, state), pending(state, true)], [true, []]);
  }
});

test('a file from an earlier session is gone once its deletion is saved', () => {
  const state = setup({ upload: false });
  assert.equal(onSite(PATH, state), true);
  state.removed.add(PATH);
  mediaSaved({ operation: 'delete', path: PATH }, state);
  assert.deepEqual([onSite(PATH, state), pending(state), PATH in state.media], [false, [], false]);
});

test('a deletion undone while its save was running still counts as done', () => {
  const state = setup();
  mediaSaved({ operation: 'create', path: PATH }, state);
  mediaSaved({ operation: 'delete', path: PATH }, state); // `removed` is empty again by now
  assert.equal(onSite(PATH, state), false);
  assert.deepEqual(pending(state, true), [`create ${PATH}`]);
});
