import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { journey, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'editor-save-errors');
const save = (page) => page.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
const title = (page) => page.getByRole('main').getByRole('textbox', { name: 'Titel', exact: true });
const status = (text) => j.page.getByRole('status').getByText(text, { exact: true }).waitFor({ timeout: 5000 });
const contents = '**/api/werft/**/contents';

const file = 'content/pages/index.json';
const filename = path.join(j.run.site, file);
const original = fs.readFileSync(filename, 'utf8');
try {
  await j.signIn();
  await j.step('a real save conflict explains how to reload and recover the draft', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    await title(page).fill('Mein Entwurf');
    const stored = JSON.parse(original);
    fs.writeFileSync(filename, JSON.stringify({ ...stored, title: 'Zwischenzeitlich gespeichert' }));
    j.git('add', file);
    j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-m', 'Save the page elsewhere');

    await save(page);
    await status('Jemand anderes hat die Seite geändert. Laden Sie die Seite neu. Ihre Änderungen bleiben als Entwurf erhalten.');
    assert.ok(j.failed.some((response) => response.startsWith('409 POST')));
    const conflict = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Jemand anderes hat auch gespeichert' }) });
    await conflict.getByRole('button', { name: 'Später', exact: true }).click({ timeout: 5000 });
    await conflict.waitFor({ state: 'hidden' });
    assert.equal(await title(page).inputValue(), 'Mein Entwurf');
    await page.reload();
    const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: 'Nicht gespeicherte Änderungen' }) });
    await dialog.getByRole('button', { name: 'Wiederherstellen', exact: true }).click({ timeout: 5000 });
    await dialog.waitFor({ state: 'hidden' });
    await status('Änderungen wiederhergestellt. Prüfen Sie sie und klicken Sie dann auf „Speichern“.');
    assert.equal(await title(page).inputValue(), 'Mein Entwurf');
  });
  await j.step('a lost connection gets a German message', async (page) => {
    await page.route(contents, (route) => route.abort('internetdisconnected'), { times: 1 });
    await save(page);
    await status('Die Verbindung ist unterbrochen. Prüfen Sie Ihre Internetverbindung und versuchen Sie es erneut.');
  });
  await j.step('an HTML response from a failing proxy gets a German message', async (page) => {
    await page.route(contents, (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad Gateway</h1>' }), { times: 1 });
    await save(page);
    await status('Die Website konnte Ihre Änderungen gerade nicht speichern. Versuchen Sie es später erneut.');
  });
  await j.step('the draft can still be saved after the connection recovers', async (page) => {
    await save(page);
    await page.locator('#ve-top .ve-state').filter({ hasText: 'Alles gespeichert' }).waitFor({ timeout: 10000 });
    assert.equal(JSON.parse(j.git('show', 'HEAD:content/pages/index.json')).title, 'Mein Entwurf');
  });
} finally {
  if (fs.readFileSync(filename, 'utf8') !== original) {
    fs.writeFileSync(filename, original);
    j.git('commit', '-m', 'Restore the Start fixture', '--', file);
  }
  await j.done();
}
