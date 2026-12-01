#!/usr/bin/env node
// Maintainer tooling, not part of the package: moves the sites to a werft release. Releases
// themselves are made by release-please (.github/workflows/release.yml).
//
//   npm run update-sites -- [vx.y.z] [--dry-run] [--accept-changes] [--repo owner/name]
//     Moves every site in the frontierdsgn organization (a repository whose package.json depends on
//     werft as github:frontierdsgn/werft#<tag> or as npm:@phaseonebig/werft@<version>) to the given
//     or the newest tag, keeping the site's form: npm install of the tag or version, one commit
//     with package.json and package-lock.json on the branch build/werft-<tag>, and a pull request
//     to the site's default branch. The new werft's smoke check and the site's `npm run gate`
//     (if present) must pass first, or the site is reported as failed and nothing is pushed.
//     Each site is built with its old and its new werft first; if the public pages differ
//     (anything outside admin/ and _werft/build.json), the site is held back unless
//     --accept-changes is given. Only patch updates can be squash-merged by the script, once
//     the site's `gate` check passed on its head commit. Other updates need --repo and
//     --accept-changes to prepare a pull request for the maintainer to finish.
//
// It works in fresh clones in a temporary directory, so local checkouts stay untouched.
// --dry-run does everything except pushing. Needs git, npm and gh, signed in with permission to
// push branches and to open and merge pull requests in the sites.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const ORG = 'frontierdsgn';
const WERFT = `${ORG}/werft`;
const GIT_SPEC = `github:${WERFT}#`;
// The npm scope differs from the GitHub organization that holds the sites.
const NPM_SPEC = 'npm:@phaseonebig/werft@';
const usage = 'Usage: npm run update-sites -- [vx.y.z] [--dry-run] [--accept-changes] [--repo owner/name]';

// Output is shown only when a command fails.
export function run(cmd, cmdArgs, { cwd } = {}) {
  try {
    return execFileSync(cmd, cmdArgs, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();
  } catch (e) {
    throw new Error(`${cmd} ${cmdArgs.join(' ')} failed:\n${[e.stdout, e.stderr].filter(Boolean).join('\n').trim().split('\n').slice(-20).join('\n')}`);
  }
}

function inTemp(prefix, fn) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  try { return fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

const latestTag = (exec) => exec('git', ['ls-remote', '--tags', '--refs', '--sort=-v:refname', `https://github.com/${WERFT}.git`, 'v*']).split('\n')[0].split('refs/tags/')[1];

// The site's `werft` dependency: the tag it is on, the spec of the same form for another tag, and
// the npm install arguments for it. An npm version keeps its range operator (`^0.7.0` becomes
// `^0.7.1`); npm installs exactly the tag's version, since a range could install a newer one.
// Named, so npm keeps the dependency `werft` (the package itself is @phaseonebig/werft).
function werftDependency(spec) {
  if (spec.startsWith(GIT_SPEC)) {
    return { from: spec.slice(GIT_SPEC.length), to: (tag) => `${GIT_SPEC}${tag}`, install: (tag) => [`werft@${GIT_SPEC}${tag}`] };
  }
  const npm = spec.startsWith(NPM_SPEC) && /^([~^]?)(\d+\.\d+\.\d+)$/.exec(spec.slice(NPM_SPEC.length));
  if (!npm) return null;
  const [, op, from] = npm;
  const versionOf = (tag) => tag.replace(/^v/, '');
  return {
    from: `v${from}`,
    to: (tag) => `${NPM_SPEC}${op}${versionOf(tag)}`,
    install: (tag) => [op ? `--save-prefix=${op}` : '--save-exact', `werft@${NPM_SPEC}${versionOf(tag)}`],
  };
}

function sites(exec, onlyRepo) {
  const repos = exec('gh', ['api', '--paginate', `/orgs/${ORG}/repos?per_page=100`, '--jq', '.[] | select(.archived | not) | .full_name']).split('\n').filter(Boolean);
  return repos.filter((repo) => {
    if (onlyRepo && repo.toLowerCase() !== onlyRepo.toLowerCase()) return false;
    try {
      const pkg = JSON.parse(exec('gh', ['api', '-H', 'Accept: application/vnd.github.raw+json', `repos/${repo}/contents/package.json`]));
      return Boolean(werftDependency(String(pkg.dependencies?.werft ?? '')));
    } catch { return false; }
  });
}

const version = (tag) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag)?.slice(1).map(Number);
const compareVersions = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function breakingNotes(from, to, tag, exec) {
  const releases = `https://github.com/${WERFT}/releases`;
  if (!from || !to || compareVersions(from, to) >= 0) return `Review the release notes: ${releases}`;
  let changelog;
  try {
    changelog = exec('gh', ['api', '-H', 'Accept: application/vnd.github.raw+json', `repos/${WERFT}/contents/CHANGELOG.md?ref=${encodeURIComponent(tag)}`]);
  } catch {
    return `Could not read breaking changes. Review the release notes: ${releases}`;
  }
  const notes = changelog.split(/^## /m).flatMap((section) => {
    const heading = /^\[?(\d+\.\d+\.\d+)(?=\]|\s|$)/.exec(section);
    if (!heading) return [];
    const release = version(`v${heading[1]}`);
    if (compareVersions(release, from) <= 0 || compareVersions(release, to) > 0) return [];
    const breaking = section.split(/^### /m).find((part) => /^(?:⚠️?\s*)?BREAKING CHANGES\s*$/.test(part.split('\n')[0]));
    return breaking ? [`v${heading[1]} — ${breaking.trim()}`] : [];
  });
  return notes.length ? notes.join('\n\n') : `Review the release notes: ${releases}`;
}

// Files of the public site that differ between two builds.
function publicChanges(a, b) {
  const files = (root, dir = '') => readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name);
    return e.isDirectory() ? files(root, rel) : [rel];
  });
  const internal = (rel) => rel.startsWith('admin/') || rel === '_werft/build.json';
  const all = [...new Set([...files(a), ...files(b)])].filter((rel) => !internal(rel)).sort();
  const read = (root, rel) => { try { return readFileSync(path.join(root, rel)); } catch { return null; } };
  return all.filter((rel) => { const x = read(a, rel); const y = read(b, rel); return !x || !y || !x.equals(y); });
}

