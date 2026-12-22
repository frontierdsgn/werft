import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { journey, expect, sidebar, pane } from './lib.mjs';

const j = await journey(process.argv[2], 'page-templates');
const themeFile = path.join(j.run.site, 'theme/index.js');
const configFile = path.join(j.run.site, 'werft.config.js');
const siteURL = `${j.run.url}/website/`;
const title = `Vorlagentest ${Date.now().toString(36)}`;
const file = `content/pages/${title.toLowerCase().replace(' ', '-')}.json`;
const dialog = j.page.getByRole('dialog');
const frame = j.page.frameLocator('#ve-frame');
const add = { name: '+ Abschnitt', exact: true };
const sectionMenu = { name: /^Abschnitt verschieben, duplizieren oder entfernen: / };
const save = { name: 'Speichern (Strg+S)' };
const wait = { timeout: 10000 };
const check = (name) => {
  const r = spawnSync(process.execPath, [path.join(j.run.checkout, 'bin/werft.js'), 'check', '.'], { cwd: j.run.site, encoding: 'utf8' });
  j.record(name, { command: 'werft check .', status: r.status, stdout: r.stdout, stderr: r.stderr });
  return r;
};

try {
  const original = fs.readFileSync(themeFile, 'utf8');
  if (!original.includes('theme.templates =')) fs.writeFileSync(themeFile, original
    .replace('export default {', 'const theme = {')
    .replace('<body><nav>', '<body data-page-templates><nav>') + `
theme.blocks.hero = {
  label: 'Kopfbereich',
  fields: [string('heading', 'Überschrift')],
  render: (section, ctx) => ctx.html\`<section class="hero"><h2>\${section.heading}</h2></section>\`,
};
theme.templates = {
  article: {
    label: 'Artikel',
    description: 'Ein Artikel mit festem Kopfbereich und Schluss.',
    sections: [
      { type: 'hero', heading: 'Titel als Beispiel' },
      { type: 'text', heading: 'Beispielabschnitt', body: 'Platz für Text.' },
      { type: 'hero', heading: 'Schluss' },
    ],
    allowed: ['text'],
    fixed: [0, 2],
  },
};
export default theme;
`);

  const config = fs.readFileSync(configFile, 'utf8');
  if (!config.includes("base: 'website'")) fs.writeFileSync(configFile, config.replace('export default {', "export default { base: 'website',"));
  const redirectsFile = path.join(j.run.site, 'content/settings/redirects.json');
  const redirects = fs.readFileSync(redirectsFile, 'utf8');
  if (redirects.includes('"/kontakt/"')) fs.writeFileSync(redirectsFile, redirects.replace('"/kontakt/"', '"/website/kontakt/"'));
  let ready = false;
  for (const deadline = Date.now() + wait.timeout; !ready && Date.now() < deadline; await delay(100)) {
    const response = await fetch(siteURL);
    ready = response.ok && (await response.text()).includes('data-page-templates');
  }
  expect(ready, 'the subpath fixture did not rebuild');
  await j.signIn();
  await j.step('choose a template with a description and a theme thumbnail', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: '+ Neue Seite', exact: true }).click();
    await dialog.getByRole('heading', { name: 'Seitenvorlage wählen' }).waitFor(wait);
    await dialog.getByRole('button', { name: 'Leere Seite', exact: true }).waitFor(wait);
    await dialog.getByText('Ein Artikel mit festem Kopfbereich und Schluss.', { exact: true }).waitFor(wait);
    const article = dialog.getByRole('button', { name: 'Artikel', exact: true });
    const heading = article.frameLocator('iframe').getByRole('heading', { name: 'Titel als Beispiel' });
    await heading.waitFor(wait);
    expect(await heading.evaluate((node) => getComputedStyle(node).fontFamily) === 'sans-serif', 'the template thumbnail did not load the theme stylesheet under the subpath');
  });
  await j.step('create the page and edit the fixed section in the form', async (page) => {
    await dialog.getByRole('button', { name: 'Artikel', exact: true }).click();
    await dialog.getByLabel('Titel').fill(title);
    await dialog.getByRole('button', { name: 'Anlegen' }).click();
    const fixed = page.getByRole('group', { name: 'Abschnitte' }).locator('details').filter({ hasText: 'Fester Abschnitt' });
    await fixed.first().waitFor(wait);
    expect(await fixed.count() === 2, 'both fixed sections should be marked');
    await fixed.first().locator('summary').click();
    // A section's move, duplicate and remove sit in its ⋯ menu; a fixed section has none.
    expect(await fixed.getByRole('button', sectionMenu).count() === 0, 'the fixed section has a menu to move or remove it');
    expect(await page.getByRole('button', { name: 'Abschnitt vor „Titel als Beispiel“ hinzufügen' }).count() === 0, 'the form offers to insert above the fixed header');
    await fixed.first().getByLabel('Überschrift').fill('Eigener Kopfbereich');
    await page.getByRole('group', { name: 'Abschnitte' }).getByRole('button', sectionMenu).first().click();
    expect(await page.getByRole('menuitem', { name: /^Nach oben: Text/ }).isDisabled(), 'the next section can move across the fixed section');
  });
  await j.step('the form picker offers only an allowed section before the fixed closing section', async (page) => {
    expect(await page.getByRole('menuitem', { name: /^Entfernen: Text/ }).isEnabled(), 'the middle section cannot be removed');
    expect(await page.getByRole('menuitem', { name: /^Duplizieren: Text/ }).isEnabled(), 'the middle section cannot be duplicated');
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Abschnitt vor „Schluss“ hinzufügen' }).click();
    const cards = dialog.locator('.ve-section-card');
    expect((await cards.count()) === 1, 'the form picker offers a disallowed section');
    await dialog.getByRole('button', { name: 'Text', exact: true }).waitFor(wait);
  });
  await j.step('save and reopen the page with its template', async (page) => {
    await dialog.getByRole('button', { name: 'Text', exact: true }).click();
    await page.getByRole('button', save).click();
    await page.getByText(/^Online seit/).waitFor(wait);
    await page.reload();
    await frame.getByRole('heading', { name: 'Eigener Kopfbereich' }).waitFor(wait);
  });
  await j.step('on the page the selected fixed section stays in place', async (page) => {
    // A click selects the section (and edits its heading in place); Escape ends the text, the section stays selected.
    await frame.getByRole('heading', { name: 'Eigener Kopfbereich' }).click();
    await page.keyboard.press('Escape');
    // The section is too low for its name on the page; the panel marks it as selected and names it.
    const marked = page.getByRole('group', { name: 'Abschnitte' }).locator('details.ve-selected');
    await marked.locator('summary').filter({ hasText: 'Eigener Kopfbereich' }).getByText('Fester Abschnitt', { exact: true }).waitFor(wait);
    const tools = frame.locator('#ve-overlay .ve-section-bar');
    await tools.getByRole('button', { name: /Abschnitt bearbeiten/ }).waitFor(wait);
    expect(await tools.getByRole('button', { name: /Nach oben|Nach unten|Entfernen|Duplizieren/ }).count() === 0, 'the fixed section has layout controls');
    expect(await frame.locator('#ve-overlay').getByRole('button', add).count() === 1, 'the page offers to insert above the fixed header');
  });
  await j.step('the page picker still offers only an allowed section', async (page) => {
    await frame.locator('#ve-overlay').getByRole('button', add).last().click();
    expect(await dialog.locator('.ve-section-card').count() === 1, 'the page picker offers a disallowed section');
    await dialog.getByRole('button', { name: 'Text', exact: true }).waitFor(wait);
  });
  await j.step('publish with the fixed section and allowed sections', async (page) => {
    await dialog.getByRole('button', { name: 'Text', exact: true }).click();
    await pane(page, 'Details');
    await page.getByRole('radio', { name: /^Veröffentlicht/ }).check();
    await page.getByRole('button', save).click();
    await page.getByText(/^Online seit/).waitFor(wait);
    const saved = JSON.parse(j.git('show', `HEAD:${file}`));
    j.record('page.json', saved);
    expect(saved.status === 'published' && saved.template === 'article', 'the published page did not keep its template');
    expect(saved.sections.map(({ type }) => type).join() === 'hero,text,text,text,hero', 'the stored order or types changed unexpectedly');
    expect(saved.sections[0].template_slot === 0 && saved.sections[0].heading === 'Eigener Kopfbereich', 'the fixed section did not keep its position and text');
    expect(saved.sections.at(-1).template_slot === 2, 'the fixed closing section did not keep its slot');
    await page.goto(`${siteURL}${path.basename(file, '.json')}/`);
    await page.getByRole('heading', { name: 'Eigener Kopfbereich' }).waitFor(wait);
  });
  await j.step('werft check reports a moved fixed section and a forbidden type', async () => {
    expect(check('check-clean.json').status === 0, 'the saved page failed the check');
    const filename = path.join(j.run.site, file);
    const clean = fs.readFileSync(filename, 'utf8');
    const data = JSON.parse(clean);
    try {
      data.sections.push(data.sections.shift(), { type: 'download' });
      fs.writeFileSync(filename, JSON.stringify(data));
      const broken = check('check-broken.json');
      expect(broken.status === 1 && broken.stdout.includes(file)
        && broken.stdout.includes('Der erste feste Abschnitt muss ganz oben stehen.')
        && broken.stdout.includes('Dieser Abschnitt ist hier nicht erlaubt.'), broken.stdout + broken.stderr);
    } finally { fs.writeFileSync(filename, clean); }
    expect(check('check-restored.json').status === 0, 'the restored page failed the check');
  });
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
  const unexpected = j.failed.filter((response) => !/^(401 GET .*\/api\/werft\/me|400 POST .*\/api\/werft\/login\/oauth\/access_token)$/.test(response));
  expect(unexpected.length === 0, `unexpected responses: ${unexpected.join(' | ')}`);
} finally { await j.done(); }
