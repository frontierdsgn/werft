// Feature save-sequence: what a save tells. Two changed pages make a change pill ("2 Änderungen")
// that lists them, and the button says "Speichern (2)". Saving goes "Wird gespeichert …" → "Wird
// veröffentlicht …" → "Online seit HH:MM", and the message names both pages. A save whose build
// fails is a banner above the page that stays, says what stays saved and which state the website
// shows; once the cause is gone, "Noch einmal prüfen" finds the change online.
//   node journeys/save-sequence.mjs <run-dir>
// As in save-status, many small pages committed beside the editor make the build take long enough to
// be seen, and a page with a block the theme lacks makes it fail; both are removed again.
import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar, pane } from './lib.mjs';

const j = await journey(process.argv[2], 'save-sequence');
const stamp = Date.now().toString(36);
const wait = { timeout: 15000 };
const pagesDir = path.join(j.run.site, 'content/pages');
const outside = (message, change) => { change(); j.git('add', '-A', 'content/pages'); j.git('-c', 'user.name=Outside', '-c', 'user.email=outside@verify.test', 'commit', '--quiet', '-m', message, '--', 'content/pages'); };
const bulk = Array.from({ length: 3000 }, (_, i) => `seq-${stamp}-${i}.json`);
const broken = `kaputt-${stamp}.json`;
const thanksFile = path.join(pagesDir, 'danke.json');
const thanks = fs.readFileSync(thanksFile);
const buildFile = path.join(j.run.site, '_site/_werft/build.json');
const built = () => {
  try { return JSON.parse(fs.readFileSync(buildFile, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return {}; }
};
async function waitForBuild(head) {
  for (const deadline = Date.now() + 60000; Date.now() < deadline && built().commit !== head;) {
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  expect(built().commit === head, `_werft/build.json names ${built().commit}, HEAD is ${head}`);
}
const cleanUp = () => {
  const left = [...bulk, broken].filter((file) => fs.existsSync(path.join(pagesDir, file)));
  if (!left.length) return;
  outside('Aufgeräumt', () => { for (const file of left) fs.rmSync(path.join(pagesDir, file)); });
  // A build that began before the commit names the commit before: a touched page asks for another one.
  fs.utimesSync(path.join(pagesDir, 'index.json'), new Date(), new Date());
};
const state = (page) => page.locator('#ve-top .ve-state');
const saveButton = (page) => page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Speichern (Strg+S)' });
const open = async (page, name) => { await (await sidebar(page)).getByRole('button', { name: new RegExp(`^${name}`) }).click(); await page.getByRole('heading', { name: new RegExp(`^${name}`), level: 1 }).waitFor(wait); };
// Every text the state beside "Speichern" shows, in order, from now on.
const recordStates = (page) => page.evaluate(() => {
  window.__states = [];
  const note = () => { const text = document.querySelector('#ve-top .ve-state')?.textContent; if (text && text !== window.__states.at(-1)) window.__states.push(text); };
  new MutationObserver(note).observe(document.querySelector('#ve-top'), { childList: true, subtree: true, characterData: true });
  note();
});

try {
  await j.signIn();
  await j.step('change the titles of Start and Kontakt: the pill counts and lists them, the button says "Speichern (2)"', async (page) => {
    await open(page, 'Start');
    await page.getByRole('textbox', { name: 'Titel', exact: true }).fill(`Start ${stamp}`);
    await open(page, 'Kontakt');
    await page.getByRole('textbox', { name: 'Titel', exact: true }).fill(`Kontakt ${stamp}`);
    const pill = page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: '2 Änderungen' });
    await pill.click();
    // Each changed entry by the name the navigation gives it, below it what changed in it.
    const listed = await page.locator('#ve-changes .ve-change-list > li').evaluateAll((items) => items.map((li) => `${li.querySelector('.ve-change-entry').textContent}: ${[...li.querySelectorAll('.ve-change-fields li')].map((f) => f.textContent).join(', ')}`));
    const label = await saveButton(page).textContent();
    j.record('changes.json', { pill: await pill.textContent(), listed, button: label });
    expect(JSON.stringify(listed.sort()) === JSON.stringify(['Seite „Kontakt“: Titel', 'Seite „Start“: Titel']), `listed: ${JSON.stringify(listed)}`);
    expect(label === 'Speichern (2)', `the button says ${label}`);
    await pill.click();
  });
  outside('Viele Seiten', () => { for (const file of bulk) fs.writeFileSync(path.join(pagesDir, file), '{"title":"Seite","status":"published"}\n'); });
  await j.step('save: "Wird gespeichert …" → "Wird veröffentlicht …" → "Online seit …", the message names both pages', async (page) => {
    await recordStates(page);
    await saveButton(page).click();
    await state(page).getByText(/^Online seit \d{1,2}:\d{2}$/).waitFor({ timeout: 90000 });
    const states = await page.evaluate(() => window.__states);
    const message = await page.getByRole('status').textContent();
    j.record('states.json', { states, message });
    const at = (text) => states.findIndex((s) => s.includes(text));
    expect(at('Wird gespeichert …') > -1 && at('Wird gespeichert …') < at('Wird veröffentlicht …') && at('Wird veröffentlicht …') < at('Online seit'), `states: ${JSON.stringify(states)}`);
    expect(new RegExp(`^Gespeichert und online seit \\d{1,2}:\\d{2}: (Start ${stamp}, Kontakt ${stamp}|Kontakt ${stamp}, Start ${stamp})\\.$`).test(message), `message: ${message}`);
    const head = j.git('rev-parse', 'HEAD').trim();
    await waitForBuild(head);
  });
  cleanUp();

  outside('Kaputte Seite', () => fs.writeFileSync(path.join(pagesDir, broken), '{"title":"Kaputt","status":"published","sections":[{"type":"gibt-es-nicht"}]}\n'));
  const online = built();
  await j.step('a save whose build fails: a banner says what stays saved and what the website shows', async (page) => {
    await page.getByRole('textbox', { name: 'Titel', exact: true }).fill(`Kontakt ${stamp} 2`);
    await saveButton(page).click();
    const banner = page.locator('#ve-banner');
    await banner.waitFor({ state: 'visible', timeout: 90000 });
    const text = await banner.textContent();
    j.record('banner.txt', `${text}\n`);
    expect(text.includes(`Nicht veröffentlicht (Kontakt ${stamp} 2): Die Website konnte nicht erstellt werden. Ihre Änderung bleibt gespeichert.`), `banner: ${text}`);
    expect(/Die Website zeigt weiter den Stand von \d{1,2}:\d{2}\./.test(text), `the banner does not say what the website shows: ${text}`);
    expect(await banner.getAttribute('role') === 'alert', 'the banner is not announced');
    const { data } = await j.api(`/api/werft/live?commit=${j.git('rev-parse', 'HEAD').trim()}`);
    j.record('live-stopped.json', data);
    expect(data.state === 'stopped' && data.live.commit === online.commit, `live: ${JSON.stringify(data)}`);
  });
  await j.step('the banner stays (a message would be gone after 8 seconds)', async (page) => {
    await page.waitForTimeout(10000);
    expect(await page.locator('#ve-banner').isVisible(), 'the banner went away');
    expect(await state(page).textContent() === 'Alles gespeichert · Nicht veröffentlicht', `state: ${await state(page).textContent()}`);
  });
  await j.step('the cause is removed; "Noch einmal prüfen" finds the change online', async (page) => {
    cleanUp();
    const head = j.git('rev-parse', 'HEAD').trim();
    await waitForBuild(head);
    await page.locator('#ve-banner').getByRole('button', { name: 'Noch einmal prüfen' }).click();
    await state(page).getByText(/^Online seit/).waitFor({ timeout: 30000 });
    expect(await page.locator('#ve-banner').isHidden(), 'the banner stayed after the change went online');
  });
  await j.step('the development build alert leaves the editor toolbar clickable', async (page) => {
    outside('Kaputte Seite', () => fs.writeFileSync(path.join(pagesDir, broken), '{"title":"Kaputt","status":"published","sections":[{"type":"gibt-es-nicht"}]}\n'));
    const alert = page.locator('pre[role="alert"]');
    await alert.waitFor(wait);
    const signedOut = await page.context().browser().newPage({ locale: 'de-DE' });
    try {
      await signedOut.goto(`${j.run.url}/admin/`);
      await signedOut.getByRole('button', { name: 'Anmelden', exact: true }).waitFor(wait);
      await signedOut.locator('body > pre[role="alert"]').waitFor({ state: 'visible', ...wait });
      await signedOut.screenshot({ path: path.join(j.dir, 'build-alert-sign-in.png') });
    } finally { await signedOut.close(); }
    await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Hilfe', exact: true }).click();
    await page.getByRole('button', { name: 'Schließen', exact: true }).click();
    cleanUp();
    await alert.waitFor({ state: 'hidden', ...wait });
  });
  await j.step('a media-only save reports publishing and online', async (page) => {
    await open(page, 'Bilder und Dateien');
    const name = `seq-${stamp}.png`;
    const upload = page.locator('main input[type="file"]').first();
    await upload.setInputFiles({ name, mimeType: 'image/png', buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64',
    ) });
    await page.locator('.ve-pill').waitFor(wait);
    await recordStates(page);
    await saveButton(page).click();
    await state(page).getByText(/^Online seit/).waitFor({ timeout: 60000 });
    expect((await page.evaluate(() => window.__states)).some((text) => text.includes('Wird veröffentlicht …')), 'the media save skipped publishing');
    expect(j.git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').trim() === `assets/img/${name}`, 'the commit must contain only the image');
  });
  await j.step('a page deletion reports publishing and online from another entry', async (page) => {
    await open(page, 'Danke');
    await pane(page, 'Details');
    await page.getByRole('button', { name: 'Seite löschen …' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Löschen', exact: true }).click();
    await recordStates(page);
    await saveButton(page).click();
    await state(page).getByText(/^Online seit/).waitFor({ timeout: 60000 });
    expect((await page.evaluate(() => window.__states)).some((text) => text.includes('Wird veröffentlicht …')), 'the deletion skipped publishing');
    expect(j.git('diff-tree', '--no-commit-id', '--name-status', '-r', 'HEAD').trim() === 'D\tcontent/pages/danke.json', 'the commit must contain only the deletion');
  });
  j.record('git-log.txt', j.git('log', '-6', '--format=%h %an %s'));
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
} finally {
  cleanUp();
  if (!fs.existsSync(thanksFile)) outside('Restore Danke', () => fs.writeFileSync(thanksFile, thanks));
  await j.done();
}
