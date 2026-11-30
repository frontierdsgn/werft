import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'form-email-only');
const file = 'content/forms/anfrage.json';
const original = j.git('show', `HEAD:${file}`);
const notice = 'team@verify.test';
const visitor = `visit-${Date.now().toString(36)}@verify.test`;
const message = 'Nachricht nur per E-Mail';
const tooMany = Array.from({ length: 21 }, (_, i) => `team-${i}@verify.test`).join(', ');
const update = (to) => {
  fs.writeFileSync(path.join(j.run.site, file), JSON.stringify({
    ...JSON.parse(original), store: false, notify: { to, confirm: true },
  }));
  j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-qm', 'Configure form delivery', '--', file);
};
const contact = `${j.run.url}/kontakt/`;
j.page.setDefaultTimeout(8000);
const waitForThanks = () => j.page.waitForURL(`${j.run.url}/danke/`);
async function submit(page) {
  await page.goto(contact);
  const form = page.getByRole('form', { name: 'Anfrage' });
  await form.getByLabel('E-Mail').fill(visitor);
  await form.getByLabel('Nachricht').fill(message);
  await form.getByRole('button', { name: 'Anfrage senden' }).click();
}
try {
  const { data: before } = await j.api('/api/werft/submissions');
  const submissions = before.forms.find((form) => form.slug === 'anfrage')?.submissions;
  const branchFiles = () => j.git('ls-tree', '-r', '--name-only', 'werft-submissions').trim().split('\n').filter(Boolean);
  const existing = new Set(j.git('branch', '--list', 'werft-submissions').trim() ? branchFiles() : []);
  update(tooMany);
  const head = j.git('rev-parse', 'HEAD').trim();
  for (const deadline = Date.now() + 15000; ; await new Promise((resolve) => setTimeout(resolve, 200))) {
    const response = await fetch(`${j.run.url}/_werft/build.json`);
    if (response.ok && (await response.json()).commit === head) break;
    expect(Date.now() < deadline, 'the site did not rebuild with the form fixture');
  }
  await j.step('delivery rejection keeps the visitor’s fields', async (page) => {
    const rejected = page.waitForResponse((r) => r.url().endsWith('/api/werft/forms/anfrage') && r.status() === 502);
    await submit(page);
    await rejected;
    await page.getByText(/Ihre Nachricht konnte nicht per E-Mail gesendet werden/).waitFor();
    expect(await page.locator('textarea[name=nachricht]').inputValue() === message, 'the message was lost');
    expect(await page.locator('textarea[name=email]').inputValue() === visitor, 'the address was lost');
  });
  update(notice);
  const main = j.git('rev-parse', 'main');
  await j.step('retry sends the message and reaches the thank-you page', async (page) => {
    await page.getByRole('button', { name: 'Erneut senden' }).click();
    await waitForThanks();
  });
  await j.step('the same address sends twice and receives one confirmation', async (page) => {
    await submit(page);
    await waitForThanks();
    const log = fs.readFileSync(j.run.log, 'utf8');
    const team = log.split('\n').filter((line) => line.startsWith(`E-Mail an ${notice} (Antwort an ${visitor})`));
    expect(team.length === 2, 'the team did not get both messages');
    expect(log.split('\n').filter((line) => line.startsWith(`E-Mail an ${visitor}:`)).length === 1, 'confirmation sent more or less than once');
    expect(log.includes(`nachricht: ${message}`), 'the team message lacks the submitted text');
  });
  await j.signIn(j.run.editor);
  await j.step('the editor sees no submission and git holds a confirmation marker', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Einsendungen/ }).click();
    const { data } = await j.api('/api/werft/submissions');
    expect(JSON.stringify(data.forms.find((form) => form.slug === 'anfrage')?.submissions) === JSON.stringify(submissions), 'the editor received a submission record');
    const files = branchFiles().filter((file) => !existing.has(file)).join('\n');
    expect(/^\.werft\/confirmations\/\d{4}-\d{2}-\d{2}\/[a-f0-9]{64}$/.test(files), 'files other than the confirmation marker exist');
    expect(j.git('show', `werft-submissions:${files}`) === '', 'the marker contains text');
    expect(j.git('rev-parse', 'main') === main, 'the submission changed the site');
    j.record('confirmation-tree.txt', files);
  });
  expect(j.errors.length === 0, j.errors.join(' | '));
} finally {
  fs.writeFileSync(path.join(j.run.site, file), original);
  j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-qm', 'Restore verification form', '--', file);
  await j.done();
}
