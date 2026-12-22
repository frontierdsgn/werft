// Feature sections: a new page is a draft with a ribbon on the page and no sections yet. Sections
// are added on the page ("+ Abschnitt hinzufügen", "+ Abschnitt" on the selected section's edge),
// their headings typed in the panel show on the page at once, they are moved with the tool bar on
// the page, duplicated from the panel's ⋯ menu, removed from either after a question, and come back
// with "Rückgängig" in the message and with Strg Z (Strg Umschalt Z redoes). Visibility is one
// choice with one sentence; dates fold under "Zeitplan". The published page is one commit and online.
//   node journeys/sections.mjs <run-dir>
import { journey, expect, sidebar, pane } from './lib.mjs';

const j = await journey(process.argv[2], 'sections');
const stamp = Date.now().toString(36);
const title = `Abschnitte ${stamp}`;
const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const first = `Erster ${stamp}`;
const second = `Zweiter ${stamp}`;
const wait = { timeout: 15000 };
const frame = j.page.frameLocator('#ve-frame');
const overlay = frame.locator('#ve-overlay');
const dialog = j.page.getByRole('dialog');
const headingsOnPage = () => frame.locator('main h2').allTextContents();
const panelSections = (page) => page.getByRole('group', { name: 'Abschnitte' }).locator('details.ve-list-item');
const menuOf = (page, i) => panelSections(page).nth(i).getByRole('button', { name: /^Abschnitt verschieben, duplizieren oder entfernen/ });
const pickText = async () => { await dialog.getByRole('heading', { name: 'Abschnitt hinzufügen' }).waitFor(wait); await dialog.getByRole('button', { name: 'Text', exact: true }).click(); };
// A click on a section selects it (and edits the text clicked in place); Escape ends the text and
// the section keeps its tools.
const selectOnPage = async (i) => {
  // Beside the name chip and away from "+ Abschnitt" in the middle of the edge.
  await frame.locator(`[data-werft-section="${i}"] h2`).first().click({ position: { x: 120, y: 12 } });
  await overlay.locator('.ve-field-bar').waitFor();
  await j.page.keyboard.press('Escape');
  await overlay.locator('.ve-field-bar').waitFor({ state: 'hidden' });
  await overlay.locator('.ve-section-bar').waitFor();
};

