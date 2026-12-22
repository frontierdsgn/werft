import fs from 'node:fs/promises';
import path from 'node:path';
import { journey, expect, sidebar as openSidebar } from './lib.mjs';

// The theme opens the phone number and the main menu to editors and keeps a tracking code for
// administrators; the administrator sets the code, the editor changes phone and menu and is refused
// the code.
const j = await journey(process.argv[2], 'editor-settings');
const theme = path.join(j.run.site, 'theme/index.js');
const wait = { timeout: 15000 };
const stamp = Date.now().toString(36);
const phone = `030 ${stamp}`;
const commits = () => Number(j.git('rev-list', '--count', 'main').trim());
const sidebar = () => openSidebar(j.page);
const form = () => j.page.getByRole('main');
// Saves and waits for the commit.
const save = async (page) => {
  const before = commits();
  await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Speichern (Strg+S)' }).click();
  await page.getByRole('status').filter({ hasText: 'Gespeichert' }).first().waitFor(wait);
  for (let i = 0; i < 50 && commits() === before; i++) await new Promise((resolve) => setTimeout(resolve, 200));
  expect(commits() > before, 'the save should be committed');
};

try {
  await j.step('the theme opens phone and main menu to editors', async (page) => {
    const original = await fs.readFile(theme, 'utf8');
    if (!original.includes("edit: 'editor'")) {
      await fs.writeFile(theme, original
        .replace("menus: { main: 'Hauptmenü' },", "menus: { main: { label: 'Hauptmenü', edit: 'editor' } },\n  settingsFields: [string('phone', 'Telefon', { edit: 'editor' }), string('tracking', 'Statistik-Code', { show: 'administrator' })],")
        .replace('</main></body>', '</main><footer>Telefon: ${ctx.settings.phone ?? \'\'}</footer></body>'));
      j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-q', '-m', 'Theme opens settings to editors', '--', 'theme/index.js');
    }
    await page.goto(j.run.url);
    await page.getByText('Telefon:').waitFor(wait);
  });

  await j.signIn();
  await j.step('administrator sees every setting and sets the tracking code', async (page) => {
    await (await sidebar()).getByRole('button', { name: /^Website-Einstellungen/ }).click();
    await form().getByLabel('Name der Website').waitFor(wait);
    await form().getByLabel('Statistik-Code').fill(`T-${stamp}`);
    await save(page);
    expect(j.git('log', '-1', '--format=%ae').trim() === j.run.admin.email, 'the save should be the administrator’s commit');
  });
  await j.step('sign out', async (page) => {
    await (await sidebar()).getByRole('button', { name: 'Abmelden' }).click();
    await page.getByRole('button', { name: 'Anmelden' }).waitFor(wait);
  });

  await j.signIn(j.run.editor);
  await j.step('editor sees only the phone number in the site settings', async (page) => {
    await (await sidebar()).getByRole('button', { name: /^Website-Einstellungen/ }).click();
    await form().getByLabel('Telefon').waitFor(wait);
    expect(await form().getByLabel('Statistik-Code').count() === 0, 'the tracking code should be hidden from editors');
    expect(await form().getByLabel('Name der Website').count() === 0, 'werft’s own settings should be hidden from editors');
    expect(await (await sidebar()).getByRole('button', { name: /^Benutzer/ }).count() === 0, 'editors should not see users');
    await page.keyboard.press('Escape');
    await form().getByLabel('Telefon').fill(phone);
    await save(page);
    expect(j.git('log', '-1', '--format=%ae').trim() === j.run.editor.email, 'the save should be the editor’s commit');
    const stored = JSON.parse(j.git('show', 'main:content/settings/site.json'));
    j.record('site.json', stored);
    expect(stored.phone === phone && stored.tracking === `T-${stamp}` && stored.title === 'Verify Site', 'the phone should change and everything else stay');
  });
  await j.step('editor changes the main menu', async (page) => {
    await (await sidebar()).getByRole('button', { name: /^Menüs/ }).click();
    const entry = form().getByRole('group', { name: 'Einträge' }).getByRole('group').filter({ hasText: /Kontakt/ });
    await entry.getByText(/Kontakt/).first().click();
    await entry.getByLabel('Text').fill(`Kontakt ${stamp}`);
    await save(page);
    const menus = JSON.parse(j.git('show', 'main:content/settings/menus.json'));
    j.record('menus.json', menus);
    expect(menus.main.items.some((i) => i.label === `Kontakt ${stamp}`), 'the menu entry should be saved');
  });
  await j.step('on the page the editor can click the phone number and the menu', async (page) => {
    // Settings and menus have no page of their own; a page shows them, editable in place.
    await (await sidebar()).getByRole('button', { name: /^Start/ }).click();
    const frame = page.frameLocator('#ve-frame');
    await frame.locator('footer [data-werft-field][contenteditable]').filter({ hasText: phone }).waitFor(wait);
    await frame.locator('nav [data-werft-field][contenteditable]').filter({ hasText: `Kontakt ${stamp}` }).waitFor(wait);
  });
  await j.step('the public page shows the editor’s changes', async (page) => {
    await page.goto(j.run.url);
    await page.getByText(`Telefon: ${phone}`).waitFor(wait);
    await page.getByRole('link', { name: `Kontakt ${stamp}` }).waitFor(wait);
  });
  await j.step('the gateway refuses the editor the tracking code and redirects', async () => {
    const before = commits();
    const at = (p) => j.git('rev-parse', `main:${p}`).trim();
    const site = JSON.parse(j.git('show', 'main:content/settings/site.json'));
    const body = (p, value) => ({ branch: 'main', message: 'x', files: [{ operation: 'update', path: p, sha: at(p), content: Buffer.from(`${JSON.stringify(value)}\n`).toString('base64') }] });
    const tracking = await j.api('/api/werft/api/v1/repos/werft/site/contents', { method: 'POST', as: j.run.editor, headers: { 'accept-language': 'de' }, body: body('content/settings/site.json', { ...site, tracking: 'X' }) });
    const redirects = await j.api('/api/werft/api/v1/repos/werft/site/contents', { method: 'POST', as: j.run.editor, headers: { 'accept-language': 'de' }, body: body('content/settings/redirects.json', { redirects: [] }) });
    j.record('refusals.json', { tracking, redirects });
    expect(tracking.status === 403 && tracking.data.message === 'Nur Administratoren dürfen „Statistik-Code“ ändern.', `tracking: ${JSON.stringify(tracking)}`);
    expect(redirects.status === 403, `redirects: ${JSON.stringify(redirects)}`);
    expect(commits() === before, 'nothing should be committed');
    j.record('git-log.txt', j.git('log', '-6', '--format=%h %ae %s'));
  });
} finally { await j.done(); }
