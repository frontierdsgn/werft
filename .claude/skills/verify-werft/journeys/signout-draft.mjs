import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'signout-draft');
const draft = (page) => page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith('werft.unsaved:')));
try {
  await j.signIn();
  await j.step('cancel sign-out and save with the same session', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    const title = page.getByRole('textbox', { name: 'Titel', exact: true });
    await title.fill('Änderung behalten');
    await page.waitForFunction(() => Object.keys(localStorage).some((key) => key.startsWith('werft.unsaved:')));
    await (await sidebar(page)).getByRole('button', { name: 'Abmelden', exact: true }).click();
    const dialog = page.locator('#ve-confirm[open]').filter({ hasText: 'Ohne Speichern abmelden?' });
    await dialog.getByRole('button', { name: 'Abbrechen' }).click({ timeout: 5000 });
    await page.keyboard.press('Escape');
    expect(await draft(page), 'the local draft disappeared on cancel');
    await page.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
    await page.getByText('Alles gespeichert').waitFor();
    expect(JSON.parse(j.git('show', 'HEAD:content/pages/index.json')).title === 'Änderung behalten', 'the change was not saved');
  });
  await j.step('confirm sign-out and discard the draft', async (page) => {
    await page.getByRole('textbox', { name: 'Titel', exact: true }).fill('Änderung verwerfen');
    await page.waitForFunction(() => Object.keys(localStorage).some((key) => key.startsWith('werft.unsaved:')));
    const prompts = [];
    page.on('dialog', async (dialog) => { prompts.push(dialog.type()); await dialog.dismiss(); });
    await (await sidebar(page)).getByRole('button', { name: 'Abmelden', exact: true }).click();
    await page.locator('#ve-confirm[open]').filter({ hasText: 'Ohne Speichern abmelden?' }).getByRole('button', { name: 'Verwerfen' }).click();
    await page.getByRole('button', { name: 'Anmelden', exact: true }).waitFor({ timeout: 5000 });
    expect(prompts.length === 0, 'a browser leave prompt interrupted confirmed sign-out');
    expect(!(await draft(page)), 'confirmed sign-out left a draft behind');
  });
} finally {
  await j.done();
}
