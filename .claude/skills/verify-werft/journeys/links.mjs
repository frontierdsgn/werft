// Feature links: an administrator links words of a rich text to a page, a phone number, an e-mail
// address, another website (in a new window) and a document, with the keyboard alone in the link
// dialog; a javascript: address is refused, also one already in a menu item, which then leads to a
// website in a new window; Escape and Enter keep a menu item's old address, a typed page address
// drops its new window, and the page is chosen. On the page, an edit keeps the stored addresses
// and a link reopens as its page; a word on Danke is linked there. After saving, the content stores what the build resolves and the pages link there.
//   node journeys/links.mjs <run-dir>
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'links');
const stamp = Date.now().toString(36);
const pdfName = `preise-${stamp}.pdf`;
const pdf = { name: pdfName, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') };
const dialog = (page) => page.getByRole('dialog');
const active = (page) => page.evaluate(() => {
  const node = document.activeElement;
  return { tag: node?.localName, type: node?.type, text: node?.textContent?.trim(), label: node?.closest('label')?.textContent?.trim(), value: node?.value };
});
// Moves the focus backwards with Shift+Tab until it is on the button `text`.
async function tabBackTo(page, text) {
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Shift+Tab');
    if ((await active(page)).text === text) return;
  }
  throw new Error(`Shift+Tab never reached "${text}"`);
}
// Types `words` at the end of the rich text, selects them and opens the link dialog from the bar.
async function selectAndOpen(page, words) {
  const text = page.getByRole('textbox', { name: 'Text', exact: true });
  await text.focus();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(` ${words}`);
  for (let i = 0; i < words.length; i++) await page.keyboard.press('Shift+ArrowLeft');
  await tabBackTo(page, 'Link');
  await page.keyboard.press('Enter');
  await dialog(page).getByRole('heading', { name: 'Link einfügen' }).waitFor();
}
// From the search or text box of the dialog to the kind `steps` radios further down.
async function kind(page, steps, name) {
  await page.keyboard.press('Shift+Tab');
  for (let i = 0; i < steps; i++) await page.keyboard.press('ArrowDown');
  const now = await active(page);
  expect(now.type === 'radio' && now.label === name, `expected the kind "${name}", focus is on ${JSON.stringify(now)}`);
  await page.keyboard.press('Tab');
}
// The address a closed link dialog wrote (it writes it once it has closed), or what it holds after 3 s.
const settled = (field, want) => field.evaluate((n, value) => new Promise((resolve) => {
  const started = Date.now();
  const check = () => (n.value === value || Date.now() - started > 3000 ? resolve() : setTimeout(check, 50));
  check();
}), want);
const richHTML = (page) => page.getByRole('textbox', { name: 'Text', exact: true }).evaluate((node) => node.innerHTML);
// The link is set once the dialog has closed.
async function hasHTML(page, html) {
  for (const until = Date.now() + 3000; Date.now() < until && !(await richHTML(page)).includes(html);) await page.waitForTimeout(50);
  const now = await richHTML(page);
  expect(now.includes(html), now);
}

