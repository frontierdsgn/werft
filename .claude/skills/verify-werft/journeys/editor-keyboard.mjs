import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { journey, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'editor-keyboard');
const sections = j.page.getByRole('group', { name: 'Abschnitte' });
const add = sections.getByRole('button', { name: '+ Abschnitt hinzufügen', exact: true });
const dialog = j.page.getByRole('dialog');
const focused = (locator) => locator.evaluate((node) => node === node.ownerDocument.activeElement);
const menu = (name) => sections.getByRole('button', { name: new RegExp(`^Abschnitt verschieben.*: ${name}$`) });
const theme = path.join(j.run.site, 'theme/index.js');
const file = path.join(j.run.site, 'content/pages/index.json');
const originalTheme = fs.readFileSync(theme, 'utf8');
const originalPage = fs.readFileSync(file, 'utf8');

try {
  fs.writeFileSync(theme, originalTheme.replace('export default {', 'const theme = {') + `
theme.blocks.photo = {
  label: 'Foto', fields: [fields.picture('photo', 'Foto')],
  render: (s, ctx) => ctx.html\`<section>\${ctx.img(s.photo)}</section>\`,
};
export default theme;
`);
  const data = JSON.parse(originalPage);
  data.sections.push({ type: 'text', heading: 'Zweiter Abschnitt' }, { type: 'photo', photo: { src: '/assets/img/photo.png', alt: 'Testfoto' } });
  fs.writeFileSync(file, JSON.stringify(data));
  fs.writeFileSync(path.join(j.run.site, 'assets/img/photo.png'), Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB1sAAAAASUVORK5CYII=', 'base64',
  ));
  j.git('add', 'content/pages/index.json', 'theme/index.js', 'assets/img/photo.png');
  j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-m', 'Set up keyboard editing');

  const opening = data.sections[0].heading;
  await j.built();
  await j.signIn();
  await (await sidebar(j.page)).getByRole('button', { name: /^Start/ }).click();
  await j.step('moving and removing sections keeps focus in the list', async (page) => {
    const trigger = menu(`Text ${opening}`);
    const rows = sections.locator('.ve-list-items > details');
    await trigger.press('Enter');
    await page.getByRole('menuitem', { name: /^Nach unten/ }).press('Enter');
    assert.ok((await rows.nth(1).locator('summary').innerText()).includes(opening));
    assert.ok(await focused(trigger));
    await trigger.press('Space');
    await page.getByRole('menuitem', { name: /^Nach oben/ }).press('Space');
    assert.ok((await rows.first().locator('summary').innerText()).includes(opening));
    assert.ok(await focused(trigger));
    await menu('Text Zweiter Abschnitt').press('Enter');
    await page.getByRole('menuitem', { name: /^Entfernen/ }).press('Enter');
    await dialog.getByRole('button', { name: 'Entfernen', exact: true }).press('Enter');
    await page.locator(':focus').and(sections.getByRole('button', { name: /^Abschnitt verschieben.*: Foto/ })).waitFor({ timeout: 5000 });
    assert.equal(await rows.count(), 2);
  });
  await j.step('the bar is drawn again without losing the focus in it', async (page) => {
    for (const name of ['Mobile Ansicht', 'Desktop-Ansicht']) {
      const device = page.getByRole('button', { name, exact: true });
      const before = await device.elementHandle();
      await device.press('Enter');
      assert.equal(await before.evaluate((node) => node.isConnected), false, 'the bar was not drawn again');
      assert.equal(await device.getAttribute('aria-pressed'), 'true');
      await page.locator(':focus').and(device).waitFor({ timeout: 5000 });
    }
  });
  await j.step('undo removes a freshly added section and still undoes typing in a field', async (page) => {
    const addText = async () => {
      await add.press('Enter');
      await dialog.getByRole('button', { name: 'Text', exact: true }).press('Enter');
      return sections.getByRole('textbox', { name: 'Überschrift' }).last();
    };
    const headings = sections.getByRole('textbox', { name: 'Überschrift' });
    const before = await headings.count();
    const first = await addText();
    await page.locator(':focus').and(first).waitFor({ timeout: 5000 });
    await page.keyboard.press('Control+z');
    assert.equal(await headings.count(), before, 'the new section was removed');
    const edited = await addText();
    await page.locator(':focus').and(edited).waitFor({ timeout: 5000 });
    const initial = await edited.inputValue();
    await page.keyboard.press('End');
    await page.keyboard.type('X');
    assert.equal(await edited.inputValue(), initial + 'X');
    await page.keyboard.press('Control+z');
    assert.equal(await edited.inputValue(), initial);
    assert.equal(await headings.count(), before + 1);
  });
  await j.step('Tab reaches the preview section and image, and Enter or Space opens each panel', async (page) => {
    const frame = page.frameLocator('#ve-frame');
    const section = frame.locator('[data-werft-section]').filter({ has: frame.getByRole('img', { name: 'Testfoto' }) });
    const image = frame.getByRole('img', { name: 'Testfoto' });
    // The page is drawn again 150 ms after the typing above, and with it goes the focus in it.
    await page.waitForTimeout(500);
    const panel = page.getByRole('complementary', { name: 'Bearbeiten' });
    assert.equal(await section.getAttribute('tabindex'), '0');
    assert.equal(await image.getAttribute('tabindex'), '0');
    const row = sections.locator('details.ve-list-item').filter({ has: page.getByText('Foto', { exact: true }) });
    if (await row.getAttribute('open') !== null) await row.locator('summary').click();
    await section.focus();
    await page.keyboard.press('Tab');
    assert.ok(await focused(image));
    assert.equal(await image.evaluate((node) => getComputedStyle(node).outlineStyle), 'solid');
    await page.keyboard.press('Space');
    await panel.getByRole('button', { name: 'Bild ändern' }).waitFor({ timeout: 5000 });
    await panel.getByRole('button', { name: 'Fertig', exact: true }).press('Enter');
    assert.ok(await focused(image));
    await image.press('Enter');
    await panel.getByRole('button', { name: 'Bild ändern' }).waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    assert.ok(await focused(image));
    await page.keyboard.press('Shift+Tab');
    assert.ok(await focused(section));
    await page.keyboard.press('Enter');
    await row.locator('xpath=self::details[@open]').waitFor({ timeout: 5000 });
  });
  await j.step('Escape closes the change popover and returns focus to its pill', async (page) => {
    const pill = page.locator('#ve-top .ve-pill');
    await pill.click();
    const pop = page.locator('#ve-changes');
    await pop.getByRole('button', { name: 'Alle Änderungen verwerfen …' }).focus();
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'hidden' });
    assert.ok(await focused(pill));
  });

} finally {
  fs.writeFileSync(theme, originalTheme);
  fs.writeFileSync(file, originalPage);
  j.git('commit', '-m', 'Restore the keyboard fixture', '--', 'theme/index.js', 'content/pages/index.json');
  await j.done();
}
