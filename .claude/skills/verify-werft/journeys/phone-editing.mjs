// Feature phone-editing (#119): verifies editing on a 390x844 phone viewport with touch emulation
// (Chromium and WebKit): the list, then the entry's panel with Inhalt / Details / Vorschau / Speichern in the
// bottom bar; and repeats a 1440x900 desktop verification (the page beside the panel, the sidebar
// as a drawer) to prove nothing is lost on desktop.
//   node journeys/phone-editing.mjs [--engine chromium|webkit|all] <run-dir>
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { expect, builtFrom } from './lib.mjs';

const args = process.argv.slice(2);
let engineArg = 'all';
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--engine' && args[i + 1]) { engineArg = args[++i]; }
  else positional.push(args[i]);
}
const runDir = positional[0];
if (!runDir || !['all', 'chromium', 'webkit'].includes(engineArg)) {
  throw new Error('usage: node phone-editing.mjs [--engine chromium|webkit|all] <run-dir>');
}
const run = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8'));
const require = createRequire(path.join(runDir, 'pw', 'package.json'));
const { chromium, webkit } = require('playwright-core');
const which = (name) => { try { return execFileSync('which', [name], { encoding: 'utf8' }).trim(); } catch { return null; } };
const git = (...a) => execFileSync('git', ['-C', run.site, ...a], { encoding: 'utf8' });

// Minimal valid 1x1 PNG buffers (red and blue) for existing image and camera upload verification.
const PNG_A = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const PNG_B = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC', 'base64');
const LONG_UNBROKEN_TITLE = 'SehrLangerUnunterbrochenerSeitentitelOhneLeerzeichenZumTestenDesLinkDialogsAufDemHandy';

const evidenceDir = path.join(run.evidence, 'phone-editing');
fs.mkdirSync(evidenceDir, { recursive: true });
const wait = { timeout: 15000 };

