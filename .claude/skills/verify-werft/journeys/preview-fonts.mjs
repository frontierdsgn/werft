// Feature preview links: a page behind a preview link and the thumbnails of "Abschnitt hinzufügen"
// show the site's own web font. Both stay in their sandbox, so the font arrives with CORS; nothing
// else of the site or the gateway is opened to other origins.
//   node journeys/preview-fonts.mjs <run-dir>
// The fixture's stylesheet gets a font and loses it again at the end.
import fs from 'node:fs';
import path from 'node:path';
import { journey, expect, sidebar, pane } from './lib.mjs';

const FONT = 'd09GRgABAAAAAAIwAAoAAAAAAxgAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAABPUy8yAAABZAAAACsAAABgQXxA2mNtYXAAAAGYAAAALgAAAPAAXwG8Z2x5ZgAAAdAAAAAfAAAALGmjaaJoZWFkAAAA9AAAADYAAAA2LmnmGWhoZWEAAAEsAAAAHQAAACQBBgDKaG10eAAAAZAAAAAGAAAABgDIAABsb2NhAAAByAAAAAYAAAAGABYAC21heHAAAAFMAAAAFgAAACAABAAGbmFtZQAAAfAAAAAtAAAAPACbXshwb3N0AAACIAAAAA8AAAAmAEgAAAABAAAAAQAA7DC1W18PPPUAAwBkAAAAAOdP1DYAAAAA50/UNwAAAAAAtABQAAAAAwACAAAAAAAAeJxjYGRgYAj4/wZIngBiEYYtDCARZMAIAGUvA88AAAB4nGNgZGBgYGJgYQDRIBYaAAABEgALAAB4nGNgZjjBOIGBlYGFgTBgRObYAwGQUmSoYwgACwQwiKCpV2BgAADIDAPWAADIAAAAAAAAeJxjYGBgYmBgYAZiESDJCKZZGO4AaRYgBPHr/v8HkopgkhEoBiKHLAQAtXgGGQAAAAAACwAWAAB4nGNgZACBLQwBDMwMDIamxqJbAgIYGLCKAgBymAYVAHicY2BgYGEwY2BkAAFGMA1hM4F5zAyMLJxAmgkIIWwQiyUsiCGMIQgAFkEBwgAAAHicY2BiwA9A8i4AAL4ASQA=';
const j = await journey(process.argv[2], 'preview-fonts');
const wait = { timeout: 15000 };
const css = path.join(j.run.site, 'theme/static/style.css');
const font = path.join(j.run.site, 'theme/static/fonts/marke.woff');
const original = fs.readFileSync(css, 'utf8');
const commit = (message) => { j.git('add', '-A', 'theme'); j.git('-c', 'user.name=verify', '-c', 'user.email=verify@verify.test', 'commit', '-q', '-m', message); };
const blocked = [];
const watch = (page) => page.on('requestfailed', (r) => { if (r.url().includes('/fonts/')) blocked.push(`${r.failure()?.errorText} ${r.url()}`); });

try {
  fs.mkdirSync(path.dirname(font), { recursive: true });
  fs.writeFileSync(font, Buffer.from(FONT, 'base64'));
  fs.writeFileSync(css, `@font-face{font-family:Marke;src:url(fonts/marke.woff) format("woff")}\nh1,h2{font-family:Marke,monospace}\n${original}`);
  commit('A web font');
  await j.built();
  watch(j.page);
  await j.signIn();
  await j.step('the thumbnails of "Abschnitt hinzufügen" load the font in their sandbox', async (page) => {
    await (await sidebar(page)).getByRole('button', { name: /^Start/ }).click();
    await page.getByRole('main').getByRole('button', { name: '+ Abschnitt hinzufügen' }).click();
    const thumbnail = await (await page.locator('#ve-sections iframe').first().elementHandle(wait)).contentFrame();
    await thumbnail.getByRole('heading', { name: 'Danke' }).waitFor(wait);
    const fonts = await thumbnail.evaluate(async () => { await document.fonts.ready; return [...document.fonts].map((f) => `${f.family} ${f.status}`); });
    expect(fonts.join() === 'Marke loaded', `fonts: ${fonts}`);
    expect(await page.locator('#ve-sections iframe').first().getAttribute('sandbox') === '', 'the thumbnail lost its sandbox');
    await page.keyboard.press('Escape');
  });
  await j.step('a preview link shows the page in the site\'s font, still sandboxed', async (page) => {
    await pane(page, 'Details');
    await page.getByRole('main').getByRole('button', { name: 'Vorschau-Links anzeigen' }).click();
    await page.getByRole('main').getByRole('button', { name: 'Link erstellen' }).click();
    const address = await page.getByRole('main').getByRole('textbox', { name: 'Vorschau-Link', exact: true }).first().inputValue(wait);
    const visitor = await (await page.context().browser().newContext()).newPage();
    watch(visitor);
    const response = await visitor.goto(address);
    const policy = await response.headerValue('content-security-policy');
    expect(/^sandbox /.test(policy) && !policy.includes('allow-same-origin'), `policy ${policy}`);
    const shown = await visitor.evaluate(async () => {
      await document.fonts.ready;
      let storage = 'open';
      try { localStorage.length; } catch { storage = 'closed'; }
      const other = async (url) => { try { await fetch(url); return 'read'; } catch { return 'refused'; } };
      return { origin: self.origin, storage, fonts: [...document.fonts].map((f) => `${f.family} ${f.status}`), api: await other('/api/werft/me'), page: await other('/') };
    });
    await visitor.screenshot({ path: path.join(j.dir, 'preview-link.png') });
    j.record('preview.json', { policy, ...shown });
    expect(shown.fonts.join() === 'Marke loaded', `fonts: ${shown.fonts}`);
    expect(shown.origin === 'null' && shown.storage === 'closed' && shown.api === 'refused' && shown.page === 'refused', JSON.stringify(shown));
    await visitor.context().close();
  });
  expect(blocked.length === 0, `fonts blocked: ${blocked.join(' | ')}`);
  expect(j.errors.length === 0, `browser errors: ${j.errors.join(' | ')}`);
} finally {
  fs.writeFileSync(css, original);
  fs.rmSync(path.dirname(font), { recursive: true, force: true });
  commit('No web font again');
  await j.done();
}
