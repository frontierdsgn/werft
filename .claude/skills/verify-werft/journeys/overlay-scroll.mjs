import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'overlay-scroll');
const theme = path.join(j.run.site, 'theme/index.js');
const content = path.join(j.run.site, 'content/pages/index.json');
const photo = path.join(j.run.site, 'assets/img/scroll-photo.svg');
const originalTheme = fs.readFileSync(theme, 'utf8');
const originalContent = fs.readFileSync(content, 'utf8');
const section = j.page.frameLocator('#ve-frame').locator('section.scroll-photo');
const image = section.getByRole('img', { name: 'Hohes Foto' });
const overlay = j.page.locator('#ve-overlay');
const preview = j.page.frameLocator('#ve-frame');
const outlined = (state) => preview.locator(`[data-ve-outline~="${state}"]`);
const wait = { timeout: 5000 };
const fixturePaths = ['theme/index.js', 'content/pages/index.json', 'assets/img/scroll-photo.svg'];
function commitFixture(message) {
  j.git('add', '--', ...fixturePaths);
  j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-m', message, '--', ...fixturePaths);
}
let fixtureCommitted = false;

async function prepare(page, { delta, wheel }) {
  await page.evaluate(({ delta, wheel }) => {
    const frame = document.querySelector('#ve-frame');
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    const section = doc.querySelector('.scroll-photo');
    const image = section.querySelector('img');
    const header = doc.querySelector('nav');
    const start = win.scrollY;
    const targets = [[section, '[data-ve-outline~="section"]'], [image, '[data-ve-outline~="image"]']];
    win.scrollSamples = new Promise((resolve) => {
      const samples = [];
      let attempts = 0;
      let previous = start;
      function sample() {
        const y = win.scrollY;
        if (y !== previous) {
          const scale = frame.getBoundingClientRect().width / frame.offsetWidth;
          const errors = targets.map(([node, selector]) => {
            const rect = node.getBoundingClientRect();
            const marked = doc.querySelector(selector);
            const outline = marked?.getBoundingClientRect();
            if (!outline) return null;
            const style = win.getComputedStyle(marked);
            if (style.outlineStyle === 'none') return null;
            const expansion = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
            return Math.max(...['left', 'top', 'right', 'bottom'].map((edge, index) =>
              Math.abs(outline[edge] + (index < 2 ? -expansion : expansion) - rect[edge]) * scale));
          });
          samples.push({ y, scale, headerTop: header.getBoundingClientRect().top, errors });
          previous = y;
        }
        if (++attempts < 120 && Math.abs(y - start) < Math.abs(delta)) win.requestAnimationFrame(sample);
        else resolve(samples);
      }
      win.requestAnimationFrame(sample);
    });
    if (!wheel) win.scrollBy({ top: delta, behavior: 'smooth' });
  }, { delta, wheel });
  if (wheel) await page.mouse.wheel(0, delta);
  return page.evaluate(() => document.querySelector('#ve-frame').contentWindow.scrollSamples);
}