// Surgically extend the disposable fixture without removing anything other journeys rely on
// (keeps `menus: { main: 'Hauptmenü' },`, `</main></body>`, existing `settingsFields`, and all
// existing blocks intact so journeys compose in either order).
async function prepareFixture() {
  const themePath = path.join(run.site, 'theme/index.js');
  const existing = await fsp.readFile(themePath, 'utf8');
  let next = existing;
  if (!next.includes('fields.organization')) {
    if (next.includes('settingsFields: [')) {
      next = next.replace('settingsFields: [', 'settingsFields: [fields.organization(), ');
    } else {
      next = next.replace('  formFields: [', '  settingsFields: [fields.organization()],\n  formFields: [');
    }
  }
  if (!next.includes('postType:')) {
    next = next.replace(
      '  formFields: [',
      "  postType: { name: 'aktuelles', label: 'Aktuelles', singular: 'Beitrag', date: 'date', fields: [string('title', 'Titel'), fields.date('date', 'Datum'), markdown('body', 'Text')] },\n  formFields: [",
    );
  }
  next = next.replace(
    "text: { label: 'Text', fields: [string('heading', 'Überschrift'), markdown('body', 'Text')],",
    "text: { label: 'Text', fields: [string('heading', 'Überschrift', { maxLength: 80 }), markdown('body', 'Text')],",
  );
  if (!next.includes("hero: { label: 'Bild'")) {
    next = next.replace(
      "  blocks: {\n",
      "  blocks: {\n    hero: { label: 'Bild', fields: [fields.picture('image', 'Bild')], render: (s, ctx) => ctx.html`<section class=\"hero\">${s.image?.src ? ctx.img(s.image) : ''}</section>` },\n",
    );
  }
  // Render organization hours inside <main> while keeping `</main></body>` verbatim for other journeys.
  if (!next.includes('ctx.organization()')) {
    next = next.replace(
      '${ctx.blocks(page.sections)}</main>',
      "${ctx.blocks(page.sections)}${ctx.organization()?.hours?.length ? ctx.html`<section class=\"hours\">${ctx.organization().hours.map((h) => `${h.from}${h.to ? `–${h.to}` : ''}: ${h.opens}–${h.closes}`).join(', ')}</section>` : ''}</main>",
    );
  }
  let changed = false;
  if (next !== existing) {
    await fsp.writeFile(themePath, next);
    changed = true;
  }
  const imgPath = path.join(run.site, 'assets/img/karte.png');
  if (!fs.existsSync(imgPath)) {
    await fsp.writeFile(imgPath, PNG_A);
    changed = true;
  }
  await fsp.mkdir(path.join(run.site, 'content/aktuelles'), { recursive: true });
  const indexPath = path.join(run.site, 'content/pages/index.json');
  const indexData = JSON.parse(await fsp.readFile(indexPath, 'utf8'));
  if (!indexData.sections.some((s) => s.type === 'hero')) {
    indexData.sections.push({ type: 'hero', image: { src: 'assets/img/karte.png', alt: 'Tageskarte' } });
    await fsp.writeFile(indexPath, `${JSON.stringify(indexData, null, 2)}\n`);
    changed = true;
  }
  const longPagePath = path.join(run.site, 'content/pages/langer-titel.json');
  if (!fs.existsSync(longPagePath)) {
    await fsp.writeFile(longPagePath, `${JSON.stringify({
      title: LONG_UNBROKEN_TITLE,
      status: 'published',
      sections: [],
    }, null, 2)}\n`);
    changed = true;
  }
  const postPath = path.join(run.site, 'content/aktuelles/erster-beitrag.json');
  if (!fs.existsSync(postPath)) {
    await fsp.writeFile(postPath, `${JSON.stringify({
      title: 'Erster Beitrag',
      status: 'published',
      date: '2026-11-01',
      body: 'Hallo Welt.',
    }, null, 2)}\n`);
    changed = true;
  }
  const siteSettingsPath = path.join(run.site, 'content/settings/site.json');
  const siteSettings = JSON.parse(await fsp.readFile(siteSettingsPath, 'utf8'));
  if (!siteSettings.organization?.hours?.length) {
    siteSettings.organization = {
      ...(siteSettings.organization ?? {}),
      type: 'LocalBusiness',
      hours: [{ from: 'Mo', to: 'Fr', opens: '09:00', closes: '18:00' }],
      special_hours: siteSettings.organization?.special_hours ?? [],
    };
    await fsp.writeFile(siteSettingsPath, `${JSON.stringify(siteSettings, null, 2)}\n`);
    changed = true;
  }
  if (changed) {
    git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'add', '-A');
    git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-q', '-m', 'Extend fixture for phone verification');
  }
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const html = await (await fetch(`${run.url}/`)).text();
    if (html.includes('class="hours"')) break;
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function measureScreen(page, label, { checkTouchTargets = false, extraSelectors = [] } = {}) {
  const m = await page.evaluate(({ doTouch, extra }) => {
    const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
    const selectors = ['#ve-side', '#ve-form', '#ve-top', '#ve-phonebar', '#ve-stage', ...extra];
    const containers = selectors
      .map((sel) => document.querySelector(sel))
      .filter((el) => el && el.offsetParent !== null)
      .map((el) => ({ id: el.id || el.className, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, overflow: el.scrollWidth - el.clientWidth }));
    let smallTargets = [];
    if (doTouch) {
      const els = [...document.querySelectorAll('button, a[href], summary, label.ve-upload, input:not([type=file]):not([type=checkbox]):not([type=radio]), select, textarea')];
      for (const el of els) {
        // Links inside a text being edited are words of the text, not targets.
        if (el.closest('[hidden], [contenteditable]') || el.offsetParent === null) continue;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        if (r.height < 43.5 || r.width < 43.5) {
          smallTargets.push({
            tag: el.tagName.toLowerCase(),
            text: (el.getAttribute('aria-label') || el.textContent || el.id || '').trim().slice(0, 40),
            w: Math.round(r.width),
            h: Math.round(r.height),
          });
        }
      }
    }
    const top = document.querySelector('#ve-top');
    const topVisible = top && top.offsetParent !== null;
    return {
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      scrollY: window.scrollY,
      appScrollTop: document.querySelector('#ve-app')?.scrollTop ?? 0,
      topY: topVisible ? Math.round(top.getBoundingClientRect().y) : null,
      docOverflow,
      containers,
      smallTargets,
    };
  }, { doTouch: checkTouchTargets, extra: extraSelectors });
  expect(m.scrollWidth <= m.innerWidth, `${label}: horizontal scroll (${m.scrollWidth} > ${m.innerWidth})`);
  if (checkTouchTargets && !label.endsWith('/signin')) {
    expect(m.scrollY === 0 && m.appScrollTop === 0, `${label}: outer scroll shifted (scrollY=${m.scrollY}, appScrollTop=${m.appScrollTop})`);
    expect(m.topY === null || m.topY === 0, `${label}: #ve-top shifted off top (y=${m.topY})`);
  }
  for (const c of m.containers) {
    expect(c.scrollWidth <= c.clientWidth + 1, `${label}: ${c.id} overflows (${c.scrollWidth} > ${c.clientWidth})`);
  }
  if (checkTouchTargets) {
    expect(m.smallTargets.length === 0, `${label}: touch targets below 44px: ${JSON.stringify(m.smallTargets)}`);
  }
  return { label, ...m };
}

