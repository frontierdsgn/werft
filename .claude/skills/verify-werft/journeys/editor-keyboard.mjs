import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { journey } from './lib.mjs';

const j = await journey(process.argv[2], 'editor-keyboard');
const sections = j.page.getByRole('group', { name: 'Abschnitte' });
const add = sections.getByRole('button', { name: '+ Abschnitt hinzufügen', exact: true });
const dialog = j.page.getByRole('dialog');
const focused = (locator) => locator.evaluate((node) => node === node.ownerDocument.activeElement);
const switchTo = (name) => j.page.getByRole('button', { name, exact: true }).click();

try {
  const theme = path.join(j.run.site, 'theme/index.js');
  fs.writeFileSync(theme, fs.readFileSync(theme, 'utf8').replace('export default {', 'const theme = {') + `
theme.blocks.photo = {
  label: 'Foto', fields: [fields.picture('photo', 'Foto')],
  render: (s, ctx) => ctx.html\`<section>\${ctx.img(s.photo)}</section>\`,
};
export default theme;
`);
  const file = path.join(j.run.site, 'content/pages/index.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.sections.push({ type: 'text', heading: 'Zweiter Abschnitt' }, { type: 'photo', photo: { src: '/assets/img/photo.png', alt: 'Testfoto' } });
  fs.writeFileSync(file, JSON.stringify(data));
  fs.writeFileSync(path.join(j.run.site, 'assets/img/photo.png'), Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1sAAAAASUVORK5CYII=', 'base64',
  ));
  j.git('add', 'content/pages/index.json', 'theme/index.js', 'assets/img/photo.png');
  j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-m', 'Set up keyboard editing');

  await j.signIn();
  await j.step('moving and removing sections keeps focus in the list', async (page) => {
    const down = sections.getByRole('button', { name: 'Nach unten: Text Willkommen' });
    const up = sections.getByRole('button', { name: 'Nach oben: Text Willkommen' });
    const rows = sections.locator('.ve-list-items > details');
    await down.press('Enter');
    assert.match(await rows.nth(1).locator('summary').innerText(), /Willkommen/);
    assert.ok(await focused(down));
    await up.press('Space');
    assert.match(await rows.first().locator('summary').innerText(), /Willkommen/);
    assert.ok(await focused(down), 'at the first row the opposite move button receives focus');
    await sections.getByRole('button', { name: 'Entfernen: Text Zweiter Abschnitt' }).press('Enter');
    await dialog.getByRole('button', { name: 'Entfernen', exact: true }).press('Enter');
    const neighbour = sections.getByRole('button', { name: /^Entfernen: Foto/ });
    await page.locator(':focus').and(neighbour).waitFor({ timeout: 5000 });
    assert.equal(await rows.count(), 2);
  });
  await j.step('undo removes a freshly added section and still undoes typing in a field', async (page) => {
    const addText = async () => {
      await add.press('Enter');
      await dialog.getByRole('button', { name: 'Text', exact: true }).press('Enter');
      return sections.getByRole('textbox', { name: 'Überschrift' }).last();
    };
    const headings = sections.getByRole('textbox', { name: 'Überschrift' });
    const first = await addText();
    await page.locator(':focus').and(first).waitFor({ timeout: 5000 });
    await page.keyboard.press('Control+z');
    assert.equal(await headings.count(), 0, 'the new section was removed');
    const edited = await addText();
    await page.locator(':focus').and(edited).waitFor({ timeout: 5000 });
    const initial = await edited.inputValue();
    await page.keyboard.press('End');
    await page.keyboard.type('X');
    assert.equal(await edited.inputValue(), initial + 'X');
    await page.keyboard.press('Control+z');
    assert.equal(await edited.inputValue(), initial);
    assert.equal(await headings.count(), 1);
  });
  await j.step('Tab reaches the preview section and image, and Enter or Space opens each panel', async (page) => {
    await switchTo('Auf der Seite');
    if (await page.getByRole('button', { name: 'Bearbeiten', exact: true }).isVisible()) await switchTo('Bearbeiten');
    const frame = page.frameLocator('#ve-frame');
    const section = frame.locator('[data-werft-section]').filter({ has: frame.getByRole('img', { name: 'Testfoto' }) });
    const image = frame.getByRole('img', { name: 'Testfoto' });
    const panel = page.getByRole('complementary', { name: 'Einstellungen' });
    assert.equal(await section.getAttribute('tabindex'), '0');
    assert.equal(await image.getAttribute('tabindex'), '0');
    await section.focus();
    await page.keyboard.press('Tab');
    assert.ok(await focused(image));
    assert.equal(await image.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
    await page.keyboard.press('Space');
    await panel.getByRole('button', { name: 'Bild ändern' }).waitFor({ timeout: 5000 });
    await panel.getByRole('button', { name: 'Fertig', exact: true }).press('Enter');
    assert.ok(await focused(image));
    await page.keyboard.press('Shift+Tab');
    assert.ok(await focused(section));
    await page.keyboard.press('Enter');
    await panel.getByRole('heading', { name: 'Foto', exact: true }).waitFor({ timeout: 5000 });
  });
} finally { await j.done(); }
