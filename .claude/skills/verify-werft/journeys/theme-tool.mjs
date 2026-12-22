// Feature theme-tool: a theme adds a tool of its own to the editor (README "Tools in the editor").
// It stands in the menu and on the entries it names, with the entry in the address; what it changes
// is an unsaved change like any other, with undo, the list of changes and one commit. A tool that
// fails says so and leaves the editor working; one for administrators is not there for editors.
//   node journeys/theme-tool.mjs <run-dir>
import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'theme-tool');
const theme = path.join(j.run.site, 'theme/index.js');
const original = fs.readFileSync(theme, 'utf8');
const wait = { timeout: 10000 };
const main = j.page.getByRole('main');
const address = () => decodeURIComponent(new URL(j.page.url()).hash);
const field = (title) => main.getByRole('textbox', { name: `Beschreibung für ${title}` });
const take = (title) => main.getByRole('button', { name: `Beschreibung für ${title} übernehmen` });

// The example of the README itself, and a tool with a mistake in it.
const example = fs.readFileSync(path.join(j.run.checkout, 'README.md'), 'utf8').match(/### Tools in the editor[\s\S]*?```js\n([\s\S]*?)\],\n```/)[1];
const tools = `${example}  { id: 'kaputt', label: 'Kaputt', roles: ['administrator'], render() { throw new Error('a mistake in the theme'); } },\n],\n`;

try {
  fs.writeFileSync(theme, original.replace("  menus: { main: 'Hauptmenü' },\n", (menus) => `${menus}${tools}`));
  j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-qm', 'Add tools to the theme', '--', 'theme/index.js');
  await j.built();
  await j.signIn();
  await j.step('the tool stands in the menu and shows every page without a description', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Beschreibungen/ }).click();
    await main.getByRole('heading', { name: 'Beschreibungen', level: 1 }).waitFor(wait);
    await field('Kontakt').waitFor(wait);
    expect(await field('Start').isVisible() && address() === '#tool.beschreibungen', `address ${address()}`);
  });
  await j.step('what it changes is one unsaved change with undo, and one commit of that page', async (page) => {
    await field('Kontakt').fill('So erreichen Sie uns.');
    await take('Kontakt').click();
    await field('Kontakt').waitFor({ state: 'detached', ...wait });
    const pill = page.locator('#ve-top .ve-pill');
    expect(await pill.textContent() === '1 Änderung', `the pill says ${await pill.textContent()}`);
    expect(await page.evaluate(() => !!document.activeElement.closest('.ve-theme-tool')), 'the keyboard left the tool');
    await page.getByRole('button', { name: 'Rückgängig (Strg+Z)' }).click();
    await field('Kontakt').waitFor(wait);
    await page.getByRole('button', { name: 'Wiederholen (Strg+Umschalt+Z)' }).click();
    await field('Kontakt').waitFor({ state: 'detached', ...wait });
    const before = j.git('rev-parse', 'HEAD').trim();
    await page.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
    await page.getByRole('status').filter({ hasText: 'Gespeichert. Die Website wird neu erstellt.' }).waitFor(wait);
    expect(j.git('rev-parse', 'HEAD~1').trim() === before, 'expected one commit');
    expect(j.git('diff', '--name-only', 'HEAD~1', 'HEAD').trim() === 'content/pages/kontakt.json', 'only the page belongs into the commit');
    expect(JSON.parse(j.git('show', 'HEAD:content/pages/kontakt.json')).seo.description === 'So erreichen Sie uns.', 'the description is not stored');
  });
  await j.step('opened from a page it shows that page, also after a reload, and leads back', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    await main.getByRole('button', { name: 'Beschreibungen', exact: true }).click();
    await field('Start').waitFor(wait);
    expect(await main.getByRole('textbox').count() === 1 && address() === '#tool.beschreibungen:page:index', `address ${address()}`);
    await page.reload();
    await field('Start').waitFor(wait);
    expect(await main.getByRole('textbox').count() === 1, 'the reload lost the page');
    await main.getByRole('button', { name: '← Seite „Start“' }).click();
    await main.getByRole('heading', { name: 'Start', level: 1 }).waitFor(wait);
    expect(address() === '#page:index', `address ${address()}`);
  });
  await j.step('a tool that fails says so; the editor goes on', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Kaputt/ }).click();
    await main.getByRole('alert').getByText('„Kaputt“ kann gerade nicht angezeigt werden. Ihre Inhalte sind davon nicht betroffen.').waitFor(wait);
    await (await sidebar(page)).getByRole('button', { name: /^Kontakt/ }).click();
    await main.getByRole('heading', { name: 'Kontakt', level: 1 }).waitFor(wait);
  });
  await j.step('sign out', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: 'Abmelden' }).click();
    await page.getByRole('button', { name: 'Anmelden' }).waitFor(wait);
  });
  await j.signIn(j.run.editor);
  await j.step('an editor has the first tool, not the administrators\'', async (page) => {
    const nav = await sidebar(page);
    await nav.getByRole('button', { name: /^Beschreibungen/ }).waitFor(wait);
    expect(await nav.getByRole('button', { name: /^Kaputt/ }).count() === 0, 'the administrators\' tool is in the menu');
    await page.evaluate(() => { location.hash = 'tool.kaputt'; });
    await main.getByText('Mit Ihrer Rolle können Sie dieses Werkzeug nicht verwenden.').waitFor(wait);
  });
  const unexpected = j.errors.filter((error) => !error.includes('a mistake in the theme'));
  expect(!unexpected.length && j.errors.length > 0, `browser errors: ${j.errors.join(' | ')}`);
} finally {
  fs.writeFileSync(theme, original);
  j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-qm', 'Remove the tools', '--', 'theme/index.js');
  await j.done();
}
