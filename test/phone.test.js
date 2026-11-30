// Phone layout rules (admin/phone.js) and the admin markup/CSS contracts for editing on a phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  PHONE_BREAKPOINT,
  isPhoneViewport,
  initialPhoneState,
  previewMetrics,
  desktopOnlyVisual,
  cameraUploadAvailable,
} from '../admin/phone.js';

const ADMIN = new URL('../admin/', import.meta.url);

test('phone breakpoint classifies narrow viewports and keeps desktop unchanged', () => {
  assert.equal(PHONE_BREAKPOINT, 700);
  assert.equal(isPhoneViewport(390), true);
  assert.equal(isPhoneViewport(700), true);
  assert.equal(isPhoneViewport(701), false);
  assert.equal(isPhoneViewport(1440), false);
});

test('phone starts on the full-screen list in form view, ignoring a saved desktop visual view', () => {
  assert.deepEqual(initialPhoneState({ width: 390, savedView: 'visual' }), {
    view: 'form',
    phoneScreen: 'list',
    showPreview: false,
  });
  assert.deepEqual(initialPhoneState({ width: 390, hashOpen: 'page:kontakt' }), {
    view: 'form',
    phoneScreen: 'edit',
    showPreview: false,
  });
  assert.deepEqual(initialPhoneState({ width: 390, hashView: 'visual' }), {
    view: 'visual',
    phoneScreen: 'edit',
    showPreview: false,
  });
});

test('desktop keeps the saved view, hash view and side-by-side preview threshold', () => {
  assert.deepEqual(initialPhoneState({ width: 1440, savedView: 'visual' }), {
    view: 'visual',
    phoneScreen: 'edit',
    showPreview: true,
  });
  assert.deepEqual(initialPhoneState({ width: 1440, hashView: 'form', savedView: 'visual' }), {
    view: 'form',
    phoneScreen: 'edit',
    showPreview: true,
  });
  assert.deepEqual(initialPhoneState({ width: 1024, savedView: 'form' }), {
    view: 'form',
    phoneScreen: 'edit',
    showPreview: false,
  });
});

test('preview renders 1:1 at mobile width on a phone and scaled from 1200px on desktop', () => {
  assert.deepEqual(previewMetrics({ phone: true, stageWidth: 390, stageHeight: 740 }), {
    width: 390,
    height: 740,
    scale: 1,
  });
  assert.deepEqual(previewMetrics({ phone: false, stageWidth: 600, stageHeight: 800 }), {
    width: 1200,
    height: 1600,
    scale: 0.5,
  });
  assert.deepEqual(previewMetrics({ phone: false, stageWidth: 1400, stageHeight: 800 }), {
    width: 1400,
    height: 800,
    scale: 1,
  });
  assert.equal(previewMetrics({ phone: true, stageWidth: 0, stageHeight: 740 }), null);
});

test('on-page view is desktop-only on a phone and camera capture is offered for image pickers only', () => {
  assert.equal(desktopOnlyVisual({ phone: true, view: 'visual' }), true);
  assert.equal(desktopOnlyVisual({ phone: true, view: 'form' }), false);
  assert.equal(desktopOnlyVisual({ phone: false, view: 'visual' }), false);

  assert.equal(cameraUploadAvailable({ image: true, canMedia: true, accept: ['.jpg', '.png'] }), true);
  assert.equal(cameraUploadAvailable({ image: false, canMedia: true, accept: ['.pdf'] }), false);
  assert.equal(cameraUploadAvailable({ image: true, canMedia: false, accept: ['.jpg'] }), false);
  assert.equal(cameraUploadAvailable({ image: true, canMedia: true, accept: [] }), false);
});

test('admin markup includes camera capture for images and desktop-only notice for on-page view', async () => {
  const html = await readFile(new URL('index.html', ADMIN), 'utf8');
  assert.match(html, /<input[^>]+type="file"[^>]+accept="image\/\*"[^>]+capture="environment"/);
  assert.match(html, /id="ve-visual-desktop"/);
  assert.match(html, /id="ve-use-form"/);
  const css = await readFile(new URL('admin.css', ADMIN), 'utf8');
  assert.match(css, /@media\s*\(max-width:\s*700px\)/);
  assert.match(css, /min-height:\s*44px/);
});
