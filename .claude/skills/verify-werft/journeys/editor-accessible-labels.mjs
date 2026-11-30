import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'editor-accessible-labels');
const theme = path.join(j.run.site, 'theme/index.js');
const original = fs.readFileSync(theme, 'utf8');
try {
  fs.writeFileSync(theme, original.replace(
    "markdown('body', 'Text')]",
    "markdown('body', 'Text'), fields.image('photo', 'Titelbild')]",
  ));
  for (const deadline = Date.now() + 15000; ; await new Promise((resolve) => setTimeout(resolve, 200))) {
    const response = await fetch(`${j.run.url}/admin/site/theme/index.js`);
    if (response.ok && (await response.text()).includes('Titelbild')) break;
    expect(Date.now() < deadline, 'the editor does not serve the image field fixture');
  }
  await j.signIn();
  await j.step('the navigation and image field have accessible names', async (page) => {
    await sidebar(page);
    const nav = page.getByRole('navigation', { name: 'Seiten' });
    await nav.getByRole('button', { name: /^Start/ }).click({ timeout: 5000 });
    const section = page.getByRole('group', { name: 'Abschnitte' }).locator('details').first();
    if (!(await section.evaluate((node) => node.open))) await section.locator('summary').click();
    await page.getByRole('group', { name: 'Titelbild' }).getByRole('button', { name: 'Bild wählen' }).waitFor({ timeout: 5000 });
  });
  await j.step('the preview size buttons have a named group', async (page) => {
    await page.getByRole('group', { name: 'Breite der Seite' }).getByRole('button', { name: 'Desktop-Ansicht' }).waitFor({ timeout: 5000 });
  });
  await j.step('the upload toast agrees with the number of files', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Bilder und Dateien/ }).click();
    const upload = page.getByLabel('Bilder und Dateien hochladen …');
    const pdf = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n') });
    const status = page.getByRole('status');
    await upload.setInputFiles(pdf('einzeln.pdf'));
    await status.getByText('Datei hinzugefügt. Mit „Speichern“ wird sie auf der Website verfügbar.', { exact: true }).waitFor({ timeout: 5000 });
    await upload.setInputFiles([pdf('erstes.pdf'), pdf('zweites.pdf')]);
    await status.getByText('Dateien hinzugefügt. Mit „Speichern“ werden sie auf der Website verfügbar.', { exact: true }).waitFor({ timeout: 5000 });
  });
} finally {
  fs.writeFileSync(theme, original);
  await j.done();
}
