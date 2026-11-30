import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { journey } from './lib.mjs';

const j = await journey(process.argv[2], 'editor-controls');
const sections = j.page.getByRole('group', { name: 'Abschnitte' });
const add = sections.getByText('+ Abschnitt hinzufügen', { exact: true });
const duplicate = sections.getByRole('button', { name: /^Duplizieren:/ });
const open = (name) => j.page.getByRole('navigation').getByRole('button', { name }).click();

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
  await j.step('a normal page can duplicate a known section but not an unknown one', async () => {
    await open(/^Start/);
    assert.deepEqual(await duplicate.evaluateAll((buttons) => buttons.map((b) => b.getAttribute('aria-label'))), ['Duplizieren: Text Willkommen']);
    await duplicate.click();
    assert.equal(await duplicate.count(), 2);
  });
  await j.step('a template with no fixed slots can duplicate only the allowed section', async () => {
    await open(/^Kontakt/);
    assert.deepEqual(await duplicate.evaluateAll((buttons) => buttons.map((b) => b.getAttribute('aria-label'))), ['Duplizieren: Text Erlaubt']);
    await duplicate.click();
    assert.equal(await duplicate.count(), 2);
  });
} finally { await j.done(); }