try {
  const fixture = originalTheme
    .replace("  blocks: {", `  blocks: {
    scrollPhoto: {
      label: 'Foto', fields: [fields.picture('photo', 'Foto')],
      render: (s, ctx) => ctx.html\`<section class="scroll-photo">\${ctx.img(s.photo)}</section>\`,
    },`)
    .replace('</head>', '<style>body{overflow-x:clip!important}nav{position:sticky;top:0;z-index:1;background:white}.scroll-photo img{display:block;width:100%;height:2600px;object-fit:cover}.text{min-height:1600px}</style></head>');
  const data = JSON.parse(originalContent);
  data.sections.unshift({ type: 'scrollPhoto', photo: { src: '/assets/img/scroll-photo.svg', alt: 'Hohes Foto' } });
  fs.writeFileSync(photo, '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="1300"><rect width="600" height="1300" fill="#355c67"/><circle cx="300" cy="500" r="220" fill="#e2bb85"/></svg>');
  fs.writeFileSync(content, JSON.stringify(data));
  fs.writeFileSync(theme, fixture);
  commitFixture('Set up overlay scroll fixture');
  fixtureCommitted = true;
  const deadline = Date.now() + 15000;
  while ((await (await fetch(j.run.url + '/admin/site/theme/index.js')).text()) !== fixture) {
    expect(Date.now() < deadline, 'the scroll fixture is not served');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  await j.signIn();
  await (await sidebar(j.page)).getByRole('button', { name: /^Start/ }).click();
  await j.step('hover the section and image, then select the image and its section', async () => {
    await image.hover({ position: { x: 120, y: 120 } });
    await outlined('image').waitFor(wait);
    await outlined('section-hover').waitFor(wait);
    await image.click({ position: { x: 120, y: 120 } });
    const panel = j.page.locator('#ve-panel');
    await panel.getByRole('button', { name: 'Bild ändern' }).waitFor(wait);
    await panel.getByRole('button', { name: 'Fertig' }).click();
    await overlay.locator('.ve-section-bar').waitFor(wait);
  });
  for (const [label, width, mobile] of [['desktop-1600', 1600, false], ['desktop-1024', 1024, false], ['mobile-preview', 1024, true]]) {
    await j.page.setViewportSize({ width, height: 900 });
    if (mobile) await j.page.getByRole('button', { name: 'Mobile Ansicht' }).click();
    await j.page.waitForFunction((mobile) => (document.querySelector('#ve-frame').offsetWidth === 390) === mobile, mobile);
    await section.evaluate((node) => node.ownerDocument.defaultView.scrollTo({ top: 0, behavior: 'instant' }));
    await image.hover({ position: { x: 120, y: 200 } });
    await outlined('image').waitFor(wait);
    for (const [method, delta, wheel] of [['wheel', 120, true], ['programmatic', 180, false]]) {
      await j.step(`${label} ${method} keeps both outlines within 2 px`, async (page) => {
        const result = await prepare(page, { delta, wheel });
        j.record(`${label}-${method}.json`, result);
        expect(result.length > 0, 'the preview did not scroll');
        expect(result.every(({ errors }) => errors.every((px) => px !== null && px <= 2)), JSON.stringify(result));
        expect(Math.abs(result.at(-1).headerTop) <= 1, 'the header did not stick');
      });
    }
  }
  await j.step('wheel scroll moves hover to the section under a stationary pointer', async (page) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.getByRole('button', { name: 'Desktop-Ansicht' }).click();
    await page.waitForFunction(() => document.querySelector('#ve-frame').offsetWidth === 1200);
    const pointer = await image.evaluate((node) => {
      const win = node.ownerDocument.defaultView;
      const frame = win.frameElement;
      win.scrollBy({ top: node.getBoundingClientRect().bottom - 250, behavior: 'instant' });
      const stage = frame.getBoundingClientRect();
      const scale = stage.width / frame.offsetWidth;
      return { x: stage.left + 130 * scale, y: stage.top + 200 * scale };
    });
    await page.mouse.move(pointer.x, pointer.y);
    await overlay.locator('.ve-image-chip').waitFor(wait);
    await page.mouse.wheel(0, 600);
    await page.waitForFunction(() => document.querySelector('#ve-frame').contentDocument.querySelector('.scroll-photo img').getBoundingClientRect().bottom <= 0);
    const result = await page.evaluate(({ x, y }) => {
      const frame = document.querySelector('#ve-frame');
      const stage = frame.getBoundingClientRect();
      const scale = stage.width / frame.offsetWidth;
      const doc = frame.contentDocument;
      const hit = doc.elementFromPoint((x - stage.left) / scale, (y - stage.top) / scale);
      const target = hit?.closest('[data-werft-section]');
      const rect = target?.getBoundingClientRect();
      const outline = doc.querySelector('[data-ve-outline~="section-hover"]');
      return {
        target: target?.className,
        error: outline && rect ? Math.abs(outline.getBoundingClientRect().top - rect.top) * scale : null,
        matches: outline === target,
        imageHover: !!doc.querySelector('[data-ve-outline~="image"]') || !!document.querySelector('#ve-overlay .ve-image-chip'),
      };
    }, pointer);
    j.record('stationary-pointer.json', result);
    expect(result.target === 'text' && result.matches && result.error !== null && result.error <= 2 && !result.imageHover, JSON.stringify(result));
    await page.getByRole('button', { name: 'Desktop-Ansicht' }).hover();
    await section.evaluate((node) => node.ownerDocument.defaultView.scrollBy({ top: 20, behavior: 'instant' }));
    await outlined('section-hover').waitFor({ state: 'hidden', ...wait });
  });

} finally {
  fs.writeFileSync(theme, originalTheme);
  fs.writeFileSync(content, originalContent);
  fs.rmSync(photo, { force: true });
  try { if (fixtureCommitted) commitFixture('Restore overlay scroll fixture'); } finally { await j.done(); }
}
