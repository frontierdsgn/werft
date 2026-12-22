import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'editor-help');
const config = path.join(j.run.site, 'werft.config.js');
const theme = path.join(j.run.site, 'theme/index.js');
const [originalConfig, originalTheme] = await Promise.all([readFile(config, 'utf8'), readFile(theme, 'utf8')]);

try {
  await j.signIn(j.run.editor);
  await j.step('First sign-in shows the three steps and help without a configured contact', async (page) => {
    const card = page.getByRole('region', { name: 'So bearbeiten Sie Ihre Website' });
    await card.waitFor();
    expect(await card.getByRole('listitem').count() === 3, 'three steps');
    await page.getByRole('button', { name: 'Hilfe', exact: true }).click();
    const help = page.getByRole('dialog', { name: 'Hilfe' });
    // The guides are about what this site and role have: there is no post type here to add a post to.
    const guides = await help.locator('summary').allTextContents();
    expect(JSON.stringify(guides) === JSON.stringify(['Einen Text ändern', 'Eine Seite anlegen', 'Ein Bild austauschen', 'Rückgängig', 'Frühere Versionen']), `built-in guides: ${JSON.stringify(guides)}`);
    expect(await help.getByText('Ansprechperson für Ihre Website').isHidden(), 'empty contact stays hidden');
    await help.getByText('Einen Text ändern').click();
    await help.getByText(/Klicken Sie in der Vorschau auf den Text/).waitFor();
  });
  await j.step('"Verstanden" is remembered after a reload; help opens as a drawer beside the work', async (page) => {
    await page.getByRole('dialog', { name: 'Hilfe' }).getByRole('button', { name: 'Schließen', exact: true }).click();
    await page.getByRole('region', { name: 'So bearbeiten Sie Ihre Website' }).getByRole('button', { name: 'Verstanden' }).click();
    await page.reload();
    await page.getByRole('textbox', { name: 'Titel', exact: true }).waitFor();
    expect(await page.getByRole('region', { name: 'So bearbeiten Sie Ihre Website' }).count() === 0, 'the steps were already understood');
    await page.getByRole('button', { name: 'Hilfe', exact: true }).click();
    await page.getByRole('dialog', { name: 'Hilfe' }).waitFor();
    // A drawer, not a modal dialog: the content panel stays usable beside it.
    expect(await page.getByRole('textbox', { name: 'Titel', exact: true }).isEditable(), 'the panel stays usable with help open');
    await page.getByRole('dialog', { name: 'Hilfe' }).getByRole('button', { name: 'Schließen', exact: true }).click();
    // The toolbar can redraw as the saved revisions arrive. Check the current Help button.
    await page.getByRole('button', { name: 'Hilfe', exact: true }).and(page.locator(':focus')).waitFor({ timeout: 5000 });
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
    // werft dev may have reloaded the editor after the changed theme and config was built a second time.
    const open = page.getByRole('dialog', { name: 'Hilfe' });
    if (await open.isVisible()) await open.getByRole('button', { name: 'Schließen', exact: true }).click();
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    const title = page.getByRole('textbox', { name: 'Titel', exact: true });
    const original = await title.inputValue();
    const head = j.git('rev-parse', 'HEAD');
    await title.fill('Noch nicht gespeichert');
    await page.getByRole('button', { name: 'Hilfe', exact: true }).click();
    await page.getByRole('dialog', { name: 'Hilfe' }).getByRole('button', { name: 'Schließen', exact: true }).click();
    expect(await title.inputValue() === 'Noch nicht gespeichert', 'edit still present');
    expect(await page.getByRole('button', { name: 'Speichern (Strg+S)' }).isEnabled(), 'edit still unsaved');
    expect(j.git('rev-parse', 'HEAD') === head, 'help did not save');
    await title.fill(original);
  });
  await j.step('The account language changes the help to English', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Mein Konto/ }).click();
    await page.getByLabel('Sprache der Redaktion').selectOption('en');
    // Storing the language is a commit, which werft dev builds and then reloads the editor for: not
    // before the message was seen.
    await page.evaluate(() => document.addEventListener('werft:reload', (event) => event.preventDefault()));
    await page.getByRole('button', { name: 'Sprache speichern' }).click();
    await page.getByRole('status').filter({ hasText: /Language saved|Sprache gespeichert/ }).waitFor();
    await j.built();
    await page.waitForTimeout(1500);
    await page.reload();
    await page.locator('#ve-app:not([hidden])').waitFor();
    await page.getByRole('button', { name: 'Help', exact: true }).click();
    const help = page.getByRole('dialog', { name: 'Help' });
    await help.getByRole('heading', { name: 'Your website contact' }).waitFor();
    await help.getByText('Change text', { exact: true }).click();
    await help.getByText(/Click the text in the preview and type/).waitFor();
    await help.getByText('Den Textabschnitt nutzen').waitFor();
    await help.getByRole('link', { name: 'help@example.test' }).waitFor();
  });
  expect(!j.errors.length, j.errors.join('\n'));
  expect(j.failed.every((response) => /^(401 GET .*\/api\/werft\/me|400 POST .*\/api\/werft\/login\/oauth\/access_token)$/.test(response)), j.failed.join('\n'));
} finally {
  await j.done();
  await Promise.all([writeFile(config, originalConfig), writeFile(theme, originalTheme)]);
  // The editor's language goes back to the browser's, so later journeys find the German admin.
  await j.api('/api/werft/me', { method: 'POST', as: j.run.editor, body: { locale: null } }).catch(() => {});
}
