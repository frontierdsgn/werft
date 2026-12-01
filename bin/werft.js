#!/usr/bin/env node
// werft command line: build, serve and manage a werft site.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { buildToDisk, fsStore, loadSite, resolveBuildOutput } from '../lib/node.js';
import { raw } from '../lib/html.js';
import { USERS_FILE, hashPassword, parseUsers, serializeUsers, findUser } from '../gateway/auth.js';
import { ROLES } from '../gateway/roles.js';

const [command = 'help', ...args] = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(`--${name}`); return i < 0 ? undefined : args[i + 1]; };
// Options without a value; every other option takes the next argument.
const FLAGS = ['--strict', '--password-prompt'];
const positional = args.filter((a, i) => !a.startsWith('--') && !(args[i - 1]?.startsWith('--') && !FLAGS.includes(args[i - 1])));

function ask(question, { hidden = false } = {}) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) rl._writeToOutput = (s) => { if (s.includes(question)) process.stdout.write(s); };
  return new Promise((resolve) => rl.question(question, (answer) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(answer); }));
}

async function serveCommand(dev) {
  const { serve } = await import('../adapters/node.js');
  let secret = process.env.WERFT_SECRET;
  if (!secret) {
    if (!dev) { console.error('Set WERFT_SECRET (werft secret prints a new one).'); process.exit(1); }
    secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
  }
  const port = Number(option('port') ?? process.env.PORT ?? 8787);
  const host = option('host') ?? (dev ? '127.0.0.1' : '0.0.0.0');
  const { url } = await serve({ dir: positional[0] ?? '.', out: option('out'), port, host, secret, branch: option('branch'), tickMinutes: dev ? 0 : 5, mail: dev ? 'log' : undefined, dev });
  console.log(`Site:  ${url}/\nAdmin: ${url}/admin/`);
  if (dev && !process.env.WERFT_SECRET) console.log('Sessions end when this server stops (no WERFT_SECRET set).');
}

function printFindings(findings) {
  // The same problem on many pages (a menu link, say) is printed once, with the places.
  const problems = new Map();
  for (const f of findings) {
    const key = f.rule === 'schema' ? JSON.stringify(f) : JSON.stringify([f.severity, f.rule, f.message, f.sources]);
    if (!problems.has(key)) problems.set(key, { ...f, places: [] });
    problems.get(key).places.push(f.line ? `${f.file}:${f.line}:${f.column}` : f.field ? `${f.file} (${f.field})` : f.file);
  }
  for (const p of problems.values()) {
    const places = p.places.length > 4 ? `${p.places.slice(0, 3).join(', ')} and ${p.places.length - 3} more` : p.places.join(', ');
    console.log(`${p.severity} ${p.rule}: ${p.message}\n  at ${places}${p.sources.length ? `\n  written in ${p.sources.join(', ')}` : ''}`);
  }
}

