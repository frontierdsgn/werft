// Feature inline-editing: texts are edited where they appear on the page. A click on a heading
// selects its section, opens it in the panel and edits the heading in place with a bar that names
// the field (a plain field: its name and "Fertig"; a rich text: Fett, Kursiv, Link …). The field's
// maximum length holds on the page as in the panel; a 200-character word neither widens the page
// nor shifts the overlay; an emptied button label keeps its place, its look and the field's name.
// The heading is saved and shown on the public page; the rest is discarded with "Alle Änderungen
// verwerfen …".
//   node journeys/inline-editing.mjs <run-dir>
// The fixture limits the heading to 80 characters and rich text to 200 for this journey.
import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'inline-editing');
const stamp = Date.now().toString(36);
const heading = `Willkommen ${stamp}'s`;
const paste = (field, text) => field.evaluate((node, value) => {
  const { DataTransfer, ClipboardEvent } = node.ownerDocument.defaultView;
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/plain', value);
  node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
}, text);
const wait = { timeout: 15000 };
const frame = j.page.frameLocator('#ve-frame');
const overlay = frame.locator('#ve-overlay');
const themeFile = path.join(j.run.site, 'theme/index.js');
const barButtons = () => overlay.locator('.ve-field-bar button').evaluateAll((nodes) => nodes.map((n) => n.textContent.trim()));

const originalTheme = fs.readFileSync(themeFile, 'utf8');
const limitedTheme = originalTheme
  .replace("string('heading', 'Überschrift')", "string('heading', 'Überschrift', { maxLength: 80 })")
  .replace("markdown('body', 'Text')", "markdown('body', 'Text', { maxLength: 200 })");
const changeTheme = async (theme) => {
  fs.writeFileSync(themeFile, theme);
  for (const deadline = Date.now() + 20000; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 200))) {
    if ((await (await fetch(`${j.run.url}/admin/site/theme/index.js`)).text()) === theme) return;
  }
  throw new Error('the editor does not serve the expected theme');
};

