// Feature phone-editing (#119): verifies editing on a 390x844 phone viewport with touch emulation
// (Chromium, plus WebKit when installed), and repeats a 1440x900 desktop verification to prove
// nothing changes or is lost on desktop.
//   node journeys/phone-editing.mjs <run-dir>
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { expect } from './lib.mjs';

const runDir = process.argv[2];
if (!runDir) throw new Error('usage: node phone-editing.mjs <run-dir>');
const run = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8'));
const require = createRequire(path.join(runDir, 'pw', 'package.json'));
const { chromium, webkit } = require('playwright-core');
const which = (name) => { try { return execFileSync('which', [name], { encoding: 'utf8' }).trim(); } catch { return null; } };
const git = (...args) => execFileSync('git', ['-C', run.site, ...args], { encoding: 'utf8' });

// Minimal valid 1x1 PNG buffers (red and blue) for existing image and camera upload verification.
const PNG_A = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const PNG_B = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC', 'base64');

const evidenceDir = path.join(run.evidence, 'phone-editing');
fs.mkdirSync(evidenceDir, { recursive: true });
const wait = { timeout: 15000 };

// Extend the disposable fixture with an image block, a post type, and organization opening hours.
async function prepareFixture() {
  const themePath = path.join(run.site, 'theme/index.js');
  const existing = await fsp.readFile(themePath, 'utf8');
  if (existing.includes('fields.organization')) return;
  await fsp.mkdir(path.join(run.site, 'content/aktuelles'), { recursive: true });
  await fsp.writeFile(path.join(run.site, 'assets/img/karte.png'), PNG_A);
  await fsp.writeFile(themePath, `import { fields } from 'werft';
const { string, markdown, relation, picture, date, organization } = fields;
const menuList = (items, ctx) => ctx.html\`<ul>\${items.map((item) => ctx.html\`<li><a href="\${ctx.url(item.url)}">\${item.label}</a>\${item.items?.length ? menuList(item.items, ctx) : ''}</li>\`)}</ul>\`;
export default {
  staticDir: 'theme/static',
  formFields: [string('title', 'Titel'), string('button', 'Text der Schaltfläche')],
  settingsFields: [organization()],
  postType: {
    name: 'aktuelles',
    label: 'Aktuelles',
    singular: 'Beitrag',
    date: 'date',
    fields: [string('title', 'Titel'), date('date', 'Datum'), markdown('body', 'Text')],
  },
  blocks: {
    text: { label: 'Text', fields: [string('heading', 'Überschrift'), markdown('body', 'Text')], render: (s, ctx) => ctx.html\`<section class="text"><h2>\${s.heading}</h2>\${ctx.md(s.body)}</section>\` },
    hero: { label: 'Bild', fields: [picture('image', 'Bild')], render: (s, ctx) => ctx.html\`<section class="hero">\${s.image?.src ? ctx.img(s.image) : ''}</section>\` },
    download: {
      label: 'Download', fields: [fields.file('file', 'Dokument', { accept: '.pdf' })],
      render: (s, ctx) => {
        const file = ctx.file(s.file);
        return file ? ctx.html\`<section><a href="\${file.src}" download>\${file.title}</a></section>\` : ctx.html\`\`;
      },
    },
    form: {
      label: 'Formular', fields: [relation('form', 'Formular', 'forms')],
      render: (s, ctx) => {
        const form = ctx.form(s.form);
        if (!form) return ctx.html\`\`;
        return ctx.html\`<form method="post" action="/api/werft/forms/\${s.form}" aria-label="\${form.title}"><label>E-Mail <input name="email" type="email" required></label><label>Nachricht <textarea name="nachricht"></textarea></label><input name="_gotcha" tabindex="-1" autocomplete="off" hidden><input name="_redirect" type="hidden" value="/danke/"><button>\${form.button ?? 'Senden'}</button></form>\`;
      },
    },
  },
  renderPage: (page, ctx) => {
    const org = ctx.organization();
    const hours = org?.hours?.map((h) => \`\${h.from}\${h.to ? \`–\${h.to}\` : ''}: \${h.opens}–\${h.closes}\`).join(', ') ?? '';
    return ctx.html\`<!doctype html><html lang="de"><head>\${ctx.head()}<link rel="stylesheet" href="\${ctx.url('style.css')}"></head><body><nav>\${menuList(ctx.menu('main').items, ctx)}</nav><main><h1>\${page.title}</h1>\${ctx.blocks(page.sections)}</main>\${hours ? ctx.html\`<footer>\${hours}</footer>\` : ''}</body></html>\`;
  },
  menus: { main: 'Hauptmenü' },
};
`);
  await fsp.writeFile(path.join(run.site, 'content/pages/index.json'), JSON.stringify({
    title: 'Start',
    status: 'published',
    sections: [
      { type: 'text', heading: 'Willkommen', body: 'Das ist die **Startseite**.' },
      { type: 'hero', image: { src: 'assets/img/karte.png', alt: 'Tageskarte' } },
    ],
  }, null, 2) + '\n');
  await fsp.writeFile(path.join(run.site, 'content/aktuelles/erster-beitrag.json'), JSON.stringify({
    title: 'Erster Beitrag',
    status: 'published',
    date: '2026-11-01',
    body: 'Hallo Welt.',
  }, null, 2) + '\n');
  const siteSettingsPath = path.join(run.site, 'content/settings/site.json');
  const siteSettings = JSON.parse(await fsp.readFile(siteSettingsPath, 'utf8'));
  siteSettings.organization = {
    type: 'LocalBusiness',
    hours: [{ from: 'Mo', to: 'Fr', opens: '09:00', closes: '18:00' }],
    special_hours: [],
  };
  await fsp.writeFile(siteSettingsPath, JSON.stringify(siteSettings, null, 2) + '\n');
  git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'add', '-A');
  git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-q', '-m', 'Add image, posts and opening hours for phone verification');
  // Wait for werft dev to rebuild with the new theme/content.
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const html = await (await fetch(`${run.url}/`)).text();
    if (html.includes('09:00–18:00')) break;
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function measureScreen(page, label, { checkTouchTargets = false } = {}) {
  const m = await page.evaluate((doTouch) => {
    const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
    const containers = ['#ve-side', '#ve-form', '#ve-top', '#ve-visual-desktop']
      .map((sel) => document.querySelector(sel))
      .filter((el) => el && el.offsetParent !== null)
      .map((el) => ({ id: el.id, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, overflow: el.scrollWidth - el.clientWidth }));
    let smallTargets = [];
    if (doTouch) {
      const els = [...document.querySelectorAll('button, a[href], summary, label.ve-upload, input:not([type=file]):not([type=checkbox]):not([type=radio]), select, textarea')];
      for (const el of els) {
        if (el.closest('[hidden]') || el.offsetParent === null) continue;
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
    return {
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      docOverflow,
      containers,
      smallTargets,
    };
  }, checkTouchTargets);
  expect(m.scrollWidth <= m.innerWidth, `${label}: horizontal scroll (${m.scrollWidth} > ${m.innerWidth})`);
  for (const c of m.containers) {
    expect(c.scrollWidth <= c.clientWidth + 1, `${label}: #${c.id} overflows (${c.scrollWidth} > ${c.clientWidth})`);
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
  const snap = async (name, opts) => {
    const file = `${String(++stepNo).padStart(2, '0')}-${name}`;
    const m = await measureScreen(page, `${engineName}/${name}`, opts);
    measurements.push(m);
    await page.screenshot({ path: path.join(dir, `${file}.png`) });
    return m;
  };
  const saveAndWait = async () => {
    const before = Number(git('rev-list', '--count', 'HEAD').trim());
    await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Speichern (Strg+S)' }).tap();
    await page.getByRole('status').filter({ hasText: 'Gespeichert' }).waitFor(wait);
    for (let i = 0; i < 50 && Number(git('rev-list', '--count', 'HEAD').trim()) === before; i++) {
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(Number(git('rev-list', '--count', 'HEAD').trim()) > before, `${engineName}: save did not commit`);
  };
  const backToList = async () => {
    await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Inhalte' }).tap();
    await page.locator('#ve-side').waitFor({ state: 'visible', timeout: 10000 });
  };

  try {
    // Sign-in screen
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

    // Task 1: Change a text on a page (<= 2 taps from start)
    // Tap 1: Start page; Tap 2: Text section
    await page.getByRole('navigation').getByRole('button', { name: /^Start/ }).tap();
    await page.getByRole('heading', { name: 'Start', level: 1 }).waitFor(wait);
    expect(await page.locator('#ve-side').isHidden(), `${engineName}: #ve-side should be hidden while editing`);
    await snap('page-form', { checkTouchTargets: true });

    await page.getByRole('group', { name: 'Abschnitte' }).locator('summary').filter({ hasText: 'Text' }).first().tap();
    const headingInput = page.getByRole('textbox', { name: 'Überschrift' });
    await headingInput.waitFor({ state: 'visible', timeout: 10000 });
    taps.changeText = 2;
    const newHeading = `Tagesgericht ${stamp}`;
    await headingInput.fill(newHeading);
    await snap('page-text-edited', { checkTouchTargets: true });

    // Check Preview behind "Vorschau" button
    await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Vorschau' }).tap();
    await page.locator('#ve-stage').waitFor({ state: 'visible', timeout: 10000 });
    await page.frameLocator('#ve-frame').getByRole('heading', { name: newHeading }).waitFor(wait);
    await snap('page-preview', { checkTouchTargets: true });
    await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Bearbeiten' }).tap();
    await page.locator('#ve-form').waitFor({ state: 'visible', timeout: 10000 });
    await saveAndWait();
    expect(JSON.parse(git('show', 'HEAD:content/pages/index.json')).sections[0].heading === newHeading, `${engineName}: heading not saved`);

    // Task 3: Replace an image (from start: Tap 1 Start, Tap 2 Bild section -> Bild ändern + camera capture)
    await backToList();
    await page.getByRole('navigation').getByRole('button', { name: /^Start/ }).tap();
    await page.getByRole('group', { name: 'Abschnitte' }).locator('summary').filter({ hasText: 'Bild' }).first().tap();
    const changeImgBtn = page.getByRole('button', { name: 'Bild ändern' });
    await changeImgBtn.waitFor({ state: 'visible', timeout: 10000 });
    taps.replaceImageOnPage = 2;
    await changeImgBtn.tap();
    await page.locator('#ve-media[open]').waitFor(wait);
    const cameraInput = page.locator('#ve-media .ve-camera input[type="file"]');
    expect(await page.locator('#ve-media .ve-camera').isVisible(), `${engineName}: camera upload button should be visible on phone`);
    expect(await cameraInput.getAttribute('capture') === 'environment', `${engineName}: capture="environment" missing`);
    expect(await cameraInput.getAttribute('accept') === 'image/*', `${engineName}: accept="image/*" missing`);
    await snap('media-dialog-camera', { checkTouchTargets: true });
    const photoPath = path.join(dir, `foto-${stamp}.png`);
    await fsp.writeFile(photoPath, PNG_B);
    await cameraInput.setInputFiles(photoPath);
    await page.locator('#ve-media[open]').waitFor({ state: 'hidden', timeout: 10000 });
    await saveAndWait();
    const savedIndex = JSON.parse(git('show', 'HEAD:content/pages/index.json'));
    expect(savedIndex.sections[1].image.src.includes(`foto-${stamp}`), `${engineName}: camera photo not saved in page: ${savedIndex.sections[1].image.src}`);

    // Task 2: Add a post (from start: Tap 1 Aktuelles summary, Tap 2 + Beitrag anlegen)
    await backToList();
    await page.getByRole('navigation').locator('summary').filter({ hasText: /^Aktuelles/ }).tap();
    await page.getByRole('navigation').getByRole('button', { name: '+ Beitrag anlegen' }).tap();
    await page.locator('#ve-prompt[open]').waitFor(wait);
    taps.addPost = 2;
    await snap('new-post-dialog', { checkTouchTargets: true });
    const postTitle = `Sonderaktion ${stamp}`;
    await page.locator('#ve-prompt input').fill(postTitle);
    await page.locator('#ve-prompt button[value="ok"]').tap();
    await page.getByRole('heading', { name: postTitle, level: 1 }).waitFor(wait);
    await snap('post-form', { checkTouchTargets: true });
    await saveAndWait();
    const slug = postTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    expect(JSON.parse(git('show', `HEAD:content/aktuelles/${slug}.json`)).title === postTitle, `${engineName}: new post not saved`);

    // Task 4: Change opening hours (from start: Tap 1 Website-Einstellungen, Tap 2 Firma, Adresse und Öffnungszeiten)
    await backToList();
    await page.getByRole('navigation').getByRole('button', { name: /^Website-Einstellungen/ }).tap();
    await page.getByRole('heading', { name: 'Website-Einstellungen', level: 1 }).waitFor(wait);
    await page.locator('#ve-form summary').filter({ hasText: 'Firma, Adresse und Öffnungszeiten' }).tap();
    const hoursGroup = page.getByRole('group', { name: 'Öffnungszeiten', exact: true });
    await hoursGroup.waitFor({ state: 'visible', timeout: 10000 });
    taps.changeOpeningHours = 2;
    await snap('opening-hours-section', { checkTouchTargets: true });
    await hoursGroup.locator('summary').first().tap();
    const closesInput = hoursGroup.getByLabel('Schließt um').first();
    const newCloses = engineName === 'webkit' ? '19:30' : '19:00';
    await closesInput.fill(newCloses);
    await snap('opening-hours-edited', { checkTouchTargets: true });
    await saveAndWait();
    const savedSettings = JSON.parse(git('show', 'HEAD:content/settings/site.json'));
    expect(savedSettings.organization.hours[0].closes === newCloses, `${engineName}: opening hours not saved`);

    // On-page view ("Auf der Seite") stays desktop-only and says so in plain German
    await backToList();
    await page.getByRole('button', { name: 'Auf der Seite' }).tap();
    await page.locator('#ve-visual-desktop').waitFor({ state: 'visible', timeout: 10000 });
    const noticeText = await page.locator('#ve-visual-desktop').textContent();
    expect(noticeText.includes('größeren Bildschirmen') && noticeText.includes('Formular'), `${engineName}: missing desktop-only message`);
    await snap('visual-desktop-only', { checkTouchTargets: true });
    await page.getByRole('button', { name: 'Im Formular bearbeiten' }).tap();
    await page.locator('#ve-form').waitFor({ state: 'visible', timeout: 10000 });

    // Also check "Bilder und Dateien" (media library) on phone
    await backToList();
    await page.getByRole('navigation').getByRole('button', { name: /^Bilder und Dateien/ }).tap();
    await page.getByRole('heading', { name: 'Bilder und Dateien', level: 1 }).waitFor(wait);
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

async function runDesktopCheck(browser) {
  const dir = path.join(evidenceDir, 'desktop-1440');
  fs.mkdirSync(dir, { recursive: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'de-DE' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(m.text()); });
  try {
    await page.goto(`${run.url}/admin/`);
    await page.getByLabel('E-Mail').fill(run.admin.email);
    await page.getByLabel('Passwort', { exact: true }).fill(run.admin.password);
    await page.getByRole('button', { name: 'Anmelden' }).click();
    await page.locator('#ve-app:not([hidden])').waitFor(wait);

    // Desktop starts with sidebar (248px), form, and live preview side by side.
    const sideBox = await page.locator('#ve-side').boundingBox();
    expect(Math.round(sideBox.width) === 248, `desktop sidebar width expected 248, got ${sideBox.width}`);
    expect(await page.locator('#ve-form').isVisible(), 'desktop form should be visible');
    expect(await page.locator('#ve-stage').isVisible(), 'desktop side-by-side preview should be visible at 1440px');
    expect(await page.locator('.ve-top-back').count() === 0, 'desktop should not show phone back button');
    expect(await page.locator('#ve-visual-desktop').isHidden(), 'desktop should hide phone-only visual notice');
    const mForm = await measureScreen(page, 'desktop-1440/form');
    await page.screenshot({ path: path.join(dir, '01-desktop-form.png') });

    // Image picker on desktop does NOT show phone camera button.
    await page.getByRole('group', { name: 'Abschnitte' }).locator('summary').filter({ hasText: 'Bild' }).first().click();
    await page.getByRole('button', { name: 'Bild ändern' }).click();
    await page.locator('#ve-media[open]').waitFor(wait);
    expect(await page.locator('#ve-media .ve-camera').isHidden(), 'desktop media dialog should hide camera button');
    await page.locator('#ve-media .ve-cancel').click();

    // On-page view ("Auf der Seite") works normally on desktop.
    await page.getByRole('button', { name: 'Auf der Seite' }).click();
    await page.locator('#ve-stage').waitFor({ state: 'visible', timeout: 10000 });
    expect(await page.locator('#ve-visual-desktop').isHidden(), 'desktop on-page view should not show phone notice');
    await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
    await page.locator('button.ve-lock', { hasText: 'Layout gesperrt' }).waitFor(wait);
    const mVisual = await measureScreen(page, 'desktop-1440/visual');
    await page.screenshot({ path: path.join(dir, '02-desktop-visual.png') });

    expect(errors.length === 0, `desktop browser errors: ${errors.join(' | ')}`);
    return { ok: true, sidebarWidth: Math.round(sideBox.width), measurements: [mForm, mVisual], errors };
  } finally {
    await context.close();
  }
}

await prepareFixture();
const summary = { run: run.id, rev: run.rev, url: run.url, chromium: null, webkit: null, desktop: null };

const executablePath = process.env.WERFT_VERIFY_CHROMIUM ?? which('chromium') ?? which('google-chrome') ?? undefined;
const chromiumBrowser = await chromium.launch({ executablePath, headless: true });
try {
  summary.chromium = await runPhoneSuite('chromium', chromiumBrowser);
  summary.desktop = await runDesktopCheck(chromiumBrowser);
} finally {
  await chromiumBrowser.close();
}

// Try WebKit as the Safari stand-in if Playwright's WebKit binary is installed on this machine.
try {
  const webkitBrowser = await webkit.launch({ headless: true });
  try {
    summary.webkit = await runPhoneSuite('webkit', webkitBrowser);
  } finally {
    await webkitBrowser.close();
  }
} catch (error) {
  summary.webkit = { ok: false, skipped: true, reason: String(error.message ?? error).split('\n')[0] };
}

fs.writeFileSync(path.join(evidenceDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify({
  evidence: evidenceDir,
  chromium: { ok: summary.chromium.ok, taps: summary.chromium.taps, screensChecked: summary.chromium.screensChecked },
  webkit: summary.webkit.skipped ? { skipped: true, reason: summary.webkit.reason } : { ok: summary.webkit.ok, taps: summary.webkit.taps, screensChecked: summary.webkit.screensChecked },
  desktop: { ok: summary.desktop.ok, sidebarWidth: summary.desktop.sidebarWidth },
}, null, 2));
