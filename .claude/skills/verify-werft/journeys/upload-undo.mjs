import fs from 'node:fs/promises';
import { join } from 'node:path';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'upload-undo');
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
const stamp = Date.now().toString(36);
const secondPhoto = `zweites-bild-${stamp}.png`;
const libraryPhoto = `bibliothek-${stamp}.png`;
const photo = (name) => ({ name, mimeType: 'image/png', buffer: pixel });
const undo = (page) => page.getByRole('button', { name: /^Rückgängig/ }).click();
const save = async (page) => {
  await page.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
  await page.getByRole('status').filter({ hasText: /^Gespeichert/ }).waitFor();
};
const indexPath = 'content/pages/index.json';
const index = () => JSON.parse(j.git('show', `HEAD:${indexPath}`));
const original = index();
const theme = join(j.run.site, 'theme/index.js');
const source = await fs.readFile(theme, 'utf8');
try {
  await fs.writeFile(theme, source.replace('  blocks: {', `  blocks: {
    hero: { label: 'Foto', fields: [string('heading', 'Überschrift'), fields.picture('image', 'Bild')],
      render: (s, ctx) => ctx.html\`<section><h2>\${s.heading}</h2>\${s.image?.src ? ctx.img(s.image) : ''}</section>\` },`));
  await fs.writeFile(join(j.run.site, indexPath), JSON.stringify({
    ...index(),
    sections: ['Bild Eins', 'Bild Zwei'].map((heading) => ({ type: 'hero', heading, image: { src: 'assets/img/ursprung.png', alt: heading } })),
  }));
  await fs.writeFile(join(j.run.site, 'assets/img/ursprung.png'), pixel);
  j.git('add', 'theme/index.js', indexPath, 'assets/img/ursprung.png');
  j.git('commit', '-m', 'Add two image sections to the fixture');
  await j.page.setViewportSize({ width: 390, height: 844 });
  j.page.setDefaultTimeout(5000);
  await j.page.goto(new URL('/_werft/media.json', j.run.url).href);
  await j.page.waitForFunction(async () => (await (await fetch('/')).text()).includes('Bild Zwei'));
  await j.signIn();
  const camera = (page, heading) => page.locator('#ve-form .ve-list-item')
    .filter({ has: page.locator('summary .ve-list-title').getByText(heading, { exact: true }) });
  async function takePhoto(page, heading, name) {
    const section = camera(page, heading);
    if (await section.getAttribute('open') === null) await section.locator('summary').click();
    await section.locator('input[capture=environment]').setInputFiles(photo(name));
  }
  await j.step('undo a reorder during a camera upload', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    await camera(page, 'Bild Zwei').getByRole('button', { name: /^Abschnitt verschieben/ }).click();
    await page.getByRole('menuitem', { name: /^Nach oben/ }).click();
    await page.evaluate(() => {
      const read = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function (...args) {
        Blob.prototype.arrayBuffer = read;
        return read.apply(this, args).then((bytes) => new Promise((resolve) => {
          window.releasePhoto = () => resolve(bytes);
        }));
      };
    });
    await takePhoto(page, 'Bild Zwei', secondPhoto);
    await page.waitForFunction(() => typeof window.releasePhoto === 'function');
    await undo(page);
    await page.evaluate(() => window.releasePhoto());
    await camera(page, 'Bild Zwei').locator('img.ve-thumb[src^="blob:"]').waitFor({ state: 'attached', timeout: 5000 });
    await save(page);
    const [first, second] = index().sections;
    expect(first.heading === 'Bild Eins' && first.image.src === 'assets/img/ursprung.png', 'the first section changed');
    expect(second.heading === 'Bild Zwei' && second.image.src.endsWith(`/${secondPhoto}`), 'the photo did not reach the second section');
  });
  await j.step('undo and redo a photo upload, then save an unrelated edit', async (page) => {
    await takePhoto(page, 'Bild Eins', 'ungespeichert.png');
    await camera(page, 'Bild Eins').locator('img.ve-thumb[src^="blob:"]').waitFor();
    await undo(page);
    await page.getByRole('button', { name: 'Speichern (Strg+S)' }).and(page.locator('button:disabled')).waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: /^Wiederholen/ }).click();
    await camera(page, 'Bild Eins').locator('img.ve-thumb[src^="blob:"]').waitFor();
    await undo(page);
    await page.getByRole('textbox', { name: 'Titel', exact: true }).fill('Nur der Titel');
    await save(page);
    expect(index().title === 'Nur der Titel', 'the unrelated edit was not saved');
    expect(!j.git('ls-tree', '-r', '--name-only', 'HEAD').includes('ungespeichert.png'), 'the undone file was committed');
  });
  await j.step('save an upload from the media library without linking it', async (page) => {
    await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Inhalte', exact: true }).click();
    await (await sidebar(page)).getByRole('button', { name: /^Bilder und Dateien/ }).click();
    await page.locator('#ve-form .ve-primary.ve-upload input[type=file]').setInputFiles(photo(libraryPhoto));
    await page.getByText(libraryPhoto, { exact: true }).waitFor();
    await save(page);
    expect(j.git('ls-tree', '-r', '--name-only', 'HEAD').includes(`assets/img/${libraryPhoto}`), 'library upload was not saved');
  });
  expect(j.errors.length === 0, j.errors.join(' | '));
} finally {
  await fs.writeFile(theme, source);
  await fs.writeFile(join(j.run.site, indexPath), JSON.stringify(original));
  j.git('add', 'theme/index.js', indexPath);
  j.git('commit', '-m', 'Restore the Start fixture', '--', 'theme/index.js', indexPath);
  await j.done();
}