try {
  await j.signIn();
  await j.step('upload a PDF in the library', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Bilder und Dateien/ }).click();
    await page.getByLabel('Bilder und Dateien hochladen …').setInputFiles([pdf]);
    await page.getByText(pdfName, { exact: true }).waitFor();
  });
  await j.step('open the text of the page Start', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    await page.getByRole('group', { name: 'Abschnitte' }).getByText('Text', { exact: true }).first().click();
    await page.getByRole('textbox', { name: 'Text', exact: true }).waitFor();
  });
  await j.step('select a word and open the link dialog: pages and posts, the focus in the search', async (page) => {
    await selectAndOpen(page, 'Kontakt');
    const now = await active(page);
    expect(now.tag === 'input' && now.type === 'search', `the dialog opens with the focus in the search, not on ${JSON.stringify(now)}`);
    for (const title of ['Start', 'Danke', 'Kontakt']) await dialog(page).getByRole('button', { name: new RegExp(`^${title}`) }).waitFor();
  });
  await j.step('link the word to the page Kontakt: search, Enter', async (page) => {
    await page.keyboard.type('kont');
    await dialog(page).getByRole('button', { name: /Kontakt/ }).waitFor();
    await page.keyboard.press('Enter');
    await dialog(page).waitFor({ state: 'hidden' });
    await hasHTML(page, '<a href="kontakt.html">Kontakt</a>');
  });
  await j.step('link a word to a phone number typed with spaces', async (page) => {
    await selectAndOpen(page, 'Anrufen');
    await kind(page, 3, 'Telefonnummer');
    await page.keyboard.type('+49 (0)30 123 45-67');
    await page.keyboard.press('Enter');
    await dialog(page).waitFor({ state: 'hidden' });
    await hasHTML(page, '<a href="tel:+49301234567">Anrufen</a>');
  });
  await j.step('a javascript: address is refused', async (page) => {
    await selectAndOpen(page, 'Website');
    await kind(page, 5, 'Andere Website');
    await page.keyboard.type('javascript:alert(1)');
    await page.keyboard.press('Enter');
    await dialog(page).getByRole('alert').filter({ hasText: 'Das ist keine Adresse einer Website' }).waitFor();
    expect(await dialog(page).isVisible(), 'the dialog closed on a javascript: address');
  });
  await j.step('www.beispiel.de is stored with https://, in a new window', async (page) => {
    await page.keyboard.press('Control+A');
    await page.keyboard.type('www.beispiel.de');
    await page.keyboard.press('Tab');
    expect((await active(page)).label === 'In neuem Fenster öffnen', `Tab leads to ${JSON.stringify(await active(page))}`);
    await page.keyboard.press('Space');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    await dialog(page).waitFor({ state: 'hidden' });
    await hasHTML(page, '<a href="https://www.beispiel.de" target="_blank" rel="noopener">Website</a>');
  });
  await j.step('link a word to an e-mail address', async (page) => {
    await selectAndOpen(page, 'Schreiben');
    await kind(page, 4, 'E-Mail-Adresse');
    await page.keyboard.type('info@beispiel.de');
    await page.keyboard.press('Enter');
    await dialog(page).waitFor({ state: 'hidden' });
    await hasHTML(page, '<a href="mailto:info@beispiel.de">Schreiben</a>');
  });
  await j.step('link a word to the uploaded PDF', async (page) => {
    await selectAndOpen(page, 'Preisliste');
    await kind(page, 1, 'Dokument');
    await page.keyboard.type(stamp);
    await page.keyboard.press('Enter');
    await dialog(page).waitFor({ state: 'hidden' });
    await hasHTML(page, `<a href="assets/img/${pdfName}">Preisliste</a>`);
  });
  await j.step('the menu item Start: a javascript: address typed there is refused, then a website in a new window', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Menüs/ }).click();
    await page.locator('summary').filter({ hasText: 'Start' }).first().click();
    const address = page.getByRole('combobox', { name: 'Adresse', exact: true }).first();
    await address.fill('javascript:alert(1)');
    await page.getByRole('button', { name: 'Link auswählen …' }).first().focus();
    await page.keyboard.press('Enter');
    await dialog(page).getByRole('heading', { name: 'Link ändern' }).waitFor();
    expect((await active(page)).value === 'javascript:alert(1)', 'the address there is shown');
    await page.keyboard.press('Enter');
    await dialog(page).getByRole('alert').filter({ hasText: 'Das ist keine Adresse einer Website' }).waitFor();
    await page.keyboard.press('Control+A');
    await page.keyboard.type('https://www.beispiel.de/start');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    await dialog(page).waitFor({ state: 'hidden' });
    await settled(address, 'https://www.beispiel.de/start');
    expect(await address.inputValue() === 'https://www.beispiel.de/start', `menu item address is ${await address.inputValue()}`);
  });
  await j.step('the menu item Kontakt: its old address stays on Escape and on Enter', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Menüs/ }).click();
    await page.locator('summary').filter({ hasText: 'Kontakt' }).first().click();
    const address = page.getByRole('combobox', { name: 'Adresse', exact: true }).last();
    expect(await address.inputValue() === 'kontakt/', `menu item address is ${await address.inputValue()}`);
    const choose = page.getByRole('button', { name: 'Link auswählen …' }).last();
    for (const key of ['Escape', 'Enter']) {
      await choose.focus();
      await page.keyboard.press('Enter');
      await dialog(page).getByRole('heading', { name: 'Link ändern' }).waitFor();
      const now = await active(page);
      expect(now.value === 'kontakt/', `the old address is shown as it is, focus on ${JSON.stringify(now)}`);
      await page.keyboard.press(key);
      await dialog(page).waitFor({ state: 'hidden' });
      expect(await address.inputValue() === 'kontakt/', `${key} keeps the old address`);
    }
  });
  await j.step('the menu item Kontakt: a typed page address drops its new window, then the page is chosen', async (page) => {
    const address = page.getByRole('combobox', { name: 'Adresse', exact: true }).last();
    const choose = page.getByRole('button', { name: 'Link auswählen …' }).last();
    await address.fill('https://www.beispiel.de/kontakt');
    await choose.focus();
    await page.keyboard.press('Enter');
    await dialog(page).getByRole('heading', { name: 'Link ändern' }).waitFor();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Space');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Enter');
    await dialog(page).waitFor({ state: 'hidden' });
    // The link is set once the dialog has closed; then the focus is back.
    await page.waitForFunction(() => document.activeElement?.textContent === 'Link auswählen …');
    await address.fill('kontakt/');
    await choose.focus();
    await page.keyboard.press('Enter');
    await dialog(page).getByRole('heading', { name: 'Link ändern' }).waitFor();
    expect(!(await dialog(page).getByRole('checkbox', { name: 'In neuem Fenster öffnen' }).isChecked()), 'the typed page address left the new window on');
    await kind(page, 1, 'Seite oder Beitrag');
    await page.keyboard.type('Kontakt');
    await page.keyboard.press('Enter');
    await dialog(page).waitFor({ state: 'hidden' });
    await settled(address, 'kontakt.html');
    expect(await address.inputValue() === 'kontakt.html', `menu item address is ${await address.inputValue()}`);
    expect((await active(page)).text === 'Link auswählen …', 'the focus goes back to the button');
  });
  await j.step('on the page Start: an edit keeps the stored addresses, and a link reopens as its page', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    const frame = page.frameLocator('#ve-frame');
    await frame.getByText('Das ist die', { exact: false }).click();
    await page.keyboard.press('Home');
    await page.keyboard.type('A');
    await page.keyboard.press('Backspace');
    await frame.getByRole('main').getByRole('link', { name: 'Kontakt' }).click();
    await page.frameLocator('#ve-frame').locator('#ve-overlay').getByRole('button', { name: 'Link' }).click();
    await dialog(page).getByRole('heading', { name: 'Link ändern' }).waitFor();
    expect(await dialog(page).getByRole('radio', { name: 'Seite oder Beitrag' }).isChecked(), 'the link reopens as a page');
    expect(await dialog(page).getByRole('button', { name: /^Kontakt/ }).getAttribute('aria-current') === 'true', 'Kontakt is marked as the link\'s page');
    await page.keyboard.press('Escape');
    await dialog(page).waitFor({ state: 'hidden' });
  });
  await j.step('on the page Danke: select a word of the text and link it to the page Kontakt', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Danke/ }).click();
    await page.frameLocator('#ve-frame').getByText('Ihre Nachricht ist angekommen.').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Kontakt');
    for (let i = 0; i < 7; i++) await page.keyboard.press('Shift+ArrowLeft');
    await page.frameLocator('#ve-frame').locator('#ve-overlay').getByRole('button', { name: 'Link' }).click();
    await dialog(page).getByRole('heading', { name: 'Link einfügen' }).waitFor();
    await page.keyboard.type('Kontakt');
    await page.keyboard.press('Enter');
    await dialog(page).waitFor({ state: 'hidden' });
    await page.frameLocator('#ve-frame').getByRole('main').getByRole('link', { name: 'Kontakt' }).waitFor();
  });
  await j.step('save', async (page) => {
    await page.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
    await page.getByText('Alles gespeichert').waitFor({ timeout: 15000 });
  });
  const body = `Das ist die **Startseite**. [Kontakt](kontakt.html) [Anrufen](tel:+49301234567) <a href="https://www.beispiel.de" target="_blank" rel="noopener">Website</a> [Schreiben](mailto:info@beispiel.de) [Preisliste](assets/img/${pdfName})`;
  await j.step('the commit stores what the build resolves', async () => {
    const start = JSON.parse(j.git('show', 'HEAD:content/pages/index.json'));
    const menus = JSON.parse(j.git('show', 'HEAD:content/settings/menus.json'));
    const danke = JSON.parse(j.git('show', 'HEAD:content/pages/danke.json'));
    j.record('danke.json', JSON.stringify(danke, null, 2));
    j.record('index.json', JSON.stringify(start, null, 2));
    j.record('menus.json', JSON.stringify(menus, null, 2));
    j.record('git-log.txt', j.git('log', '-1', '--stat'));
    expect(start.sections[0].body === body, `the body is ${JSON.stringify(start.sections[0].body)}`);
    expect(JSON.stringify(menus.main.items[1]) === '{"label":"Kontakt","url":"kontakt.html"}', `the menu item is ${JSON.stringify(menus.main.items[1])}`);
    expect(JSON.stringify(menus.main.items[0]) === '{"label":"Start","url":"https://www.beispiel.de/start","new_window":true}', `the menu item is ${JSON.stringify(menus.main.items[0])}`);
    expect(/^Ihre Nachricht ist angekommen\.\s\[Kontakt\]\(kontakt\.html\)$/.test(danke.sections[0].body), `the text on Danke is ${JSON.stringify(danke.sections[0].body)}`);
  });
  await j.step('the public page links to the page, the PDF, the phone, the e-mail address and the website', async (page) => {
    const want = ['kontakt/', 'tel:+49301234567', 'https://www.beispiel.de', 'mailto:info@beispiel.de', `assets/img/${pdfName}`];
    let html = '';
    for (const deadline = Date.now() + 20000; Date.now() < deadline && !html.includes(pdfName); await new Promise((r) => setTimeout(r, 300))) html = await (await fetch(`${j.run.url}/`)).text();
    j.record('public-index.html', html);
    const hrefs = [...html.matchAll(/<main>.*<\/main>/gs)].join('').match(/href="[^"]*"/g)?.map((h) => h.slice(6, -1)) ?? [];
    expect(JSON.stringify(hrefs) === JSON.stringify(want), `links in the page: ${JSON.stringify(hrefs)}`);
    expect(html.includes('<a href="https://www.beispiel.de" target="_blank" rel="noopener">Website</a>'), 'the website opens in a new window');
    await page.goto(`${j.run.url}/danke/`);
    expect(await page.getByRole('navigation').getByRole('link', { name: 'Kontakt' }).getAttribute('href') === '../kontakt/', 'the menu item leads to the page from a page in a folder');
    expect(await page.getByRole('main').getByRole('link', { name: 'Kontakt' }).getAttribute('href') === '../kontakt/', 'the link set on the page leads to Kontakt');
    const fetched = await fetch(`${j.run.url}/assets/img/${pdfName}`);
    expect(fetched.status === 200, `the PDF answers ${fetched.status}`);
  });
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
} finally {
  await j.done();
}
