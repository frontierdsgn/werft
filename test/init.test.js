// `werft init`: generated site skeleton, strict check/build pass, Cloudflare function, and
// the no-overwrite contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = path.join(root, 'bin/werft.js');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function runCli(args, cwd) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function linkWerft(siteDir) {
  fs.mkdirSync(path.join(siteDir, 'node_modules'), { recursive: true });
  fs.symlinkSync(root, path.join(siteDir, 'node_modules/werft'));
}

test('werft init creates a working site that passes werft check --strict, builds, and wires Cloudflare', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-init-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const site = path.join(tmp, 'site');

  const init = runCli(['init', site, '--project', 'meine-seite'], tmp);
  assert.equal(init.status, 0, init.stderr);
  assert.match(init.stdout, /Created 15 files/);
  assert.match(init.stdout, /meine-seite/);
  assert.match(init.stdout, /werft user add/);
  assert.match(init.stdout, /WERFT_SECRET/);
  assert.match(init.stdout, /werft-cms/);

  const expected = [
    'package.json',
    'werft.config.js',
    '.gitignore',
    'theme/index.js',
    'theme/static/style.css',
    'assets/img/beispiel.png',
    'content/pages/index.json',
    'content/pages/kontakt.json',
    'content/pages/404.json',
    'content/forms/kontakt.json',
    'content/settings/site.json',
    'content/settings/menus.json',
    'content/settings/redirects.json',
    'functions/api/werft/[[path]].js',
    '.github/workflows/gate.yml',
  ];
  for (const rel of expected) {
    assert.ok(fs.existsSync(path.join(site, rel)), `missing ${rel}`);
  }

  const sitePkg = JSON.parse(fs.readFileSync(path.join(site, 'package.json'), 'utf8'));
  assert.equal(sitePkg.name, 'meine-seite');
  assert.equal(sitePkg.type, 'module');
  assert.equal(sitePkg.scripts.dev, 'werft dev');
  assert.equal(sitePkg.scripts.build, 'werft build');
  assert.equal(sitePkg.scripts.gate, 'werft check');
  assert.equal(sitePkg.dependencies.werft, `npm:${pkg.name}@^${pkg.version}`);
  assert.match(sitePkg.devDependencies.wrangler, /^\^\d+\.\d+\.\d+$/);

  const workflow = fs.readFileSync(path.join(site, '.github/workflows/gate.yml'), 'utf8');
  assert.match(workflow, /npm run gate/);
  assert.match(workflow, /--project-name meine-seite/);

  linkWerft(site);

  // Strict check: zero errors and zero warnings (schema, links, alt texts, accessibility, headings).
  const check = runCli(['check', site, '--strict'], site);
  assert.equal(check.status, 0, `${check.stdout}\n${check.stderr}`);
  assert.match(check.stdout, /^0 errors, 0 warnings/m);

  // Full build and rendered output checks.
  const build = runCli(['build', site], site);
  assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`);

  const indexHtml = fs.readFileSync(path.join(site, '_site/index.html'), 'utf8');
  assert.match(indexHtml, /<html lang="de">/);
  assert.match(indexHtml, /<title>Start<\/title>/);
  assert.match(indexHtml, /href="style\.css\?v=[0-9a-f]+"/, 'ctx.asset() hashes the stylesheet');
  assert.match(indexHtml, /<nav aria-label="Hauptmenü">/, 'ctx.menu() renders the navigation');
  assert.match(indexHtml, /<img[^>]+src="assets\/img\/beispiel\.png"[^>]+alt="Neutrales Beispielbild"[^>]+width="800"[^>]+height="450"/, 'ctx.img() renders the example image');

  const contactHtml = fs.readFileSync(path.join(site, '_site/kontakt/index.html'), 'utf8');
  assert.match(contactHtml, /<form method="post" action="\/api\/werft\/forms\/kontakt"/);
  assert.match(contactHtml, /name="_gotcha"[^>]*hidden/);
  assert.match(contactHtml, /name="_lang"[^>]*value="de"/);

  const notFoundHtml = fs.readFileSync(path.join(site, '_site/404.html'), 'utf8');
  assert.match(notFoundHtml, /<base href="\/">/);
  assert.match(notFoundHtml, /name="robots" content="noindex"/);

  // Filling in organization settings produces JSON-LD via fields.organization() + ctx.head().
  const settingsPath = path.join(site, 'content/settings/site.json');
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  settings.organization = { type: 'Organization', name: 'Beispielbetrieb', city: 'Berlin' };
  fs.writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
  execFileSync(process.execPath, [cli, 'build', site], { cwd: site, encoding: 'utf8' });
  const withOrg = fs.readFileSync(path.join(site, '_site/index.html'), 'utf8');
  assert.match(withOrg, /<script type="application\/ld\+json">.*"@type":"Organization".*"name":"Beispielbetrieb"/);

  // The Cloudflare Pages function imports cleanly and exports onRequest.
  const fnModule = await import(pathToFileURL(path.join(site, 'functions/api/werft/[[path]].js')).href);
  assert.equal(typeof fnModule.onRequest, 'function');
});

test('werft init never overwrites existing files and is idempotent on re-run', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-init-no-overwrite-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const customConfig = '// custom config kept intact\nexport default { name: "Custom" };\n';
  const customPage = '{"title":"Eigen","status":"published","sections":[]}\n';
  fs.writeFileSync(path.join(tmp, 'werft.config.js'), customConfig);
  fs.mkdirSync(path.join(tmp, 'content/pages'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'content/pages/index.json'), customPage);

  const first = runCli(['init', tmp, '--project', 'kept-site'], tmp);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Created 13 files/);
  assert.match(first.stdout, /Skipped 2 existing files/);
  assert.equal(fs.readFileSync(path.join(tmp, 'werft.config.js'), 'utf8'), customConfig);
  assert.equal(fs.readFileSync(path.join(tmp, 'content/pages/index.json'), 'utf8'), customPage);
  assert.ok(fs.existsSync(path.join(tmp, 'package.json')));

  const before = new Map();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else before.set(path.relative(tmp, full), fs.readFileSync(full));
    }
  };
  walk(tmp);

  const second = runCli(['init', tmp, '--project', 'other-name'], tmp);
  assert.equal(second.status, 0, second.stderr);
  assert.doesNotMatch(second.stdout, /Created /);
  assert.match(second.stdout, /Skipped 15 existing files/);

  for (const [rel, content] of before) {
    assert.deepEqual(fs.readFileSync(path.join(tmp, rel)), content, `${rel} changed on second init`);
  }
});

test('werft init derives a default project name from the directory and rejects invalid --project values', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-init-name-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const dir = path.join(tmp, 'Neue Seite 01!');
  const ok = runCli(['init', dir], tmp);
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(ok.stdout.includes(`cd '${dir}' && npm install && npm run gate`), 'quotes target directory with spaces/shell characters');
  const sitePkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.equal(sitePkg.name, 'neue-seite-01');
  const workflow = fs.readFileSync(path.join(dir, '.github/workflows/gate.yml'), 'utf8');
  assert.match(workflow, /--project-name neue-seite-01/);

  const dash = runCli(['init', '-site'], tmp);
  assert.equal(dash.status, 0, dash.stderr);
  assert.ok(dash.stdout.includes('cd ./-site && npm install && npm run gate'), 'prefixes leading-dash relative directory with ./');
  const dashOnly = runCli(['init', '-'], tmp);
  assert.equal(dashOnly.status, 0, dashOnly.stderr);
  assert.ok(dashOnly.stdout.includes('cd ./- && npm install && npm run gate'), 'prefixes "-" directory with ./');

  const badDir = path.join(tmp, 'bad');
  for (const args of [['init', badDir, '--project', 'Bad Name!'], ['init', badDir, '--project']]) {
    const failed = runCli(args, tmp);
    assert.notEqual(failed.status, 0, `expected failure for ${args.join(' ')}`);
    assert.ok(!fs.existsSync(badDir), 'invalid --project must not create files');
  }
});

for (const command of ['dev', 'serve']) {
  test(`werft ${command} builds and serves from --out`, async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-serve-out-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const site = path.join(tmp, 'site');
    const init = runCli(['init', site, '--project', 'serve-out'], tmp);
    assert.equal(init.status, 0, init.stderr);
    linkWerft(site);
    execFileSync('git', ['init', '--quiet'], { cwd: site });

    const child = spawn(process.execPath, [cli, command, site, '--host', '127.0.0.1', '--port', '0', '--out', 'custom-build'], {
      cwd: tmp,
      env: { ...process.env, WERFT_SECRET: 'test-secret'.repeat(3) },
      stdio: ['ignore', 'pipe', 'inherit'],
      timeout: 15_000,
    });
    const closed = once(child, 'close');
    const lines = createInterface({ input: child.stdout });
    try {
      let url;
      for await (const line of lines) {
        url = line.match(/^Site:  (http:\/\/127\.0\.0\.1:\d+\/)$/)?.[1];
        if (url) break;
      }
      assert.ok(url, 'server did not print its listening URL');
      const html = fs.readFileSync(path.join(site, 'custom-build/index.html'), 'utf8');
      assert.match(html, /<title>Start<\/title>/);
      assert.ok(!fs.existsSync(path.join(site, '_site')));
      const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      assert.equal(response.status, 200);
      assert.match(await response.text(), /<title>Start<\/title>/);
    } finally {
      lines.close();
      child.kill();
      await closed;
    }
  });
}
