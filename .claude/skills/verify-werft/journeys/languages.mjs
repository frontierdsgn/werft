// Feature languages: on a site in two languages, switching to the language that lacks the open page
// offers to translate it ("Übersetzen") instead of showing the other language's page, and so does
// an address of a missing translation (#page:kontakt/en); a translation is saved into the
// language's own file, never into the default language's.
//   node journeys/languages.mjs <run-dir>
// The journey adds `languages: ['de', 'en']` to the fixture's config and removes it (and the
// translation it saved) again at the end.
import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'languages');
const stamp = Date.now().toString(36);
const wait = { timeout: 15000 };
const config = path.join(j.run.site, 'werft.config.js');
const original = fs.readFileSync(config, 'utf8');
const translation = 'content/en/pages/kontakt.json';
// Whether the editor serves the config with (or without) the two languages, once werft dev rebuilt.
const served = async (two) => {
  for (const deadline = Date.now() + 20000; Date.now() < deadline; await new Promise((r) => setTimeout(r, 250))) {
    if ((await (await fetch(`${j.run.url}/admin/site/werft.config.js`)).text()).includes("languages: ['de', 'en']") === two) return true;
  }
  return false;
};
const commit = (message, ...paths) => j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-q', '-m', message, '--', ...paths);

try {
  fs.writeFileSync(config, original.replace('export default {', "export default { languages: ['de', 'en'],"));
  commit('Two languages', 'werft.config.js');
  expect(await served(true), 'the editor does not serve the two languages');
  await j.signIn();
  await j.step('open Kontakt and switch to English, which has no pages yet: the panel offers "Übersetzen"', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Kontakt/ }).click();
    await page.getByRole('heading', { name: /^Kontakt/, level: 1 }).waitFor(wait);
    await sidebar(page);
    await page.getByRole('group', { name: 'Sprache' }).getByRole('button', { name: 'Englisch', exact: true }).click();
    await page.getByRole('main').getByRole('button', { name: 'Übersetzen', exact: true }).waitFor(wait);
    const center = await page.locator('#ve-top .ve-top-center').textContent();
    j.record('switched.json', { center, hash: new URL(page.url()).hash, title: await page.getByRole('main').getByRole('textbox', { name: 'Titel', exact: true }).count() });
    expect(center.includes('Englisch'), `the bar says ${center}`);
    expect(await page.getByRole('main').getByRole('textbox', { name: 'Titel', exact: true }).count() === 0, 'the panel shows the German page to edit');
    expect(decodeURIComponent(new URL(page.url()).hash) === '#page:kontakt/en', `address ${page.url()}`);
  });
  await j.step('a same-tab address without a language reopens Start in German', async (page) => {
    await page.evaluate(() => { location.hash = 'page:index'; });
    await page.getByRole('heading', { name: /^Start/, level: 1 }).waitFor(wait);
    await page.locator('#ve-top .ve-top-center').getByText(/Deutsch/).waitFor(wait);
    await page.evaluate(() => { location.hash = 'page:kontakt/en'; });
    await page.getByRole('main').getByRole('button', { name: 'Übersetzen', exact: true }).waitFor(wait);
  });
  await j.step('an address of a missing translation shows the same offer, not a blank editor', async (page) => {
    await page.goto(`${j.run.url}/admin/#page%3Akontakt/en`);
    await page.reload();
    await page.getByRole('main').getByRole('button', { name: 'Übersetzen', exact: true }).waitFor(wait);
    expect(await page.getByRole('toolbar', { name: 'Editor' }).isVisible(), 'no toolbar');
  });
  await j.step('translate, change the title and save: the English file, the German one unchanged', async (page) => {
    const german = j.git('show', 'HEAD:content/pages/kontakt.json');
    await page.getByRole('main').getByRole('button', { name: 'Übersetzen', exact: true }).click();
    const title = page.getByRole('main').getByRole('textbox', { name: 'Titel', exact: true });
    await title.waitFor(wait);
    await title.fill(`Contact ${stamp}`);
    await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Speichern (Strg+S)' }).click();
    await page.locator('#ve-top .ve-state').getByText(/^Alles gespeichert/).waitFor(wait);
    const saved = JSON.parse(j.git('show', `HEAD:${translation}`));
    j.record('saved.json', { english: saved, files: j.git('show', '--stat', '--format=%s', 'HEAD') });
    expect(saved.title === `Contact ${stamp}` && saved.status === 'draft', `the English page holds ${JSON.stringify(saved)}`);
    expect(j.git('show', 'HEAD:content/pages/kontakt.json') === german, 'the German page changed');
  });
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
} finally {
  fs.writeFileSync(config, original);
  const saved = j.git('ls-files', translation).trim() !== '';
  if (saved) j.git('rm', '-q', '--', translation);
  commit('One language again', 'werft.config.js', ...(saved ? [translation] : []));
  await served(false);
  await j.done();
}