const commands = {
  async init() {
    const { initSite, defaultProjectName, nextSteps } = await import('./init.js');
    const dir = positional[0] ?? '.';
    const hasProject = args.includes('--project');
    let project = option('project');
    if (hasProject) {
      if (!project || project.startsWith('--')) throw new Error('Pass a value to --project, e.g. --project my-site.');
    } else {
      const fallback = defaultProjectName(dir);
      project = process.stdin.isTTY ? ((await ask(`Cloudflare Pages project name [${fallback}]: `)).trim() || fallback) : fallback;
    }
    const result = await initSite({ dir, project });
    if (result.created.length) {
      console.log(`Created ${result.created.length} file${result.created.length === 1 ? '' : 's'} in ${result.root}:`);
      for (const file of result.created) console.log(`  ${file}`);
    }
    if (result.skipped.length) {
      console.log(`Skipped ${result.skipped.length} existing file${result.skipped.length === 1 ? '' : 's'} (not overwritten):`);
      for (const file of result.skipped) console.log(`  ${file}`);
    }
    console.log('');
    console.log(nextSteps({ dir, project: result.project }));
  },
  async build() {
    const started = Date.now();
    const result = await buildToDisk(positional[0] ?? '.', { out: option('out'), now: option('now') ? new Date(option('now')) : undefined });
    console.log(`Built ${result.files.length} files into ${result.outDir} in ${Date.now() - started} ms`);
    for (const warning of result.warnings) console.warn(`werft: warning: ${warning}`);
    if (result.schedule.next_publish) console.log(`Next scheduled publication: ${result.schedule.next_publish}`);
  },
  async check() {
    const started = Date.now();
    const { check, checkContent } = await import('../lib/check.js');
    const dir = positional[0] ?? '.';
    const { root, site, theme } = await loadSite(dir);
    const store = fsStore(root);
    const contentDir = site.contentDir ?? site.content ?? 'content';
    const sources = [];
    for (const p of await store.list(contentDir)) {
      if (p.endsWith('.json')) sources.push({ path: `${contentDir}/${p}`, text: await store.readText(`${contentDir}/${p}`) });
    }
    const contentFindings = checkContent({ site, theme, sources });
    printFindings(contentFindings);
    const printSummary = (errors, warnings, pages, files) => console.log(`${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'} in ${pages} pages and ${files} files, checked in ${Date.now() - started} ms`);
    const schemaErrors = contentFindings.filter((f) => f.severity === 'error').length;
    if (schemaErrors) {
      printSummary(schemaErrors, contentFindings.length - schemaErrors, 0, 0);
      process.exitCode = 1;
      return;
    }
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'werft-check-'));
    try {
      const result = await buildToDisk(dir, {
        out: path.join(tmp, 'site'), now: option('now') ? new Date(option('now')) : undefined,
        renderUnknownBlock: () => raw(''), log: () => {},
      });
      const files = [];
      for (const rel of await fsStore(result.outDir).list('')) {
        const file = path.join(result.outDir, rel);
        files.push({ path: rel, size: (await fs.stat(file)).size, text: /\.(html?|css)$/i.test(rel) ? await fs.readFile(file, 'utf8') : undefined });
      }
      // The content and the theme, so a finding can name where its address is written.
      const themeDir = path.relative(root, path.dirname(path.resolve(root, site.theme)));
      const themeFiles = themeDir ? (await store.list(themeDir)).filter((p) => /\.(js|css|html|json)$/.test(p) && !p.includes('node_modules/')).map((p) => `${themeDir}/${p}`) : [path.normalize(site.theme)];
      const brokenLinks = new Set(result.brokenLinks);
      for (const p of themeFiles) {
        if (!brokenLinks.has(p)) sources.push({ path: p, text: await store.readText(p) });
      }
      const { findings, pages } = check({ files, site, redirects: result.redirects, sources });
      printFindings(findings);
      for (const warning of result.warnings) console.warn(`werft: warning: ${warning}`);
      for (const link of brokenLinks) console.warn(`werft: warning: ${link}: static file is a broken link and was not copied`);
      const errors = findings.filter((f) => f.severity === 'error').length;
      const warnings = findings.length - errors + contentFindings.length + result.warnings.length + brokenLinks.size;
      const failed = errors + (args.includes('--strict') ? warnings : 0);
      printSummary(errors, warnings, pages, files.length);
      if (failed) process.exitCode = 1;
    } catch (error) {
      if (error.code !== 'WERFT_BUILD_CONTENT') throw error;
      console.error(error.message);
      printSummary(1, contentFindings.length, 0, 0);
      process.exitCode = 1;
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  },
  async smoke() {
    const { execFileSync, fork, spawnSync } = await import('node:child_process');
    const { once } = await import('node:events');
    const { fileURLToPath } = await import('node:url');
    const dir = path.resolve(positional[0] ?? '.');
    const repo = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: dir, encoding: 'utf8' });
    if (repo.error) throw repo.error;
    if (repo.stdout.trim() !== 'true') throw new Error('werft smoke needs a Git working tree; run git init first.');
    // List the working files with the site's Git settings, including the caller's excludes.
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: dir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    });
    // Run dev and git without the caller's mail, Turnstile, signing or checkout settings.
    const env = Object.fromEntries(['PATH', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP'].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
    Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull });
    const worker = fileURLToPath(new URL('./smoke.js', import.meta.url));
    const child = fork(worker, [dir], { env, execArgv: [] });
    const forward = (signal) => {
      process.exitCode = 1;
      child.kill(signal);
    };
    const interrupt = () => forward('SIGINT');
    const terminate = () => forward('SIGTERM');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    try {
      const closed = once(child, 'close');
      child.send(files, () => {}); // The worker can be interrupted before receiving the list.
      const [status] = await closed;
      process.exitCode ||= status ?? 1;
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
    }
  },
  dev: () => serveCommand(true),
  serve: () => serveCommand(false),
  // Sends the built site to werft-publish.php on PHP web space (WERFT_PUBLISH_URL, WERFT_PUBLISH_SECRET).
  async publish() {
    const { publish } = await import('../lib/publish.js');
    const { root, site } = await loadSite(positional[0] ?? '.');
    const { finalDir: outDir } = await resolveBuildOutput(root, site, option('out'), { publishing: true });
    await publish({
      outDir, url: process.env.WERFT_PUBLISH_URL, secret: process.env.WERFT_PUBLISH_SECRET,
      // The admin needs the gateway, which PHP web space cannot run; editors use the build host's admin.
      exclude: site.admin === false ? [] : [site.admin ?? 'admin'], log: console.log,
    });
  },
  secret() {
    console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url'));
  },
  // werft user add|set|remove|list <email> [--role r] [--name n] [--password p] [dir]
  async user() {
    const [action = 'list', email] = positional;
    const site = positional[2] ?? '.';
    const file = path.join(site, USERS_FILE);
    const users = parseUsers(await fs.readFile(file, 'utf8').catch(() => ''));
    if (action === 'list') {
      for (const u of users) console.log(`${u.email}\t${u.role}\t${u.name ?? ''}`);
      return;
    }
    if (!email) throw new Error('Which e-mail address?');
    const existing = findUser(users, email);
    let next;
    if (action === 'remove') {
      if (!existing) throw new Error(`No user ${email}`);
      next = users.filter((u) => u !== existing);
    } else if (action === 'add' || action === 'set') {
      if (action === 'add' && existing) throw new Error(`${email} exists; use "werft user set".`);
      if (action === 'set' && !existing) throw new Error(`No user ${email}`);
      const role = option('role') ?? existing?.role ?? 'administrator';
      if (!ROLES[role]) throw new Error(`Roles: ${Object.keys(ROLES).join(', ')}`);
      let password = option('password') ?? process.env.WERFT_PASSWORD;
      if (!password && (action === 'add' || args.includes('--password-prompt'))) password = await ask('Password (min. 10 characters): ', { hidden: true });
      if (password !== undefined && password.length < 10) throw new Error('Passwords need at least 10 characters.');
      const user = { ...existing, email: existing?.email ?? email, name: option('name') ?? existing?.name ?? email, role };
      if (password) user.password = await hashPassword(password, option('iterations') ? Number(option('iterations')) : undefined);
      next = existing ? users.map((u) => (u === existing ? user : u)) : [...users, user];
    } else {
      throw new Error(`Unknown action ${action}`);
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, serializeUsers(next));
    console.log(`Updated ${file}. The gateway reads users from the branch, so commit it:\n  git add ${file} && git commit -m "Users" -- ${file}`);
  },
  help() {
    console.log(`Usage: werft <command> [options]

  init [dir] [--project name]                 Create a minimal working werft site without overwriting existing files
  build [dir] [--out dir] [--now iso-date]   Build the site
  check [dir] [--strict] [--now iso-date]     Check content, build and check links, media, alt texts (--strict: warnings fail)
  smoke [dir]                                Check gateway sign-in, saving and form submissions on a temporary copy
  dev [dir] [--port 8787] [--out dir]         Local server: site, /admin and gateway on this git checkout
  serve [dir] [--port] [--host] [--out dir]   Same for production; needs WERFT_SECRET, publishes scheduled entries
  user list|add|set|remove [email] [dir]      Manage .werft/users.json (--role, --name, --password)
  publish [dir]                               Send the build to werft-publish.php (WERFT_PUBLISH_URL, WERFT_PUBLISH_SECRET)
  secret                                      Print a new random secret

Roles: ${Object.entries(ROLES).map(([k, r]) => `${k} (${r.label})`).join(', ')}`);
  },
};

if (!commands[command]) { commands.help(); process.exit(1); }
try { await commands[command](); } catch (error) { console.error(error.message); process.exit(1); }
