import assert from 'node:assert/strict';
import { journey, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'upload-name-length');
const stem = 'a'.repeat(250);
const file = { name: `${stem}.pdf`, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') };

try {
  await j.signIn(j.run.editor);
  await j.step('both long-named uploads can be saved with distinct valid names', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Bilder und Dateien/ }).click();
    const upload = page.getByLabel('Bilder und Dateien hochladen …');
    const pdfs = page.getByRole('listitem').filter({ hasText: stem.slice(0, 100) });
    await upload.setInputFiles(file);
    await pdfs.nth(0).waitFor();
    await upload.setInputFiles(file);
    await pdfs.nth(1).waitFor();
    await page.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
    await page.getByText('Alles gespeichert').waitFor({ timeout: 10000 });
    for (const name of [file.name, `${stem.slice(0, 249)}-2.pdf`]) {
      assert.equal(j.git('show', `HEAD:assets/img/${name}`), file.buffer.toString());
    }
  });
  assert.deepEqual(j.errors, []);
} finally {
  await j.done();
}
