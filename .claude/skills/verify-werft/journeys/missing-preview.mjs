// A page the preview cannot show: a language without a home page, a page of another language not
// translated yet, a new page undone. The panel offers "Übersetzen" or names the deleted entry, the
// editor keeps working and the browser logs no error.
//   node journeys/missing-preview.mjs <run-dir>
import fs from 'node:fs/promises';
import { join } from 'node:path';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'missing-preview');
const wait = { timeout: 15000 };
const main = j.page.getByRole('main');
const bar = j.page.getByRole('toolbar', { name: 'Editor' });
const config = join(j.run.site, 'werft.config.js');
const source = await fs.readFile(config, 'utf8');
try {
  await fs.writeFile(config, source.replace('export default {', "export default { languages: ['de', 'en'],"));
  // werft dev serves the changed configuration to the editor before it signs in.
  for (let tries = 0; ; tries++) {
    const response = await fetch(`${j.run.url}/admin/site/werft.config.js`);
    if (response.ok && (await response.text()).includes("languages: ['de', 'en']")) break;
    expect(tries < 50, 'werft dev does not serve the second language');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await j.signIn();
  await j.step('switch to a language with no home page', async (page) => {
    const nav = await sidebar(page);
    await page.getByRole('group', { name: 'Sprache' }).getByRole('button', { name: 'Englisch', exact: true }).click();
    await nav.getByText('Noch nicht übersetzt', { exact: true }).waitFor(wait);
    await page.locator('#ve-frame').contentFrame().getByText(/Auf Englisch gibt es noch keine Seite/).waitFor(wait);
  });
  await j.step('open another untranslated page', async (page) => {
    const nav = await sidebar(page);
    await nav.getByRole('button', { name: /^Kontakt/ }).click();
    await main.getByRole('heading', { name: 'Kontakt' }).waitFor(wait);
    await main.getByRole('button', { name: 'Übersetzen', exact: true }).waitFor(wait);
  });
  await j.step('undo and redo a newly created page', async (page) => {
    await sidebar(page);
    await page.getByRole('group', { name: 'Sprache' }).getByRole('button', { name: 'Deutsch', exact: true }).click();
    await (await sidebar(page)).getByRole('button', { name: '+ Neue Seite' }).click();
    await page.locator('#ve-prompt[open]').getByRole('textbox').fill('Neue Testseite');
    await page.getByRole('button', { name: 'Anlegen', exact: true }).click();
    await main.getByRole('heading', { name: 'Neue Testseite' }).waitFor(wait);
    await bar.getByRole('button', { name: 'Rückgängig (Strg+Z)' }).click();
    await page.getByText(/Dieser Eintrag ist gelöscht/).waitFor(wait);
    await bar.getByRole('button', { name: 'Wiederholen (Strg+Umschalt+Z)' }).click();
    await main.getByRole('heading', { name: 'Neue Testseite' }).waitFor(wait);
  });
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
} finally {
  await fs.writeFile(config, source);
  await j.done();
}
