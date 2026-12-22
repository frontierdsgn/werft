// Feature form-submission: "Einsendungen" is offered while a form takes submissions or some are
// kept, and not on a site whose forms all post elsewhere. What was received before stays in reach.
//   node journeys/submissions-offered.mjs <run-dir>
// The form Anfrage stops taking submissions and takes them again at the end.
import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar, collection } from './lib.mjs';

const j = await journey(process.argv[2], 'submissions-offered');
const stamp = Date.now().toString(36);
const wait = { timeout: 10000 };
const main = j.page.getByRole('main');
const file = path.join(j.run.site, 'content/forms/anfrage.json');
const original = fs.readFileSync(file, 'utf8');
const commit = async (message, text) => {
  fs.writeFileSync(file, text);
  j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-qm', message, '--', 'content/forms/anfrage.json');
  await j.built();
};
// The editor reads the submissions after it started.
const load = async (address = '') => {
  const read = j.page.waitForResponse((r) => r.url().endsWith('/api/werft/submissions'), wait);
  await j.page.goto('about:blank');
  await j.page.goto(`${j.run.url}/admin/${address}`);
  expect((await read).status() === 200, 'the submissions were not read');
  await j.page.locator('#ve-app:not([hidden])').waitFor(wait);
  await j.page.waitForTimeout(300);
};
const inMenu = async () => { const n = await (await sidebar(j.page)).getByRole('button', { name: /^Einsendungen/ }).count(); await j.page.keyboard.press('Escape'); return n === 1; };
const onForm = async (name) => {
  await (await collection(j.page, 'Formulare')).getByRole('button', { name }).click();
  await main.getByRole('heading', { name, level: 1 }).waitFor(wait);
  return await main.getByRole('button', { name: 'Einsendungen', exact: true }).count() === 1;
};
const seen = [];
const look = async (state) => { const now = { state, menu: await inMenu(), anfrage: await onForm(/^Anfrage/), newsletter: await onForm(/^Newsletter/) }; seen.push(now); return JSON.stringify([now.menu, now.anfrage, now.newsletter]); };
const kept = async () => (await j.api('/api/werft/submissions')).data.forms.flatMap((form) => form.submissions.map((s) => s.id));

try {
  await j.signIn();
  const earlier = await kept();
  if (earlier.length) await j.api('/api/werft/submissions', { method: 'POST', body: { delete: earlier } });
  await j.step('a form that takes submissions offers them, one that posts elsewhere does not', async () => {
    await load();
    expect(await look('receiving') === '[true,true,false]', JSON.stringify(seen));
  });
  await j.step('no form takes any and none are kept: not offered, the address still opens', async () => {
    await commit('Anfrage posts elsewhere', JSON.stringify({ ...JSON.parse(original), receive: false }));
    await load();
    expect(await look('none') === '[false,false,false]', JSON.stringify(seen));
    await load('#submissions');
    await main.getByRole('heading', { name: 'Einsendungen', level: 1 }).waitFor(wait);
  });
  await j.step('kept from before: offered, readable and deletable', async (page) => {
    await commit('Anfrage takes submissions', original);
    const sent = await fetch(`${j.run.url}/api/werft/forms/anfrage`, { method: 'POST', redirect: 'manual', body: new URLSearchParams({ email: `alt-${stamp}@verify.test`, nachricht: stamp, _redirect: '/danke/' }) });
    expect(sent.status === 303, `the form answered ${sent.status}`);
    await commit('Anfrage posts elsewhere again', JSON.stringify({ ...JSON.parse(original), receive: false }));
    await load();
    expect(await look('kept') === '[true,true,false]', JSON.stringify(seen));
    await (await sidebar(page)).getByRole('button', { name: /^Einsendungen/ }).click();
    await main.getByText(`alt-${stamp}@verify.test`).waitFor(wait);
    await main.getByRole('button', { name: /löschen/i }).first().click();
    await page.getByRole('dialog').getByRole('button', { name: 'Löschen', exact: true }).click();
    await main.getByText(`alt-${stamp}@verify.test`).waitFor({ ...wait, state: 'detached' });
    expect((await kept()).length === 0, 'the submission is still kept');
  });
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
} finally {
  j.record('offered.json', seen);
  await commit('Anfrage as before', original).catch((error) => console.error(error.message));
  await j.done();
}
