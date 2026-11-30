// Phone layout rules (admin/phone.js) and editor contracts for editing on a phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  PHONE_BREAKPOINT,
  isPhoneViewport,
  initialPhoneState,
  transitionViewport,
  previewMetrics,
  desktopOnlyVisual,
  cameraUploadAvailable,
  autoOpenListCount,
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
    desktopPreview: null,
  });
  assert.deepEqual(initialPhoneState({ width: 390, hashOpen: 'page:kontakt' }), {
    view: 'form',
    phoneScreen: 'edit',
    showPreview: false,
    desktopPreview: null,
  });
  assert.deepEqual(initialPhoneState({ width: 390, hashView: 'visual' }), {
    view: 'visual',
    phoneScreen: 'edit',
    showPreview: false,
    desktopPreview: null,
  });
});

test('desktop keeps the saved view, hash view and side-by-side preview threshold', () => {
  assert.deepEqual(initialPhoneState({ width: 1440, savedView: 'visual' }), {
    view: 'visual',
    phoneScreen: 'edit',
    showPreview: true,
    desktopPreview: true,
  });
  assert.deepEqual(initialPhoneState({ width: 1440, hashView: 'form', savedView: 'visual' }), {
    view: 'form',
    phoneScreen: 'edit',
    showPreview: true,
    desktopPreview: true,
  });
  assert.deepEqual(initialPhoneState({ width: 1024, savedView: 'form' }), {
    view: 'form',
    phoneScreen: 'edit',
    showPreview: false,
    desktopPreview: false,
  });
});

test('crossing the 700 px breakpoint preserves the user’s desktop preview setting', () => {
  // Desktop at 1440 with preview manually hidden → resize to phone → resize back to 1440.
  const toPhoneHidden = transitionViewport({ toPhone: true, width: 500, showPreview: false, desktopPreview: false });
  assert.deepEqual(toPhoneHidden, { showPreview: false, desktopPreview: false });
  assert.deepEqual(
    transitionViewport({ toPhone: false, width: 1440, showPreview: true, desktopPreview: toPhoneHidden.desktopPreview }),
    { showPreview: false, desktopPreview: false },
  );

  // Desktop at 1100 with preview manually shown → resize to phone → resize back to 1100.
  const toPhoneShown = transitionViewport({ toPhone: true, width: 500, showPreview: true, desktopPreview: true });
  assert.deepEqual(toPhoneShown, { showPreview: false, desktopPreview: true });
  assert.deepEqual(
    transitionViewport({ toPhone: false, width: 1100, showPreview: false, desktopPreview: toPhoneShown.desktopPreview }),
    { showPreview: true, desktopPreview: true },
  );

  // Started on phone (no desktop preference yet) → resize to desktop uses width >= 1200.
  assert.deepEqual(
    transitionViewport({ toPhone: false, width: 1440, showPreview: false, desktopPreview: null }),
    { showPreview: true, desktopPreview: null },
  );
  assert.deepEqual(
    transitionViewport({ toPhone: false, width: 1024, showPreview: false, desktopPreview: null }),
    { showPreview: false, desktopPreview: null },
  );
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

test('nested lists inside collapsed groups auto-open on phone only so opening hours stay within two taps', () => {
  assert.equal(autoOpenListCount({ phone: true, inCollapsed: true, typed: false, count: 1 }), 1);
  assert.equal(autoOpenListCount({ phone: true, inCollapsed: true, typed: false, count: 3 }), 3);
  assert.equal(autoOpenListCount({ phone: true, inCollapsed: true, typed: false, count: 5 }), 1);
  assert.equal(autoOpenListCount({ phone: true, inCollapsed: true, typed: false, count: 0 }), 0);
  assert.equal(autoOpenListCount({ phone: false, inCollapsed: true, typed: false, count: 2 }), 0);
  assert.equal(autoOpenListCount({ phone: true, inCollapsed: false, typed: false, count: 2 }), 0);
  assert.equal(autoOpenListCount({ phone: true, inCollapsed: true, typed: true, count: 2 }), 0);
});

test('admin markup includes camera capture for images and desktop-only notice for on-page view', async () => {
  const html = await readFile(new URL('index.html', ADMIN), 'utf8');
  assert.match(html, /<input[^>]+type="file"[^>]+accept="image\/\*"[^>]+capture="environment"/);
  assert.match(html, /id="ve-visual-desktop"/);
  assert.match(html, /id="ve-use-form"/);
  assert.match(html, /id="ve-side-save"/);
});
