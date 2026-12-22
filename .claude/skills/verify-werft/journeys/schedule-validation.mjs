import assert from 'node:assert/strict';
import { journey, sidebar, pane } from './lib.mjs';

const j = await journey(process.argv[2], 'schedule-validation');
try {
  await j.signIn();
  await j.step('an invalid year shows date feedback without crashing', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    await pane(page, 'Details');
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
  await j.step('each status has a colour of its own, the same in the top bar and the list', async (page) => {
    const color = (locator) => locator.evaluate((node) => { const style = getComputedStyle(node); return `${style.color} on ${style.backgroundColor}`; });
    const colors = {};
    const dates = { Veröffentlicht: ['', ''], Geplant: ['2099-01-01T12:00', ''], Abgelaufen: ['', '2020-01-01T12:00'], 'Ungültiger Zeitraum': ['2099-06-01T12:00', '2099-05-01T12:00'] };
    for (const [label, [start, end]] of Object.entries(dates)) {
      await page.getByLabel('Veröffentlichen am', { exact: true }).fill(start);
      await page.locator('.ve-schedule').getByLabel('Ausblenden am', { exact: true }).fill(end);
      const tag = page.locator('#ve-top .ve-tag').filter({ hasText: label });
      await tag.waitFor({ timeout: 5000 });
      colors[label] = await color(tag);
      if (label === 'Veröffentlicht') continue;
      const nav = await sidebar(page);
      assert.equal(await color(nav.getByRole('button', { name: /^Start/ }).locator('.ve-tag').filter({ hasText: label })), colors[label]);
      await page.keyboard.press('Escape');
      await nav.waitFor({ state: 'hidden' });
    }
    j.record('colors.json', colors);
    assert.equal(new Set(Object.values(colors)).size, 4, JSON.stringify(colors));
  });
  assert.deepEqual(j.errors, []);
} finally {
  await j.done();
}
