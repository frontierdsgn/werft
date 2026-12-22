// Node server for a werft site: serves the built site and the admin, runs the gateway on a local git
// checkout and rebuilds after every change. Used by `werft dev` and for self-hosting on a server
// with Node (`werft serve`).
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { MAX_SAVE_BYTES, mediaType } from '../lib/media.js';
import { buildToDisk, loadSite } from '../lib/node.js';
import { splatPattern } from '../lib/redirects.js';
import { createGateway, gatewaySite } from '../gateway/core.js';
import { MAX_CONTROL_BYTES } from '../gateway/body.js';
import { MAX_FORM_BYTES } from '../gateway/submissions.js';
import { gitStorage } from '../gateway/storage/git.js';
import { mailFromEnv } from '../gateway/mail.js';
import { smtpFromEnv } from '../gateway/mail-smtp.js';
import { devReload } from './dev.js';

const FONTS = { woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' };
const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', ico: 'image/x-icon', txt: 'text/plain; charset=utf-8', xml: 'application/xml', ...FONTS, map: 'application/json', webmanifest: 'application/manifest+json' };

// The request's path and query on the listening origin; throws on a malformed request target.
function requestURL(req, origin) {
  const target = new URL(req.url.startsWith('/') ? origin + req.url : req.url, origin);
  const url = new URL(origin);
  url.pathname = target.pathname.replace(/^\/+/, '/');
  url.search = target.search;
  if (decodeURIComponent(url.pathname).includes('\0')) throw new URIError('Invalid request path');
  return url;
}

async function toRequest(req, url, limit) {
  if (Number(req.headers['content-length']) > limit) return null;
  const chunks = [];
  let size = 0;
  // Leave the socket open on early return so the server can send the 413.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  const body = chunks.length ? Buffer.concat(chunks) : undefined;
  return new Request(url, { method: req.method, headers: req.headers, body: ['GET', 'HEAD'].includes(req.method) ? undefined : body });
}

async function send(res, response) {
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

// Whether `file` lies inside `dir` (a prefix test would also accept a sibling such as _site-old).
const inside = (dir, file) => { const rel = path.relative(dir, file); return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`); };

async function serveFile(res, outDir, pathname, status = 200, inject, again = true) {
  let file = path.join(outDir, decodeURIComponent(pathname));
  if (!inside(outDir, file)) return false;
  try {
    // Symbolic links in the output must not lead out of it either.
    if (!inside(await fs.realpath(outDir), await fs.realpath(file))) return false;
    if ((await fs.stat(file)).isDirectory()) {
      if (!pathname.endsWith('/')) { res.writeHead(301, { location: `${pathname}/` }); res.end(); return true; }
      file = path.join(file, 'index.html');
    }
    const ext = path.extname(file).slice(1).toLowerCase();
    const data = await fs.readFile(file);
    res.writeHead(status, { 'content-type': mediaType(file) ?? TYPES[ext] ?? 'application/octet-stream', 'cache-control': 'no-cache',
      // Preview links and the editor's thumbnails run in a sandbox without an origin, and a browser
      // loads fonts only with CORS. The site's fonts are public files; Cloudflare Pages sends this too.
      ...(Object.hasOwn(FONTS, ext) && { 'access-control-allow-origin': '*' }) });
    res.end(inject && ext === 'html' ? inject(file, data.toString()) : data);
    return true;
  } catch (error) {
    // The file may be missing only because a build was just replacing the site (buildToDisk). It does
    // that without a pause, so it is done by now: look once more.
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return again && serveFile(res, outDir, pathname, status, inject, false);
    throw error;
  }
}

// For an address the site does not have: the nearest 404.html above it (en/404.html for /en/…, else
// 404.html), with status 404, as Cloudflare Pages does.
async function serveNotFound(res, outDir, pathname, inject) {
  const folders = pathname.split('/').slice(1, -1);
  for (let i = folders.length; i >= 0; i--) {
    if (await serveFile(res, outDir, `/${folders.slice(0, i).map((f) => `${f}/`).join('')}404.html`, 404, inject)) return true;
  }
  return false;
}

// options: { dir, out (build output directory, relative to dir or absolute), port, host, secret,
// branch, tickMinutes, mail (the e-mail driver when WERFT_MAIL
// is unset: 'log' in werft dev, none in werft serve), dev (werft dev: links in e-mails lead to the
// listening address and source edits rebuild and reload the page) }
export async function serve({ dir = '.', port = 8787, host = '127.0.0.1', secret, branch, tickMinutes = 0, mail, dev = false, log = console.log, out } = {}) {
  const root = path.resolve(dir);
  const render = dev ? { site: {}, theme: {} } : await loadSite(root);
  const gatewayConfig = gatewaySite(render.site, render.theme);
  let outDir = path.resolve(root, out ?? render.site.output ?? '_site');
  const storage = await gitStorage(root);
  const { execFileSync } = await import('node:child_process');
  branch ??= execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

  let building = null;
  let again = false;
  let refreshAdmin = false;
  // Whether the last build failed: the site stays as it was until a build succeeds.
  let failed = false;
  let unsafeOutput;
  let starting = true;
  const live = dev && devReload(root, rebuild, log, out);
  async function rebuild(reason, reloadAdmin = false) {
    refreshAdmin ||= reloadAdmin;
    if (building) { again = true; return building; }
    building = (async () => {
      do {
        again = false;
        const reload = refreshAdmin;
        refreshAdmin = false;
        const started = Date.now();
        try {
          const result = await buildToDisk(root, { out, importModule: live ? live.importer(reload) : undefined });
          failed = false;
          unsafeOutput = undefined;
          if (live) {
            Object.assign(gatewayConfig, gatewaySite(result.site, result.theme));
            Object.assign(render, { site: result.site, theme: result.theme });
            outDir = result.outDir;
            live.built(null, reload);
          }
          log(`Built ${result.files.length} files in ${Date.now() - started} ms${reason ? ` (${reason})` : ''}`);
        } catch (error) {
          failed = true;
          if (error?.code === 'WERFT_UNSAFE_OUTPUT') {
            if (starting) unsafeOutput = error;
            else log(error.message);
          } else log(`Build failed: ${error?.stack ?? error}`);
          if (live) live.built(error?.message ?? String(error), reload);
        }
      } while (again);
      building = null;
    })();
    return building;
  }
  await rebuild('start');
  starting = false;
  if (unsafeOutput) throw unsafeOutput;
  // The first import tells the watcher which output folders to leave out.
  if (live) live.watch();

  const liveBuild = async () => {
    try { return JSON.parse(await fs.readFile(path.join(outDir, render.site.base ?? '', '_werft/build.json'), 'utf8')); } catch { return null; }
  };
  // The server's own timer publishes scheduled entries; the key lets it call the tick.
  const tickKey = crypto.randomUUID();
  const gateway = createGateway({
    storage, secret, branch, tickKey, allowLogMail: dev,
    turnstileSecret: process.env.TURNSTILE_SECRET_KEY || undefined,
    mail: mailFromEnv(process.env, { fallback: mail, log, drivers: { smtp: smtpFromEnv } }),
    alertTo: process.env.WERFT_ALERT_TO || undefined,
    site: gatewayConfig,
    render,
    onCommit: (commit) => {
      if (live) live.committed(commit.paths);
      rebuild(commit.message);
    },
    onTick: ({ due }) => rebuild(`scheduled: ${due.join(', ')}`),
    lastBuild: async () => (await liveBuild())?.built_at ?? null,
    live: liveBuild,
    // A save that is not online yet is in the build under way, or the last build failed.
    progress: ({ included }) => (included ? null : building ? { state: 'publishing' } : failed ? { state: 'stopped', reason: { kind: 'build' } } : null),
  });

  const redirects = async () => {
    try { return JSON.parse(await fs.readFile(path.join(outDir, render.site.base ?? '', '_werft/build.json'), 'utf8')).redirects ?? []; } catch { return []; }
  };

  // Links in e-mails lead to the listening address on werft dev; otherwise (werft serve, behind
  // a proxy) to the site setting url, never to a Host header someone sent.
  const listeningOrigin = () => {
    const own = ['0.0.0.0', '::'].includes(host) ? 'localhost' : host;
    return `http://${own.includes(':') ? `[${own}]` : own}:${server.address().port}`;
  };
  const localOrigin = () => dev ? listeningOrigin() : undefined;

  const server = http.createServer(async (req, res) => {
    try {
      let url;
      try {
        url = requestURL(req, listeningOrigin());
      } catch {
        res.writeHead(400, { 'content-type': TYPES.txt });
        return res.end('Die Adresse ist ungültig.');
      }
      if (live && live.handle(req, res, url.pathname)) return;
      if (url.pathname === '/api/werft' || url.pathname.startsWith('/api/werft/')) {
        const form = url.pathname.startsWith('/api/werft/forms/');
        const save = req.method === 'POST' && /^\/api\/werft\/api\/v1\/repos\/[^/]+\/[^/]+\/contents$/.test(url.pathname);
        const limit = form ? MAX_FORM_BYTES : save ? MAX_SAVE_BYTES : MAX_CONTROL_BYTES;
        const request = await toRequest(req, url, limit);
        if (!request) {
          const message = form ? 'Die Nachricht ist zu lang.' : 'Die Anfrage ist zu groß.';
          const json = !form || (req.headers.accept ?? '').includes('application/json');
          res.writeHead(413, { connection: 'close', 'content-type': json ? TYPES.json : 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
          return res.end(json ? JSON.stringify({ message }) : message);
        }
        const response = await gateway(request, { address: req.socket.remoteAddress, origin: localOrigin() });
        return send(res, response ?? new Response('Not found', { status: 404 }));
      }
      for (const { from, to, status } of await redirects()) {
        const splat = from.includes('*') ? new RegExp(splatPattern(from)).exec(url.pathname)?.[1] : undefined;
        if (from !== url.pathname && splat === undefined) continue;
        const location = splat === undefined ? to : to.replace(':splat', () => splat);
        res.writeHead(status ?? 301, { location: to.startsWith('/') && !to.startsWith('//') ? location.replace(/^\/+/, '/') : location });
        return res.end();
      }
      const inject = live ? live.injector(render.site.admin === false ? null : path.join(outDir, render.site.admin ?? 'admin')) : undefined;
      const pending = building;
      if (await serveFile(res, outDir, url.pathname, 200, inject)) return;
      // The editor can request a newly uploaded image as soon as the save commits,
      // before the build containing that image has replaced the previous site.
      if (pending && mediaType(url.pathname)) {
        await pending;
        if (await serveFile(res, outDir, url.pathname, 200, inject)) return;
      }
      if (await serveNotFound(res, outDir, url.pathname, inject)) return;
      const ext = path.extname(url.pathname).toLowerCase();
      if (live && live.failed && (!ext || ext === '.html')) {
        res.writeHead(503, { 'content-type': TYPES.html, 'cache-control': 'no-cache' });
        return res.end(inject(null, '<!doctype html><html lang="de"><body></body></html>'));
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    } catch (error) {
      log(`Request failed: ${error.stack ?? error}`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(port, host, resolve));
  const url = `http://${host.includes(':') ? `[${host}]` : host}:${server.address().port}`;
  const timer = tickMinutes > 0 && setInterval(() => gateway(new Request(`${listeningOrigin()}/api/werft/tick?key=${tickKey}`), { origin: localOrigin() }).catch(() => {}), tickMinutes * 60000);
  return {
    server, rebuild, url,
    async close() {
      if (timer) clearInterval(timer);
      if (live) live.close();
      await new Promise((resolve) => server.close(resolve));
      await building;
    },
  };
}
