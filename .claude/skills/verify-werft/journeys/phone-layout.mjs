// Feature phone-layout: on a 390 × 844 screen the editor is the list, then the entry's panel with a
// bottom bar Inhalt / Details / Vorschau / Speichern; the line below the title says what visitors see
// and whether everything is saved; "Vorschau" shows the page with the unsaved change, a tapped
// section opens in "Inhalt", and each part comes back scrolled as it was left; "Speichern" commits,
// "← Menü" goes back to the list. Every
// target is at least 44 px and nothing scrolls sideways. (phone-editing drives the frequent tasks
// with touch in Chromium and WebKit; this is the layout in the journey harness.)
//   node journeys/phone-layout.mjs <run-dir>
import { journey, expect } from './lib.mjs';

const j = await journey(process.argv[2], 'phone-layout');
const stamp = Date.now().toString(36);
const heading = `Willkommen Handy ${stamp}`;
const wait = { timeout: 15000 };
const facts = j.page.locator('#ve-top .ve-top-facts');
const bar = j.page.getByRole('toolbar', { name: 'Inhalt, Details, Vorschau und Speichern' });
// Buttons, fields and summaries on screen below 44 px, and sideways scrolling.
const measure = (page) => page.evaluate(() => {
  const small = [...document.querySelectorAll('button, a[href], summary, input:not([type=file]):not([type=checkbox]):not([type=radio]), select, textarea')]
    .filter((n) => n.offsetParent !== null && !n.closest('[hidden], #ve-frame, .ve-thumb-frame'))
    .map((n) => ({ n, r: n.getBoundingClientRect() })).filter(({ r }) => r.width && r.height && r.bottom > 0 && r.top < innerHeight && (r.height < 43.5 || r.width < 43.5))
    .map(({ n, r }) => `${(n.getAttribute('aria-label') || n.textContent).trim().slice(0, 30)} ${Math.round(r.width)}×${Math.round(r.height)}`);
  return { small, sideways: document.documentElement.scrollWidth - innerWidth };
});

