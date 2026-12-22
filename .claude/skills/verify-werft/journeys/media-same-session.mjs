// Feature documents, one session without a reload: a file uploaded and saved, then deleted or
// replaced and saved, must not come back with the next save (it would fail it, and every other
// change with it). Undo past those saves brings the page and its file back together, also for a
// file from an earlier session.
//   node journeys/media-same-session.mjs <run-dir>
import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'media-same-session');
const stamp = Date.now().toString(36);
const wait = { timeout: 10000 };
const main = j.page.getByRole('main');
const pdf = (name) => ({ name: `${name}-${stamp}.pdf`, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4\n% ${name} ${stamp}\n%%EOF\n`) });
const [loose, first, second, third] = ['lose', 'erste', 'zweite', 'dritte'].map(pdf);
const inGit = (file) => j.git('ls-tree', '-r', '--name-only', 'HEAD').includes(`assets/img/${file.name}`);
const count = () => Number(j.git('rev-list', '--count', 'HEAD'));
const commit = (message) => j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-q', '--allow-empty', '-m', message);
// werft dev takes a new assets/ folder for a source change and loads the editor again, so it is there first.
const kept = path.join(j.run.site, 'assets/img/bestand.pdf');
fs.mkdirSync(path.dirname(kept), { recursive: true });
fs.writeFileSync(kept, pdf('bestand').buffer);
j.git('add', 'assets/img/bestand.pdf');
commit('A file in the library');
await j.built();
const before = j.git('rev-parse', 'HEAD').trim();
const saves = [];
const button = j.page.getByRole('button', { name: 'Speichern (Strg+S)' });
// One save: accepted, one commit, nothing left to save, and the site built from it.
async function save() {
  const n = count();
  const answer = j.page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/contents'));
  await button.click();
  const response = await answer;
  const sent = JSON.parse(response.request().postData()).files.map((f) => `${f.operation} ${f.path}`);
  saves.push({ status: response.status(), sent });
  expect(response.status() === 201, `the save answered ${response.status()} for ${sent.join(', ')}`);
  await j.page.locator('#ve-top .ve-state').getByText(/^Alles gespeichert/).waitFor(wait);
  expect(await button.isDisabled() && count() === n + 1, 'something is left to save');
  await online();
}
// Built from the last commit. Not j.built(): it may touch the theme, and the editor would reload.
async function online() {
  const head = j.git('rev-parse', 'HEAD').trim();
  for (const deadline = Date.now() + 20000; Date.now() < deadline; await new Promise((r) => setTimeout(r, 150))) {
    if ((await fetch(`${j.run.url}/_werft/build.json`).then((r) => r.json()).catch(() => null))?.commit === head) return;
  }
  throw new Error(`the site is not built from ${head}`);
}
const library = async () => { await (await sidebar(j.page)).getByRole('button', { name: /^Bilder und Dateien/ }).click(); await main.getByRole('heading', { name: 'Bilder und Dateien', level: 1 }).waitFor(wait); };
const entry = (file) => main.getByRole('listitem').filter({ has: j.page.getByText(file.name, { exact: true }) });
const add = async (file) => { await library(); await main.getByLabel('Bilder und Dateien hochladen …').setInputFiles([file]); await entry(file).waitFor(wait); };
const remove = async (file) => { await entry(file).getByRole('button', { name: /löschen/i }).click(); await j.page.getByRole('dialog').getByRole('button', { name: 'Löschen', exact: true }).click(); await entry(file).waitFor({ ...wait, state: 'detached' }); };
const open = async (name) => { await (await sidebar(j.page)).getByRole('button', { name }).click(); await main.getByRole('heading', { name, level: 1 }).waitFor(wait); };
async function retitle(page, title) {
  await open(page);
  await main.getByRole('textbox', { name: 'Titel', exact: true }).fill(title);
}
const published = async (address, text) => expect((await (await fetch(`${j.run.url}${address}`)).text()).includes(text), `${address} does not show ${text}`);

// The file is in git again, byte for byte, and the page that shows it is online with it.
async function back(file) {
  expect(saves.at(-1).sent.includes(`create assets/img/${file.name}`) && j.git('show', `HEAD:assets/img/${file.name}`) === file.buffer.toString(), `sent ${saves.at(-1).sent}`);
  await published('/danke/', file.name);
  expect((await fetch(`${j.run.url}/assets/img/${file.name}`)).status === 200, 'the file is not online again');
}

try {
  await j.signIn();
  await j.page.evaluate(() => { window.sameSession = true; });
  await j.step('delete a file uploaded and saved a moment ago, then save another page', async () => {
    await add(loose);
    await save();
    expect(inGit(loose), 'the upload is not in git');
    await remove(loose);
    await save();
    expect(!inGit(loose), 'the file is still in git');
    await retitle(/^Kontakt/, `Kontakt ${stamp} eins`);
    await save();
    await published('/kontakt/', `Kontakt ${stamp} eins`);
    expect(saves.at(-1).sent.join() === 'update content/pages/kontakt.json', `sent ${saves.at(-1).sent}`);
  });
  await j.step('replace a file uploaded and saved a moment ago, then save another page', async (page) => {
    await add(first);
    await open(/^Danke/);
    await page.getByRole('group', { name: 'Abschnitte' }).getByText('Download', { exact: true }).click();
    const field = page.getByRole('group', { name: 'Dokument' });
    await field.getByRole('button', { name: 'Datei wählen' }).click();
    await page.getByRole('dialog', { name: 'Datei wählen' }).getByRole('button', { name: first.name }).click();
    await page.getByRole('textbox', { name: 'Linktext' }).fill('Dokument');
    await save();
    await library();
    await entry(first).getByLabel('Ersetzen …').setInputFiles(second);
    await entry(second).getByText('Verwendet auf: Danke').waitFor(wait);
    await save();
    expect(!inGit(first) && inGit(second), 'the file was not replaced in git');
    await published('/danke/', second.name);
    await retitle(/^Kontakt/, `Kontakt ${stamp} zwei`);
    await save();
    await published('/kontakt/', `Kontakt ${stamp} zwei`);
    expect((await fetch(`${j.run.url}/assets/img/${first.name}`)).status === 404, 'the replaced file is still online');
  });
  await j.step('undo past these saves: the first file comes back with the page that shows it', async (page) => {
    await open(/^Danke/);
    const undo = page.getByRole('button', { name: /^Rückgängig/ });
    const link = page.frameLocator('#ve-frame').locator('main a[download]');
    expect((await link.getAttribute('href')).includes(second.name), 'the page does not show the replacement');
    for (let i = 0; i < 12 && (await link.getAttribute('href')).includes(second.name); i++) { await undo.click(); await page.waitForTimeout(150); }
    await save();
    await back(first);
    expect(await page.evaluate(() => window.sameSession === true), 'the editor was loaded again meanwhile');
  });
  await j.step('the same for a file from an earlier session', async (page) => {
    await page.reload();
    await library();
    await entry(first).getByLabel('Ersetzen …').setInputFiles(third);
    await entry(third).getByText('Verwendet auf: Danke').waitFor(wait);
    await save();
    expect(!inGit(first) && inGit(third), 'the file was not replaced in git');
    await page.getByRole('button', { name: /^Rückgängig/ }).click();
    await save();
    await back(first);
  });
  await j.step('undo past a saved deletion: the next save does not delete the file again', async (page) => {
    await library();
    await remove(second);
    await retitle(/^Kontakt/, `Kontakt ${stamp} drei`);
    await save();
    expect(!inGit(second), 'the file is still in git');
    await page.getByRole('button', { name: /^Rückgängig/ }).click();
    await save();
    expect(!saves.at(-1).sent.some((change) => change.startsWith('delete')), `sent ${saves.at(-1).sent}`);
  });
  j.record('saves.json', saves);
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
  expect(!j.failed.some((r) => /\/contents$/.test(r)), `failed saves: ${j.failed.join(' | ')}`);
} finally {
  j.record('saves.json', saves);
  j.git('checkout', '-q', before, '--', 'content');
  for (const file of [first, second, third, loose]) if (inGit(file)) j.git('rm', '-q', '--', `assets/img/${file.name}`);
  j.git('rm', '-q', '--', 'assets/img/bestand.pdf');
  commit('Restore the pages and files');
  await j.done();
}
