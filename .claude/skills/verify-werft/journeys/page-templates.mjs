import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { journey, expect } from './lib.mjs';

const j = await journey(process.argv[2], 'page-templates');
const themeFile = path.join(j.run.site, 'theme/index.js');
const title = `Vorlagentest ${Date.now().toString(36)}`;
const file = `content/pages/${title.toLowerCase().replace(' ', '-')}.json`;
const dialog = j.page.getByRole('dialog');
const frame = j.page.frameLocator('#ve-frame');
const add = { name: '+ Abschnitt hinzufügen', exact: true };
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
    description: 'Ein Artikel mit festem Kopfbereich.',
    sections: [
      { type: 'hero', heading: 'Titel als Beispiel' },
      { type: 'text', heading: 'Beispielabschnitt', body: 'Platz für Text.' },
    ],
    allowed: ['text'],
    fixed: [0],
  },
};
export default theme;
`);

  await j.page.goto(j.run.url);
  await j.page.locator('body[data-page-templates]').waitFor(wait);
  await j.signIn();
  await j.step('choose a template with a description and a theme thumbnail', async (page) => {
    await page.getByRole('button', { name: '+ Neue Seite', exact: true }).click();
    await dialog.getByRole('heading', { name: 'Seitenvorlage wählen' }).waitFor(wait);
    await dialog.getByRole('button', { name: 'Leere Seite', exact: true }).waitFor(wait);
    await dialog.getByText('Ein Artikel mit festem Kopfbereich.', { exact: true }).waitFor(wait);
    const article = dialog.getByRole('button', { name: 'Artikel', exact: true });
    await article.frameLocator('iframe').getByRole('heading', { name: 'Titel als Beispiel' }).waitFor(wait);
  });
  await j.step('create the page and edit the fixed section in the form', async (page) => {
    await dialog.getByRole('button', { name: 'Artikel', exact: true }).click();
    await dialog.getByLabel('Titel').fill(title);
    await dialog.getByRole('button', { name: 'Anlegen' }).click();
    const fixed = page.getByRole('group', { name: 'Abschnitte' }).locator('details').filter({ hasText: 'Fester Abschnitt' });
    await fixed.locator('summary').click();
    expect(await fixed.getByRole('button', { name: /Nach oben|Nach unten|Entfernen/ }).count() === 0, 'the fixed section has move or remove controls');
    await fixed.getByLabel('Überschrift').fill('Eigener Kopfbereich');
    expect(await page.getByRole('button', { name: /^Nach oben: Text/ }).isDisabled(), 'the next section can move across the fixed section');
  });
  await j.step('the form picker offers only an allowed section', async (page) => {
    await page.getByRole('main').getByRole('button', add).click();
    const cards = dialog.locator('.ve-section-card');
    expect((await cards.count()) === 1, 'the form picker offers a disallowed section');
    await dialog.getByRole('button', { name: 'Text', exact: true }).waitFor(wait);
  });
  await j.step('save and reopen the page with its template', async (page) => {
    await dialog.getByRole('button', { name: 'Text', exact: true }).click();
    await page.getByRole('button', save).click();
    await page.getByText(/^Online seit/).waitFor(wait);
    await page.reload();
    await page.getByRole('button', { name: 'Auf der Seite', exact: true }).click();
    await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
    await page.getByRole('button', { name: /^Entsperren, um Abschnitte/ }).click();
  });
  await j.step('the unlocked page view keeps the fixed section in place', async (page) => {
    await frame.getByRole('heading', { name: 'Eigener Kopfbereich' }).hover();
    await page.getByText('Kopfbereich · Fester Abschnitt', { exact: true }).waitFor(wait);
    const tools = page.locator('.ve-section-bar');
    await tools.getByRole('button', { name: /Abschnitt bearbeiten/ }).waitFor(wait);
    expect(await tools.getByRole('button', { name: /Nach oben|Nach unten|Entfernen|Duplizieren/ }).count() === 0, 'the fixed section has layout controls');
  });
  await j.step('the page picker still offers only an allowed section', async (page) => {
    await page.locator('#ve-overlay').getByRole('button', add).click();
    expect(await dialog.locator('.ve-section-card').count() === 1, 'the page picker offers a disallowed section');
    await dialog.getByRole('button', { name: 'Text', exact: true }).waitFor(wait);
  });
  await j.step('publish with the fixed section and allowed sections', async (page) => {
    await dialog.getByRole('button', { name: 'Text', exact: true }).click();
    await page.getByRole('button', { name: 'Formular', exact: true }).click();
    await page.getByRole('radio', { name: /^Veröffentlicht/ }).check();
    await page.getByRole('button', save).click();
    await page.getByText(/^Online seit/).waitFor(wait);
    const saved = JSON.parse(j.git('show', `HEAD:${file}`));
    j.record('page.json', saved);
    expect(saved.status === 'published' && saved.template === 'article', 'the published page did not keep its template');
    expect(saved.sections.map(({ type }) => type).join() === 'hero,text,text,text', 'the stored order or types changed unexpectedly');
    expect(saved.sections[0].template_slot === 0 && saved.sections[0].heading === 'Eigener Kopfbereich', 'the fixed section did not keep its position and text');
    await page.goto(`${j.run.url}/${path.basename(file, '.json')}/`);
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
        && broken.stdout.includes('Der feste Abschnitt an Stelle 1 fehlt oder wurde verschoben.')
        && broken.stdout.includes('Dieser Abschnitt ist hier nicht erlaubt.'), broken.stdout + broken.stderr);
    } finally { fs.writeFileSync(filename, clean); }
    expect(check('check-restored.json').status === 0, 'the restored page failed the check');
  });
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
  const unexpected = j.failed.filter((response) => !/^(401 GET .*\/api\/werft\/me|400 POST .*\/api\/werft\/login\/oauth\/access_token)$/.test(response));
  expect(unexpected.length === 0, `unexpected responses: ${unexpected.join(' | ')}`);
} finally { await j.done(); }
