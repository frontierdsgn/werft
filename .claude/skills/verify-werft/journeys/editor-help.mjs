import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { journey, expect } from './lib.mjs';

const j = await journey(process.argv[2], 'editor-help');
const config = path.join(j.run.site, 'werft.config.js');
const theme = path.join(j.run.site, 'theme/index.js');
const [originalConfig, originalTheme] = await Promise.all([readFile(config, 'utf8'), readFile(theme, 'utf8')]);

try {
  await j.signIn(j.run.editor);
  await j.step('First sign-in offers help without a configured contact', async (page) => {
    await page.getByText('Neu hier? In der Hilfe finden Sie kurze Anleitungen.').waitFor();
    await page.getByRole('button', { name: 'Hilfe', exact: true }).click();
    const help = page.getByRole('dialog', { name: 'Hilfe' });
    expect(await help.locator('summary').count() === 6, 'six built-in guides');
    expect(await help.getByText('Ansprechperson für Ihre Website').isHidden(), 'empty contact stays hidden');
    await help.getByText('Einen Text ändern').click();
    await help.getByText(/Klappen Sie den Abschnitt/).waitFor();
  });
  await j.step('Help opens in both views with no second offer after reload', async (page) => {
    await page.keyboard.press('Escape');
    await page.reload();
    await page.getByRole('button', { name: 'Auf der Seite', exact: true }).click();
    expect(await page.getByText('Neu hier? In der Hilfe finden Sie kurze Anleitungen.').isHidden(), 'offer already seen');
    await page.getByRole('button', { name: 'Hilfe', exact: true }).click();
    await page.getByRole('dialog', { name: 'Hilfe' }).waitFor();
    await page.getByRole('button', { name: 'Schließen', exact: true }).click();
    await page.getByRole('button', { name: 'Formular', exact: true }).click();
  });

  await j.page.goto('about:blank');
  await writeFile(config, originalConfig.replace('export default {', `export default {
    support: { name: 'Website-Team', email: 'help@example.test', phone: '+49 30 123', url: 'https://example.test/contact', hours: 'Mo–Fr, 9–12 Uhr' },`));
  await writeFile(theme, originalTheme.replace('export default {', `export default {
    help: [{ title: 'Den Textabschnitt nutzen', text: 'Geben Sie eine kurze Überschrift ein.' }],`));
  await j.step('Configured contact and theme guidance appear in German', async (page) => {
    const rebuilt = async () => (await (await fetch(`${j.run.url}/admin/site/theme/index.js`)).text()).includes('Den Textabschnitt nutzen')
      && (await (await fetch(`${j.run.url}/admin/site/werft.config.js`)).text()).includes('Website-Team');
    for (let i = 0; i < 50 && !(await rebuilt()); i++) await setTimeout(200);
    expect(await rebuilt(), 'dev served the updated help settings');
    await page.goto(`${j.run.url}/admin/`);
    await page.getByRole('button', { name: 'Hilfe', exact: true }).click();
    const help = page.getByRole('dialog', { name: 'Hilfe' });
    await help.getByRole('heading', { name: 'Ansprechperson für Ihre Website' }).waitFor();
    await help.getByText('Website-Team').waitFor();
    await help.getByText('Mo–Fr, 9–12 Uhr').waitFor();
    for (const [name, href] of [['help@example.test', 'mailto:help@example.test'], ['+49 30 123', 'tel:+4930123'], ['https://example.test/contact', 'https://example.test/contact']]) {
      expect(await help.getByRole('link', { name, exact: true }).getAttribute('href') === href, `contact link for ${name}`);
    }
    await help.getByText('Den Textabschnitt nutzen').click();
    await help.getByText('Geben Sie eine kurze Überschrift ein.').waitFor();
  });
  await j.step('Help preserves an unsaved page edit', async (page) => {
    await page.getByRole('button', { name: 'Schließen', exact: true }).click();
    await page.getByRole('navigation').getByRole('button', { name: /^Start/ }).click();
    const title = page.getByRole('textbox', { name: 'Titel', exact: true });
    const original = await title.inputValue();
    const head = j.git('rev-parse', 'HEAD');
    await title.fill('Noch nicht gespeichert');
    await page.getByRole('button', { name: 'Hilfe', exact: true }).click();
    await page.getByRole('button', { name: 'Schließen', exact: true }).click();
    expect(await title.inputValue() === 'Noch nicht gespeichert', 'edit still present');
    expect(await page.getByRole('button', { name: 'Speichern (Strg+S)' }).isEnabled(), 'edit still unsaved');
    expect(j.git('rev-parse', 'HEAD') === head, 'help did not save');
    await title.fill(original);
  });
  await j.step('The account language changes the help to English', async (page) => {
    await page.getByRole('navigation').getByRole('button', { name: /^Mein Konto/ }).click();
    await page.getByLabel('Sprache der Redaktion').selectOption('en');
    await page.getByRole('button', { name: 'Sprache speichern' }).click();
    await page.getByRole('button', { name: 'Help', exact: true }).click();
    const help = page.getByRole('dialog', { name: 'Help' });
    await help.getByRole('heading', { name: 'Your website contact' }).waitFor();
    await help.getByText('Change text', { exact: true }).click();
    await help.getByText(/Choose “Form” and open the page/).waitFor();
    await help.getByText('Den Textabschnitt nutzen').waitFor();
    await help.getByRole('link', { name: 'help@example.test' }).waitFor();
  });
  expect(!j.errors.length, j.errors.join('\n'));
  expect(j.failed.every((response) => /^(401 GET .*\/api\/werft\/me|400 POST .*\/api\/werft\/login\/oauth\/access_token)$/.test(response)), j.failed.join('\n'));
} finally {
  await j.done();
  await Promise.all([writeFile(config, originalConfig), writeFile(theme, originalTheme)]);
}
