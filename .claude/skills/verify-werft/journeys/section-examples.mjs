// Feature languages, adding a section: the examples come from the language being edited; what it
// lacks comes from another language, which the card names.
//   node journeys/section-examples.mjs <run-dir>
// Two languages and an English page join the fixture and leave it again at the end.
import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'section-examples');
const wait = { timeout: 15000 };
const main = j.page.getByRole('main');
const dialog = j.page.getByRole('dialog', { name: 'Abschnitt hinzufügen' });
const config = path.join(j.run.site, 'werft.config.js');
const original = fs.readFileSync(config, 'utf8');
const before = j.git('rev-parse', 'HEAD').trim();
const commit = (message) => { j.git('add', '-A', 'content', 'werft.config.js'); j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-q', '-m', message); };
const card = (name) => dialog.locator('.ve-section-card').filter({ has: j.page.getByText(name, { exact: true }) });
const pick = async () => { await main.getByRole('button', { name: '+ Abschnitt hinzufügen' }).click(); await card('Text').waitFor(wait); };
const headings = () => main.locator('details[data-path^=\'["sections",\'] > summary').allTextContents();

try {
  fs.writeFileSync(config, original.replace('export default {', "export default { languages: ['de', 'en'],"));
  fs.mkdirSync(path.join(j.run.site, 'content/en/pages'), { recursive: true });
  fs.writeFileSync(path.join(j.run.site, 'content/en/pages/index.json'), JSON.stringify({ title: 'Home', status: 'published', sections: [
    { type: 'text', heading: 'Welcome', body: 'English text.' }, { type: 'video', required_video: { provider: 'youtube', id: 'dQw4w9WgXcQ' } }] }));
  commit('Two languages, an English home page');
  await j.built();
  await j.signIn();
  await j.step('on a German page the examples are German; the one only the English page has says so', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Kontakt/ }).click();
    await main.getByRole('heading', { name: /^Kontakt/, level: 1 }).waitFor(wait);
    await pick();
    await page.frameLocator('#ve-sections iframe >> nth=0').getByText('Danke').waitFor(wait);
    const notes = Object.fromEntries(await dialog.locator('.ve-section-card').evaluateAll((cards) => cards.map((c) => [c.querySelector('strong').textContent, c.querySelector('small')?.textContent ?? null])));
    j.record('german.json', notes);
    expect(notes.Text === 'mit Beispielinhalt' && notes.Video === 'mit Beispielinhalt (Englisch)', JSON.stringify(notes));
  });
  await j.step('the chosen example is on the page in German', async (page) => {
    await card('Text').click();
    await page.frameLocator('#ve-frame').getByRole('heading', { name: 'Danke' }).waitFor(wait);
    expect((await headings()).some((text) => text.includes('Danke')), JSON.stringify(await headings()));
    await page.getByRole('button', { name: /^Rückgängig/ }).click();
  });
  await j.step('on the English page they are English, and German where English has none', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    await sidebar(page);
    await page.getByRole('group', { name: 'Sprache' }).getByRole('button', { name: 'Englisch', exact: true }).click();
    await page.frameLocator('#ve-frame').getByRole('heading', { name: 'Home', level: 1 }).waitFor(wait);
    await pick();
    await page.frameLocator('#ve-sections iframe >> nth=0').getByText('Welcome').waitFor(wait);
    expect(await card('Text').getByText('mit Beispielinhalt', { exact: true }).count() === 1, 'the English example is not named plainly');
    expect(await card('Formular').getByText('mit Beispielinhalt (Deutsch)', { exact: true }).count() === 1, 'the German example does not say so');
    await page.keyboard.press('Escape');
  });
  expect(j.git('status', '--porcelain') === '', 'something was saved');
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
} finally {
  j.git('rm', '-rq', '--', 'content/en');
  j.git('checkout', '-q', before, '--', 'werft.config.js', 'content');
  commit('One language again');
  await j.done();
}
