import fs from 'node:fs';
import path from 'node:path';
import { journey } from './lib.mjs';

const j = await journey(process.argv[2], 'editor-accessible-labels');
try {
  const theme = path.join(j.run.site, 'theme/index.js');
  fs.writeFileSync(theme, fs.readFileSync(theme, 'utf8').replace(
    "fields: [string('heading', 'Überschrift'), markdown('body', 'Text')]",
    "fields: [string('heading', 'Überschrift'), markdown('body', 'Text'), fields.image('photo', 'Titelbild')]",
  ));
  await j.signIn();
  await j.step('the navigation and image field have accessible names', async (page) => {
    const nav = page.getByRole('navigation', { name: 'Inhalte' });
    await nav.getByRole('button', { name: /^Start/ }).waitFor({ timeout: 5000 });
    const section = page.getByRole('group', { name: 'Abschnitte' }).locator('details').first();
    if (!(await section.evaluate((node) => node.open))) await section.locator('summary').click();
    await page.getByRole('group', { name: 'Titelbild' }).getByRole('button', { name: 'Bild wählen' }).waitFor({ timeout: 5000 });
  });
  await j.step('the preview size buttons have a named group', async (page) => {
    await page.getByRole('button', { name: 'Auf der Seite', exact: true }).click();
    await page.getByRole('group', { name: 'Vorschaugröße' }).getByRole('button', { name: 'Desktop-Ansicht' }).waitFor({ timeout: 5000 });
    await page.getByRole('button', { name: 'Formular', exact: true }).click();
  });
  await j.step('the upload toast agrees with the number of files', async (page) => {
    await page.getByRole('navigation').getByRole('button', { name: /^Bilder und Dateien/ }).click();
    const upload = page.getByLabel('Bilder und Dateien hochladen …');
    const pdf = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') });
    const status = page.getByRole('status');
    await upload.setInputFiles(pdf('einzeln.pdf'));
    await status.getByText('Datei hinzugefügt. Mit „Speichern“ wird sie auf der Website verfügbar.', { exact: true }).waitFor({ timeout: 5000 });
    await upload.setInputFiles([pdf('erstes.pdf'), pdf('zweites.pdf')]);
    await status.getByText('Dateien hinzugefügt. Mit „Speichern“ werden sie auf der Website verfügbar.', { exact: true }).waitFor({ timeout: 5000 });
  });
} finally { await j.done(); }
