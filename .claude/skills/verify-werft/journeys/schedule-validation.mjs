import assert from 'node:assert/strict';
import { journey, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'schedule-validation');
try {
  await j.signIn();
  await j.step('an invalid year shows date feedback without crashing', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    await page.locator('details.ve-schedule > summary').click();
    const end = page.getByLabel('Ausblenden am', { exact: true }).filter({ visible: true });
    await end.fill('20266-01-01T12:00');
    assert.deepEqual(j.errors, []);
    assert.equal(await end.getAttribute('aria-invalid'), 'true');
    await page.getByText('Bitte ein gültiges Datum eingeben.').waitFor();
    await page.locator('.ve-schedule summary').getByText('Sofort, ohne Ablauf').waitFor();
    await end.fill('2099-05-01T12:00');
    await page.locator('.ve-schedule summary').getByText('Datum gesetzt').waitFor();
    assert.equal(await end.getAttribute('aria-invalid'), null);
  });
  await j.step('an end before publication shows an error and blocks saving', async (page) => {
    const start = page.getByLabel('Veröffentlichen am', { exact: true });
    const error = page.getByText('„Ausblenden am“ muss nach „Veröffentlichen am“ liegen.');
    const bar = page.locator('#ve-top .ve-top-center');
    await start.fill('2099-06-01T12:00');
    await error.waitFor({ timeout: 5000 });
    await bar.getByText(/Ungültiger Zeitraum/).waitFor();
    const end = page.locator('.ve-schedule').getByLabel('Ausblenden am', { exact: true });
    assert.equal(await end.getAttribute('aria-invalid'), 'true');
    const head = j.git('rev-parse', 'HEAD');
    await page.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
    await page.getByRole('status').filter({ hasText: 'Ungültiger Zeitraum' }).waitFor();
    assert.equal(j.git('rev-parse', 'HEAD'), head);
    await start.fill('2099-04-01T12:00');
    await error.waitFor({ state: 'hidden' });
    await bar.getByText(/Geplant/).waitFor();
  });
  assert.deepEqual(j.errors, []);
} finally {
  await j.done();
}