try {
  await j.step('limit the heading to 80 characters and the rich text to 200', () => changeTheme(limitedTheme));
  await j.signIn();
  await j.step('theme paragraphs still map to one plain multiline field', async (page) => {
    const plain = await page.evaluate(async () => {
      const { mapDocument, pageRenderer } = await import('/admin/visual-map.js');
      const theme = {
        renderPage: (page, ctx) => ctx.html`<main>${page.title.split('\n').map((line) => ctx.html`<p>${line}</p>`)}</main>`,
      };
      const result = pageRenderer({ site: {}, theme })(
        { pages: [{ slug: 'index', title: 'First\nSecond' }], posts: [], patterns: [], forms: [], settings: {}, menus: {}, redirects: [] }, 'index');
      const doc = new DOMParser().parseFromString(result.html, 'text/html');
      const fields = mapDocument(doc, result).fields;
      return [...fields.values()].flat().some((entry) => entry.el?.localName === 'main' && entry.plain);
    });
    expect(plain, 'the theme’s paragraphs must map to a plain field for in-place editing');
  });
  await j.step('open the page Start: "Desktop" draws it 1200 px wide, scaled to the room beside the panel', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    await frame.getByRole('heading', { name: /^Willkommen/ }).waitFor(wait);
    const m = await page.evaluate(() => { const f = document.querySelector('#ve-frame'); return { width: f.offsetWidth, shown: Math.round(f.getBoundingClientRect().width), room: document.querySelector('#ve-canvas').clientWidth, inner: f.contentWindow.innerWidth }; });
    j.record('frame.json', m);
    expect(m.width === 1200 && m.inner === 1200 && Math.abs(m.shown - m.room) <= 1, `frame: ${JSON.stringify(m)}`);
  });
  await j.step('a click on the heading selects its section and edits it in place: the bar names the field and offers "Fertig" only', async (page) => {
    await frame.getByRole('heading', { name: /^Willkommen/ }).click();
    await overlay.locator('.ve-field-bar').waitFor(wait);
    // The section is outlined; its tools wait until the text is done.
    await overlay.locator('.ve-section').waitFor(wait);
    expect(await overlay.locator('.ve-section-bar').count() === 0, 'the section tools cover the text bar');
    const editable = await frame.getByRole('heading', { name: /^Willkommen/ }).evaluate((n) => n.isContentEditable && n.ownerDocument.activeElement === n);
    expect(editable, 'the heading is not edited in place');
    const label = await overlay.locator('.ve-field-label').textContent();
    const buttons = await barButtons();
    j.record('plain-bar.json', { label, buttons });
    expect(label === 'Überschrift' && JSON.stringify(buttons) === '["Fertig"]', `plain bar: ${label} ${JSON.stringify(buttons)}`);
    expect(await page.locator('details[data-path=\'["sections",0]\']').evaluate((d) => d.open && d.classList.contains('ve-selected')), 'the section is not open and selected in the panel');
  });
  await j.step('typing over the limit on the page stops at 80 characters, as in the panel', async (page) => {
    await page.keyboard.press('Control+A');
    await page.keyboard.type('Ü'.repeat(100));
    await page.getByRole('status').filter({ hasText: 'Höchstens 80 Zeichen.' }).waitFor(wait);
    const onPage = await frame.getByRole('heading', { name: /^Ü+$/ }).textContent();
    const panel = page.getByRole('group', { name: 'Abschnitte' }).getByRole('textbox', { name: 'Überschrift' });
    await page.waitForFunction(() => document.querySelector('#ve-form [data-field-path=\'["sections",0,"heading"]\'] input')?.value.length === 80, null, wait);
    const counter = await page.locator('#ve-form [data-field-path=\'["sections",0,"heading"]\'] .ve-field-count').textContent();
    const caretAtEnd = await frame.getByRole('heading', { name: /^Ü+$/ }).evaluate((n) => { const s = n.ownerDocument.getSelection(); return s.isCollapsed && s.focusOffset === (s.focusNode.nodeType === 3 ? s.focusNode.length : s.focusNode.childNodes.length); });
    j.record('limit.json', { typed: 100, onPage: onPage.length, panel: (await panel.inputValue()).length, counter, caretAtEnd });
    expect(onPage.length === 80 && (await panel.inputValue()).length === 80, `page ${onPage.length}, panel ${(await panel.inputValue()).length}`);
    expect(counter === 'noch 0 Zeichen', `the panel's counter says ${counter}`);
    expect(caretAtEnd, 'the caret is not at the end');
  });
  await j.step('paste a multiline heading, then save while it is still focused', async (page) => {
    const field = frame.locator('h2[data-werft-field]').first();
    await page.keyboard.press('Control+A');
    await paste(field, `Willkommen\r\n${stamp}'s`);
    expect(await field.innerText() === heading, 'the pasted heading must be a single line with a space');
    await page.waitForFunction((h) => document.querySelector('#ve-form [data-field-path=\'["sections",0,"heading"]\'] input')?.value === h, heading, wait);
    const before = Number(j.git('rev-list', '--count', 'HEAD').trim());
    await page.keyboard.press('Control+s');
    await page.locator('#ve-top .ve-state').getByText(/^Online seit/).waitFor({ timeout: 60000 });
    expect(Number(j.git('rev-list', '--count', 'HEAD').trim()) === before + 1, 'expected one new commit');
    const file = JSON.parse(j.git('show', 'HEAD:content/pages/index.json'));
    j.record('index.json', file);
    expect(file.sections[0].heading === heading, `stored heading ${file.sections[0].heading}`);
    const html = await (await fetch(`${j.run.url}/`)).text();
    j.record('public-index.html', html);
    expect(html.includes(`<h2>${heading.replace("'", '&#39;')}</h2>`), 'the public page lacks the heading');
  });
  await j.step('undo after typing in the still-focused field returns to the saved heading', async (page) => {
    const field = frame.getByRole('heading', { name: heading, exact: true });
    expect(await field.evaluate((node) => node.ownerDocument.activeElement === node), 'saving took focus out of the field');
    await page.keyboard.press('End');
    await page.keyboard.type(' danach');
    await frame.getByRole('heading', { name: heading + ' danach', exact: true }).waitFor(wait);
    await page.keyboard.press('Control+z');
    await field.waitFor(wait);
    await page.locator('#ve-top .ve-state').getByText(/Alles gespeichert/).waitFor(wait);
  });
  await j.step('at 800 px the compact section toolbar leaves the chip and add controls clear', async (page) => {
    await page.setViewportSize({ width: 800, height: 900 });
    const section = frame.locator('[data-werft-section]').first();
    await section.press('Enter');
    const tools = overlay.locator('.ve-section-bar');
    await tools.waitFor(wait);
    expect(await tools.locator('.ve-btn-text').count() === 0, 'the toolbar is not compact');
    expect(await tools.getByRole('button', { name: 'Abschnitt bearbeiten' }).isVisible(), 'the compact edit button has no accessible name');
    expect(await tools.evaluate((bar) => {
      const r = bar.getBoundingClientRect();
      return [...bar.getRootNode().querySelectorAll('#ve-overlay .ve-chip, #ve-overlay .ve-add')].every((node) => {
        const b = node.getBoundingClientRect();
        return r.bottom <= b.top || r.top >= b.bottom || r.left >= b.right || r.right <= b.left;
      });
    }), 'the compact toolbar overlaps a section control');
    await page.setViewportSize({ width: 1400, height: 900 });
  });
  await j.step('a rich text edits in place with Fett, Kursiv and Link in its bar', async (page) => {
    // At the text's start: "+ Abschnitt" sits on the middle of the selected section's lower edge.
    await frame.getByText('Das ist die', { exact: false }).click({ position: { x: 20, y: 8 } });
    await overlay.locator('.ve-field-bar').waitFor(wait);
    const label = await overlay.locator('.ve-field-label').textContent();
    const buttons = await barButtons();
    j.record('rich-bar.json', { label, buttons });
    expect(label === 'Text' && ['Fett', 'Kursiv', 'Link', 'Fertig'].every((b) => buttons.includes(b)), `rich bar: ${label} ${JSON.stringify(buttons)}`);
  });
  await j.step('a 200-character word neither widens the page nor shifts the overlay', async (page) => {
    const field = frame.locator('[contenteditable="true"]:focus');
    const word = 'Holzbearbeitungsmaschine'.repeat(9).slice(0, 200);
    await page.keyboard.press('Control+A');
    await paste(field, word + 'Ende');
    await page.getByRole('status').filter({ hasText: 'Höchstens 200 Zeichen.' }).waitFor(wait);
    expect(await field.innerText() === word, 'the rich text must keep the first 200 characters of the paste');
    await page.waitForTimeout(300);
    const m = await page.evaluate(() => {
      const doc = document.querySelector('#ve-frame').contentDocument;
      const field = doc.activeElement;
      const frameBox = document.querySelector('#ve-frame').getBoundingClientRect();
      // The frame is drawn 1200 px wide and scaled to the room: the text's place on screen.
      const k = frameBox.width / document.querySelector('#ve-frame').offsetWidth;
      const r = field.getBoundingClientRect();
      const box = doc.querySelector('#ve-overlay-host').shadowRoot.querySelector('#ve-overlay .ve-active').getBoundingClientRect();
      return {
        scrollWidth: doc.documentElement.scrollWidth, clientWidth: doc.documentElement.clientWidth, scrollX: doc.defaultView.scrollX, scale: k,
        field: { left: Math.round(frameBox.left + r.left * k), right: Math.round(frameBox.left + r.right * k) }, overlay: { left: Math.round(frameBox.left + box.left * k), right: Math.round(frameBox.left + box.right * k) },
        frameRight: Math.round(frameBox.right), editorScroll: document.documentElement.scrollWidth - innerWidth,
      };
    });
    j.record('long-word.json', m);
    expect(m.scrollWidth <= m.clientWidth && m.scrollX === 0, `the page scrolls sideways: ${m.scrollWidth} > ${m.clientWidth}`);
    expect(m.field.right <= m.frameRight, `the text runs out of the page: ${m.field.right} > ${m.frameRight}`);
    expect(Math.abs(m.overlay.left - m.field.left) <= 4 && Math.abs(m.overlay.right - m.field.right) <= 4, `the overlay is off the text: ${JSON.stringify(m)}`);
    expect(m.editorScroll <= 0, 'the editor scrolls sideways');
    await page.keyboard.press('Escape');
  });
  await j.step('an emptied button label keeps its place and look and shows the field\'s name', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Kontakt/ }).click();
    const label = frame.getByRole('button', { name: 'Anfrage senden' });
    await label.waitFor(wait);
    const before = await label.evaluate((n) => { const s = getComputedStyle(n); return { height: n.getBoundingClientRect().height, background: s.backgroundColor, border: s.borderStyle }; });
    await label.click();
    await overlay.locator('.ve-field-bar').waitFor(wait);
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    await page.waitForTimeout(300);
    const field = frame.locator('form button[data-werft-field]');
    const emptied = await field.evaluate((n) => { const s = getComputedStyle(n); const r = n.getBoundingClientRect(); return { text: n.textContent, placeholder: getComputedStyle(n, '::before').content, width: r.width, height: r.height, background: s.backgroundColor, border: s.borderStyle }; });
    const buttons = await barButtons();
    const name = await overlay.locator('.ve-field-label').textContent();
    j.record('empty-label.json', { before, emptied, bar: { name, buttons } });
    expect(emptied.text === '' && emptied.placeholder === '"Text der Schaltfläche"', `while editing: ${JSON.stringify(emptied)}`);
    expect(emptied.width > 20 && emptied.height >= before.height - 1, `the label lost its place: ${JSON.stringify(emptied)}`);
    expect(emptied.background === before.background && emptied.border === before.border, 'the button lost its look while edited');
    expect(name === 'Formular „Anfrage“ · Text der Schaltfläche' || name.endsWith('Text der Schaltfläche'), `bar names ${name}`);
    expect(JSON.stringify(buttons) === '["Fertig"]', `a plain field's bar: ${JSON.stringify(buttons)}`);
  });
  await j.step('after "Fertig" the empty label is still on the page with the field\'s name', async (page) => {
    await overlay.getByRole('button', { name: 'Fertig' }).click();
    await overlay.locator('.ve-field-bar').waitFor({ state: 'hidden', ...wait });
    await overlay.locator('.ve-section-bar').waitFor(wait);
    await page.waitForTimeout(500);
    const field = frame.locator('form button[data-werft-field]');
    const after = await field.evaluate((n) => ({ text: n.textContent, editable: n.isContentEditable, placeholder: getComputedStyle(n, '::before').content, height: n.getBoundingClientRect().height }));
    j.record('empty-label-after.json', after);
    expect(after.text === '' && after.editable && after.placeholder === '"Text der Schaltfläche"' && after.height > 10, `after: ${JSON.stringify(after)}`);
  });
  await j.step('"Alle Änderungen verwerfen …" brings the label and the text back, nothing is saved', async (page) => {
    const head = j.git('rev-parse', 'HEAD').trim();
    await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: /Änderung/ }).click();
    const list = await page.locator('#ve-changes .ve-change-entry').allTextContents();
    j.record('changes.json', list);
    expect(list.length === 2 && list.some((c) => /^Seite „Start.*“$/.test(c)) && list.includes('Formular „Anfrage“'), `the list of changes: ${JSON.stringify(list)}`);
    await page.getByRole('button', { name: 'Alle Änderungen verwerfen …' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Verwerfen' }).click();
    await frame.getByRole('button', { name: 'Anfrage senden' }).waitFor(wait);
    await page.locator('#ve-top .ve-state').getByText('Alles gespeichert').waitFor(wait);
    expect(j.git('rev-parse', 'HEAD').trim() === head, 'something was saved');
  });
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
  const unexpected = j.failed.filter((response) => !/^(401 GET .*\/api\/werft\/me|400 POST .*\/api\/werft\/login\/oauth\/access_token)$/.test(response));
  expect(unexpected.length === 0, `unexpected responses: ${unexpected.join(' | ')}`);
} finally {
  try { await changeTheme(originalTheme); } finally { await j.done(); }
}