async function runPhoneSuite(engineName, browser) {
  const dir = path.join(evidenceDir, engineName);
  fs.mkdirSync(dir, { recursive: true });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    locale: 'de-DE',
  });
  const page = await context.newPage();
  const errors = [];
  const failed = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text()); });
  page.on('response', (r) => { if (r.status() >= 400) failed.push(`${r.status()} ${r.request().method()} ${r.url()}`); });

  const stamp = `${engineName}-${Date.now().toString(36)}`;
  const measurements = [];
  const taps = {};
  let stepNo = 0;
  let tapCount = 0;
  const resetTaps = () => { tapCount = 0; };
  const tap = async (locator) => { tapCount++; await locator.tap(); };
  const snap = async (name, opts) => {
    const file = `${String(++stepNo).padStart(2, '0')}-${name}`;
    const m = await measureScreen(page, `${engineName}/${name}`, opts);
    measurements.push(m);
    await page.screenshot({ path: path.join(dir, `${file}.png`) });
    return m;
  };
  // "Speichern" sits in the bottom bar on a phone, beside "Inhalt" and "Vorschau".
  const bottomBar = () => page.getByRole('toolbar', { name: 'Inhalt, Details, Vorschau und Speichern' });
  const saveAndWait = async () => {
    const before = Number(git('rev-list', '--count', 'HEAD').trim());
    await bottomBar().getByRole('button', { name: 'Speichern (Strg+S)' }).tap();
    await page.getByRole('status').filter({ hasText: 'Gespeichert' }).waitFor(wait);
    for (let i = 0; i < 50 && Number(git('rev-list', '--count', 'HEAD').trim()) === before; i++) {
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(Number(git('rev-list', '--count', 'HEAD').trim()) > before, `${engineName}: save did not commit`);
  };
  const backToList = async () => {
    await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Menü' }).tap();
    await page.locator('#ve-side').waitFor({ state: 'visible', timeout: 10000 });
  };

  try {
    // Sign-in screen
    await builtHead();
    await page.goto(`${run.url}/admin/`);
    await page.getByLabel('E-Mail').waitFor(wait);
    await snap('signin', { checkTouchTargets: true });
    await page.getByLabel('E-Mail').fill(run.admin.email);
    await page.getByLabel('Passwort', { exact: true }).fill(run.admin.password);
    await page.getByRole('button', { name: 'Anmelden' }).tap();
    await page.locator('#ve-app:not([hidden])').waitFor(wait);

    // Start screen: full-screen sidebar list
    await page.locator('#ve-side').waitFor({ state: 'visible', timeout: 10000 });
    expect(await page.locator('#ve-main').isHidden(), `${engineName}: #ve-main should be hidden on start list`);
    await snap('start-list', { checkTouchTargets: true });

    // Task 1: Change a text on a page (counted taps from start until editable textbox is visible)
    resetTaps();
    await tap(page.getByRole('navigation').getByRole('button', { name: /^Start/ }));
    await page.getByRole('heading', { name: 'Start', level: 1 }).waitFor(wait);
    expect(await page.locator('#ve-side').isHidden(), `${engineName}: #ve-side should be hidden while editing`);
    await snap('page-form', { checkTouchTargets: true });

    await tap(page.getByRole('group', { name: 'Abschnitte' }).locator('summary').filter({ hasText: 'Text' }).first());
    const headingInput = page.getByRole('textbox', { name: 'Überschrift' });
    await headingInput.waitFor({ state: 'visible', timeout: 10000 });
    taps.changeText = tapCount;
    expect(taps.changeText <= 2, `${engineName}: changeText took ${taps.changeText} taps (expected <= 2)`);

    // Blocked save (field limit > 80 chars) must keep the toolbar visible at y=0 (no document scroll)
    await headingInput.fill('X'.repeat(90));
    await bottomBar().getByRole('button', { name: 'Speichern (Strg+S)' }).tap();
    await page.getByRole('status').filter({ hasText: 'Nicht gespeichert' }).waitFor(wait);
    const topBoxAfterBlocked = await page.locator('#ve-top').boundingBox();
    const docScrollAfterBlocked = await page.evaluate(() => ({ scrollY: window.scrollY, appScrollTop: document.querySelector('#ve-app').scrollTop }));
    expect(Math.round(topBoxAfterBlocked.y) === 0 && docScrollAfterBlocked.scrollY === 0 && docScrollAfterBlocked.appScrollTop === 0,
      `${engineName}: blocked save shifted toolbar: top.y=${topBoxAfterBlocked.y}, scroll=${JSON.stringify(docScrollAfterBlocked)}`);

    // Saving the invalid edit from "Vorschau" must switch back to "Inhalt" and reveal the field.
    await bottomBar().getByRole('button', { name: 'Vorschau' }).tap();
    await page.locator('#ve-stage').waitFor({ state: 'visible', timeout: 10000 });
    await bottomBar().getByRole('button', { name: 'Speichern (Strg+S)' }).tap();
    await page.locator('#ve-stage').waitFor({ state: 'hidden', timeout: 10000 });
    await page.locator('#ve-form').waitFor({ state: 'visible', timeout: 10000 });
    await headingInput.waitFor({ state: 'visible', timeout: 10000 });
    expect(await headingInput.evaluate((n) => document.activeElement === n), `${engineName}: invalid heading not focused after saving from the preview`);
    const topBoxFromVisual = await page.locator('#ve-top').boundingBox();
    expect(Math.round(topBoxFromVisual.y) === 0, `${engineName}: toolbar shifted after saving from the preview: y=${topBoxFromVisual.y}`);

    const newHeading = `Tagesgericht ${stamp}`;
    await headingInput.fill(newHeading);
    await snap('page-text-edited', { checkTouchTargets: true });

    // Link dialog with a long unbroken page title must not scroll sideways at 390 px
    const rich = page.locator('#ve-form .ve-rich').first();
    await rich.click();
    await page.locator('#ve-form .ve-format button', { hasText: 'Link' }).first().tap();
    await page.locator('#ve-link[open]').waitFor(wait);
    await page.locator('#ve-link .ve-link-target', { hasText: LONG_UNBROKEN_TITLE }).waitFor(wait);
    await snap('link-dialog-long-title', { checkTouchTargets: true, extraSelectors: ['#ve-link', '#ve-link .ve-link-list'] });
    await page.locator('#ve-link header button').tap();
    await page.locator('#ve-link[open]').waitFor({ state: 'hidden', timeout: 10000 });

    // The page behind "Vorschau" in the bottom bar
    await bottomBar().getByRole('button', { name: 'Vorschau' }).tap();
    await page.locator('#ve-stage').waitFor({ state: 'visible', timeout: 10000 });
    await page.frameLocator('#ve-frame').getByRole('heading', { name: newHeading }).waitFor(wait);
    await snap('page-preview', { checkTouchTargets: true });
    // A tapped section in the preview opens in "Inhalt".
    await page.frameLocator('#ve-frame').getByRole('heading', { name: newHeading }).tap();
    await page.locator('#ve-form').waitFor({ state: 'visible', timeout: 10000 });
    expect(await bottomBar().getByRole('button', { name: 'Inhalt' }).getAttribute('aria-pressed') === 'true', `${engineName}: a tapped section did not open "Inhalt"`);
    await saveAndWait();
    expect(JSON.parse(git('show', 'HEAD:content/pages/index.json')).sections[0].heading === newHeading, `${engineName}: heading not saved`);

    // Task 3: Replace an image on a page (counted taps from start until editable camera upload control is visible)
    await backToList();
    resetTaps();
    await tap(page.getByRole('navigation').getByRole('button', { name: /^Start/ }));
    await tap(page.getByRole('group', { name: 'Abschnitte' }).locator('summary').filter({ hasText: 'Bild' }).first());
    const directCamera = page.getByRole('group', { name: 'Abschnitte' }).locator('.ve-image-field .ve-camera').first();
    const directCameraInput = directCamera.locator('input[type="file"]');
    await directCamera.waitFor({ state: 'visible', timeout: 10000 });
    taps.replaceImageOnPage = tapCount;
    expect(taps.replaceImageOnPage <= 2, `${engineName}: replaceImageOnPage took ${taps.replaceImageOnPage} taps (expected <= 2)`);
    expect(await directCameraInput.getAttribute('capture') === 'environment', `${engineName}: direct field capture="environment" missing`);
    expect(await directCameraInput.getAttribute('accept') === 'image/*', `${engineName}: direct field accept="image/*" missing`);
    const photoPath = path.join(dir, `foto-${stamp}.png`);
    await fsp.writeFile(photoPath, PNG_B);
    await directCameraInput.setInputFiles(photoPath);
    await saveAndWait();
    const savedIndex = JSON.parse(git('show', 'HEAD:content/pages/index.json'));
    expect(savedIndex.sections[1].image.src.includes(`foto-${stamp}`), `${engineName}: camera photo not saved in page: ${savedIndex.sections[1].image.src}`);

    // Slow camera upload while Undo rebuilds the form: must re-resolve the live field and update the displayed photo.
    const prevThumbSrc = await page.getByRole('group', { name: 'Abschnitte' }).locator('img.ve-thumb').first().getAttribute('src');
    await page.getByRole('textbox', { name: 'Titel', exact: true }).fill(`Start-temp-${stamp}`);
    await page.evaluate(() => {
      const orig = Blob.prototype.arrayBuffer;
      window.__releaseUpload = null;
      Blob.prototype.arrayBuffer = function (...args) {
        Blob.prototype.arrayBuffer = orig;
        return orig.apply(this, args).then((buf) => new Promise((resolve) => {
          window.__releaseUpload = () => resolve(buf);
        }));
      };
    });
    const slowPhotoPath = path.join(dir, `foto-slow-${stamp}.png`);
    await fsp.writeFile(slowPhotoPath, PNG_A);
    await directCameraInput.setInputFiles(slowPhotoPath);
    await page.waitForFunction(() => typeof window.__releaseUpload === 'function', null, wait);
    // Trigger Undo while the upload is in flight (rebuilds the form and detaches the old holder).
    await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: /Rückgängig/ }).tap();
    await page.evaluate(() => window.__releaseUpload());
    await page.waitForFunction((prev) => {
      const img = document.querySelector('#ve-form img.ve-thumb');
      return img && img.src.startsWith('blob:') && img.src !== prev && !document.querySelector('#ve-top .ve-save').disabled;
    }, prevThumbSrc, wait);
    await saveAndWait();
    const savedAfterSlow = JSON.parse(git('show', 'HEAD:content/pages/index.json'));
    expect(savedAfterSlow.sections[1].image.src.includes(`foto-slow-${stamp}`),
      `${engineName}: slow camera upload after undo did not update live entry: ${savedAfterSlow.sections[1].image.src}`);

    // Also verify the image picker dialog offers both gallery upload and camera capture
    await page.getByRole('button', { name: 'Bild ändern' }).tap();
    await page.locator('#ve-media[open]').waitFor(wait);
    expect(await page.locator('#ve-media .ve-camera').isVisible(), `${engineName}: modal camera upload button should be visible`);
    expect(await page.locator('#ve-media .ve-camera input[type="file"]').getAttribute('capture') === 'environment', `${engineName}: modal capture="environment" missing`);
    await snap('media-dialog-camera', { checkTouchTargets: true });
    await page.locator('#ve-media .ve-cancel').tap();
    await page.locator('#ve-media[open]').waitFor({ state: 'hidden', timeout: 10000 });

    // Task 2: Add a post (counted taps from start until title prompt input is visible)
    await backToList();
    resetTaps();
    await tap(page.getByRole('navigation').getByRole('button', { name: /^Aktuelles/ }));
    await tap(page.getByRole('navigation').getByRole('button', { name: '+ Beitrag anlegen' }));
    await page.locator('#ve-prompt[open]').waitFor(wait);
    await page.locator('#ve-prompt input').waitFor({ state: 'visible', timeout: 10000 });
    taps.addPost = tapCount;
    expect(taps.addPost <= 2, `${engineName}: addPost took ${taps.addPost} taps (expected <= 2)`);
    await snap('new-post-dialog', { checkTouchTargets: true });
    const postTitle = `Sonderaktion ${stamp}`;
    await page.locator('#ve-prompt input').fill(postTitle);
    await page.locator('#ve-prompt button[value="ok"]').tap();
    await page.getByRole('heading', { name: postTitle, level: 1 }).waitFor(wait);
    await snap('post-form', { checkTouchTargets: true });
    await saveAndWait();
    const slug = postTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    expect(JSON.parse(git('show', `HEAD:content/aktuelles/${slug}.json`)).title === postTitle, `${engineName}: new post not saved`);

    // Task 4: Change opening hours (counted taps from start until editable hours input is visible)
    await backToList();
    resetTaps();
    await tap(page.getByRole('navigation').getByRole('button', { name: /^Website-Einstellungen/ }));
    await page.getByRole('heading', { name: 'Website-Einstellungen', level: 1 }).waitFor(wait);
    await tap(page.locator('#ve-form summary').filter({ hasText: 'Firma, Adresse und Öffnungszeiten' }));
    const hoursGroup = page.getByRole('group', { name: 'Öffnungszeiten', exact: true });
    const closesInput = hoursGroup.getByLabel('Schließt um').first();
    await closesInput.waitFor({ state: 'visible', timeout: 10000 });
    taps.changeOpeningHours = tapCount;
    expect(taps.changeOpeningHours <= 2, `${engineName}: changeOpeningHours took ${taps.changeOpeningHours} taps (expected <= 2)`);
    const newCloses = engineName === 'webkit' ? '19:30' : '19:00';
    await closesInput.fill(newCloses);
    await snap('opening-hours-edited', { checkTouchTargets: true });
    await saveAndWait();
    const savedSettings = JSON.parse(git('show', 'HEAD:content/settings/site.json'));
    expect(savedSettings.organization.hours[0].closes === newCloses, `${engineName}: opening hours not saved`);

    // The list has no desktop tools, and a post added from it opens in its panel (never the
    // desktop sheet over the panel).
    await backToList();
    expect(await page.locator('#ve-pages .ve-icon').count() === 0, `${engineName}: desktop settings gears should stay hidden on phone`);
    const postsSummary = page.getByRole('navigation').getByRole('button', { name: /^Aktuelles/ });
    if (await postsSummary.getAttribute('aria-expanded') !== 'true') await postsSummary.tap();
    await page.getByRole('navigation').getByRole('button', { name: '+ Beitrag anlegen' }).tap();
    await page.locator('#ve-prompt[open]').waitFor(wait);
    const postFromVisual = `Aus-Ansicht ${stamp}`;
    await page.locator('#ve-prompt input').fill(postFromVisual);
    await page.locator('#ve-prompt button[value="ok"]').tap();
    await page.getByRole('heading', { name: postFromVisual, level: 1 }).waitFor(wait);
    expect(await page.locator('#ve-panel').isHidden(), `${engineName}: desktop side panel opened on phone after creating post from visual view`);
    await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: /Rückgängig/ }).tap();

    // Also verify "Bilder und Dateien" (media library) reaches Ersetzen / Foto aufnehmen in 1 tap
    await backToList();
    resetTaps();
    await tap(page.getByRole('navigation').getByRole('button', { name: /^Bilder und Dateien/ }));
    await page.getByRole('heading', { name: 'Bilder und Dateien', level: 1 }).waitFor(wait);
    await page.locator('#ve-form .ve-library .ve-upload').first().waitFor({ state: 'visible', timeout: 10000 });
    taps.replaceImageInLibrary = tapCount;
    expect(taps.replaceImageInLibrary <= 2, `${engineName}: replaceImageInLibrary took ${taps.replaceImageInLibrary} taps`);
    expect(await page.locator('#ve-form .ve-camera input[capture="environment"]').count() === 1, `${engineName}: media library missing camera upload`);
    await snap('media-library', { checkTouchTargets: true });

    expect(errors.length === 0, `${engineName}: browser errors: ${errors.join(' | ')}`);
    const unexpectedFailed = failed.filter((f) => !f.includes('/api/werft/me') && !f.includes('/api/werft/login/oauth/access_token'));
    expect(unexpectedFailed.length === 0, `${engineName}: unexpected HTTP errors: ${unexpectedFailed.join(' | ')}`);
    return { ok: true, engine: engineName, taps, screensChecked: measurements.length, measurements, errors, failed };
  } finally {
    await context.close();
  }
}

