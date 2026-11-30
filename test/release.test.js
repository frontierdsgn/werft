// `npm run update-sites` (scripts/release.js) against a site in a local bare repository. git and the
// site's own gate run for real; npm install, the builds, smoke check and gh are stand-ins.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, updateSite, updateSites } from '../scripts/release.js';

// git and npm in this process use this identity and no system or user configuration, cache or logs.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-sites-home-'));
after(() => fs.rmSync(home, { recursive: true, force: true }));
for (const name of Object.keys(process.env)) if (/^npm_config_/i.test(name)) delete process.env[name];
Object.assign(process.env, {
  HOME: home,
  GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@test', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@test',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull,
  npm_config_userconfig: path.join(home, '.npmrc'), npm_config_globalconfig: path.join(home, 'npmrc'),
  npm_config_cache: path.join(home, '.npm'), npm_config_update_notifier: 'false',
});

const REPO = 'frontierdsgn/site';

// A site in a bare repository at <root>/frontierdsgn/site.git.
function fixtureSite(t, scripts, tag = 'v0.1.0', werft = `github:frontierdsgn/werft#${tag}`) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'werft-sites-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const remote = path.join(root, `${REPO}.git`);
  const work = path.join(root, 'work');
  run('git', ['init', '--quiet', '--bare', '-b', 'main', remote]);
  run('git', ['clone', '--quiet', remote, work]);
  const pkg = { name: 'site', private: true, type: 'module', scripts, dependencies: { werft } };
  fs.writeFileSync(path.join(work, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  fs.writeFileSync(path.join(work, 'package-lock.json'), `${JSON.stringify({ werft: tag })}\n`);
  run('git', ['-C', work, 'add', '.']);
  run('git', ['-C', work, 'commit', '--quiet', '-m', `Site: werft ${tag}`]);
  run('git', ['-C', work, 'push', '--quiet', 'origin', 'HEAD:main']);
  const head = () => run('git', ['-C', remote, 'rev-parse', 'main']);
  return { root, remote, head };
}

// Clones from the bare repository instead of GitHub and runs `npm run` for real. gh answers with
// `checks`, one list of `gate` check runs per poll (the last one repeats), and merges a pull request
// by moving the bare repository's main to the pull request's head.
function exec(root, { runs = [], checks = [[]], open = [], changelog, changeBuild = false, smokeFailure } = {}) {
  const calls = [];
  const remote = path.join(root, `${REPO}.git`);
  let poll = 0;
  const fn = (cmd, args, opts = {}) => {
    calls.push([cmd, ...args].join(' '));
    if (cmd === 'git') return run(cmd, args.map((a) => a.replace('https://github.com/', `${root}/`)), opts);
    if (cmd === 'npm' && args[0] === 'run') return run(cmd, args, opts);
    if (cmd === 'npm' && args[0] === 'ci') return '';
    if (cmd === 'npm' && args[0] === 'install') {
      // Like npm: only `werft@<spec>` keeps the dependency's name (the package is
      // @frontierdsgn/werft), a range installs the newest matching version (here one patch above
      // its base) and an exact version is saved with the save prefix, `^` unless given.
      let spec = args.at(-1).replace(/^werft@/, '');
      if (spec === args.at(-1)) throw new Error(`npm install without the name werft: ${args.join(' ')}`);
      const npm = /^(npm:@frontierdsgn\/werft@)([~^]?)(\d+)\.(\d+)\.(\d+)$/.exec(spec);
      if (npm) {
        const [, name, range, x, y, z] = npm;
        const prefix = range || (args.includes('--save-exact') ? '' : args.find((a) => a.startsWith('--save-prefix='))?.split('=')[1] ?? '^');
        spec = `${name}${prefix}${x}.${y}.${Number(z) + (range ? 1 : 0)}`;
      }
      const file = path.join(opts.cwd, 'package.json');
      const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
      pkg.dependencies.werft = spec;
      fs.writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`);
      fs.writeFileSync(path.join(opts.cwd, 'package-lock.json'), `${JSON.stringify({ werft: spec })}\n`);
      const bin = path.join(opts.cwd, 'node_modules/werft/bin');
      fs.mkdirSync(bin, { recursive: true });
      fs.writeFileSync(path.join(bin, 'werft.js'), smokeFailure ? `console.error(${JSON.stringify(smokeFailure)}); process.exit(1);\n` : '');
      return '';
    }
    if (cmd === 'npx' && args[1] === 'build') {
      const out = args[args.indexOf('--out') + 1];
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, 'index.html'), changeBuild && path.basename(out) === 'new' ? '<title>Updated</title>\n' : '<title>Start</title>\n');
      return '';
    }
    if (cmd === 'node' && args.join(' ') === 'node_modules/werft/bin/werft.js smoke') return run(process.execPath, args, opts);
    if (cmd === 'gh' && args[0] === 'api' && args[1] === '--paginate') return `${REPO}\nfrontierdsgn/other-site`;
    if (cmd === 'gh' && args[0] === 'api' && args[3] === `repos/${REPO}/contents/package.json`) {
      return run('git', ['-C', remote, 'show', 'main:package.json']);
    }
    if (cmd === 'gh' && args[0] === 'api' && args[3]?.startsWith('repos/frontierdsgn/werft/contents/CHANGELOG.md?ref=') && changelog !== undefined) {
      return changelog;
    }
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') return JSON.stringify(open);
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') return PR;
    // Only the gate check of the pull request's head commit counts.
    if (cmd === 'gh' && args[0] === 'api' && args[1] === `repos/${REPO}/commits/${run('git', ['-C', remote, 'rev-parse', BRANCH])}/check-runs?check_name=gate&filter=latest`) {
      return JSON.stringify(checks[Math.min(poll++, checks.length - 1)]);
    }
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'merge') {
      run('git', ['-C', remote, 'update-ref', 'refs/heads/main', args[args.indexOf('--match-head-commit') + 1]]);
      return '';
    }
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'view') return run('git', ['-C', remote, 'rev-parse', 'main']);
    if (cmd === 'gh' && args[0] === 'run') return JSON.stringify(runs);
    throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`);
  };
  fn.calls = calls;
  return fn;
}

const PR = 'https://github.com/frontierdsgn/site/pull/7';
const BRANCH = 'build/werft-v0.1.1';
const branchHead = (site) => run('git', ['-C', site.remote, 'rev-parse', BRANCH]);
const noWait = () => {};

const output = (mock) => mock.mock.calls.map((c) => c.arguments.join(' ')).join('\n');

test('update-sites refuses a failed smoke check on the new werft before committing or pushing', (t) => {
  const site = fixtureSite(t, { build: 'werft build' });
  const before = site.head();
  const error = t.mock.method(console, 'error', () => {});
  const smokeFailure = 'Smoke check failed: Submit form contact: HTTP 502: Delivery refused';
  const fn = exec(site.root, { smokeFailure });
  assert.equal(updateSites(['v0.1.1', '--repo', REPO, '--accept-changes'], { exec: fn, wait: noWait }), 1);
  assert.ok(output(error).includes(smokeFailure));
  assert.deepEqual(fn.calls.slice(-2), [
    'npm install werft@github:frontierdsgn/werft#v0.1.1',
    'node node_modules/werft/bin/werft.js smoke',
  ]);
  assert.equal(site.head(), before);
  assert.equal(run('git', ['-C', site.remote, 'for-each-ref', '--format=%(refname)']), 'refs/heads/main');
});

test('update-sites reports a site whose gate fails as failed, with the gate output, and pushes nothing', (t) => {
  const site = fixtureSite(t, { build: 'werft build', gate: 'node -e "console.log(\'lint: 3 problems\'); process.exit(1)"' });
  const before = site.head();
  const error = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  assert.equal(updateSite(REPO, 'v0.1.1', { exec: exec(site.root) }), 'failed');
  assert.match(output(error), /^frontierdsgn\/site: failed: npm run gate failed:[\s\S]*lint: 3 problems/);
  assert.equal(site.head(), before);
  assert.equal(run('git', ['-C', site.remote, 'for-each-ref', '--format=%(refname)']), 'refs/heads/main');
});

test('update-sites opens a pull request and merges it once the site\'s gate check passed on its head', (t) => {
  // The gate passes only on the new werft, so it must run after npm install of the tag.
  const site = fixtureSite(t, { build: 'werft build', gate: 'node -e "process.exit(require(\'./package.json\').dependencies.werft.endsWith(\'#v0.1.1\') ? 0 : 1)"' });
  const before = site.head();
  const log = t.mock.method(console, 'log', () => {});
  const url = 'https://github.com/frontierdsgn/site/actions/runs/1';
  const check = 'https://github.com/frontierdsgn/site/runs/9';
  // No check yet, then running, then passed: main must not move before the check completed.
  const checks = [[], [{ id: 9, status: 'in_progress', conclusion: null }], [{ id: 9, status: 'completed', conclusion: 'success', html_url: check }]];
  let waits = 0;
  const fn = exec(site.root, { runs: [{ url }], checks });
  const wait = () => { waits++; assert.equal(site.head(), before); };
  assert.equal(updateSite(REPO, 'v0.1.1', { exec: fn, wait }), 'updated');
  assert.equal(waits, 2);
  assert.ok(fn.calls.includes('npm run gate'));
  assert.ok(fn.calls.includes('npm install werft@github:frontierdsgn/werft#v0.1.1'));
  const head = branchHead(site);
  assert.equal(run('git', ['-C', site.remote, 'rev-parse', `${head}^`]), before);
  assert.ok(fn.calls.some((c) => c.startsWith(`gh pr create -R ${REPO} --head ${BRANCH} --title build(deps): bump werft from v0.1.0 to v0.1.1`)));
  assert.ok(fn.calls.includes(`gh pr merge ${PR} -R ${REPO} --squash --delete-branch --match-head-commit ${head}`));
  assert.equal(JSON.parse(run('git', ['-C', site.remote, 'show', 'main:package.json'])).dependencies.werft, 'github:frontierdsgn/werft#v0.1.1');
  assert.match(output(log), /v0\.1\.0 → v0\.1\.1, local gate passed; public pages unchanged; pull request https:\/\/github\.com\/frontierdsgn\/site\/pull\/7/);
  assert.ok(output(log).includes(`gate passed (${check}), merged as ${head}`));
  assert.ok(output(log).includes(`gate run on the default branch: ${url}`));
});

test('update-sites leaves the pull request open and reports the site as failed when its gate check fails', (t) => {
  const site = fixtureSite(t, { build: 'werft build' });
  const before = site.head();
  t.mock.method(console, 'log', () => {});
  const error = t.mock.method(console, 'error', () => {});
  const check = 'https://github.com/frontierdsgn/site/runs/9';
  // An older passing run on the commit does not count; the latest one failed.
  const fn = exec(site.root, { checks: [[{ id: 8, status: 'completed', conclusion: 'success' }, { id: 9, status: 'completed', conclusion: 'failure', html_url: check }]] });
  assert.equal(updateSite(REPO, 'v0.1.1', { exec: fn, wait: noWait }), 'failed');
  assert.ok(!fn.calls.some((c) => c.startsWith('npm run')));
  assert.ok(!fn.calls.some((c) => c.startsWith('gh pr merge')));
  assert.equal(site.head(), before);
  assert.equal(JSON.parse(run('git', ['-C', site.remote, 'show', `${BRANCH}:package.json`])).dependencies.werft, 'github:frontierdsgn/werft#v0.1.1');
  assert.ok(output(error).includes(`gate failure on ${branchHead(site)} (${check}); the pull request stays open: ${PR}`));
});

test('update-sites reuses an open pull request, replaces its branch and gives up when no gate check appears', (t) => {
  const site = fixtureSite(t, { build: 'werft build' });
  // An earlier run left a different commit on the branch.
  const work = path.join(site.root, 'work');
  run('git', ['-C', work, 'commit', '--quiet', '--allow-empty', '-m', 'earlier attempt']);
  run('git', ['-C', work, 'push', '--quiet', 'origin', `HEAD:refs/heads/${BRANCH}`]);
  const before = site.head();
  t.mock.method(console, 'log', () => {});
  const error = t.mock.method(console, 'error', () => {});
  let waits = 0;
  const fn = exec(site.root, { open: [{ url: PR }] });
  assert.equal(updateSite(REPO, 'v0.1.1', { exec: fn, wait: () => { waits++; } }), 'failed');
  assert.equal(waits, 119);
  assert.ok(!fn.calls.some((c) => c.startsWith('gh pr create') || c.startsWith('gh pr merge')));
  assert.equal(site.head(), before);
  assert.equal(run('git', ['-C', site.remote, 'log', '-1', '--format=%s', BRANCH]), 'build(deps): bump werft from v0.1.0 to v0.1.1');
  assert.ok(output(error).includes(`no gate check on ${branchHead(site)}; the pull request stays open: ${PR}`));
});

test('update-sites --dry-run pushes nothing and opens no pull request', (t) => {
  const site = fixtureSite(t, { build: 'werft build' });
  const log = t.mock.method(console, 'log', () => {});
  const fn = exec(site.root);
  assert.equal(updateSite(REPO, 'v0.1.1', { exec: fn, dryRun: true }), 'updated');
  assert.ok(!fn.calls.some((c) => c.startsWith('gh ') || c.includes(' push ')));
  assert.equal(run('git', ['-C', site.remote, 'for-each-ref', '--format=%(refname)']), 'refs/heads/main');
  assert.match(output(log), /committed, not pushed \(--dry-run\)/);
});

test('update-sites holds a breaking step even with fleet-wide acceptance and prints the intervening breaking changes', (t) => {
  const site = fixtureSite(t, { build: 'werft build' });
  const log = t.mock.method(console, 'log', () => {});
  const changelog = `# Changelog
## [0.3.1](https://example.test/compare) (2026-11-01)
### Bug Fixes
* Fix a display issue.
## [0.3.0](https://example.test/compare) (2026-10-01)
### ⚠ BREAKING CHANGES
* Update form settings.
### Features
* Add a field.
## [0.2.0](https://example.test/compare) (2026-09-01)
### ⚠ BREAKING CHANGES
* Update gateway configuration.
## [0.1.0](https://example.test/compare) (2026-08-01)
### ⚠ BREAKING CHANGES
* Already installed.
`;
  const fn = exec(site.root, { changelog });
  assert.equal(updateSite(REPO, 'v0.3.1', { exec: fn, acceptChanges: true }), 'held');
  assert.match(output(log), /v0\.1\.0 → v0\.3\.1 is a breaking step/);
  assert.match(output(log), /Update form settings/);
  assert.match(output(log), /Update gateway configuration/);
  assert.doesNotMatch(output(log), /Fix a display issue|Add a field|Already installed/);
  assert.ok(!fn.calls.some((c) => c.includes(' push ') || c.startsWith('gh pr ')));
});

test('update-sites prepares an identical breaking update for manual merge with scoped acceptance', (t) => {
  const site = fixtureSite(t, { build: 'werft build' }, 'v1.2.3');
  const before = site.head();
  const log = t.mock.method(console, 'log', () => {});
  const fn = exec(site.root);
  const args = ['v2.0.0', '--repo', REPO, '--accept-changes'];
  assert.equal(updateSites(args, { exec: fn, wait: noWait }), 1);
  assert.match(output(log), /v1\.2\.3 → v2\.0\.0 is a breaking step/);
  assert.match(output(log), /Could not read breaking changes.*\/releases/);
  assert.match(output(log), /public pages unchanged/);
  assert.ok(fn.calls.some((c) => c.startsWith('gh pr create ') && c.includes('merge it manually')));
  assert.ok(!fn.calls.some((c) => c.startsWith('gh pr merge') || c.includes('/check-runs')));
  assert.equal(site.head(), before);

  const rerun = exec(site.root, { open: [{ url: PR }] });
  assert.equal(updateSites(args, { exec: rerun, wait: noWait }), 1);
  assert.ok(!rerun.calls.some((c) => c.includes(' push ') || c.startsWith('gh pr create')));
});

test('update-sites --repo accepts a changed patch build for only the selected repository', (t) => {
  const site = fixtureSite(t, { build: 'werft build' });
  t.mock.method(console, 'log', () => {});
  const fn = exec(site.root, { changeBuild: true, checks: [[{ id: 1, status: 'completed', conclusion: 'success' }]] });
  assert.equal(updateSites(['--repo', REPO, 'v0.1.1', '--accept-changes'], { exec: fn, wait: noWait }), 0);
  assert.ok(fn.calls.some((c) => c.startsWith('gh pr merge ')));
  assert.ok(!fn.calls.some((c) => c.includes('other-site')));
  assert.equal(site.head(), branchHead(site));
});

test('update-sites moves a site on the npm package to the new version, keeping its range', (t) => {
  const site = fixtureSite(t, { build: 'werft build' }, 'v0.1.0', 'npm:@frontierdsgn/werft@^0.1.0');
  const log = t.mock.method(console, 'log', () => {});
  const fn = exec(site.root, { checks: [[{ id: 1, status: 'completed', conclusion: 'success' }]] });
  assert.equal(updateSites(['v0.1.1'], { exec: fn, wait: noWait }), 0);
  assert.ok(fn.calls.includes('npm install --save-prefix=^ werft@npm:@frontierdsgn/werft@0.1.1'));
  assert.ok(fn.calls.some((c) => c.startsWith(`gh pr create -R ${REPO} --head ${BRANCH} --title build(deps): bump werft from v0.1.0 to v0.1.1`)));
  assert.equal(JSON.parse(run('git', ['-C', site.remote, 'show', 'main:package.json'])).dependencies.werft, 'npm:@frontierdsgn/werft@^0.1.1');
  assert.match(output(log), /v0\.1\.0 → v0\.1\.1, no gate script; public pages unchanged/);

  assert.equal(updateSites(['v0.1.1'], { exec: exec(site.root), wait: noWait }), 0);
  assert.match(output(log), /frontierdsgn\/site: already on v0\.1\.1\./);
});

test('update-sites installs exactly the tag\'s version for a ~ range and keeps the ~', (t) => {
  const site = fixtureSite(t, { build: 'werft build' }, 'v0.1.0', 'npm:@frontierdsgn/werft@~0.1.0');
  t.mock.method(console, 'log', () => {});
  const fn = exec(site.root, { checks: [[{ id: 1, status: 'completed', conclusion: 'success' }]] });
  assert.equal(updateSite(REPO, 'v0.1.1', { exec: fn, wait: noWait }), 'updated');
  assert.ok(fn.calls.includes('npm install --save-prefix=~ werft@npm:@frontierdsgn/werft@0.1.1'));
  assert.equal(JSON.parse(run('git', ['-C', site.remote, 'show', 'main:package.json'])).dependencies.werft, 'npm:@frontierdsgn/werft@~0.1.1');
});

test('update-sites keeps an exact npm version exact and holds a breaking npm step like a tag', (t) => {
  const exact = fixtureSite(t, { build: 'werft build' }, 'v0.1.0', 'npm:@frontierdsgn/werft@0.1.0');
  t.mock.method(console, 'log', () => {});
  const fn = exec(exact.root);
  assert.equal(updateSite(REPO, 'v0.1.1', { exec: fn, dryRun: true }), 'updated');
  assert.ok(fn.calls.includes('npm install --save-exact werft@npm:@frontierdsgn/werft@0.1.1'));

  const breaking = fixtureSite(t, { build: 'werft build' }, 'v0.1.0', 'npm:@frontierdsgn/werft@~0.1.0');
  const held = exec(breaking.root);
  assert.equal(updateSite(REPO, 'v0.2.0', { exec: held, acceptChanges: true }), 'held');
  assert.ok(!held.calls.some((c) => c.startsWith('npm ') || c.includes(' push ')));
});

test('update-sites reports a site whose werft dependency it cannot move as failed', (t) => {
  const site = fixtureSite(t, { build: 'werft build' }, 'v0.1.0', 'npm:@frontierdsgn/werft@>=0.1.0');
  const error = t.mock.method(console, 'error', () => {});
  assert.equal(updateSite(REPO, 'v0.1.1', { exec: exec(site.root) }), 'failed');
  assert.match(output(error), /werft is neither github:frontierdsgn\/werft#<tag> nor npm:@frontierdsgn\/werft@<version>/);
});

test('update-sites runs as a script and not when imported', () => {
  const script = fileURLToPath(new URL('../scripts/release.js', import.meta.url));
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^Usage: npm run update-sites/);
});
