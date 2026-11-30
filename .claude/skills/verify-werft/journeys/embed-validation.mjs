import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { journey, sidebar } from './lib.mjs';

const j = await journey(process.argv[2], 'embed-validation');
const save = (page) => page.getByRole('button', { name: 'Speichern (Strg+S)' }).click();
const video = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const file = 'content/pages/videos.json';
const fixture = path.join(j.run.site, file);
try {
  await fs.writeFile(fixture, JSON.stringify({ title: 'Videos', status: 'draft', sections: [{ type: 'video' }] }));
  j.git('add', file);
  j.git('commit', '-m', 'Add the video fixture', '--', file);
  await j.signIn();
  await j.step('saving opens the collapsed section and focuses the required embed', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Videos/ }).click();
    const required = page.getByRole('textbox', { name: 'Hauptvideo' });
    const section = page.locator('details.ve-list-item').filter({ hasText: 'Video' });
    if (await section.getAttribute('open') !== null) await section.locator('summary').click();
    await page.getByRole('textbox', { name: 'Titel', exact: true }).fill('Videos bearbeiten');
    await save(page);
    await required.waitFor({ timeout: 5000 });
    assert.equal(await required.getAttribute('aria-required'), 'true');
    assert.equal(await required.getAttribute('aria-invalid'), 'true');
    assert.ok(await required.evaluate((input) => input === document.activeElement));
    await required.fill(video);
  });
  await j.step('saving blocks an optional embed with a rejected address', async (page) => {
    const optional = page.getByRole('textbox', { name: 'Weiteres Video' });
    const rejected = 'https://example.org/video';
    const before = j.git('rev-parse', 'HEAD');
    await optional.fill(rejected);
    await page.getByText(/^Dieser Anbieter ist hier nicht erlaubt\. Erlaubt:/).waitFor();
    await save(page);
    await page.getByRole('status').filter({ hasText: 'Dieser Anbieter ist hier nicht erlaubt' }).waitFor({ timeout: 5000 });
    assert.equal(await optional.inputValue(), rejected);
    assert.ok(await optional.evaluate((input) => input === document.activeElement));
    assert.equal(j.git('rev-parse', 'HEAD'), before);
    await optional.fill(video);
    await save(page);
    await page.getByText('Alles gespeichert').waitFor();
    const stored = JSON.parse(j.git('show', `HEAD:${file}`)).sections[0];
    assert.equal(stored.optional_video.provider, 'youtube');
    assert.ok(stored.optional_video.url);
  });
  assert.deepEqual(j.errors, []);
} finally {
  j.git('rm', '--', file);
  j.git('commit', '-m', 'Remove the video fixture', '--', file);
  await j.done();
}
