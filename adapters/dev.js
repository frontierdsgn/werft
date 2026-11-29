import { randomUUID } from 'node:crypto';
import { watch } from 'node:fs';
import modules from 'node:module';
import path from 'node:path';
import { loadSite } from '../lib/node.js';
import { resolveSync } from './dev-imports.js';

const EVENTS = '/_werft/dev/events';
const CLIENT = '/_werft/dev/client.js';
const SCRIPT = `
const { revision, view } = document.currentScript.dataset;
const events = new EventSource('${EVENTS}');
let notice, retry;
events.onmessage = ({ data }) => {
  const state = JSON.parse(data);
  clearTimeout(retry);
  if (state.error !== null) {
    if (!notice) {
      notice = document.createElement('pre');
      notice.setAttribute('role', 'alert');
      notice.style.cssText = 'position:fixed;inset:0 0 auto;z-index:2147483647;margin:0;padding:1em;max-height:50vh;overflow:auto;white-space:pre-wrap;background:#300;color:#fff';
      document.body.append(notice);
    }
    notice.textContent = 'Fehler beim Erstellen der Website:\\n' + state.error;
    return;
  }
  notice?.remove();
  notice = undefined;
  if (state[view] === revision) return;
  function reload() {
    if (!document.dispatchEvent(new Event('werft:reload', { cancelable: true }))) {
      retry = setTimeout(reload, 500);
      return;
    }
    events.close();
    location.reload();
  }
  reload();
};
`;

let registered = false;

export function devReload(root, rebuild, log) {
  if (!registered) {
    if (modules.registerHooks) modules.registerHooks({ resolve: resolveSync });
    else modules.register('./dev-imports.js', import.meta.url);
    registered = true;
  }
  const clients = new Set();
  const outputs = new Set();
  const state = { page: randomUUID(), admin: randomUUID(), error: null };
  let changes = new Set();
  let timer;
  let watcher;

  function sendState(client) {
    client.write(`data: ${JSON.stringify(state)}\n\n`);
  }

  return {
    async load() {
      const revision = randomUUID();
      const loaded = await loadSite(root, { importModule: (url) => {
        url.searchParams.set('werft-dev', revision);
        return import(url);
      } });
      const output = path.resolve(root, loaded.site.output ?? '_site');
      for (const dir of [output, output + '.next', output + '.old']) outputs.add(dir);
      return loaded;
    },
    watch() {
      watcher = watch(root, { recursive: true }, (_type, name) => {
        const file = name && path.resolve(root, name);
        if (file && (name.split(path.sep).some((part) => part === '.git' || part === 'node_modules') ||
          [...outputs].some((dir) => file === dir || file.startsWith(dir + path.sep)))) return;
        changes.add(file);
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (changes.size) rebuild('files changed', true);
          changes = new Set();
        }, 100);
      });
      watcher.on('error', (error) => log(`Watch failed: ${error.message}`));
    },
    committed(paths) {
      for (const file of paths) changes.delete(path.resolve(root, file));
    },
    built(error, reloadAdmin) {
      if (error !== null) state.error = error;
      else {
        state.page = randomUUID();
        if (reloadAdmin || state.error) state.admin = randomUUID();
        state.error = null;
      }
      for (const client of clients) sendState(client);
    },
    handle(req, res, pathname) {
      if (req.method !== 'GET') return false;
      if (pathname === EVENTS) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        clients.add(res);
        res.on('close', () => clients.delete(res));
        sendState(res);
        return true;
      }
      if (pathname === CLIENT) {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' });
        res.end(SCRIPT);
        return true;
      }
      return false;
    },
    injector(adminDir) {
      const revisions = { page: state.page, admin: state.admin };
      return (file, html) => {
        const view = adminDir && file === path.join(adminDir, 'index.html') ? 'admin' : 'page';
        const script = `<script defer src="${CLIENT}" data-view="${view}" data-revision="${revisions[view]}"></script>`;
        const end = html.search(/<\/body>(?=\s*(?:<\/html>\s*)?$)/i);
        return end === -1 ? html + script : html.slice(0, end) + script + html.slice(end);
      };
    },
    get failed() { return state.error !== null; },
    close() {
      watcher?.close();
      clearTimeout(timer);
      for (const client of clients) client.end();
    },
  };
}
