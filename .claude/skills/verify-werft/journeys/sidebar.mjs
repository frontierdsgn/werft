// Feature sidebar: the sidebar is a map in a drawer. "Menü" opens it over the page; it lists the
// collections with their entries, "Website" with settings, menus, images (the number of files) and
// submissions (the number of new ones), rarely used things under "Weitere Inhalte", the account at
// the bottom; a choice opens the entry and closes the drawer, Escape closes it, Strg K searches.
// Entries without a page fill the panel's whole width.
//   node journeys/sidebar.mjs <run-dir>
import fs from 'node:fs/promises';
import path from 'node:path';
import { journey, expect } from './lib.mjs';

const j = await journey(process.argv[2], 'sidebar');
const stamp = Date.now().toString(36);
const wait = { timeout: 15000 };
const nav = j.page.getByRole('navigation');
const menu = j.page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Menü', exact: true });
const pages = nav.getByRole('button', { name: /^Seiten/ });

const config = path.join(j.run.site, 'werft.config.js');
const theme = path.join(j.run.site, 'theme/index.js');
const [originalConfig, originalTheme] = await Promise.all([fs.readFile(config, 'utf8'), fs.readFile(theme, 'utf8')]);

try {
  await j.step('a visitor sends the form Anfrage (as a bot would, over HTTP)', async () => {
    const response = await fetch(`${j.run.url}/api/werft/forms/anfrage`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ email: `karte-${stamp}@verify.test`, nachricht: `Neu ${stamp}`, _redirect: '/danke/' }) });
    expect([200, 303].includes(response.status), `the form answered ${response.status}`);
  });
  await j.signIn();
  await j.step('the sidebar is closed beside the page; "Menü" opens it as a drawer', async (page) => {
    expect(await nav.isHidden(), 'the sidebar is open at the start');
    expect(await menu.getAttribute('aria-expanded') === 'false', 'Menü says it is open');
    await menu.click();
    await nav.waitFor({ state: 'visible' });
    expect(await menu.getAttribute('aria-expanded') === 'true', 'Menü says it is closed');
    const groups = await nav.getByRole('heading', { level: 2 }).allTextContents();
    j.record('groups.json', groups);
    expect(['Inhalte', 'Website', 'Weitere Inhalte'].every((g) => groups.includes(g)), `groups: ${JSON.stringify(groups)}`);
    expect(await pages.getAttribute('aria-expanded') === 'true' && await nav.getByRole('button', { name: /^Kontakt/ }).isVisible(), 'the pages are not listed');
  });
  await j.step('Website lists the number of files and of new submissions; the account is at the bottom', async () => {
    const files = j.git('ls-files', 'assets/img').split('\n').filter(Boolean).length;
    const { data } = await j.api('/api/werft/submissions');
    const all = data.forms.flatMap((f) => f.submissions).length;
    const media = await nav.getByRole('button', { name: /^Bilder und Dateien/ }).textContent();
    const inbox = await nav.getByRole('button', { name: /^Einsendungen/ }).locator('.ve-count').textContent();
    const account = await j.page.locator('#ve-side-foot').getByRole('button', { name: /^Mein Konto/ }).textContent();
    j.record('counts.json', { files, media, submissions: all, inbox, account });
    expect(media.includes(files === 1 ? '1 Datei' : `${files} Dateien`), `images: ${media}, files: ${files}`);
    expect(Number(inbox) === all && all > 0, `new submissions: ${inbox} of ${all}`);
    expect(account.includes('Ada'), `account: ${account}`);
  });
  await j.step('a choice opens the entry and closes the drawer; submissions fill the whole width and count as seen', async (page) => {
    await nav.getByRole('button', { name: /^Einsendungen/ }).click();
    await page.getByRole('heading', { name: 'Einsendungen', level: 1 }).waitFor(wait);
    await page.getByText(`karte-${stamp}@verify.test`, { exact: false }).first().waitFor(wait);
    await nav.waitFor({ state: 'hidden', timeout: 2000 });
    expect(await page.locator('#ve-stage').isHidden() && await page.locator('#ve-app').getAttribute('data-canvas') === 'false', 'submissions are shown beside a page');
    const form = await page.locator('#ve-form').boundingBox();
    expect(form.width > 1300, `the sheet is ${form.width}px wide`);
    await menu.click();
    expect(await nav.getByRole('button', { name: /^Einsendungen/ }).locator('.ve-count').count() === 0, 'submissions still count as new');
  });
  await j.step('Tab wraps from Abmelden and Escape returns focus to Menü', async (page) => {
    const signOut = nav.getByRole('button', { name: 'Abmelden', exact: true });
    await signOut.focus();
    await page.keyboard.press('Tab');
    const close = page.locator('#ve-side').getByRole('button', { name: 'Schließen', exact: true });
    expect(await close.evaluate((n) => n === document.activeElement), 'Tab escaped the drawer');
    await page.keyboard.press('Shift+Tab');
    expect(await signOut.evaluate((n) => n === document.activeElement), 'Shift+Tab escaped the drawer');
    await page.keyboard.press('Escape');
    await nav.waitFor({ state: 'hidden' });
    expect(await menu.evaluate((n) => n === document.activeElement), 'Escape did not return focus to Menü');
  });
  await j.step('Strg K opens the drawer with the search; Enter opens the first match and closes it', async (page) => {
    await page.keyboard.press('Control+K');
    await nav.waitFor({ state: 'visible' });
    const search = page.getByRole('searchbox', { name: 'Inhalte durchsuchen' });
    expect(await search.evaluate((n) => document.activeElement === n), 'the search has no focus');
    await search.fill('Kontakt');
    await search.press('Escape');
    expect(await search.inputValue() === '', 'Escape did not clear the query');
    await pages.waitFor(wait);
    await search.press('Escape');
    await nav.waitFor({ state: 'hidden' });
    await page.keyboard.press('Control+k');
    await search.fill('Danke');
    await nav.getByRole('heading', { name: /^Suchergebnisse/ }).waitFor(wait);
    const results = await nav.getByRole('button').allTextContents();
    j.record('search.json', results);
    await search.press('Enter');
    await page.getByRole('heading', { name: 'Danke', level: 1 }).waitFor(wait);
    await nav.waitFor({ state: 'hidden', timeout: 2000 });
    expect(await page.locator('#ve-stage').isVisible(), 'a page is shown without the page');
    // The keyboard goes on in the panel, at the entry's heading.
    expect(await page.getByRole('main').getByRole('heading', { name: 'Danke', level: 1 }).evaluate((n) => document.activeElement === n), `the focus is on ${await page.evaluate(() => document.activeElement.outerHTML.slice(0, 80))}`);
  });
  await j.step('reopening the drawer shows the list after opening a result', async (page) => {
    await menu.click();
    expect(await page.getByRole('searchbox').inputValue() === '', 'search query survived opening a result');
    await pages.waitFor(wait);
    await page.keyboard.press('Escape');
  });
  await j.step('same-tab addresses open the entry and ask before leaving unsaved changes', async (page) => {
    const address = (hash) => page.evaluate((hash) => { location.hash = hash; }, hash);
    await address('page:kontakt');
    await page.getByRole('heading', { name: /^Kontakt/, level: 1 }).waitFor(wait);
    await page.getByRole('textbox', { name: 'Titel', exact: true }).fill('Kontakt geändert');
    await address('page:index');
    const prompt = page.locator('#ve-confirm');
    await prompt.getByRole('heading', { name: 'Ungespeicherte Änderungen' }).waitFor(wait);
    await prompt.getByRole('button', { name: 'Abbrechen' }).click();
    expect(decodeURIComponent(new URL(page.url()).hash) === '#page:kontakt', 'cancel did not restore the address');
    await address('page:index');
    await prompt.getByRole('button', { name: 'Weiter' }).click();
    await page.getByRole('heading', { name: /^Start/, level: 1 }).waitFor(wait);
    expect(await page.locator('#ve-top .ve-pill').isVisible(), 'navigation lost the unsaved change');
    await page.locator('#ve-top .ve-pill').click();
    await page.getByRole('button', { name: 'Alle Änderungen verwerfen …' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Verwerfen' }).click();
    await page.getByRole('status').getByText('Die Änderungen sind verworfen.').waitFor(wait);
    await address('page:danke');
    await page.getByRole('heading', { name: /^Danke/, level: 1 }).waitFor(wait);
  });
  await j.step('a link on the page opens the page it leads to (Strg+click on a link that is also a text to edit)', async (page) => {
    const link = page.frameLocator('#ve-frame').getByRole('navigation').getByRole('link', { name: 'Kontakt' });
    await link.click();
    await page.frameLocator('#ve-frame').locator('#ve-overlay .ve-field-bar').getByText('Strg+Klick öffnet die Seite').waitFor(wait);
    await page.keyboard.press('Escape');
    await link.click({ modifiers: ['Control'] });
    await page.getByRole('heading', { name: /^Kontakt/, level: 1 }).waitFor(wait);
    expect(decodeURIComponent(new URL(page.url()).hash) === '#page:kontakt', `address ${page.url()}`);
  });
  await j.step('the account at the bottom opens "Mein Konto" across the whole width', async (page) => {
    await menu.click();
    await page.locator('#ve-side-foot').getByRole('button', { name: /^Mein Konto/ }).click();
    await page.getByRole('heading', { name: 'Mein Konto', level: 1 }).waitFor(wait);
    expect(await page.locator('#ve-app').getAttribute('data-canvas') === 'false', 'the account is shown beside a page');
  });
  await j.step('same-page fragment links scroll in the preview with HTML addresses', async (page) => {
    const reloaded = page.waitForEvent('load', wait);
    await fs.writeFile(theme, originalTheme.replace('${ctx.blocks(page.sections)}', `<a href="#anfrage%3Aformular">Zum Formular</a>
          <a href="kontakt.html#anfrage%3Aformular">Formular auf Kontakt</a><div style="height:200vh"></div>
          <div id="anfrage:formular">${'${ctx.blocks(page.sections)}'}</div>`));
    await fs.writeFile(config, originalConfig.replace('export default {', "export default { urls: 'html',"));
    for (const deadline = Date.now() + wait.timeout; ; await new Promise((resolve) => setTimeout(resolve, 200))) {
      const response = await fetch(`${j.run.url}/kontakt.html`, { redirect: 'manual' });
      if (response.ok && (await response.text()).includes('Zum Formular')) break;
      expect(Date.now() < deadline, 'the editor fixture did not build with HTML addresses');
    }
    await reloaded;
    await page.locator('#ve-app:not([hidden])').waitFor(wait);
    await page.evaluate(() => { location.hash = 'page:kontakt'; });
    const preview = page.frameLocator('#ve-frame');
    const fragment = preview.getByRole('link', { name: 'Zum Formular' });
    expect(await fragment.evaluate((node) => new URL(node.href).pathname) === '/', 'expected the HTML page directory as the iframe base');
    for (const anchor of [fragment, preview.getByRole('link', { name: 'Formular auf Kontakt' })]) {
      await anchor.click();
      await preview.locator('[id="anfrage:formular"]').waitFor(wait);
      await page.waitForFunction(() => document.querySelector('#ve-frame').contentWindow.scrollY > 500);
      expect(decodeURIComponent(new URL(page.url()).hash) === '#page:kontakt', `address ${page.url()}`);
    }
  });
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
  const unexpected = j.failed.filter((response) => !/^(401 GET .*\/api\/werft\/me|400 POST .*\/api\/werft\/login\/oauth\/access_token)$/.test(response));
  expect(unexpected.length === 0, `unexpected responses: ${unexpected.join(' | ')}`);
} finally {
  await j.done();
  await fs.writeFile(config, originalConfig);
  await fs.writeFile(theme, originalTheme);
}
