import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'menu-sub-items');
const menuPath = 'content/settings/menus.json';
const readMenu = () => JSON.parse(j.git('show', `HEAD:${menuPath}`)).main.items;
const [start, contact] = readMenu();
const before = j.git('rev-parse', 'HEAD').trim();
const children = [
  { label: 'Anfrage', url: 'kontakt.html' },
  { label: 'Bestätigung', url: 'danke.html' },
];
const sidebarMenus = async (page) => (await sidebar(page)).getByRole('button', { name: /^Menüs/ });
const subItems = (page) => page.getByRole('group', { name: 'Unterpunkte', exact: true });
try {
  await j.signIn();
  await j.step('open Start in the menu and add two sub-items', async (page) => {
    await (await sidebarMenus(page)).click();
    await page.getByRole('group', { name: 'Einträge', exact: true }).getByText('Start', { exact: true }).click();
    for (const child of children) {
      await subItems(page).getByRole('button', { name: '+ Eintrag hinzufügen', exact: true }).click();
      const row = subItems(page).locator('.ve-list-item').last();
      await row.getByRole('textbox', { name: 'Text', exact: true }).fill(child.label);
      await row.getByRole('combobox', { name: 'Adresse', exact: true }).fill(child.url);
    }
  });
  await j.step('move Bestätigung above Anfrage and save', async (page) => {
    await subItems(page).locator('.ve-list-item').filter({ hasText: 'Bestätigung' }).getByRole('button', { name: /^Nach oben/ }).click();
    await page.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
    await page.getByText('Alles gespeichert').waitFor();
    const items = readMenu();
    const expected = [{ ...start, items: children.toReversed() }, contact];
    expect(JSON.stringify(items) === JSON.stringify(expected), `unexpected saved menu: ${JSON.stringify(items)}`);
    expect(j.git('rev-parse', 'HEAD^').trim() === before, 'expected one save commit');
    j.record('git-log.txt', j.git('log', '-1', '--oneline', '--stat'));
    j.record('menu.json', items);
  });
  await j.step('the rebuilt navigation shows the sub-items in the saved order', async (page) => {
    const deadline = Date.now() + 20000;
    let html = '';
    while (Date.now() < deadline) {
      html = await (await fetch(`${j.run.url}/`)).text();
      if (html.includes('Bestätigung')) break;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    j.record('public-index.html', html);
    await j.built();
    await page.goto(j.run.url);
    const submenu = page.getByRole('navigation').locator('li > ul');
    const links = submenu.getByRole('link');
    // `werft dev` reloads the open page after a build; read it again then.
    const names = await links.allTextContents().catch(async () => { await page.waitForLoadState(); return links.allTextContents(); });
    expect(JSON.stringify(names) === JSON.stringify(['Bestätigung', 'Anfrage']), 'unexpected public sub-item order');
  });
  await j.step('follow the Anfrage sub-item to Kontakt', async (page) => {
    await page.getByRole('navigation').getByRole('link', { name: 'Anfrage' }).click();
    expect(new URL(page.url()).pathname === '/kontakt/', 'the sub-item leads to the wrong page');
  });
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
} finally {
  await j.done();
}
