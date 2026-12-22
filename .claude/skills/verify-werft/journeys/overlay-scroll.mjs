import fs from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'overlay-scroll');
const theme = path.join(j.run.site, 'theme/index.js');
const content = path.join(j.run.site, 'content/pages/index.json');
const photo = path.join(j.run.site, 'assets/img/scroll-photo.svg');
const originalTheme = fs.readFileSync(theme, 'utf8');
const originalContent = fs.readFileSync(content, 'utf8');
const preview = j.page.frameLocator('#ve-frame');
const overlay = preview.locator('#ve-overlay');
const section = preview.locator('section.scroll-photo');
const image = section.getByRole('img', { name: 'Hohes Foto' });
const wait = { timeout: 5000 };
const fixturePaths = ['theme/index.js', 'content/pages/index.json', 'assets/img/scroll-photo.svg'];
function commitFixture(message) {
  j.git('add', '--', ...fixturePaths);
  j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-m', message, '--', ...fixturePaths);
}
let fixtureCommitted = false;

// Minimal 8-bit RGB/RGBA PNG decoder so pixel checks need no external libraries.
function decodePng(buf) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    offset += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[src + x];
      const a = x >= bpp ? out[dst + x - bpp] : 0;
      const b = y > 0 ? out[dst - stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[dst - stride + x - bpp] : 0;
      out[dst + x] = (
        filter === 0 ? val
          : filter === 1 ? val + a
            : filter === 2 ? val + b
              : filter === 3 ? val + ((a + b) >> 1)
                : val + paeth(a, b, c)
      ) & 0xff;
    }
  }
  return { width, height, bpp, data: out };
}

function rgbAt(img, x, y) {
  const i = (y * img.width + x) * img.bpp;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
}

// Finds the first row of a solid color run in a vertical strip [x0..x1) within [y0..y1).
function findBandTop(img, x0, x1, y0, y1, match, { minFrac = 0.4, minHeight = 12, maxHeight = 60 } = {}) {
  let runStart = -1;
  for (let y = y0; y < y1; y++) {
    let hits = 0;
    const total = Math.max(1, x1 - x0);
    for (let x = x0; x < x1; x++) if (match(...rgbAt(img, x, y))) hits++;
    if (hits / total >= minFrac) {
      if (runStart < 0) runStart = y;
    } else if (runStart >= 0) {
      const h = y - runStart;
      if (h >= minHeight && h <= maxHeight) return runStart;
      runStart = -1;
    }
  }
  if (runStart >= 0) {
    const h = y1 - runStart;
    if (h >= minHeight && h <= maxHeight) return runStart;
  }
  return null;
}

// The editor's mark #11654f (17, 101, 79), its white lettering's edges included. The photo's teal
// #355c67 has more blue than green, the browser's link blue no green at all.
const isOverlayMark = (r, g, b) => r <= 140 && g - r >= 40 && g - b >= 8;
const isToolbarWhite = (r, g, b) => Math.min(r, g, b) >= 244;
const isPhotoTeal = (r, g, b) => Math.abs(r - 53) <= 22 && Math.abs(g - 92) <= 22 && Math.abs(b - 103) <= 22;

// Finds the photo's top edge (transition into teal #355c67, allowing a 2px outline) and the outline.
function findPhotoTopAndOutline(img, x0, x1, y0, y1) {
  let yPhoto = null;
  let yOutline = null;
  const total = Math.max(1, x1 - x0);
  for (let y = y0; y < y1 - 6; y++) {
    let teal = 0;
    for (let x = x0; x < x1; x++) if (isPhotoTeal(...rgbAt(img, x, y))) teal++;
    if (teal / total > 0.7) { yPhoto = y; break; }
  }
  if (yPhoto !== null) {
    for (let y = Math.max(y0, yPhoto - 8); y <= Math.min(y1 - 1, yPhoto + 4); y++) {
      let mark = 0;
      for (let x = x0; x < x1; x++) if (isOverlayMark(...rgbAt(img, x, y))) mark++;
      if (mark / total > 0.5) { yOutline = y; break; }
    }
  }
  return { yPhoto, yOutline };
}

