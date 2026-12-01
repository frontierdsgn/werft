import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { journey, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'roles');
const theme = path.join(j.run.site, 'theme/index.js');
const originalTheme = fs.readFileSync(theme, 'utf8');
const posts = path.join(j.run.site, 'content/aktuelles');
const users = path.join(j.run.site, '.werft/users.json');
const originalUsers = fs.readFileSync(users);
const password = 'verify-post-role-password';
const identities = ['author', 'contributor'].map((role) => ({ role, email: `${role}@verify.test`, password }));
const wait = { timeout: 15000 };
const own = (role) => `Eigener Beitrag (${role})`;
const signOut = async () => {
  const nav = await sidebar(j.page);
  await nav.getByRole('button', { name: 'Abmelden', exact: true }).click();
  await j.page.getByRole('button', { name: 'Anmelden', exact: true }).waitFor(wait);
};

async function waitForAdmin() {
  const head = j.git('rev-parse', 'HEAD').trim();
  for (const deadline = Date.now() + wait.timeout; ; await new Promise((resolve) => setTimeout(resolve, 200))) {
    const build = await fetch(`${j.run.url}/_werft/build.json`).then((response) => response.json()).catch(() => null);
    if (build?.commit === head && (await fetch(`${j.run.url}/admin/werft/index.js`)).ok) return;
    assert.ok(Date.now() < deadline, 'the admin modules for the role fixture are not ready');
  }
}

// The journey controls when to reopen the editor after changing its fixture.
await j.page.addInitScript(() => document.addEventListener('werft:reload', (event) => event.preventDefault()));

try {
  fs.writeFileSync(theme, originalTheme.replace('  formFields: [', "  postType: { name: 'aktuelles', label: 'Aktuelles', fields: [string('title', 'Titel')] },\n  formFields: ["));
  fs.mkdirSync(posts, { recursive: true });
  for (const { role, email } of identities) {
    execFileSync(process.execPath, [path.join(j.run.checkout, 'bin/werft.js'), 'user', 'add', email, '--role', role, j.run.site],
      { env: { ...process.env, WERFT_PASSWORD: password }, stdio: 'pipe' });
    const post = `content/aktuelles/${role}.json`;
    fs.writeFileSync(path.join(j.run.site, post), JSON.stringify({ title: own(role), status: 'draft' }));
    j.git('add', post);
    j.git('-c', `user.email=${email}`, 'commit', '-qm', 'Add own post', '--', post);
  }
  j.git('add', 'theme/index.js', '.werft/users.json');
  j.git('commit', '-qm', 'Set up role fixture', '--', 'theme/index.js', '.werft/users.json');
  await waitForAdmin();

  for (const user of identities) {
    if (user.role !== 'author') await signOut();
    await j.signIn(user);
    await j.step(`${user.role} lands on their own editable post`, async (page) => {
      await page.getByRole('heading', { name: own(user.role), level: 1 }).waitFor(wait);
      assert.equal(await page.getByRole('textbox', { name: 'Titel', exact: true }).isEditable(), true);
    });
    const other = user.role === 'author' ? 'contributor' : 'author';
    for (const [hash, heading] of [[`post.aktuelles:${other}`, own(other)], ['page:kontakt', 'Kontakt']]) {
      await j.step(`${user.role} can only view ${heading}`, async (page) => {
        await page.evaluate((hash) => { location.hash = hash; }, hash);
        await page.getByRole('heading', { name: heading, level: 1 }).waitFor(wait);
        await page.getByText('Mit Ihrer Rolle können Sie diesen Inhalt nur ansehen.').waitFor(wait);
        assert.equal(await page.getByRole('main').getByRole('textbox').count(), 0);
        assert.equal(await page.getByText(/Frühere Versionen|Vorschau-Links|löschen …/).count(), 0);
        if (hash.startsWith('page:')) {
          await page.frameLocator('#ve-frame').locator('[data-werft-section]').first().click();
          assert.equal(await page.frameLocator('#ve-frame').locator('#ve-overlay .ve-section-bar').count(), 0);
        }
      });
    }
  }
  await j.step('a contributor following a media address sees the permission message', async (page) => {
    await page.evaluate(() => { location.hash = 'media'; });
    await page.getByText('Sie haben keine Berechtigung, Bilder und Dateien hochzuladen.').waitFor(wait);
    assert.equal(await page.locator('#ve-form input[type="file"]').count(), 0);
  });
  await signOut();
  const post = path.join(posts, 'contributor.json');
  fs.writeFileSync(post, JSON.stringify({ title: own('contributor'), status: 'published' }));
  j.git('commit', '-qm', 'Publish the contributor post', '--', 'content/aktuelles/contributor.json');
  await waitForAdmin();
  await j.signIn(identities[1]);
  await j.step('a contributor with no editable posts lands on Mein Konto', async (page) => {
    await page.getByRole('heading', { name: 'Mein Konto', level: 1 }).waitFor(wait);
    await page.evaluate(() => { location.hash = 'post.aktuelles:contributor'; });
    await page.getByRole('heading', { name: own('contributor'), level: 1 }).waitFor(wait);
    await page.getByText('Mit Ihrer Rolle können Sie diesen Inhalt nur ansehen.').waitFor(wait);
  });
  assert.deepEqual(j.errors, []);
} finally {
  fs.writeFileSync(theme, originalTheme);
  fs.writeFileSync(users, originalUsers);
  for (const { role } of identities) fs.rmSync(path.join(posts, `${role}.json`), { force: true });
  j.git('commit', '-qm', 'Restore the role fixture', '--', 'theme/index.js', '.werft/users.json', 'content/aktuelles');
  await j.done();
}
