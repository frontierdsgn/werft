import assert from 'node:assert/strict';
import { journey, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'documents');
const stamp = Date.now().toString(36);
const title = 'PDF herunterladen';
function pdf(label) {
  let text = `%PDF-1.4\n% ${label}\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> >>',
  ];
  const offsets = objects.map((obj, i) => {
    const offset = text.length;
    text += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  return Buffer.from(`${text}xref\n0 4\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${text.length}\n%%EOF\n`);
}
const fixture = (kind) => ({ name: `${kind}-${stamp}.pdf`, mimeType: 'application/pdf', buffer: pdf(kind) });
const original = fixture('guide');
const unused = fixture('unused');
const replacement = fixture('updated-guide');
const pathOf = ({ name }) => `assets/img/${name}`;
const save = async (page) => {
  await page.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
  await page.getByText('Alles gespeichert').waitFor({ timeout: 15000 });
};
const library = async (page) => (await sidebar(page)).getByRole('button', { name: /^Bilder und Dateien/ }).click();
const entry = (page, file) => page.getByRole('listitem').filter({ has: page.getByText(file.name, { exact: true }) });
function verifyCommit(file) {
  const json = JSON.parse(j.git('show', 'HEAD:content/pages/danke.json'));
  assert.deepEqual(json.sections.find((section) => section.type === 'download').file, {
    src: '/' + pathOf(file), title, size: file.buffer.length, type: file.mimeType,
  });
  assert.equal(j.git('show', 'HEAD:' + pathOf(file)), file.buffer.toString());
}
async function verifyPage(page, file) {
  const url = `${j.run.url}/danke/`;
  const href = '../' + pathOf(file);
  const deadline = Date.now() + 15000;
  let html = '';
  while (Date.now() < deadline) {
    html = await (await fetch(url)).text();
    if (html.includes(`href="${href}"`)) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  await page.goto(url);
  const link = page.getByRole('link', { name: title });
  assert.equal(await link.getAttribute('href'), href);
  const downloaded = await fetch(new URL(href, url));
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers.get('content-type'), file.mimeType);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), file.buffer);
  j.record(`${file.name}.html`, html);
}

try {
  await j.signIn(j.run.editor);
  await j.step('upload PDFs in the library', async (page) => {
    await library(page);
    await page.getByLabel('Bilder und Dateien hochladen …').setInputFiles([original, unused]);
    await entry(page, original).getByText(`PDF · ${original.buffer.length} B`).waitFor();
  });
  await j.step('choose the PDF in the document field', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Danke/ }).click();
    await page.getByRole('group', { name: 'Abschnitte' }).getByText('Download', { exact: true }).click();
    await page.getByRole('group', { name: 'Dokument' }).getByRole('button', { name: 'Datei wählen' }).click();
    const picker = page.getByRole('dialog', { name: 'Datei wählen' });
    // The picker's own upload; the camera's input beside it is for images on a phone.
    assert.equal(await picker.locator('.ve-upload:not(.ve-camera) input[type=file]').getAttribute('accept'), '.pdf');
    await picker.getByRole('button', { name: original.name }).click();
    const linkText = page.getByRole('textbox', { name: 'Linktext' });
    assert.equal(await linkText.inputValue(), '');
    await linkText.fill(title);
    for (const file of [unused, original]) {
      await page.getByRole('group', { name: 'Dokument' }).getByRole('button', { name: 'Datei ändern' }).click();
      await picker.getByRole('button', { name: file.name }).click();
      await page.getByRole('group', { name: 'Dokument' }).getByText(file.name, { exact: true }).waitFor();
      assert.equal(await linkText.inputValue(), title);
    }
  });
  await j.step('save the PDF and its page in the same commit', async (page) => {
    await save(page);
    verifyCommit(original);
    const paths = j.git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD');
    assert.ok(paths.includes(pathOf(original)) && paths.includes('content/pages/danke.json'));
  });
  await j.step('open the built page and fetch the original PDF', (page) => verifyPage(page, original));
  await j.step('search the library and replace the PDF in use', async (page) => {
    await page.goto(`${j.run.url}/admin/`);
    await library(page);
    const search = page.getByRole('searchbox', { name: 'Dateien durchsuchen' });
    await search.fill(original.name);
    const used = entry(page, original);
    await used.getByText('Verwendet auf: Danke').waitFor();
    assert.equal(await used.getByRole('button', { name: /löschen/i }).count(), 0);
    await used.getByLabel('Ersetzen …').setInputFiles(replacement);
    await page.getByRole('status').filter({ hasText: replacement.name }).waitFor();
    await search.fill('');
    await entry(page, replacement).getByText('Verwendet auf: Danke').waitFor();
  });
  await j.step('delete the unused PDF and save the replacement', async (page) => {
    await entry(page, unused).getByRole('button', { name: /löschen/i }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Löschen', exact: true }).click();
    await save(page);
    verifyCommit(replacement);
    const paths = j.git('ls-tree', '-r', '--name-only', 'HEAD').split('\n');
    assert.ok(!paths.includes(pathOf(original)) && !paths.includes(pathOf(unused)));
    j.record('git-log.txt', j.git('log', '-2', '--oneline', '--stat'));
  });
  await j.step('the rebuilt page links to the replacement PDF', (page) => verifyPage(page, replacement));
  assert.deepEqual(j.errors, []);
} finally {
  await j.done();
}
