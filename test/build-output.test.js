import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../adapters/node.js';

const cli = fileURLToPath(new URL('../bin/werft.js', import.meta.url));

async function makeSite(t, location = 'project/site', output = '_site') {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'werft-output-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, location);
  const files = {
    'werft.config.js': `export default { theme: './theme/index.js', admin: false, output: ${JSON.stringify(output)} };`,
    'theme/index.js': 'export default { blocks: {}, renderPage: (page, ctx) => ctx.html`<html lang="de"><title>${page.title}</title></html>` };',
    'content/pages/index.json': '{"title":"Start","status":"published"}',
    'precious.txt': 'keep me',
  };
  for (const [file, contents] of Object.entries(files)) {
    const target = path.join(root, file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, contents);
  }
  return {
    temp, root,
    run: (command, ...args) => spawnSync(process.execPath, [cli, command, root, ...args], { encoding: 'utf8' }),
    async intact() {
      for (const [file, contents] of Object.entries(files)) {
        assert.equal(await fs.readFile(path.join(root, file), 'utf8'), contents);
      }
    },
  };
}

for (const [name, location, output, override, existing] of [
  ['site root from --out', 'project/site', '_site', '.'],
  ['site root from config', 'project/site', '.'],
  ['parent of the site', 'project/site', '_site', '..'],
  ['staging directory containing the site', 'project/build.next/site', '_site', '../../build'],
  ['backup directory containing the site', 'project/build.old/site', '_site', '../../build'],
  ['ancestor reached through a symlink', 'project/site', '_site', '../../alias/site'],
  ['content directory', 'project/site', '_site', 'content', 'content/pages/index.json'],
  ['content pages directory', 'project/site', '_site', 'content/pages', 'content/pages/index.json'],
  ['theme directory', 'project/site', 'theme', undefined, 'theme/index.js'],
  ['git directory', 'project/site', '_site', '.git', '.git/notes.txt'],
  ['user backup directory', 'project/site', '_site', undefined, '_site.old/notes.txt'],
  ['user staging directory', 'project/site', '_site', undefined, '_site.next/notes.txt'],
]) {
  test(`build refuses the ${name} before changing files`, async (t) => {
    const site = await makeSite(t, location, output);
    if (name.includes('symlink')) await fs.symlink('project', path.join(site.temp, 'alias'), 'junction');
    if (existing?.endsWith('/notes.txt')) {
      const file = path.join(site.root, existing);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, 'keep these notes');
    }
    const before = await fs.readdir(site.temp, { recursive: true });
    const result = site.run('build', ...(override ? ['--out', override] : []));
    assert.equal(result.status, 1, result.stderr || result.stdout);
    assert.match(result.stderr, existing ? /^werft: .* is not an empty folder or a werft build/ : /^werft: .* contains the site folder/);
    if (existing?.endsWith('/notes.txt')) {
      assert.equal(await fs.readFile(path.join(site.root, existing), 'utf8'), 'keep these notes');
    }
    await site.intact();
    assert.deepEqual((await fs.readdir(site.temp, { recursive: true })).sort(), before.sort());
  });
}

test('build accepts nested output and check uses temporary output', async (t) => {
  const site = await makeSite(t, 'project/site', '.');
  const build = site.run('build', '--out', 'dist/nested');
  assert.equal(build.status, 0, build.stderr);
  assert.match(await fs.readFile(path.join(site.root, 'dist/nested/index.html'), 'utf8'), /Start/);
  const check = site.run('check');
  assert.equal(check.status, 0, check.stderr || check.stdout);
  await site.intact();
});

test('serve and dev refuse to start with an unsafe output', async (t) => {
  const site = await makeSite(t, 'project/site', '.');
  const git = spawnSync('git', ['init', '--quiet', '-b', 'main'], { cwd: site.root });
  assert.equal(git.status, 0, git.stderr?.toString());
  for (const dev of [false, true]) {
    await assert.rejects(async () => {
      const instance = await serve({ dir: site.root, branch: 'main', dev, port: 0, secret: 'x'.repeat(32), log: () => {} });
      await instance.close();
    }, { code: 'WERFT_UNSAFE_OUTPUT' });
    await site.intact();
  }
});

test('build replaces its own output and clears its interrupted staging directory', async (t) => {
  const site = await makeSite(t);
  const next = path.join(site.root, '_site.next');
  await fs.mkdir(next);
  await fs.writeFile(path.join(next, '.werft-build-next'), '');
  await fs.writeFile(path.join(next, 'unfinished.txt'), 'partial build');
  for (let attempt = 0; attempt < 2; attempt++) {
    const build = site.run('build');
    assert.equal(build.status, 0, build.stderr);
  }
  await assert.rejects(fs.stat(next), { code: 'ENOENT' });
  const output = path.join(site.root, '_site');
  assert.match(await fs.readFile(path.join(output, 'index.html'), 'utf8'), /Start/);
  for (const name of ['unfinished.txt', '.werft-build-next']) {
    await assert.rejects(fs.stat(path.join(output, name)), { code: 'ENOENT' });
  }
  await site.intact();
});

test('publish refuses the source and folders without a build', async (t) => {
  const site = await makeSite(t, 'project/site', '.');
  for (const [args, error] of [
    [[], /^werft: .* contains the site folder/],
    [['--out', 'content'], /^werft: .* does not contain a werft build/],
  ]) {
    const result = site.run('publish', ...args);
    assert.equal(result.status, 1, result.stderr || result.stdout);
    assert.match(result.stderr, error);
  }
  await site.intact();
});

test('build and check reject entries with the same normalized output path', async (t) => {
  const { root, run } = await makeSite(t);
  await fs.writeFile(path.join(root, 'theme/index.js'), [
    'const render = (page, ctx) => ctx.html`<title>${page.title}</title>`;',
    'export default { blocks: {}, renderPage: render, renderPost: render,',
    '  postType: { name: "news", fields: [{ name: "title", widget: "string" }],',
    '    url: (post) => post.slug === "a" ? "news/same.html" : "news//same.html" } };',
  ].join('\n'));
  await fs.mkdir(path.join(root, 'content/news'));
  for (const slug of ['a', 'b']) await fs.writeFile(path.join(root, 'content/news', `${slug}.json`), '{"title":"News"}');
  for (const command of ['build', 'check']) {
    const result = run(command);
    assert.equal(result.status, 1, result.stdout || result.stderr);
    assert.match(result.stderr, /werft: the post "a" and the post "b" would both be written/);
  }
  await assert.rejects(fs.stat(path.join(root, '_site')), { code: 'ENOENT' });
});

test('build and check reject dot-only page slugs before writing output', async (t) => {
  const site = await makeSite(t);
  for (const slug of ['.', '..']) {
    const page = path.join(site.root, 'content/pages', `${slug}.json`);
    const source = '{"title":"Invalid","status":"published"}';
    await fs.writeFile(page, source);
    for (const command of ['build', 'check']) {
      const result = site.run(command);
      assert.equal(result.status, 1, result.stderr || result.stdout);
      assert.match(result.stderr, /werft: invalid slug/);
    }
    await assert.rejects(fs.stat(path.join(site.root, '_site')), { code: 'ENOENT' });
    assert.equal(await fs.readFile(page, 'utf8'), source);
    await site.intact();
    await fs.unlink(page);
  }
});
