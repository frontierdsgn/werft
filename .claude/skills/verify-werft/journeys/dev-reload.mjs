import fs from 'node:fs/promises';
import path from 'node:path';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'dev-reload');
const theme = 'theme/index.js';
const block = 'theme/verify-heading.js';
const css = 'theme/static/style.css';
const content = 'content/pages/index.json';
const file = (name) => path.join(j.run.site, name);
const read = (name) => fs.readFile(file(name), 'utf8');
const write = (name, text) => fs.writeFile(file(name), text);
const heading = (text) => write(block, `export const heading = ${JSON.stringify(text)};\n`);
const wait = { timeout: 10000 };
const originals = new Map();

try {
  for (const name of [theme, css, content]) originals.set(name, await read(name));
  const home = j.page.locator('h2');
  await j.step('open the public home page', async (page) => {
    await page.goto(j.run.url);
    await home.filter({ hasText: 'Willkommen' }).waitFor(wait);
  });
  await j.step('extract the block heading into a module', async () => {
    await heading('Erste Vorschau');
    await write(theme, "import { heading } from './verify-heading.js';\n" + originals.get(theme).replace('${s.heading}', '${heading}'));
    await home.filter({ hasText: 'Erste Vorschau' }).waitFor(wait);
  });
  await j.step('edit the imported module with the tab open', async () => {
    await heading('Neuer Abschnitt');
    await home.filter({ hasText: 'Neuer Abschnitt' }).waitFor(wait);
  });
  await j.step('edit the stylesheet', async (page) => {
    await write(css, originals.get(css) + 'body { background-color: rgb(221, 238, 255) }\n');
    await page.waitForFunction(() => getComputedStyle(document.body).backgroundColor === 'rgb(221, 238, 255)', null, wait);
    j.record('background-color.txt', await page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor));
  });
  await j.step('edit the home page JSON', async (page) => {
    await write(content, JSON.stringify({ ...JSON.parse(originals.get(content)), title: 'Neue Startseite' }));
    await page.getByRole('heading', { name: 'Neue Startseite', exact: true }).waitFor(wait);
  });
  await j.step('see the build error above the last good page', async (page) => {
    await write(block, 'export const heading = ;');
    await page.getByRole('alert').filter({ hasText: 'Fehler beim Erstellen der Website' }).waitFor(wait);
    expect(await home.textContent() === 'Neuer Abschnitt', 'the previous page should still be visible');
    expect((await read('../server.log')).includes('Build failed: SyntaxError'), 'the terminal should record the build failure');
  });
  await j.step('fix the module and see the page recover', async (page) => {
    await heading('Wieder da');
    await home.filter({ hasText: 'Wieder da' }).waitFor(wait);
    await page.getByRole('alert').waitFor({ ...wait, state: 'hidden' });
  });
  await j.signIn();
  await j.step('edit the module with the editor preview open', async (page) => {
    const preview = page.frameLocator('#ve-frame').locator('h2');
    await preview.filter({ hasText: 'Wieder da' }).waitFor(wait);
    await heading('Aktuelle Vorschau');
    await preview.filter({ hasText: 'Aktuelle Vorschau' }).waitFor(wait);
    j.record('preview.aria.txt', await page.frameLocator('#ve-frame').locator('body').ariaSnapshot());
  });
  const draftTitle = 'Titel mit ungespeicherter Änderung';
  await j.step('keep the unsaved title during a theme change', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    const title = page.getByRole('textbox', { name: 'Titel', exact: true });
    await title.fill(draftTitle);
    await page.evaluate(() => document.addEventListener('werft:reload', (event) => {
      if (event.defaultPrevented) document.body.dataset.reloadDeferred = 'true';
    }, { once: true }));
    await heading('Vorschau nach dem Speichern');
    await page.locator('body[data-reload-deferred]').waitFor(wait);
    expect(await title.inputValue() === draftTitle, 'the unsaved title should remain in the editor');
    await page.frameLocator('#ve-frame').getByRole('heading', { name: 'Aktuelle Vorschau' }).waitFor(wait);
  });
  await j.step('save the title and apply the deferred theme refresh', async (page) => {
    await page.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
    const preview = page.frameLocator('#ve-frame');
    await preview.getByRole('heading', { name: 'Vorschau nach dem Speichern' }).waitFor(wait);
    await preview.getByRole('heading', { name: draftTitle }).waitFor(wait);
    const committed = j.git('show', 'HEAD:' + content);
    expect(JSON.parse(committed).title === draftTitle, 'the saved title should be committed');
    originals.set(content, committed);
  });
} finally {
  try {
    for (const [name, text] of originals) await write(name, text);
    await fs.rm(file(block), { force: true });
  } finally {
    await j.done();
  }
}
