import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { journey, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'editor-controls');
const sections = j.page.getByRole('group', { name: 'Abschnitte' });
const add = sections.getByText('+ Abschnitt hinzufügen', { exact: true });
const duplicate = j.page.getByRole('menuitem', { name: /^Duplizieren:/ });
const menu = (row) => row.getByRole('button', { name: /^Abschnitt verschieben/ });
const rows = sections.locator('.ve-list-items > details');
const open = async (name) => (await sidebar(j.page)).getByRole('button', { name }).click();

const paths = ['theme/index.js', ...['index', '404', 'danke', 'kontakt'].map((slug) => `content/pages/${slug}.json`)];
const originals = paths.map((file) => fs.readFileSync(path.join(j.run.site, file)));
try {
  const theme = path.join(j.run.site, 'theme/index.js');
  fs.writeFileSync(theme, fs.readFileSync(theme, 'utf8').replace('export default {', 'const theme = {') + `
theme.templates = {
  closed: { label: 'Geschlossen', sections: [], allowed: [] },
  flexible: { label: 'Flexibel', sections: [], fixed: [], allowed: ['text'] },
};
theme.blocks.download.fields[0].poster = true;
theme.blocks.download.fields.push(fields.embed('embed', 'Einbettung', { providers: ['youtube'] }));
export default theme;
`);
  for (const [slug, update] of Object.entries({
    index: (page) => { page.status = 'draft'; page.sections.push({ type: 'legacy' }); },
    '404': (page) => { page.template = 'closed'; },
    danke: (page) => { page.sections[1].file = { src: '/assets/img/info.pdf' }; },
    kontakt: (page) => { page.template = 'flexible'; page.sections.push({ type: 'text', heading: 'Erlaubt' }); },
  })) {
    const file = path.join(j.run.site, `content/pages/${slug}.json`);
    const page = JSON.parse(fs.readFileSync(file, 'utf8'));
    update(page);
    fs.writeFileSync(file, JSON.stringify(page));
  }
  j.git('add', 'content/pages', 'theme/index.js');
  j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-m', 'Set up editor controls');
  await j.built();

  await j.signIn();
  await j.step('a template that accepts no sections hides the add button', async () => {
    await open(/^Nicht gefunden/);
    await add.waitFor({ state: 'attached' });
    assert.equal(await add.isVisible(), false);
  });
  await j.step('empty poster and embed fields hide their remove controls', async (page) => {
    await open(/^Danke/);
    await sections.locator('summary').filter({ hasText: 'Download' }).click();
    for (const label of ['Vorschaubild entfernen', 'Einbettung entfernen']) {
      const button = page.getByText(label, { exact: true });
      await button.waitFor({ state: 'attached' });
      assert.equal(await button.isVisible(), false, label);
    }
  });
  await j.step('a normal page can duplicate a known section but not an unknown one', async (page) => {
    await open(/^Start/);
    await menu(rows.last()).click();
    assert.equal(await duplicate.count(), 0);
    await page.keyboard.press('Escape');
    await page.frameLocator('#ve-frame').locator('.ve-unknown-section').click();
    const toolbar = page.frameLocator('#ve-frame').locator('#ve-overlay .ve-section-bar');
    await toolbar.getByRole('button', { name: 'Entfernen' }).waitFor();
    assert.equal(await toolbar.getByRole('button', { name: 'Duplizieren' }).count(), 0);
    const count = await rows.count();
    await menu(rows.first()).click();
    await duplicate.click();
    await rows.nth(count).waitFor();
  });
  await j.step('a template with no fixed slots can duplicate only the allowed section', async () => {
    await open(/^Kontakt/);
    const allowed = rows.filter({ hasText: 'Erlaubt' });
    await menu(allowed).click();
    await duplicate.click();
    await allowed.nth(1).waitFor();
  });
} finally {
  paths.forEach((file, i) => fs.writeFileSync(path.join(j.run.site, file), originals[i]));
  j.git('commit', '-m', 'Restore the editor controls fixture', '--', ...paths);
  await j.done();
}
