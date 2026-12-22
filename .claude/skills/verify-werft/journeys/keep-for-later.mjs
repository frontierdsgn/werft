// Feature keep-for-later: changes to a live page are kept without visitors seeing them ("Für später
// sichern"). The page shows its live version again with a note about them, also after a reload and to
// another person; "Weiterbearbeiten" brings them back, together with what was published since, and
// "Speichern" publishes them and clears the note. The same works on a phone.
//   node journeys/keep-for-later.mjs <run-dir>
import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'keep-for-later');
const stamp = Date.now().toString(36);
const wait = { timeout: 10000 };
const file = 'content/pages/kontakt.json';
const original = fs.readFileSync(path.join(j.run.site, file), 'utf8');
const saved = () => JSON.parse(j.git('show', `HEAD:${file}`));
const head = () => j.git('rev-parse', 'HEAD').trim();
const main = j.page.getByRole('main');
const title = main.getByRole('textbox', { name: 'Titel', exact: true });
const note = main.getByRole('region', { name: 'Für später gesichert' });
const keep = j.page.getByRole('button', { name: /^Für später sichern/ });
const status = (text) => j.page.getByRole('status').filter({ hasText: text }).waitFor(wait);
const open = async (page) => { await (await sidebar(page)).getByRole('button', { name: /^Kontakt/ }).click(); await title.waitFor(wait); };
const before = head();
// `werft dev` reloads an open editor after each build; away from it, that happens to nobody.
async function away(work) {
  await j.page.goto('about:blank');
  await work();
  await j.built();
  await j.page.goto(`${j.run.url}/admin/#page:kontakt`);
  await title.waitFor(wait);
}

try {
  await j.signIn();
  await j.step('changes to the live page are kept, and nothing is committed to the site', async (page) => {
    await open(page);
    expect(await keep.count() === 0, 'offered without a change');
    await title.fill(`Später ${stamp}`);
    // The bar has room for one more button on a narrow window too.
    for (const width of [720, 900, 1100]) {
      await page.setViewportSize({ width, height: 900 });
      const inside = await page.locator('#ve-top button:visible').evaluateAll((all) => all.every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && b.scrollWidth <= b.clientWidth + 1; }));
      await page.screenshot({ path: path.join(j.dir, `bar-${width}.png`), clip: { x: 0, y: 0, width, height: 80 } });
      expect(inside, `the top bar does not fit at ${width} px`);
    }
    await page.setViewportSize({ width: 1400, height: 900 });
    // Hold only the upload of this revision. A save shortcut during the upload must not
    // publish the changes the editor just chose to keep for later.
    const release = Promise.withResolvers();
    await page.route('**/api/werft/revisions', async (route) => {
      await release.promise;
      await route.continue();
    }, { times: 1 });
    const keeping = page.waitForRequest((req) => req.method() === 'POST' && req.url().endsWith('/revisions'), wait);
    try {
      await keep.click();
      await keeping;
      expect(await page.getByRole('button', { name: 'Speichern (Strg+S)' }).isDisabled(), 'Save enabled while keeping changes');
      await page.keyboard.press('Control+s');
    } finally { release.resolve(); }
    await status('Für später gesichert. Auf der Website hat sich nichts geändert.');
    await note.waitFor(wait);
    expect(await title.inputValue() === JSON.parse(original).title, `the page shows ${await title.inputValue()}`);
    expect(await page.locator('#ve-top .ve-pill').count() === 0, 'there are still unsaved changes');
    expect(head() === before, 'the site got a commit');
    expect(!j.git('ls-tree', '-r', '--name-only', 'HEAD').includes('revisions'), 'the kept version is on the site\'s branch');
  });
  await j.step('"Unterschiede" shows both versions side by side', async (page) => {
    await note.getByRole('button', { name: 'Unterschiede' }).click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'was für später gesichert ist' });
    await dialog.getByText(`Später ${stamp}`).waitFor(wait);
    await dialog.getByRole('button', { name: 'Schließen' }).click();
  });
  await j.step('another change of the page is published meanwhile', async () => {
    await away(() => {
      const data = { ...JSON.parse(original), seo: { description: `Inzwischen ${stamp}` } };
      fs.writeFileSync(path.join(j.run.site, file), `${JSON.stringify(data, null, 2)}\n`);
      j.git('-c', 'user.name=Bo', '-c', 'user.email=bo@verify.test', 'commit', '-qm', 'Meanwhile', '--', file);
    });
  });
  await j.step('sign out', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: 'Abmelden' }).click();
    await page.getByRole('button', { name: 'Anmelden' }).waitFor(wait);
  });
  await j.signIn(j.run.editor);
  await j.step('an editor sees the note and the mark in the menu, and goes on with the changes', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Kontakt.*Für später gesichert/ }).click();
    await note.getByRole('button', { name: 'Weiterbearbeiten' }).click();
    await note.waitFor({ state: 'detached', ...wait });
    expect(await title.inputValue() === `Später ${stamp}`, `the title is ${await title.inputValue()}`);
    // Undone, the note is back; redone by going on again.
    await page.getByRole('button', { name: 'Rückgängig (Strg+Z)' }).click();
    await note.getByRole('button', { name: 'Weiterbearbeiten' }).click();
  });
  await j.step('"Speichern" publishes both changes in one commit and clears the note', async (page) => {
    const from = head();
    await page.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
    await status('Gespeichert. Die Website wird neu erstellt.');
    expect(j.git('rev-parse', 'HEAD~1').trim() === from, 'expected one commit');
    expect(saved().title === `Später ${stamp}` && saved().seo.description === `Inzwischen ${stamp}`, JSON.stringify(saved()));
    await away(() => {});
    expect((await j.api('/api/werft/revisions')).data.revisions.length === 0, 'the kept version is still there');
    expect(await note.count() === 0, 'the note is still there');
  });
  await j.step('on a phone the list of changes offers it; discarding asks first', async (page) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await title.fill(`Telefon ${stamp}`);
    await page.locator('#ve-top .ve-pill').click();
    await keep.click();
    await note.waitFor(wait);
    await note.getByRole('button', { name: 'Verwerfen …' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Verwerfen', exact: true }).click();
    await note.waitFor({ state: 'detached', ...wait });
    expect((await j.api('/api/werft/revisions')).data.revisions.length === 0, 'the kept version is still there');
    expect(saved().title === `Später ${stamp}`, 'the live page changed');
  });
  expect(!j.errors.length, `browser errors: ${j.errors.join(' | ')}`);
} finally {
  fs.writeFileSync(path.join(j.run.site, file), original);
  try { j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-qm', 'Restore Kontakt', '--', file); } catch { /* unchanged */ }
  await j.done();
}
