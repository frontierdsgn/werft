// Phone layout rules (admin/phone.js) and editor contracts for editing on a phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PHONE_BREAKPOINT,
  isPhoneViewport,
  initialPhoneState,
  frameMetrics,
  cameraUploadAvailable,
  autoOpenListCount,
  resolveImageTarget,
} from '../admin/phone.js';

test('phone breakpoint classifies narrow viewports and keeps desktop unchanged', () => {
  assert.equal(PHONE_BREAKPOINT, 700);
  assert.equal(isPhoneViewport(390), true);
  assert.equal(isPhoneViewport(700), true);
  assert.equal(isPhoneViewport(701), false);
  assert.equal(isPhoneViewport(1440), false);
});

test('a phone starts on the full-screen list unless the address names an entry; a larger screen on the entry', () => {
  assert.deepEqual(initialPhoneState({ width: 390 }), { phoneScreen: 'list', showPreview: false });
  assert.deepEqual(initialPhoneState({ width: 390, hashOpen: 'page:kontakt' }), { phoneScreen: 'edit', showPreview: false });
  assert.deepEqual(initialPhoneState({ width: 700 }), { phoneScreen: 'list', showPreview: false });
  assert.deepEqual(initialPhoneState({ width: 701 }), { phoneScreen: 'edit', showPreview: false });
  assert.deepEqual(initialPhoneState({ width: 1440, hashOpen: 'settings' }), { phoneScreen: 'edit', showPreview: false });
});

test('"Desktop" draws the page 1200 px wide, scaled down to the room; mobile and a phone at their own width', () => {
  assert.deepEqual(frameMetrics({ width: 600, height: 700 }), { width: 1200, height: 1400, scale: 0.5 });
  assert.deepEqual(frameMetrics({ width: 1300, height: 700 }), { width: 1300, height: 700, scale: 1 });
  assert.deepEqual(frameMetrics({ width: 390, height: 700, mobile: true }), { width: 390, height: 700, scale: 1 });
  assert.deepEqual(frameMetrics({ width: 390, height: 700, phone: true }), { width: 390, height: 700, scale: 1 });
  assert.equal(frameMetrics({ width: 0, height: 700 }), null);
});

test('camera capture is offered for image pickers only', () => {
  assert.equal(cameraUploadAvailable({ image: true, canMedia: true, accept: ['.jpg', '.png'] }), true);
  assert.equal(cameraUploadAvailable({ image: false, canMedia: true, accept: ['.pdf'] }), false);
  assert.equal(cameraUploadAvailable({ image: true, canMedia: false, accept: ['.jpg'] }), false);
  assert.equal(cameraUploadAvailable({ image: true, canMedia: true, accept: [] }), false);
});

test('nested lists inside collapsed groups auto-open on phone only so opening hours stay within two taps', () => {
  assert.equal(autoOpenListCount({ phone: true, inCollapsed: true, typed: false, count: 1 }), 1);
  assert.equal(autoOpenListCount({ phone: true, inCollapsed: true, typed: false, count: 3 }), 3);
  assert.equal(autoOpenListCount({ phone: true, inCollapsed: true, typed: false, count: 5 }), 1);
  assert.equal(autoOpenListCount({ phone: true, inCollapsed: true, typed: false, count: 0 }), 0);
  assert.equal(autoOpenListCount({ phone: false, inCollapsed: true, typed: false, count: 2 }), 0);
  assert.equal(autoOpenListCount({ phone: true, inCollapsed: false, typed: false, count: 2 }), 0);
  assert.equal(autoOpenListCount({ phone: true, inCollapsed: true, typed: true, count: 2 }), 0);
});

test('resolveImageTarget re-resolves live image fields after rebuild and rejects missing targets', () => {
  const pictureSchema = {
    widget: 'object',
    fields: [{ name: 'src', widget: 'image' }, { name: 'focus', widget: 'focus', image: 'src' }],
  };
  const schemaAt = (at) => {
    const key = JSON.stringify(at);
    if (key === '["sections",1,"image","src"]') return { widget: 'image' };
    if (key === '["sections",1,"image"]') return pictureSchema;
    if (key === '["seo"]') return { widget: 'object', fields: [{ name: 'image', widget: 'image' }] };
    if (key === '["seo","image"]') return { widget: 'image' };
    return null;
  };

  // Live section exists: updates live data and clears stale focal point.
  const live = { sections: [{ type: 'text' }, { type: 'hero', image: { src: 'assets/img/old.png', focus: '20% 30%' } }] };
  const target = resolveImageTarget({ root: live, path: ['sections', 1, 'image', 'src'], schemaAt });
  assert.ok(target);
  target.apply(live, 'assets/img/new.png');
  assert.equal(live.sections[1].image.src, 'assets/img/new.png');
  assert.equal(live.sections[1].image.focus, undefined);

  // Missing intermediate object (e.g. seo) is not created during resolution, only on apply.
  const noSeo = { title: 'Start' };
  const seoTarget = resolveImageTarget({ root: noSeo, path: ['seo', 'image'], schemaAt });
  assert.ok(seoTarget);
  assert.equal(noSeo.seo, undefined);
  seoTarget.apply(noSeo, 'assets/img/share.png');
  assert.equal(noSeo.seo.image, 'assets/img/share.png');

  // Target gone (deleted section, wrong widget, or deleted entry) returns null.
  assert.equal(resolveImageTarget({ root: { sections: [{ type: 'text' }] }, path: ['sections', 1, 'image', 'src'], schemaAt }), null);
  assert.equal(resolveImageTarget({ root: live, path: ['sections', 1, 'image', 'src'], schemaAt: () => ({ widget: 'string' }) }), null);
  assert.equal(resolveImageTarget({ root: null, path: ['sections', 1, 'image', 'src'], schemaAt }), null);
});