try {
  await j.page.setViewportSize({ width: 390, height: 844 });
  await j.signIn();
  await j.step('the first screen is the list of everything there is to edit', async (page) => {
    await page.getByRole('navigation').getByRole('button', { name: /^Start/ }).waitFor(wait);
    expect(await page.locator('#ve-main').isHidden(), 'the entry is shown beside the list');
    const m = await measure(page);
    j.record('list.json', m);
    expect(!m.small.length && m.sideways <= 0, `list: ${JSON.stringify(m)}`);
  });
  await j.step('a tap on Start opens its panel with Inhalt / Details / Vorschau / Speichern below', async (page) => {
    await page.getByRole('navigation').getByRole('button', { name: /^Start/ }).click();
    await page.getByRole('heading', { name: 'Start', level: 1 }).waitFor(wait);
    const buttons = await bar.getByRole('button').evaluateAll((nodes) => nodes.map((n) => ({ text: n.textContent, pressed: n.getAttribute('aria-pressed'), height: Math.round(n.getBoundingClientRect().height) })));
    const box = await bar.boundingBox();
    j.record('bottom-bar.json', { buttons, box });
    expect(buttons.map((b) => b.text).join('|') === 'Inhalt|Details|Vorschau|Speichern' && buttons[0].pressed === 'true', `bar: ${JSON.stringify(buttons)}`);
    expect(Math.round(box.y + box.height) === 844, `the bar is not at the bottom: ${JSON.stringify(box)}`);
    expect(await page.locator('#ve-side').isHidden() && await page.locator('#ve-stage').isHidden(), 'the list or the page is shown beside the panel');
    // The texts point to "Vorschau" below, not to a page beside the panel.
    const steps = await page.getByRole('region', { name: 'So bearbeiten Sie Ihre Website' }).getByRole('listitem').allTextContents();
    j.record('phone-texts.json', { steps });
    expect(steps[0] === 'Öffnen Sie einen Abschnitt, um Text oder Bilder zu bearbeiten.' && steps[1] === 'Prüfen Sie die Seite unter „Vorschau“.', `steps: ${JSON.stringify(steps)}`);
    expect(await facts.textContent() === 'VeröffentlichtAlles gespeichert' && await facts.isVisible(), `the line below the title: ${await facts.textContent()}`);
    const m = await measure(page);
    j.record('panel.json', m);
    expect(!m.small.length && m.sideways <= 0, `panel: ${JSON.stringify(m)}`);
  });
  await j.step('change the heading of the text section in the panel', async (page) => {
    await page.getByRole('group', { name: 'Abschnitte' }).locator('summary').filter({ hasText: 'Text' }).first().click();
    await page.getByRole('textbox', { name: 'Überschrift' }).fill(heading);
    await facts.getByText('Nicht gespeichert').waitFor(wait);
  });
  await j.step('"Vorschau" shows the page with the unsaved heading', async (page) => {
    await bar.getByRole('button', { name: 'Vorschau' }).click();
    await page.frameLocator('#ve-frame').getByRole('heading', { name: heading }).waitFor(wait);
    expect(await page.locator('#ve-form').isHidden(), 'the panel is shown beside the page');
    const m = await measure(page);
    j.record('preview.json', m);
    expect(!m.small.length && m.sideways <= 0, `preview: ${JSON.stringify(m)}`);
  });
  await j.step('a tapped section opens in "Inhalt"', async (page) => {
    await page.frameLocator('#ve-frame').getByRole('heading', { name: heading }).click();
    await page.locator('#ve-form').waitFor({ state: 'visible', ...wait });
    expect(await bar.getByRole('button', { name: 'Inhalt' }).getAttribute('aria-pressed') === 'true', '"Inhalt" is not chosen');
    expect(await page.getByRole('textbox', { name: 'Überschrift' }).isVisible(), 'the section is not open');
  });
  await j.step('"Speichern" in the bottom bar saves: one commit', async (page) => {
    const before = Number(j.git('rev-list', '--count', 'HEAD').trim());
    await bar.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
    await page.getByRole('status').filter({ hasText: 'Gespeichert' }).waitFor(wait);
    for (let i = 0; i < 50 && Number(j.git('rev-list', '--count', 'HEAD').trim()) === before; i++) await new Promise((r) => setTimeout(r, 200));
    const file = JSON.parse(j.git('show', 'HEAD:content/pages/index.json'));
    j.record('index.json', file);
    expect(file.sections[0].heading === heading, `stored heading ${file.sections[0].heading}`);
  });
  await j.step('Inhalt and Details come back from the preview and from each other scrolled as they were left', async (page) => {
    const form = page.locator('#ve-form');
    const scrolled = () => form.evaluate((n) => Math.round(n.scrollTop));
    const scrollTo = (top) => form.evaluate((n, top) => { n.scrollTop = top; return Math.round(n.scrollTop); }, top);
    const choose = (name) => bar.getByRole('button', { name, exact: true }).click();
    const content = await scrollTo(160);
    await choose('Details');
    expect(await scrolled() === 0, 'Details does not start at its top');
    const details = await scrollTo(420);
    await choose('Vorschau');
    await choose('Details');
    const back = { details: await scrolled() };
    await choose('Vorschau');
    await choose('Inhalt');
    back.content = await scrolled();
    j.record('scroll.json', { left: { content, details }, back });
    expect(content > 0 && details > 0, `nothing to scroll: ${content}, ${details}`);
    expect(back.content === content && back.details === details, `left ${content}/${details}, back ${back.content}/${back.details}`);
  });
  await j.step('"← Menü" goes back to the list', async (page) => {
    await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Menü' }).click();
    await page.getByRole('navigation').waitFor({ state: 'visible' });
    expect(await page.locator('#ve-main').isHidden(), 'the entry stays beside the list');
  });
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
  const unexpected = j.failed.filter((response) => !/^(401 GET .*\/api\/werft\/me|400 POST .*\/api\/werft\/login\/oauth\/access_token)$/.test(response));
  expect(unexpected.length === 0, `unexpected responses: ${unexpected.join(' | ')}`);
} finally {
  await j.done();
}
