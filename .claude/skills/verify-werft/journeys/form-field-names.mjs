import assert from 'node:assert/strict';
import { journey, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'form-field-names');
try {
  await j.signIn();
  await j.step('duplicate names stay marked after leaving the field', async (page) => {
    const nav = await sidebar(page);
    await nav.getByText('Weitere Inhalte', { exact: true }).click();
    await nav.getByRole('button', { name: /^Feldnamen prüfen/ }).click();
    const row = page.locator('details.ve-list-item').filter({ hasText: 'Zweites Feld' });
    if (await row.getAttribute('open') === null) await row.locator('summary').click();
    const name = row.getByRole('textbox', { name: 'Feldname' });
    const warning = row.getByText(/Der Feldname „eins“ ist doppelt vergeben/);
    await name.fill('eins');
    await warning.waitFor();
    await name.press('Tab');
    assert.ok(await warning.isVisible());
    await name.fill('anders');
    await warning.waitFor({ state: 'hidden' });
  });
  await j.step('reserved names block save and correcting the name allows save', async (page) => {
    const name = page.locator('details.ve-list-item').filter({ hasText: 'Zweites Feld' }).getByRole('textbox', { name: 'Feldname' });
    const save = page.getByRole('button', { name: 'Speichern (Strg+S)' });
    const before = j.git('rev-parse', 'HEAD');
    for (const reserved of ['_redirect', '_gotcha', '_x', 'cf-turnstile-response']) {
      await name.fill(reserved);
      assert.equal(await name.getAttribute('aria-invalid'), 'true');
      await save.click();
      await page.getByRole('status').filter({ hasText: 'Feldnamen dürfen' }).waitFor({ timeout: 5000 });
      assert.equal(j.git('rev-parse', 'HEAD'), before);
    }
    await name.fill('nachricht');
    await save.click();
    await page.getByText('Alles gespeichert').waitFor();
    const stored = JSON.parse(j.git('show', 'HEAD:content/forms/feldnamen.json'));
    assert.equal(stored.fields[1].name, 'nachricht');
  });
  assert.deepEqual(j.errors, []);
} finally {
  await j.done();
}