// The section's tool bar: white on the photo, or above a narrow section white on the white page,
// where its border shows as a line darker than what is two rows above and below it.
function findBorder(img, x0, x1, y0, y1) {
  const light = (y) => { let sum = 0; for (let x = x0; x < x1; x++) sum += rgbAt(img, x, y).reduce((a, b) => a + b) / 3; return sum / (x1 - x0); };
  for (let y = y0 + 2; y < y1 - 2; y++) if (light(y) < light(y - 2) - 8 && light(y) < light(y + 2) - 8) return y;
  return null;
}
const findBar = (img, bar, yPhoto, onPhoto, y0, y1) => (onPhoto
  ? findBandTop(img, Math.round(bar.left + 6), Math.round(bar.right - 6), yPhoto + 2, y1, isToolbarWhite, { minHeight: 20 })
  : findBorder(img, Math.round(bar.left + 6), Math.round(bar.right - 6), y0, yPhoto - 2));

async function prepareDomSamples(page, { delta, wheel }) {
  await page.evaluate(({ delta, wheel }) => {
    const frame = document.querySelector('#ve-frame');
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    const section = doc.querySelector('.scroll-photo');
    const image = section.querySelector('img');
    const header = doc.querySelector('nav');
    const root = doc.querySelector('#ve-overlay-host').shadowRoot;
    const start = win.scrollY;
    const targets = [[section, '.ve-section:not(.ve-hover)'], [image, '.ve-image']];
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
            const outline = root.querySelector(selector)?.getBoundingClientRect();
            if (!outline) return null;
            return Math.max(...['left', 'top', 'right', 'bottom'].map((edge) => Math.abs(outline[edge] - rect[edge]) * scale));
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
    .replace('  blocks: {', `  blocks: {
    scrollPhoto: {
      label: 'Foto', fields: [fields.picture('photo', 'Foto')],
      render: (s, ctx) => ctx.html\`<section class="scroll-photo">\${ctx.img(s.photo)}</section>\`,
    },`)
    .replace('</head>', '<style>body{overflow-x:clip!important}header{background:white}nav{position:sticky;top:0;z-index:1;background:white;padding:14px 16px}.scroll-photo{margin-top:80px}.scroll-photo img{display:block;width:100%;height:2600px;object-fit:cover}.text{min-height:1600px}</style></head>');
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
  await j.step('overlay lives in one shadow-DOM layer inside the preview document', async (page) => {
    await image.hover({ position: { x: 120, y: 120 } });
    await overlay.locator('.ve-image').waitFor(wait);
    await overlay.locator('.ve-section.ve-hover').waitFor(wait);
    await image.click({ position: { x: 120, y: 120 } });
    const panel = page.locator('#ve-panel');
    await panel.getByRole('button', { name: 'Bild ändern' }).waitFor(wait);
    await panel.getByRole('button', { name: 'Fertig' }).click();
    await overlay.locator('.ve-section-bar').waitFor(wait);
    const arch = await page.evaluate(() => {
      const frame = document.querySelector('#ve-frame');
      const doc = frame.contentDocument;
      const host = doc.querySelector('#ve-overlay-host');
      const root = host?.shadowRoot;
      return {
        outerOverlay: !!document.querySelector('#ve-overlay'),
        hostParentTag: host?.parentElement?.localName ?? null,
        inBody: !!doc.body?.contains(host),
        hasShadowOverlay: !!root?.querySelector('#ve-overlay'),
        sectionOutline: !!root?.querySelector('.ve-section'),
        sectionBar: !!root?.querySelector('.ve-section-bar'),
        sectionChip: !!root?.querySelector('.ve-chip'),
        addButtons: root?.querySelectorAll('.ve-add').length ?? 0,
        dataVeOutlineCount: doc.querySelectorAll('[data-ve-outline]').length,
      };
    });
    j.record('architecture.json', arch);
    expect(!arch.outerOverlay && arch.hostParentTag === 'html' && !arch.inBody && arch.hasShadowOverlay
      && arch.sectionOutline && arch.sectionBar && arch.sectionChip && arch.addButtons === 2 && arch.dataVeOutlineCount === 0,
    JSON.stringify(arch));
  });

  // Real pixel-level verification via CDP screencast during threaded wheel scroll.
  const cdp = await j.page.context().newCDPSession(j.page);
  for (const [label, width, height, mobile] of [['desktop-1600', 1600, 900, false], ['desktop-1024', 1024, 768, false], ['mobile-preview', 1024, 900, true]]) {
    await j.page.setViewportSize({ width, height });
    if (mobile) await j.page.getByRole('button', { name: 'Mobile Ansicht' }).click();
    await j.page.waitForFunction((isMobile) => (document.querySelector('#ve-frame').offsetWidth === 390) === isMobile, mobile);
    await section.evaluate((node) => node.ownerDocument.defaultView.scrollTo({ top: 0, behavior: 'instant' }));
    await j.page.mouse.move(10, 10);
    await j.page.waitForTimeout(150);

    await j.step(`${label} screencast pixels stay locked during wheel scroll and clear the sticky header`, async (page) => {
      const geom = await page.evaluate(() => {
        const frame = document.querySelector('#ve-frame');
        const doc = frame.contentDocument;
        const fRect = frame.getBoundingClientRect();
        const scale = fRect.width / frame.offsetWidth;
        const root = doc.querySelector('#ve-overlay-host').shadowRoot;
        const toScreen = (el) => {
          const r = el.getBoundingClientRect();
          return { left: fRect.left + r.left * scale, top: fRect.top + r.top * scale, right: fRect.left + r.right * scale, bottom: fRect.top + r.bottom * scale };
        };
        const nav = doc.querySelector('nav');
        return {
          frame: { left: fRect.left, top: fRect.top, width: fRect.width, height: fRect.height, scale },
          navHeight: nav.getBoundingClientRect().height * scale,
          chip: toScreen(root.querySelector('.ve-chip')),
          add: toScreen(root.querySelector('.ve-add')),
          bar: toScreen(root.querySelector('.ve-section-bar')),
        };
      });
      const restPng = decodePng(await page.screenshot());
      const y0 = Math.round(geom.frame.top) + 1;
      const y1 = Math.round(geom.frame.top + geom.frame.height) - 1;
      // Clear strip between chip and "+ Abschnitt" (or left of "+ Abschnitt").
      const stripX0 = Math.round(geom.chip.right + 6);
      const stripX1 = Math.max(stripX0 + 10, Math.round(geom.add.left - 6));
      const rest = {
        ...findPhotoTopAndOutline(restPng, stripX0, stripX1, y0, y1),
        chip: findBandTop(restPng, Math.round(geom.chip.left + 3), Math.round(geom.chip.right - 3), y0, y1, isOverlayMark),
        add: findBandTop(restPng, Math.round(geom.add.left + 6), Math.round(geom.add.right - 6), y0, y1, isOverlayMark),
      };
      const onPhoto = geom.bar.top > rest.yPhoto;
      rest.bar = findBar(restPng, geom.bar, rest.yPhoto, onPhoto, y0, y1);
      expect(rest.yPhoto !== null && rest.chip !== null && rest.add !== null && rest.bar !== null, `rest detection failed: ${JSON.stringify({ rest, geom })}`);
      const offsets = {
        outline: rest.yOutline !== null ? rest.yOutline - rest.yPhoto : null,
        chip: rest.chip - rest.yPhoto,
        add: rest.add - rest.yPhoto,
        bar: rest.bar - rest.yPhoto,
      };

      const frames = [];
      const onFrame = async ({ data, sessionId }) => {
        frames.push(Buffer.from(data, 'base64'));
        await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
      };
      cdp.on('Page.screencastFrame', onFrame);
      await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1, maxWidth: width, maxHeight: height });

      const wx = Math.round(geom.frame.left + geom.frame.width * 0.5);
      const wy = Math.round(geom.frame.top + Math.min(280, geom.frame.height * 0.5));
      // Scroll gently so the photo top edge moves across the viewport below the sticky nav, then back.
      for (const dy of [20, 20, 20, -20, -20, -20]) {
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: wx, y: wy, deltaX: 0, deltaY: dy });
        await page.waitForTimeout(60);
      }
      await page.waitForTimeout(200);
      await cdp.send('Page.stopScreencast');
      cdp.off('Page.screencastFrame', onFrame);

      const pixelErrors = [];
      for (const buf of frames) {
        const img = decodePng(buf);
        const { yPhoto, yOutline } = findPhotoTopAndOutline(img, stripX0, stripX1, y0, y1);
        if (yPhoto === null) continue;
        const yChip = findBandTop(img, Math.round(geom.chip.left + 3), Math.round(geom.chip.right - 3), y0, y1, isOverlayMark);
        const yAdd = findBandTop(img, Math.round(geom.add.left + 6), Math.round(geom.add.right - 6), y0, y1, isOverlayMark);
        const yBar = findBar(img, geom.bar, yPhoto, onPhoto, y0, y1);
        pixelErrors.push({
          yPhoto,
          outline: yOutline !== null && offsets.outline !== null ? Math.abs((yOutline - yPhoto) - offsets.outline) : null,
          chip: yChip !== null ? Math.abs((yChip - yPhoto) - offsets.chip) : null,
          add: yAdd !== null ? Math.abs((yAdd - yPhoto) - offsets.add) : null,
          bar: yBar !== null ? Math.abs((yBar - yPhoto) - offsets.bar) : null,
        });
      }

      // Now scroll deep into the tall photo (400px) and assert no controls clamp over the sticky header.
      await section.evaluate((node) => node.ownerDocument.defaultView.scrollTo({ top: 400, behavior: 'instant' }));
      await page.waitForTimeout(100);
      const deepPng = decodePng(await page.screenshot());
      const navTop = Math.round(geom.frame.top + 3);
      const navBottom = Math.round(geom.frame.top + Math.max(12, geom.navHeight - 3));
      const overStickyHeader = {
        chip: findBandTop(deepPng, Math.round(geom.chip.left + 3), Math.round(geom.chip.right - 3), navTop, navBottom, isOverlayMark, { minHeight: 4 }),
        add: findBandTop(deepPng, Math.round(geom.add.left + 6), Math.round(geom.add.right - 6), navTop, navBottom, isOverlayMark, { minHeight: 4 }),
        bar: findBorder(deepPng, Math.round(geom.bar.left + 6), Math.round(geom.bar.right - 6), navTop, navBottom),
      };
      const headerTop = await section.evaluate((node) => node.ownerDocument.querySelector('nav').getBoundingClientRect().top);
      j.record(`${label}-pixels.json`, { frameCount: frames.length, offsets, pixelErrors, overStickyHeader, headerTop });
      expect(pixelErrors.length > 0, `${label}: no screencast frames measured`);
      for (const sample of pixelErrors) {
        for (const [k, err] of Object.entries(sample)) {
          if (k === 'yPhoto' || err === null) continue;
          expect(err <= 1, `${label} ${k} trailed by ${err} px: ${JSON.stringify(sample)}`);
        }
      }
      expect(overStickyHeader.chip === null && overStickyHeader.add === null && overStickyHeader.bar === null,
        `${label}: control pinned over sticky header: ${JSON.stringify(overStickyHeader)}`);
      expect(Math.abs(headerTop) <= 1, `${label}: sticky header moved to ${headerTop}`);
    });

    await section.evaluate((node) => node.ownerDocument.defaultView.scrollTo({ top: 0, behavior: 'instant' }));
    await image.hover({ position: { x: 120, y: 200 } });
    await overlay.locator('.ve-image').waitFor(wait);
    for (const [method, delta, wheel] of [['wheel', 120, true], ['programmatic', 180, false]]) {
      await j.step(`${label} ${method} keeps both outlines within 2 px`, async (page) => {
        const result = await prepareDomSamples(page, { delta, wheel });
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
      const host = doc.querySelector('#ve-overlay-host');
      const root = host.shadowRoot;
      const hit = doc.elementsFromPoint((x - stage.left) / scale, (y - stage.top) / scale).find((n) => n !== host);
      const target = hit?.closest('[data-werft-section]');
      const rect = target?.getBoundingClientRect();
      const outline = root.querySelector('.ve-section.ve-hover')?.getBoundingClientRect();
      return {
        target: target?.className,
        error: outline && rect ? Math.abs(outline.top - rect.top) * scale : null,
        imageHover: !!root.querySelector('.ve-image') || !!root.querySelector('.ve-image-chip'),
      };
    }, pointer);
    j.record('stationary-pointer.json', result);
    expect(result.target === 'text' && result.error !== null && result.error <= 2 && !result.imageHover, JSON.stringify(result));
    await page.getByRole('button', { name: 'Desktop-Ansicht' }).hover();
    await section.evaluate((node) => node.ownerDocument.defaultView.scrollBy({ top: 20, behavior: 'instant' }));
    await overlay.locator('.ve-section.ve-hover').waitFor({ state: 'hidden', ...wait });
  });
} finally {
  fs.writeFileSync(theme, originalTheme);
  fs.writeFileSync(content, originalContent);
  fs.rmSync(photo, { force: true });
  try { if (fixtureCommitted) commitFixture('Restore overlay scroll fixture'); } finally { await j.done(); }
}
