import fs from 'node:fs/promises';
import path from 'node:path';
import { journey, expect, sidebar } from './lib.mjs';

// The theme offers an announcement near the top of the site; an editor fills it in, switches it on,
// off and on again. Off, the public page is what it was before, and the content stays stored.
const j = await journey(process.argv[2], 'announcement');
const wait = { timeout: 15000 };
j.page.setDefaultTimeout(wait.timeout);
const heading = `Sommerfest ${Date.now().toString(36)}`;
const form = () => j.page.getByRole('main');
const group = () => form().getByRole('group', { name: 'Ankündigung oben auf der Website' });
const show = () => group().getByLabel('Ankündigung anzeigen');
const stored = () => JSON.parse(j.git('show', 'main:content/settings/site.json'));
// Without the reload script of `werft dev`, which names each build.
const publicPage = async () => (await (await fetch(`${j.run.url}/`)).text()).replace(/<script defer src="\/_werft\/dev\/client\.js"[^>]*><\/script>/, '');
const openSettings = async (page) => {
  await (await sidebar(page)).getByRole('button', { name: /^Website-Einstellungen/ }).click();
  await show().waitFor(wait);
};
const save = async (page) => {
  const before = j.git('rev-parse', 'main');
  await page.getByRole('toolbar', { name: 'Editor' }).getByRole('button', { name: 'Speichern (Strg+S)' }).click();
  for (let i = 0; i < 75 && j.git('rev-parse', 'main') === before; i++) await new Promise((resolve) => setTimeout(resolve, 200));
  expect(j.git('rev-parse', 'main') !== before, 'the save should be committed');
  await j.built();
};

try {
  let empty;
  await j.step('the theme offers an announcement', async () => {
    const at = (p) => path.join(j.run.site, p);
    const original = await fs.readFile(at('theme/index.js'), 'utf8');
    if (!original.includes('fields.announcement')) {
      await fs.writeFile(at('theme/index.js'), original
        .replace('  staticDir:', "  settingsFields: [fields.announcement({ edit: 'editor', templates: ['Eins', 'Zwei', 'Drei', 'Vier', 'Fünf'].map((label, i) => ({ id: `t${i + 1}`, label })) })],\n  staticDir:")
        .replace('</nav><main>', '</nav>${ctx.announcement()}<main>'));
      const readme = await fs.readFile(new URL('../../../../README.md', import.meta.url), 'utf8');
      const style = readme.match(/```css\n(\.werft-announcement[\s\S]*?)```/)[1];
      await fs.appendFile(at('theme/static/style.css'), `${style}.werft-announcement{background:#fff3c4}\n`);
      await fs.mkdir(at('assets/img'), { recursive: true });
      const png = await j.page.evaluate(() => {
        const canvas = Object.assign(document.createElement('canvas'), { width: 800, height: 400 });
        const draw = canvas.getContext('2d');
        draw.fillStyle = '#d9a521'; draw.fillRect(0, 0, 800, 400);
        return canvas.toDataURL('image/png').split(',')[1];
      });
      await fs.writeFile(at('assets/img/hinweis.png'), Buffer.from(png, 'base64'));
      j.git('add', 'theme', 'assets/img/hinweis.png');
      j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-q', '-m', 'Theme offers an announcement');
    }
    await j.built();
    empty = await publicPage();
    expect(!empty.includes('werft-announcement'), 'nothing should show before it is switched on');
  });

  await j.signIn(j.run.editor);
  await j.step('the announcement is off at first', async (page) => {
    await openSettings(page);
    expect(!(await show().isChecked()), 'the box should be unticked');
    if (!stored().announcement) expect(await group().getByLabel('Darstellung').inputValue() === 't1', 'the first template should be chosen');
  });
  await j.step('the editor fills it in and switches it on', async (page) => {
    await group().getByLabel('Titel').fill(heading);
    await group().getByLabel('Datum, Uhrzeit oder Ort').fill('Sonntag, 14. Juni, 15 Uhr');
    await group().getByRole('button', { name: /^Bild (auswählen|wählen|ändern)/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: /hinweis\.png/ }).first().click();
    await group().getByLabel('Alternativtext').fill('Gelbes Logo');
    const link = group().getByRole('group', { name: 'Link', exact: true });
    await link.getByLabel('Text').fill('Zum Kontakt');
    await link.getByLabel('Adresse').fill('kontakt.html');
    await group().getByLabel('Darstellung').selectOption({ label: 'Fünf' });
    await show().check();
    await show().scrollIntoViewIfNeeded();
    await group().screenshot({ path: path.join(j.dir, 'editor.png') });
    await save(page);
    expect(j.git('log', '-1', '--format=%ae').trim() === j.run.editor.email, 'the save should be the editor’s commit');
    j.record('site-on.json', stored());
    expect((await publicPage()).includes('data-template="t5"'), 'the page should name the chosen template');
    expect(stored().announcement.enabled === true && stored().announcement.template === 't5' && stored().title === 'Verify Site', 'on, and everything else unchanged');
  });
  await j.step('the public page shows it on a phone and on a desktop', async () => {
    const visitor = await j.page.context().newPage();
    for (const [name, width, height] of [['mobile', 390, 844], ['desktop', 1440, 900]]) {
      await visitor.setViewportSize({ width, height });
      await visitor.goto(j.run.url);
      const notice = visitor.getByRole('complementary', { name: heading });
      await notice.getByRole('img', { name: 'Gelbes Logo' }).waitFor(wait);
      const box = await notice.boundingBox();
      expect(box.y + box.height <= (await visitor.getByRole('main').boundingBox()).y + 1, `${name}: above the content`);
      expect(await visitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: no sideways scrolling`);
      await visitor.screenshot({ path: path.join(j.dir, `${name}.png`) });
    }
    for (const from of ['', 'danke/']) {
      await visitor.goto(`${j.run.url}/${from}`);
      await visitor.getByRole('link', { name: 'Zum Kontakt' }).click();
      expect(new URL(visitor.url()).pathname === '/kontakt/', `the link from /${from} should lead to Kontakt`);
    }
    await visitor.close();
  });
  await j.step('on the page the heading can be edited in place', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    await page.frameLocator('#ve-frame').locator('.werft-announcement [data-werft-field][contenteditable]').filter({ hasText: heading }).waitFor(wait);
  });
  await j.step('the editor switches it off', async (page) => {
    await openSettings(page);
    await show().uncheck();
    await save(page);
    const { announcement } = stored();
    j.record('site-off.json', stored());
    expect(announcement.enabled === false && announcement.heading === heading && announcement.image.alt === 'Gelbes Logo', 'off, with its content kept');
    expect(await publicPage() === empty, 'the public page should be what it was before the announcement');
  });
  await j.step('the editor switches it on again without typing', async (page) => {
    await show().check();
    await save(page);
    expect((await publicPage()).includes(heading), 'the announcement should be back');
    await show().uncheck();
    await save(page);
    j.record('git-log.txt', j.git('log', '-5', '--format=%h %ae %s'));
  });
} finally { await j.done(); }
