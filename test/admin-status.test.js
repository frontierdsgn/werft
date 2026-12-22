// What visitors see of an entry now, which its label and its colour in the editor both follow.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import './admin-imports.js';

const { effectiveStatus, statusLabel, statusClass } = await import('../admin/status.js');
const now = new Date('2026-12-01T12:00:00Z');
const past = '2026-11-01T12:00:00Z';
const future = '2027-01-01T12:00:00Z';

test('a published entry counts as what its dates make of it', () => {
  const status = (entry) => effectiveStatus(entry, now);
  assert.equal(status({}), 'published', 'no status is published');
  assert.equal(status({ status: 'published', publish_date: past, unpublish_date: future }), 'published');
  assert.equal(status({ status: 'published', publish_date: future }), 'scheduled');
  assert.equal(status({ status: 'published', unpublish_date: past }), 'expired');
  assert.equal(status({ status: 'published', publish_date: future, unpublish_date: past }), 'invalid');
  assert.equal(status({ status: 'draft', publish_date: future, unpublish_date: past }), 'draft', 'the dates of a draft decide nothing');
  assert.equal(status({ status: 'pending' }), 'pending');
  assert.equal(status(undefined), 'published');
});

test('an entry that is not on the website never has the colour of one that is', () => {
  const css = fs.readFileSync(new URL('../admin/admin.css', import.meta.url), 'utf8');
  const rule = (status) => new RegExp(`^\\.${statusClass(status).split(' ')[1]}\\{(.*)\\}$`, 'm').exec(css)?.[1];
  assert.ok(rule('published'));
  for (const status of ['draft', 'pending', 'scheduled', 'expired', 'invalid']) {
    assert.ok(rule(status), `${status} has a colour`);
    assert.notEqual(rule(status), rule('published'), status);
    assert.notEqual(statusLabel(status), status, `${status} has a label`);
  }
  assert.notEqual(rule('invalid'), rule('expired'));
});