// The pages an engine saved show their new images only once the site is built from the last save.
const builtHead = () => builtFrom(run, git('rev-parse', 'HEAD').trim());

async function runDesktopCheck(browser) {
  const dir = path.join(evidenceDir, 'desktop-1440');
  fs.mkdirSync(dir, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'de-DE' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text()); });
  try {
    await builtHead();
    await page.goto(`${run.url}/admin/`);
    await page.getByLabel('E-Mail').fill(run.admin.email);
    await page.getByLabel('Passwort', { exact: true }).fill(run.admin.password);
    await page.getByRole('button', { name: 'Anmelden' }).click();
    await page.locator('#ve-app:not([hidden])').waitFor(wait);

    // The sidebar is a drawer behind "Menü"; the page stands beside the panel.
    expect(await page.locator('#ve-side').isHidden(), 'desktop sidebar should be a closed drawer at the start');
    await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Menü', exact: true }).click();
    await page.locator('#ve-side').waitFor({ state: 'visible', timeout: 10000 });
    const sideBox = await page.locator('#ve-side').boundingBox();
    // 366 px and its 1 px border.
    expect(Math.round(sideBox.width) === 367, `desktop drawer width expected 367, got ${sideBox.width}`);
    await page.screenshot({ path: path.join(dir, '01-desktop-drawer.png') });
    await page.getByRole('navigation').getByRole('button', { name: /^Start/ }).click();
    await page.locator('#ve-side').waitFor({ state: 'hidden', timeout: 10000 });
    expect(await page.locator('#ve-form').isVisible(), 'desktop panel should be visible');
    expect(await page.locator('#ve-stage').isVisible(), 'desktop page should be visible beside the panel');
    expect(await page.locator('.ve-top-back').count() === 0, 'desktop should not show phone back button');
    expect(await page.locator('#ve-phonebar').isHidden(), 'desktop should hide the phone bottom bar');
    const mForm = await measureScreen(page, 'desktop-1440/form');
    await page.screenshot({ path: path.join(dir, '02-desktop-panel.png') });

    // Resizing across 700 px and back keeps the page beside the panel.
    await page.setViewportSize({ width: 500, height: 844 });
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(await page.locator('#ve-stage').isVisible() && await page.locator('#ve-form').isVisible(), 'desktop page and panel after crossing 700 px');
    expect(await page.locator('#ve-phonebar').isHidden(), 'desktop bottom bar after crossing 700 px');

    // Image field and picker on desktop hide phone camera buttons.
    await page.getByRole('group', { name: 'Abschnitte' }).locator('summary').filter({ hasText: 'Bild' }).first().click();
    expect(await page.getByRole('group', { name: 'Abschnitte' }).locator('.ve-camera').first().isHidden(), 'desktop image field should hide camera button');
    await page.getByRole('group', { name: 'Abschnitte' }).getByRole('button', { name: 'Bild ändern' }).click();
    await page.locator('#ve-media[open]').waitFor(wait);
    expect(await page.locator('#ve-media .ve-camera').isHidden(), 'desktop media dialog should hide camera button');
    await page.locator('#ve-media .ve-cancel').click();

    // A click on a section of the page selects it (and edits the text clicked in place); after
    // Escape the section shows its tools.
    await page.frameLocator('#ve-frame').locator('[data-werft-section="0"]').first().click({ position: { x: 4, y: 4 } });
    await page.keyboard.press('Escape');
    await page.frameLocator('#ve-frame').locator('#ve-overlay .ve-section-bar').waitFor(wait);
    const mVisual = await measureScreen(page, 'desktop-1440/page');
    await page.screenshot({ path: path.join(dir, '03-desktop-section.png') });

    expect(errors.length === 0, `desktop browser errors: ${errors.join(' | ')}`);
    return { ok: true, sidebarWidth: Math.round(sideBox.width), measurements: [mForm, mVisual], errors };
  } finally {
    await context.close();
  }
}