// The site's gate run for a pushed commit, or the command that finds it once GitHub has started it.
function gateRun(repo, sha, exec) {
  const args = ['run', 'list', '-R', repo, '--commit', sha, '--workflow', 'gate.yml', '--json', 'url'];
  try {
    const [first] = JSON.parse(exec('gh', args));
    if (first?.url) return first.url;
  } catch { /* no run or no gate.yml yet */ }
  return `none yet, find it with: gh ${args.join(' ')}`;
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The latest check run named `gate` on a commit, once it completed or after 30 minutes. Missing or
// unfinished counts as not passed.
function waitForGate(repo, sha, exec, wait, polls = 120) {
  for (let i = 0; ; i++) {
    const runs = JSON.parse(exec('gh', ['api', `repos/${repo}/commits/${sha}/check-runs?check_name=gate&filter=latest`, '--jq', '.check_runs']));
    const latest = runs.sort((a, b) => b.id - a.id)[0];
    if (latest?.status === 'completed' || i + 1 >= polls) return latest;
    wait(15_000);
  }
}

// Returns 'updated', 'current', 'held' or 'failed'. The tests pass their own exec for run and a
// wait that does not sleep.
export function updateSite(repo, tag, { dryRun = false, acceptChanges = false, singleRepo = false, exec = run, wait = sleep } = {}) {
  try {
    return inTemp('werft-site-', (tmp) => {
      const dir = path.join(tmp, 'site');
      const git = (...a) => exec('git', ['-C', dir, ...a]);
      exec('git', ['clone', '--quiet', `https://github.com/${repo}.git`, dir]);
      const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
      const dependency = werftDependency(String(pkg.dependencies?.werft ?? ''));
      if (!dependency) throw new Error(`werft is neither ${GIT_SPEC}<tag> nor ${NPM_SPEC}<version> in package.json`);
      const spec = dependency.to(tag);
      if (pkg.dependencies.werft === spec) { console.log(`${repo}: already on ${tag}.`); return 'current'; }
      const { from } = dependency;
      const oldVersion = version(from);
      const newVersion = version(tag);
      const patch = oldVersion && newVersion && oldVersion[0] === newVersion[0]
        && oldVersion[1] === newVersion[1] && newVersion[2] > oldVersion[2];
      if (!patch) {
        const breaking = oldVersion && newVersion && (oldVersion[0] !== newVersion[0]
          || (oldVersion[0] === 0 && oldVersion[1] !== newVersion[1]));
        const step = breaking ? 'breaking step' : 'non-patch step';
        const notes = breakingNotes(oldVersion, newVersion, tag, exec);
        if (!singleRepo || !acceptChanges) {
          console.log(`${repo}: held back, ${from} → ${tag} is a ${step}.\n${notes}\nRerun with --repo ${repo} --accept-changes to prepare a pull request for manual merge.`);
          return 'held';
        }
        console.log(`${repo}: ${from} → ${tag} is a ${step} and needs manual merge.\n${notes}`);
      }
      exec('npm', ['ci'], { cwd: dir });
      exec('npx', ['werft', 'build', '--out', path.join(tmp, 'old')], { cwd: dir });
      exec('npm', ['install', ...dependency.install(tag)], { cwd: dir });
      exec('node', ['node_modules/werft/bin/werft.js', 'smoke'], { cwd: dir });
      // The site's own gate on the new werft; when it fails, exec throws with its last lines.
      const gate = Boolean(pkg.scripts?.gate);
      if (gate) exec('npm', ['run', 'gate'], { cwd: dir });
      exec('npx', ['werft', 'build', '--out', path.join(tmp, 'new')], { cwd: dir });
      const changed = publicChanges(path.join(tmp, 'old'), path.join(tmp, 'new'));
      if (changed.length && !acceptChanges) {
        console.log(`${repo}: held back, ${tag} changes ${changed.length} public files (rerun with --accept-changes to update anyway):\n  ${changed.slice(0, 20).join('\n  ')}`);
        return 'held';
      }
      // The title becomes the squash commit on the site's default branch.
      const title = `build(deps): bump werft from ${from} to ${tag}`;
      git('commit', '--quiet', '-m', title, '--', 'package.json', 'package-lock.json');
      const summary = `${repo}: ${from} → ${tag}, ${gate ? 'local gate passed' : 'no gate script'}${changed.length ? `; ${changed.length} public files changed` : '; public pages unchanged'}`;
      if (dryRun) { console.log(`${summary}; committed, not pushed (--dry-run).`); return 'updated'; }

      // Once a manual PR is open, its branch may contain the maintainer's site changes.
      const branch = `build/werft-${tag}`;
      const openPull = () => JSON.parse(exec('gh', ['pr', 'list', '-R', repo, '--head', branch, '--state', 'open', '--json', 'url']))[0]?.url;
      if (!patch) {
        const existing = openPull();
        if (existing) {
          console.log(`${repo}: pull request awaiting manual merge: ${existing}`);
          return 'held';
        }
      }
      const sha = git('rev-parse', 'HEAD');
      // A patch rerun replaces the branch an earlier run left behind (the clone tracks it).
      const lease = patch ? ['--force-with-lease'] : [];
      git('push', '--quiet', ...lease, 'origin', `HEAD:refs/heads/${branch}`);
      const next = patch
        ? 'Opened by `npm run update-sites`, which merges it once `gate` passed on this commit.'
        : 'Review the release notes, include any required site changes in this pull request, and merge it manually once `gate` passes.';
      const body = `Moves werft from ${from} to ${tag} ([release notes](https://github.com/${WERFT}/releases/tag/${tag})).\n\nThe gateway smoke check passed locally on the new werft. ${gate ? 'The site\'s gate passed locally on the new werft.' : 'The site has no gate script.'} ${changed.length ? `The public pages differ in ${changed.length} files (accepted with --accept-changes):\n\n${changed.slice(0, 50).map((f) => `- \`${f}\``).join('\n')}` : 'The public pages are unchanged.'}\n\n${next}`;
      const url = openPull() ?? exec('gh', ['pr', 'create', '-R', repo, '--head', branch, '--title', title, '--body', body]);
      console.log(`${summary}; pull request ${url}`);
      if (!patch) return 'held';
      const check = waitForGate(repo, sha, exec, wait);
      if (check?.conclusion !== 'success') {
        const state = !check ? 'no gate check' : check.status !== 'completed' ? `gate still ${check.status}` : `gate ${check.conclusion}`;
        throw new Error(`${state} on ${sha}${check?.html_url ? ` (${check.html_url})` : ''}; the pull request stays open: ${url}`);
      }
      exec('gh', ['pr', 'merge', url, '-R', repo, '--squash', '--delete-branch', '--match-head-commit', sha]);
      const merged = exec('gh', ['pr', 'view', url, '--json', 'mergeCommit', '--jq', '.mergeCommit.oid']);
      console.log(`  gate passed (${check.html_url}), merged as ${merged}.\n  gate run on the default branch: ${gateRun(repo, merged, exec)}`);
      return 'updated';
    });
  } catch (e) {
    console.error(`${repo}: failed: ${e.message}`);
    return 'failed';
  }
}

export function updateSites(args, { exec = run, wait = sleep } = {}) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { 'dry-run': { type: 'boolean' }, 'accept-changes': { type: 'boolean' }, repo: { type: 'string' } },
  });
  const onlyRepo = values.repo;
  if (positionals.length > 1 || (onlyRepo !== undefined && !/^[\w.-]+\/[\w.-]+$/.test(onlyRepo))) {
    throw new Error(usage);
  }
  const tag = positionals[0] ?? latestTag(exec);
  const repos = sites(exec, onlyRepo);
  if (onlyRepo && !repos.length) throw new Error(`${onlyRepo}: no eligible site in ${ORG}.`);
  if (!repos.length) console.log(`No repository in ${ORG} depends on ${WERFT}.`);
  const results = repos.map((repo) => updateSite(repo, tag, {
    dryRun: values['dry-run'], acceptChanges: values['accept-changes'], singleRepo: Boolean(onlyRepo), exec, wait,
  }));
  return results.some((r) => r === 'failed' || r === 'held') ? 1 : 0;
}

// Run as a script, not when the tests import it.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [command, ...args] = process.argv.slice(2);
    if (command === 'sites') process.exitCode = updateSites(args);
    else { console.error(usage); process.exitCode = 2; }
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
