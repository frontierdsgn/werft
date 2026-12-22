// Feature save-conflict: two people change the site at once. Changes to other pages go through
// without a word. When someone saved the same page, a dialog offers to put both versions together,
// names the places both changed, and nothing is saved until "Speichern". A value the theme does not
// allow is refused by the gateway too, whatever the client.
//   node journeys/save-conflict.mjs <run-dir>
import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar, pane } from './lib.mjs';

const j = await journey(process.argv[2], 'save-conflict');
const stamp = Date.now().toString(36);
const wait = { timeout: 10000 };
const files = { Start: 'content/pages/index.json', Kontakt: 'content/pages/kontakt.json' };
const originals = Object.fromEntries(Object.entries(files).map(([name, file]) => [name, fs.readFileSync(path.join(j.run.site, file), 'utf8')]));
const saved = (name) => JSON.parse(j.git('show', `HEAD:${files[name]}`));
const elsewhere = (name, change) => {
  const data = saved(name);
  change(data);
  fs.writeFileSync(path.join(j.run.site, files[name]), `${JSON.stringify(data, null, 2)}\n`);
  j.git('-c', 'user.name=Bo', '-c', 'user.email=bo@verify.test', 'commit', '-qm', `Bo: ${name}`, '--', files[name]);
};
const main = j.page.getByRole('main');
const title = main.getByRole('textbox', { name: 'Titel', exact: true });
const dialog = j.page.getByRole('dialog').filter({ has: j.page.getByRole('heading', { name: 'Jemand anderes hat auch gespeichert' }) });
const save = () => j.page.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
const status = (text) => j.page.getByRole('status').filter({ hasText: text }).waitFor(wait);
const online = 'Gespeichert. Die Website wird neu erstellt.';

try {
  await j.signIn();
  await j.step('someone else saved another page: the save goes through and both stay', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Kontakt/ }).click();
    await title.fill(`Kontakt ${stamp}`);
    elsewhere('Start', (data) => { data.seo = { ...data.seo, description: `Bo ${stamp}` }; });
    await save();
    await status(online);
    expect(saved('Kontakt').title === `Kontakt ${stamp}` && saved('Start').seo.description === `Bo ${stamp}`, 'a change got lost');
  });
  await j.step('someone else changed another place of the same page: both are put together, unsaved', async () => {
    await title.fill(`Mein Kontakt ${stamp}`);
    elsewhere('Kontakt', (data) => { data.seo = { ...data.seo, description: `Bo ${stamp}` }; });
    const from = j.git('rev-parse', 'HEAD').trim();
    await save();
    await dialog.getByText('Ihre Änderungen betreffen andere Stellen.').waitFor(wait);
    await dialog.getByRole('button', { name: 'Zusammenführen' }).click();
    await status('Zusammengeführt.');
    expect(j.git('rev-parse', 'HEAD').trim() === from, 'something was saved without asking');
    expect(await title.inputValue() === `Mein Kontakt ${stamp}`, 'my change is gone');
    await pane(j.page, 'Details');
    await main.locator(`textarea, input`).evaluateAll((nodes, text) => { if (!nodes.some((n) => n.value === text)) throw new Error('their description is not shown'); }, `Bo ${stamp}`);
    await pane(j.page, 'Inhalt');
    await save();
    await status(online);
    expect(saved('Kontakt').title === `Mein Kontakt ${stamp}` && saved('Kontakt').seo.description === `Bo ${stamp}`, JSON.stringify(saved('Kontakt')));
  });
  await j.step('both changed the same place: it is named, and their version can be taken', async (page) => {
    await title.fill(`Meins ${stamp}`);
    elsewhere('Kontakt', (data) => { data.title = `Bos ${stamp}`; });
    await save();
    await dialog.getByText('Titel').waitFor(wait);
    await dialog.getByRole('button', { name: 'Meine Änderungen verwerfen' }).click();
    await status('Sie sehen jetzt die gespeicherte Fassung.');
    expect(await title.inputValue() === `Bos ${stamp}`, `the title is ${await title.inputValue()}`);
    expect(await page.locator('#ve-top .ve-pill').count() === 0, 'there are still unsaved changes');
  });
  await j.step('the gateway refuses content the theme does not allow', async () => {
    const tree = (await j.api('/api/werft/api/v1/repos/werft/site/git/trees/main')).data.tree;
    const send = (text) => j.api('/api/werft/api/v1/repos/werft/site/contents', { method: 'POST', body: { files: [{ operation: 'update', path: files.Kontakt, sha: tree.find((f) => f.path === files.Kontakt).sha, content: Buffer.from(text).toString('base64') }] } });
    const before = saved('Kontakt');
    // The fixture's video section requires its main video.
    const answers = { missing: await send(JSON.stringify({ ...before, sections: [...(before.sections ?? []), { type: 'video', required_video: '' }] })), noJson: await send('{') };
    j.record('refused.json', answers);
    expect(answers.missing.status === 422 && answers.missing.data.message.includes('Hauptvideo') && answers.noJson.status === 422, JSON.stringify(answers));
    expect(JSON.stringify(saved('Kontakt')) === JSON.stringify(before), 'the page changed');
  });
  expect(!j.errors.length, `browser errors: ${j.errors.join(' | ')}`);
} finally {
  for (const [name, file] of Object.entries(files)) fs.writeFileSync(path.join(j.run.site, file), originals[name]);
  j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-qm', 'Restore the pages', '--', ...Object.values(files));
  await j.done();
}