await prepareFixture();
const summaryPath = path.join(evidenceDir, 'summary.json');
const existingSummary = fs.existsSync(summaryPath) ? JSON.parse(fs.readFileSync(summaryPath, 'utf8')) : {};
const summary = { ...existingSummary, run: run.id, rev: run.rev, url: run.url };

if (engineArg === 'all' || engineArg === 'chromium') {
  const executablePath = process.env.WERFT_VERIFY_CHROMIUM ?? which('chromium') ?? which('google-chrome') ?? undefined;
  let chromiumBrowser;
  try {
    chromiumBrowser = await chromium.launch({ executablePath, headless: true });
  } catch (error) {
    summary.chromium = { ok: false, skipped: true, reason: String(error.message ?? error).split('\n')[0] };
    process.exitCode = 3;
  }
  if (chromiumBrowser) {
    try {
      summary.chromium = await runPhoneSuite('chromium', chromiumBrowser);
      summary.desktop = await runDesktopCheck(chromiumBrowser);
    } finally {
      await chromiumBrowser.close();
    }
  }
}

if (engineArg === 'all' || engineArg === 'webkit') {
  let webkitBrowser;
  try {
    webkitBrowser = await webkit.launch({ headless: true });
  } catch (error) {
    // Missing WebKit binary/libraries -> exit 3 (not verified); never catch suite assertion failures.
    summary.webkit = { ok: false, skipped: true, reason: String(error.message ?? error).split('\n')[0] };
    process.exitCode = 3;
  }
  if (webkitBrowser) {
    try {
      summary.webkit = await runPhoneSuite('webkit', webkitBrowser);
    } finally {
      await webkitBrowser.close();
    }
  }
}

fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify({
  evidence: evidenceDir,
  ...(summary.chromium && { chromium: summary.chromium.skipped ? { skipped: true, reason: summary.chromium.reason } : { ok: summary.chromium.ok, taps: summary.chromium.taps, screensChecked: summary.chromium.screensChecked } }),
  ...(summary.webkit && { webkit: summary.webkit.skipped ? { skipped: true, reason: summary.webkit.reason } : { ok: summary.webkit.ok, taps: summary.webkit.taps, screensChecked: summary.webkit.screensChecked } }),
  ...(summary.desktop && { desktop: { ok: summary.desktop.ok, sidebarWidth: summary.desktop.sidebarWidth } }),
}, null, 2));
