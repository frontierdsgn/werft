// Feature edit-page: an optional text emptied and typed again is no change, in the pill and in what
// a save writes; a change beside it touches its own line only.
//   node journeys/unchanged-text.mjs <run-dir>
import { journey, expect, sidebar, pane } from './lib.mjs';

const j = await journey(process.argv[2], 'unchanged-text');
const stamp = Date.now().toString(36);
const wait = { timeout: 10000 };
const file = 'content/pages/index.json';
const before = j.git('rev-parse', 'HEAD').trim();
const commit = (message) => j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-q', '--allow-empty', '-m', message, '--', file);
const main = j.page.getByRole('main');
const browserTitle = main.getByRole('textbox', { name: 'Titel im Browser und in Suchmaschinen', exact: true });
const save = j.page.getByRole('button', { name: 'Speichern (Strg+S)' });
const pill = j.page.locator('#ve-top').getByText(/^\d+ Änderung/);

const seo = async () => {
  await pane(j.page, 'Details');
  if (!(await browserTitle.isVisible())) await main.getByText('Suchmaschinen (SEO)', { exact: true }).click();
  await browserTitle.waitFor(wait);
};

try {
  await j.signIn();
  await j.step('fill in two texts for search engines; the save writes the file as the editor does', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    await main.getByRole('textbox', { name: 'Titel', exact: true }).fill(`Start ${stamp}`);
    await seo();
    await browserTitle.fill('Titel im Browser');
    await main.getByRole('textbox', { name: 'Beschreibung für Suchmaschinen', exact: true }).fill('Beschreibung');
    await save.click();
    await page.locator('#ve-top .ve-state').getByText(/^Alles gespeichert/).waitFor(wait);
    await j.built();
  });
  await j.step('empty the first, then type the same text: nothing to save', async () => {
    await seo();
    await browserTitle.fill('');
    await pill.waitFor(wait);
    await browserTitle.fill('Titel im Browser');
    await pill.waitFor({ ...wait, state: 'hidden' });
    expect(await save.isDisabled(), 'there is something to save');
  });
  await j.step('the same with a new title beside it: the save changes that line alone', async (page) => {
    await browserTitle.fill('');
    await browserTitle.fill('Titel im Browser');
    await pane(page, 'Inhalt');
    await main.getByRole('textbox', { name: 'Titel', exact: true }).fill(`Start ${stamp} neu`);
    await save.click();
    await page.locator('#ve-top .ve-state').getByText(/^Alles gespeichert/).waitFor(wait);
    const lines = j.git('show', '--numstat', '--format=', 'HEAD').trim();
    j.record('diff.txt', j.git('show', '--format=', 'HEAD'));
    expect(lines === `1\t1\t${file}`, `the save changed ${lines}`);
  });
  await j.step('a page that never had such a text: typed and emptied again, nothing to save', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Danke/ }).click();
    await main.getByRole('heading', { name: /^Danke/, level: 1 }).waitFor(wait);
    await seo();
    await browserTitle.fill('Titel');
    await pill.waitFor(wait);
    await browserTitle.fill('');
    await pill.waitFor({ ...wait, state: 'hidden' });
  });
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
} finally {
  j.git('checkout', '-q', before, '--', file);
  commit('Restore Start');
  await j.done();
}