try {
  await j.signIn();
  await j.step('a new page is a draft: "Entwurf" chosen, a ribbon on the page, room for its first section', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: '+ Neue Seite', exact: true }).click();
    // A theme with page templates asks for one first.
    const blank = dialog.getByRole('button', { name: 'Leere Seite', exact: true });
    if (await blank.isVisible().catch(() => false)) await blank.click();
    await page.locator('#ve-prompt').getByRole('textbox').fill(title);
    await page.locator('#ve-prompt').getByRole('button', { name: 'Anlegen' }).click();
    await page.getByRole('heading', { name: title, level: 1 }).waitFor(wait);
    await pane(page, 'Details');
    expect(await page.getByRole('radio', { name: 'Entwurf' }).isChecked(), 'the new page is not a draft');
    await pane(page, 'Inhalt');
    await page.locator('#ve-ribbon').getByText('Entwurf: nur hier im Editor zu sehen, nicht auf der Website.').waitFor(wait);
    await overlay.locator('.ve-empty').getByText('Diese Seite hat noch keine Abschnitte.').waitFor(wait);
  });
  await j.step('add the first section from the empty page and name it in the panel: the page follows at once', async (page) => {
    await overlay.getByRole('button', { name: '+ Abschnitt hinzufügen' }).click();
    await pickText();
    await panelSections(page).first().waitFor(wait);
    await panelSections(page).first().getByRole('textbox', { name: 'Überschrift' }).fill(first);
    await frame.getByRole('heading', { name: first }).waitFor({ timeout: 2000 });
  });
  await j.step('select it on the page and add a second section on its lower edge', async (page) => {
    await selectOnPage(0);
    await overlay.locator('.ve-section-bar').waitFor(wait);
    expect(await overlay.getByRole('button', { name: '+ Abschnitt', exact: true }).count() === 2, '"+ Abschnitt" on both edges');
    await overlay.getByRole('button', { name: '+ Abschnitt', exact: true }).last().click();
    await pickText();
    await panelSections(page).nth(1).waitFor(wait);
    await panelSections(page).nth(1).getByRole('textbox', { name: 'Überschrift' }).fill(second);
    await frame.getByRole('heading', { name: second }).waitFor({ timeout: 2000 });
    j.record('order-added.json', await headingsOnPage());
  });
  await j.step('move the second section up with the tool bar on the page', async (page) => {
    await selectOnPage(1);
    const bar = overlay.locator('.ve-section-bar');
    await bar.waitFor(wait);
    const titles = await bar.getByRole('button').evaluateAll((nodes) => nodes.map((n) => n.title));
    j.record('toolbar.json', titles);
    expect(JSON.stringify(titles) === JSON.stringify(['Abschnitt bearbeiten', 'Nach oben', 'Nach unten', 'Duplizieren', 'Entfernen']), `the tools are named ${JSON.stringify(titles)}`);
    await bar.getByRole('button', { name: 'Nach oben' }).click();
    await page.waitForFunction(([a, b]) => [...document.querySelector('#ve-frame').contentDocument.querySelectorAll('main h2')].map((h) => h.textContent).join('|') === `${a}|${b}`, [second, first], wait);
  });
  await j.step('duplicate the first section from its ⋯ menu in the panel', async (page) => {
    await menuOf(page, 0).click();
    const items = await page.getByRole('menu').getByRole('menuitem').evaluateAll((nodes) => nodes.map((n) => n.title));
    j.record('panel-menu.json', items);
    // The menu answers the keys of a menu: the first enabled item has the focus ("Nach oben" is off for the first section), End goes to the last, the arrows wrap.
    const focused = () => page.evaluate(() => document.activeElement.title);
    const keys = { start: await focused() };
    await page.keyboard.press('End'); keys.End = await focused();
    await page.keyboard.press('ArrowDown'); keys.ArrowDown = await focused();
    await page.keyboard.press('ArrowUp'); keys.ArrowUp = await focused();
    j.record('panel-menu-keys.json', keys);
    expect(keys.start === 'Duplizieren' && keys.End === 'Entfernen' && keys.ArrowDown === 'Duplizieren' && keys.ArrowUp === 'Entfernen', `keys: ${JSON.stringify(keys)}`);
    await page.getByRole('menu').getByRole('menuitem', { name: /^Duplizieren/ }).click();
    await page.waitForFunction(() => document.querySelector('#ve-frame').contentDocument.querySelectorAll('main h2').length === 3, null, wait);
    expect(JSON.stringify(await headingsOnPage()) === JSON.stringify([second, second, first]), `after duplicating: ${JSON.stringify(await headingsOnPage())}`);
  });
  await j.step('remove a section on the page: it asks, and "Rückgängig" in the message brings it back', async (page) => {
    await selectOnPage(1);
    await overlay.locator('.ve-section-bar').getByRole('button', { name: 'Entfernen' }).click();
    await dialog.getByRole('heading', { name: 'Abschnitt entfernen?' }).waitFor(wait);
    await dialog.getByRole('button', { name: 'Entfernen' }).click();
    const message = page.getByRole('status').filter({ hasText: 'Abschnitt entfernt.' });
    await message.waitFor(wait);
    await page.waitForFunction(() => document.querySelector('#ve-frame').contentDocument.querySelectorAll('main h2').length === 2, null, wait);
    await message.getByRole('button', { name: 'Rückgängig' }).click();
    await page.waitForFunction(() => document.querySelector('#ve-frame').contentDocument.querySelectorAll('main h2').length === 3, null, wait);
  });
  await j.step('remove from the panel\'s menu after the question; Strg Z brings it back, Strg Umschalt Z removes it again', async (page) => {
    await menuOf(page, 1).click();
    await page.getByRole('menu').getByRole('menuitem', { name: /^Entfernen/ }).click();
    await dialog.getByRole('heading', { name: 'Entfernen?' }).waitFor(wait);
    await dialog.getByRole('button', { name: 'Entfernen' }).click();
    await page.getByRole('status').filter({ hasText: 'entfernt.' }).getByRole('button', { name: 'Rückgängig' }).waitFor(wait);
    await page.waitForFunction(() => document.querySelector('#ve-frame').contentDocument.querySelectorAll('main h2').length === 2, null, wait);
    await page.locator('#ve-top').click({ position: { x: 700, y: 26 } });
    await page.keyboard.press('Control+Z');
    await page.waitForFunction(() => document.querySelector('#ve-frame').contentDocument.querySelectorAll('main h2').length === 3, null, wait);
    await page.keyboard.press('Control+Shift+Z');
    await page.waitForFunction(() => document.querySelector('#ve-frame').contentDocument.querySelectorAll('main h2').length === 2, null, wait);
    expect(JSON.stringify(await headingsOnPage()) === JSON.stringify([second, first]), `after redo: ${JSON.stringify(await headingsOnPage())}`);
  });
  await j.step('visibility: one choice with one sentence, the ribbon follows, dates under "Zeitplan"', async (page) => {
    await pane(page, 'Details');
    const help = page.locator('.ve-status-help');
    const seen = {};
    for (const name of ['Zur Prüfung', 'Veröffentlicht']) {
      await page.getByRole('radio', { name }).check();
      seen[name] = { sentence: await help.textContent(), ribbon: await page.locator('#ve-ribbon').isVisible() ? await page.locator('#ve-ribbon').textContent() : null };
    }
    j.record('visibility.json', seen);
    expect(seen['Zur Prüfung'].sentence === 'Wartet darauf, dass die Redaktion es freigibt.' && seen['Zur Prüfung'].ribbon === 'Zur Prüfung: noch nicht auf der Website.', JSON.stringify(seen));
    expect(seen['Veröffentlicht'].sentence === 'Für alle Besucher sichtbar, sobald Sie speichern.' && seen['Veröffentlicht'].ribbon === null, JSON.stringify(seen));
    const schedule = page.locator('details.ve-schedule');
    expect(!(await schedule.evaluate((d) => d.open)), 'the schedule is open without a date');
    await schedule.locator('summary').click();
    expect(await schedule.getByRole('group').count() >= 0 && await schedule.locator('input[type=datetime-local], input[type=date]').count() >= 1, 'the schedule has no dates');
  });
  await j.step('save: one commit with the sections in their order, the page is online', async (page) => {
    const before = Number(j.git('rev-list', '--count', 'HEAD').trim());
    await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Speichern (Strg+S)' }).click();
    await page.locator('#ve-top .ve-state').getByText(/^Online seit/).waitFor({ timeout: 60000 });
    expect(Number(j.git('rev-list', '--count', 'HEAD').trim()) === before + 1, 'expected one new commit');
    const file = JSON.parse(j.git('show', `HEAD:content/pages/${slug}.json`));
    j.record('page.json', file);
    expect(file.status === 'published' && file.sections.map((s) => s.heading).join('|') === `${second}|${first}`, `stored: ${JSON.stringify(file)}`);
    const html = await (await fetch(`${j.run.url}/${slug}/`)).text();
    j.record('public-page.html', html);
    expect(html.indexOf(second) > -1 && html.indexOf(second) < html.indexOf(first), 'the public page lacks the sections in their order');
  });
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
  const unexpected = j.failed.filter((response) => !/^(401 GET .*\/api\/werft\/me|400 POST .*\/api\/werft\/login\/oauth\/access_token)$/.test(response));
  expect(unexpected.length === 0, `unexpected responses: ${unexpected.join(' | ')}`);
} finally {
  await j.done();
}
