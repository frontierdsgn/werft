// The worker for `werft smoke`, started with a local-only environment by the CLI.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { serve } from '../adapters/node.js';
import { USERS_FILE } from '../gateway/auth.js';
import { SUBMISSIONS_BRANCH, SUBMISSIONS_DIR } from '../gateway/submissions.js';
import { codeAt, STEP } from '../gateway/totp.js';
import { languageDir, siteLanguages } from '../lib/content.js';
import { resolveFormFieldNames } from '../lib/forms.js';
import { loadSite } from '../lib/node.js';

const cli = fileURLToPath(new URL('./werft.js', import.meta.url));
const run = (cmd, args, cwd, env = process.env) => execFileSync(cmd, args, {
  cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
});
const git = (dir, ...args) => run('git', args, dir);
const repo = '/api/v1/repos/werft/site';
const branch = 'smoke';

async function copySite(source, dir, listing, signal) {
  const files = new Set(listing.split('\0').filter(Boolean));
  for (const file of files) {
    signal.throwIfAborted();
    if (file.startsWith('.werft/') || file.startsWith('node_modules/')) { files.delete(file); continue; }
    const from = path.join(source, file);
    const stat = await fs.stat(from).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    if (!stat?.isFile()) { files.delete(file); continue; }
    const to = path.join(dir, file);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.copyFile(from, to);
  }
  return files;
}

async function linkDependencies(source, dir) {
  const local = path.join(dir, 'node_modules');
  await fs.mkdir(local);
  const linked = new Set();
  const missing = (error) => { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error; };
  const names = async (folder) => (await fs.readdir(folder).catch(missing)) ?? [];

  async function link(target, name) {
    if (linked.has(name)) return;
    const stat = await fs.stat(target).catch(missing);
    if (!stat) return;
    await fs.mkdir(path.dirname(path.join(local, name)), { recursive: true });
    await fs.symlink(target, path.join(local, name), stat.isDirectory() ? 'junction' : 'file');
    linked.add(name);
  }

  // Mirror the dependency search from the site to the filesystem root, nearest package first.
  // Keep the build's writable image cache in the copy.
  for (let folder = source; ; folder = path.dirname(folder)) {
    if (path.basename(folder) !== 'node_modules') {
      const modules = path.join(folder, 'node_modules');
      for (const name of await names(modules)) {
        if (name === '.cache') continue;
        const target = path.join(modules, name);
        if (name.startsWith('@')) {
          for (const pkg of await names(target)) await link(path.join(target, pkg), path.join(name, pkg));
        } else {
          await link(target, name);
        }
      }
    }
    if (folder === path.dirname(folder)) break;
  }
}

async function receivingForms(dir, files, contentDir, languages) {
  const dirs = [contentDir, ...languages.slice(1).map((lang) => languageDir(contentDir, languages, lang))];
  const forms = new Map();
  for (const content of dirs) {
    const prefix = `${content}/forms/`;
    for (const file of files) {
      if (!file.startsWith(prefix)) continue;
      const slug = /^([^/]+)\.json$/.exec(file.slice(prefix.length))?.[1];
      if (slug && !forms.has(slug)) forms.set(slug, JSON.parse(await fs.readFile(path.join(dir, file), 'utf8')));
    }
  }
  return [...forms].filter(([, form]) => form?.receive === true);
}

