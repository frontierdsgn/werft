// Feature form-submission, from the form: "Einsendungen" on a form shows that form's alone, says so,
// stays with it after a reload and leads back; the other forms' stay counted as new until they are
// shown ("Alle Einsendungen").
//   node journeys/submissions-scope.mjs <run-dir>
import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar, collection } from './lib.mjs';

const j = await journey(process.argv[2], 'submissions-scope');
const newsletter = path.join(j.run.site, 'content/forms/newsletter.json');
const original = fs.readFileSync(newsletter, 'utf8');
const wait = { timeout: 10000 };
const main = j.page.getByRole('main');
const stamp = Date.now().toString(36);
const address = () => decodeURIComponent(new URL(j.page.url()).hash);
const commit = (message) => j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-qm', message, '--', 'content/forms/newsletter.json');
const badge = async () => {
  const count = (await sidebar(j.page)).getByRole('button', { name: /^Einsendungen/ }).locator('.ve-count');
  const text = await count.count() ? await count.textContent() : '0';
  await j.page.keyboard.press('Escape');
  return Number(text);
};
const own = async (page) => {
  await main.getByText(`anfrage-${stamp}@verify.test`).waitFor(wait);
  expect(await main.getByText(`newsletter-${stamp}@verify.test`).count() === 0, 'another form\'s submissions are shown');
  expect(address() === '#submissions:form:anfrage', `address ${address()}`);
};

try {
  fs.writeFileSync(newsletter, JSON.stringify({ ...JSON.parse(original), receive: true }));
  commit('Receive the newsletter form');
  await j.built();
  await j.step('visitors send both forms', async () => {
    for (const form of ['anfrage', 'newsletter']) {
      const response = await fetch(`${j.run.url}/api/werft/forms/${form}`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ email: `${form}-${stamp}@verify.test`, nachricht: stamp, _redirect: '/danke/' }) });
      expect([200, 303].includes(response.status), `${form} answered ${response.status}`);
    }
  });
  await j.signIn();
  await j.step('"Einsendungen" on the form shows that form\'s alone; the other\'s stay new', async (page) => {
    // The count comes with the submissions, which the editor loads after it started.
    await j.page.locator('#ve-side .ve-count').filter({ hasText: /^2$/ }).waitFor({ ...wait, state: 'attached' });
    const before = await badge();
    await (await collection(page, 'Formulare')).getByRole('button', { name: /^Anfrage/ }).click();
    await main.getByRole('button', { name: 'Einsendungen', exact: true }).click();
    await own(page);
    const after = await badge();
    j.record('new.json', { before, after });
    expect(before === 2 && after === 1, `new submissions: ${before}, then ${after}`);
  });
  await j.step('a reload stays with the form, and "←" leads back to it', async (page) => {
    await page.reload();
    await own(page);
    await main.getByRole('button', { name: '← Formular „Anfrage“' }).click();
    await main.getByRole('heading', { name: 'Anfrage', level: 1 }).waitFor(wait);
    expect(address() === '#form:anfrage', `address ${address()}`);
    await main.getByRole('button', { name: 'Einsendungen', exact: true }).click();
    await own(page);
  });
  await j.step('"Alle Einsendungen" shows every form\'s; none is new any more', async (page) => {
    await main.getByRole('button', { name: 'Alle Einsendungen' }).click();
    await main.getByText(`newsletter-${stamp}@verify.test`).waitFor(wait);
    expect(await main.getByText(`anfrage-${stamp}@verify.test`).isVisible() && address() === '#submissions', `address ${address()}`);
    expect(await badge() === 0, 'submissions still count as new');
  });
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
} finally {
  fs.writeFileSync(newsletter, original);
  commit('Restore the newsletter form');
  await j.done();
}
