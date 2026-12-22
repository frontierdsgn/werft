// Feature save-status: after a save the top bar says "Wird veröffentlicht …" while werft dev
// rebuilds, then "Online seit …"; a save whose build fails says "Nicht veröffentlicht" with the
// reason and what was saved; only an entry of that save shows it; nothing is asked while the editor
// is merely open, and once when its tab comes back.
//   node journeys/save-status.mjs <run-dir>
// To make the rebuild take long enough to be seen, the journey commits many small pages beside the
// editor (as a larger site has), and to make it fail, a page with a block the theme lacks; it
// removes both again in a last commit, also when a step fails.
import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'save-status');
const stamp = Date.now().toString(36);
const pagesDir = path.join(j.run.site, 'content/pages');
const outside = (message, change) => { change(); j.git('add', '-A', 'content/pages'); j.git('-c', 'user.name=Outside', '-c', 'user.email=outside@verify.test', 'commit', '--quiet', '-m', message, '--', 'content/pages'); };
const bulk = Array.from({ length: 3000 }, (_, i) => `bulk-${stamp}-${i}.json`);
const built = () => JSON.parse(fs.readFileSync(path.join(j.run.site, '_site/_werft/build.json'), 'utf8'));
const cleanUp = () => {
  const left = [...bulk, `kaputt-${stamp}.json`].filter((file) => fs.existsSync(path.join(pagesDir, file)));
  if (!left.length) return;
  outside('Aufgeräumt', () => { for (const file of left) fs.rmSync(path.join(pagesDir, file)); });
  // A build that began before the commit names the commit before: a touched page asks for another one.
  fs.utimesSync(path.join(pagesDir, 'index.json'), new Date(), new Date());
};
const checks = [];
j.page.on('request', (r) => { if (new URL(r.url()).pathname === '/api/werft/live') checks.push(Date.now()); });
const saveTitle = async (page, title) => {
  await page.getByRole('textbox', { name: 'Titel', exact: true }).fill(title);
  await page.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
};
const bar = (page) => page.locator('#ve-top .ve-state');
try {
  await j.signIn();
  await j.step('open the page Start', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    await page.getByRole('heading', { name: /^Start/, level: 1 }).waitFor();
  });
  outside('Viele Seiten', () => { for (const file of bulk) fs.writeFileSync(path.join(pagesDir, file), '{"title":"Seite","status":"published"}\n'); });

  await j.step('save: Wird veröffentlicht …', async (page) => {
    await saveTitle(page, `Start ${stamp}`);
    await bar(page).getByText('Wird veröffentlicht …').waitFor({ timeout: 30000 });
  });
  await j.step('then: Online seit …', async (page) => {
    await bar(page).getByText(/^Online seit \d{1,2}:\d{2}$/).waitFor({ timeout: 60000 });
    const head = j.git('rev-parse', 'HEAD').trim();
    expect(built().commit === head, `_werft/build.json names ${built().commit}, HEAD is ${head}`);
  });

  await j.step('the status of the whole save stays visible across entries', async (page) => {
    const saved = await bar(page).textContent();
    await (await sidebar(page)).getByRole('button', { name: /^Kontakt/ }).click();
    await page.getByRole('heading', { name: /^Kontakt/, level: 1 }).waitFor();
    expect((await bar(page).textContent()) === saved, `Kontakt's bar: ${await bar(page).textContent()}`);
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    await bar(page).getByText(/^Online seit/).waitFor({ timeout: 5000 });
  });
  await j.step('nothing is asked while the editor is merely open', async (page) => {
    const before = checks.length;
    await page.waitForTimeout(20000);
    expect(checks.length === before, `${checks.length - before} status requests while open`);
  });
  await j.step('the tab comes back into view: asked once', async (page) => {
    const before = checks.length;
    // Headless Chromium never hides a tab (neither another tab in front nor a minimised window
    // does), so the page is told it was hidden and shown again, as the browser would.
    await page.evaluate(async () => {
      const flip = (hidden) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden }); Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') }); document.dispatchEvent(new Event('visibilitychange')); };
      flip(true);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      flip(false);
    });
    await page.waitForTimeout(2000);
    j.record('visibility-checks.txt', `${checks.length - before} status request(s) after the tab came back (visibilitychange simulated: headless Chromium does not hide tabs)\n`);
    expect(checks.length - before === 1, `${checks.length - before} status requests after the tab came back`);
  });

  outside('Kaputte Seite', () => fs.writeFileSync(path.join(pagesDir, `kaputt-${stamp}.json`), '{"title":"Kaputt","status":"published","sections":[{"type":"gibt-es-nicht"}]}\n'));
  const online = built().commit;
  await j.step('a save whose build fails: Nicht veröffentlicht', async (page) => {
    await saveTitle(page, `Start ${stamp} 2`);
    await bar(page).getByText('Nicht veröffentlicht').waitFor({ timeout: 60000 });
    // The failure stays in view as a banner above the page, not as a passing message.
    await page.locator('#ve-banner').getByText(`Nicht veröffentlicht (Start ${stamp} 2): Die Website konnte nicht erstellt werden. Ihre Änderung bleibt gespeichert.`).waitFor({ timeout: 5000 });
    const { data } = await j.api(`/api/werft/live?commit=${j.git('rev-parse', 'HEAD').trim()}`);
    j.record('live-stopped.json', data);
    expect(data.state === 'stopped' && data.reason?.kind === 'build' && data.live.commit === online, `live: ${JSON.stringify(data)}`);
  });

  cleanUp();
  await j.step('the next save that builds: online again', async (page) => {
    await saveTitle(page, `Start ${stamp} 3`);
    await bar(page).getByText(/^Online seit/).waitFor({ timeout: 60000 });
    const { data } = await j.api(`/api/werft/live?commit=${j.git('rev-parse', 'HEAD~1').trim()}`);
    j.record('live-online.json', data);
    expect(data.state === 'online', 'the stopped save is online with the next build');
  });
  j.record('git-log.txt', j.git('log', '-6', '--format=%h %an %s'));
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
} finally {
  cleanUp();
  await j.done();
}