async function smoke(source, tmp, listing, signal) {
  async function checkInterruption() {
    // Let Node deliver signals that arrived while a synchronous child was running.
    await setImmediate();
    signal.throwIfAborted();
  }
  const dir = path.join(tmp, 'site');
  const files = await copySite(source, dir, listing, signal);
  signal.throwIfAborted();
  const email = 'smoke@werft.invalid';
  const password = randomUUID();
  const secret = randomUUID();
  await fs.mkdir(path.join(dir, path.dirname(USERS_FILE)), { recursive: true });
  signal.throwIfAborted();
  run(process.execPath, [cli, 'user', 'add', email, '--name', 'werft smoke'], dir, { ...process.env, WERFT_PASSWORD: password });
  await checkInterruption();
  git(dir, 'init', '--quiet', '-b', branch);
  await checkInterruption();
  git(dir, 'add', '--force', '--all');
  await checkInterruption();
  git(dir, '-c', 'user.name=werft smoke', '-c', `user.email=${email}`, 'commit', '--quiet', '-m', 'Smoke check fixture');
  await checkInterruption();
  await linkDependencies(source, dir);
  signal.throwIfAborted();
  process.chdir(dir);
  const { site } = await loadSite(dir);
  signal.throwIfAborted();
  const contentDir = site.contentDir ?? site.content ?? 'content';
  const forms = await receivingForms(dir, files, contentDir, siteLanguages(site));
  signal.throwIfAborted();
  let buildError;
  const dev = await serve({
    dir, port: 0, secret, dev: true, mail: 'log', out: path.join(tmp, 'build'),
    log: (line) => { if (line.startsWith('Build failed:')) buildError = line; },
  });
  try {
    signal.throwIfAborted();
    if (buildError) throw new Error(`Start dev: ${buildError}`);
    let token;
    async function request(step, route, status, body) {
      const headers = { accept: 'application/json', 'accept-language': 'en' };
      if (token) headers.authorization = `token ${token}`;
      if (body && !(body instanceof URLSearchParams)) headers['content-type'] = 'application/json';
      try {
        const response = await fetch(`${dev.url}/api/werft${route}`, {
          headers, method: body ? 'POST' : 'GET', body: body instanceof URLSearchParams ? body : JSON.stringify(body),
          redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        });
        const answer = await response.text();
        let data;
        try { data = JSON.parse(answer); } catch { /* a gateway failure may be plain text */ }
        if (response.status !== status) {
          throw new Error(`HTTP ${response.status}: ${data?.message ?? (data === undefined && answer ? answer : 'No gateway error message')}`);
        }
        if (data === undefined) throw new Error(`HTTP ${response.status}: expected a JSON response`);
        return data;
      } catch (error) {
        throw new Error(`${step}: ${error.message}`);
      }
    }

    token = (await request('Sign in', '/session', 200, { email, password }))?.access_token;
    if (!token) throw new Error('Sign in: gateway returned no access token');
    const me = await request('Open account', '/me', 200);
    if (me.two_factor_required) {
      const setup = await request('Set up two-factor sign-in', '/me/two-factor', 200, { action: 'start' });
      const code = await codeAt(setup.secret, Math.floor(Date.now() / 1000 / STEP));
      token = (await request('Enable two-factor sign-in', '/me/two-factor', 200, {
        action: 'enable', pending: setup.pending, code, current_password: password,
      }))?.access_token;
      if (!token) throw new Error('Enable two-factor sign-in: gateway returned no access token');
    }
    console.log('Sign in: OK');

    const listed = await request('List files', `${repo}/git/trees/${branch}?recursive=1`, 200);
    if (!Array.isArray(listed?.tree) || !listed.tree.some((entry) => entry.path === 'werft.config.js')) {
      throw new Error('List files: gateway did not return the site files');
    }
    console.log('List files: OK');

    const page = `${contentDir}/pages/werft-smoke-${randomUUID()}.json`;
    const draft = JSON.stringify({ title: 'werft smoke', status: 'draft', sections: [] });
    const saved = await request('Save draft', `${repo}/contents`, 201, {
      branch, message: 'Smoke check draft', files: [{ operation: 'create', path: page, content: Buffer.from(draft).toString('base64') }],
    });
    if (saved?.commit?.sha !== git(dir, 'rev-parse', 'HEAD').trim() || git(dir, 'show', `HEAD:${page}`) !== draft) {
      throw new Error('Save draft: gateway did not commit the draft');
    }
    console.log('Save draft: OK');

    token = undefined;
    for (const [slug, form] of forms) {
      const step = `Submit form ${slug}`;
      const fields = new URLSearchParams({ email, message: 'werft smoke' });
      if (Array.isArray(form.fields)) {
        for (const [field, name] of resolveFormFieldNames(form.fields)) {
          if (field.required !== true) continue;
          if (field.type === 'consent') fields.set(name, 'on');
          else if (!fields.has(name)) fields.set(name, field.type === 'email' ? email : 'werft smoke');
        }
      }
      const posted = await request(step, `/forms/${encodeURIComponent(slug)}`, 201, fields);
      if (posted?.ok !== true) throw new Error(`${step}: gateway did not confirm the submission`);
      if (form.store !== false && !git(dir, 'branch', '--list', SUBMISSIONS_BRANCH).trim()) {
        throw new Error(`${step}: gateway did not create the submissions branch`);
      }
      if (form.store !== false && !git(dir, 'ls-tree', '-r', '--name-only', SUBMISSIONS_BRANCH, '--', `${SUBMISSIONS_DIR}/${slug}/`).trim()) {
        throw new Error(`${step}: gateway did not store the submission`);
      }
      console.log(`${step}: OK`);
    }
  } finally {
    const closed = dev.close();
    if (signal.aborted) dev.server.closeAllConnections();
    await closed;
  }
  signal.throwIfAborted();
  if (buildError) throw new Error(`Rebuild after saving the draft failed: ${buildError}`);
  console.log(`Smoke check passed (${forms.length} receiving form${forms.length === 1 ? '' : 's'}).`);
}

const abort = new AbortController();
let deadline;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (abort.signal.aborted) return;
    process.exitCode = 1;
    abort.abort(new Error(`Interrupted by ${signal}`));
    // A theme build may be waiting on work that does not observe the abort signal.
    deadline = setTimeout(() => {
      console.error(`Smoke check failed: ${abort.signal.reason.message}`);
      process.exit(1);
    }, 5_000);
  });
}
const [listing] = await once(process, 'message');
process.disconnect();
const cwd = process.cwd();
const tmp = mkdtempSync(path.resolve(os.tmpdir(), 'werft-smoke-'));
function removeCopy() {
  process.chdir(cwd);
  rmSync(tmp, { recursive: true, force: true });
}
process.once('exit', removeCopy);
try {
  abort.signal.throwIfAborted();
  await smoke(process.argv[2], tmp, listing, abort.signal);
} catch (error) {
  const message = ['SIGINT', 'SIGTERM'].includes(error.signal) ? `Interrupted by ${error.signal}` : error.message;
  console.error(`Smoke check failed: ${abort.signal.reason?.message ?? message}`);
  process.exitCode = 1;
} finally {
  clearTimeout(deadline);
  removeCopy();
  process.off('exit', removeCopy);
}
