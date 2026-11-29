import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildToDisk } from '../lib/node.js';

test('site support and theme guides reach the built editor', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'werft-help-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'theme'));
  await writeFile(path.join(root, 'werft.config.js'), `export default {
    theme: './theme/index.js',
    support: { name: ' Team ', email: 'help@example.test', phone: '+49 (30) 123', url: 'https://example.test/help', hours: '9–12' },
  };`);
  await writeFile(path.join(root, 'theme/index.js'), `export default {
    renderPage: (page, ctx) => ctx.html\`<title>\${page.title}</title>\`,
    help: [{ title: 'Opening hours', text: 'Choose a day.' }, { title: 'Incomplete' }],
  };`);

  const { outDir } = await buildToDisk(root);
  const admin = pathToFileURL(path.join(outDir, 'admin') + '/');
  const { loadSite } = await import(new URL('session.js', admin));
  const { helpContent } = await import(new URL('help.js', admin));
  const { setLocale } = await import(new URL('i18n.js', admin));
  const { site, theme } = await loadSite();
  const { contact, guide } = helpContent(site, theme);
  assert.deepEqual(contact, [
    { label: 'Team' },
    { label: 'help@example.test', href: 'mailto:help@example.test' },
    { label: '+49 (30) 123', href: 'tel:+4930123' },
    { label: 'https://example.test/help', href: 'https://example.test/help' },
    { label: '9–12' },
  ]);
  assert.equal(guide.length, 7);
  assert.equal(guide[0].title, 'Einen Text ändern');
  assert.deepEqual(guide.at(-1), { title: 'Opening hours', text: 'Choose a day.' });
  setLocale('en');
  assert.equal(helpContent(site, theme).guide[0].title, 'Change text');

  assert.deepEqual(helpContent({}, {}).contact, []);
  assert.equal(helpContent({}, {}).guide.length, 6);
  assert.deepEqual(helpContent({ support: { url: 'javascript:alert(1)' } }, {}).contact,
    [{ label: 'javascript:alert(1)', href: '' }]);
});
