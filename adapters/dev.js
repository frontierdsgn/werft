import { randomUUID } from 'node:crypto';
import { lstatSync, readdirSync, watch } from 'node:fs';
import modules from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveSync } from './dev-imports.js';

const EVENTS = '/_werft/dev/events';
const CLIENT = '/_werft/dev/client.js';
const SCRIPT = `
const { revision, view } = document.currentScript.dataset;
const events = new EventSource('${EVENTS}');
const editor = view === 'admin' && document.querySelector('#ve-app');
let notice, observer, retry;
function placeNotice() {
  const editorBody = editor && !editor.hidden && editor.querySelector('#ve-body');
  if (editorBody) {
    notice.id = 've-dev-notice';
    notice.style.position = 'static';
    editorBody.before(notice);
  } else {
    notice.removeAttribute('id');
    notice.style.position = 'fixed';
    document.body.append(notice);
  }
}
events.onmessage = ({ data }) => {
  const state = JSON.parse(data);
  clearTimeout(retry);
  if (state.error !== null) {
    if (!notice) {
      notice = document.createElement('pre');
      notice.setAttribute('role', 'alert');
      notice.style.cssText = 'position:fixed;inset:0 0 auto;z-index:2147483647;margin:0;padding:1em;max-height:50vh;overflow:auto;white-space:pre-wrap;background:#300;color:#fff';
      placeNotice();
      if (editor) {
        observer = new MutationObserver(placeNotice);
        observer.observe(editor, { attributes: true, attributeFilter: ['hidden'] });
      }
    }
    notice.textContent = 'Fehler beim Erstellen der Website:\\n' + state.error;
    return;
  }
  observer?.disconnect();
  observer = undefined;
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

// Node 22 on Linux emulates recursive watches by inspecting the directory again for
// each new file. During a large import that can leave the editor waiting for minutes.
// Watch directories there, adding a whole subtree when it is created or moved in.
function watchSources(root, ignore, change, error) {
  if (process.platform !== 'linux' || !process.versions.node.startsWith('22.')) {
    return watch(root, { recursive: true }, (_, name) => {
      const file = name && path.resolve(root, name);
      if (!file || !ignore(file)) change(file);
    }).on('error', error);
  }
  const dirs = new Map();
  function remove(dir) {
    for (const [file, watcher] of dirs) {
      if (file !== dir && !file.startsWith(dir + path.sep)) continue;
      watcher.close();
      dirs.delete(file);
    }
  }
  function add(dir) {
    try {
      const watcher = watch(dir, (type, name) => {
        if (dirs.get(dir) !== watcher) return;
        if (!name) return change(null);
        const file = path.join(dir, name);
        if (ignore(file)) return;
        if (type === 'rename') {
          if (dirs.has(file)) remove(file);
          try {
            if (lstatSync(file, { throwIfNoEntry: false })?.isDirectory()) add(file);
          } catch (e) { error(e); }
        }
        change(file);
      });
      watcher.on('error', error);
      dirs.set(dir, watcher);
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory() && !ignore(file)) add(file);
      }
    } catch (e) { if (e.code !== 'ENOENT') error(e); }
  }
  add(root);
  return { close: () => remove(root) };
}

export function devReload(root, rebuild, log, out) {
  if (!registered) {
    if (modules.registerHooks) modules.registerHooks({ resolve: resolveSync });
    else modules.register('./dev-imports.js', import.meta.url);
    registered = true;
  }
  const clients = new Set();
  const outputs = new Set();
  const state = { page: randomUUID(), admin: randomUUID(), error: null };
  const config = path.join(root, 'werft.config.js');
  const configURL = pathToFileURL(config).href;
  let revision = randomUUID();
  let contentDirs = [];
  let refreshEditor = false;
  let changes = new Set();
  let timer;
  let watcher;

  function sendState(client) {
    client.write(`data: ${JSON.stringify(state)}\n\n`);
  }

  return {
    importer(reload) {
      if (reload) revision = randomUUID();
      const current = revision;
      return async (url) => {
        const isConfig = url.href === configURL;
        url.searchParams.set('werft-dev', current);
        const module = await import(url);
        if (isConfig) {
          const site = module.default;
          const output = path.resolve(root, out ?? site.output ?? '_site');
          for (const dir of [output, output + '.next', output + '.old']) outputs.add(dir);
          contentDirs = [site.contentDir ?? site.content ?? 'content', ...(site.mediaDirs ?? [])].map((dir) => path.resolve(root, dir));
        }
        return module;
      };
    },
    watch() {
      const ignore = (file) => path.relative(root, file).split(path.sep).some((part) => part === '.git' || part === 'node_modules') ||
        [...outputs].some((dir) => file === dir || file.startsWith(dir + path.sep));
      watcher = watchSources(root, ignore, (file) => {
        changes.add(file);
        clearTimeout(timer);
        timer = setTimeout(() => {
          // The gateway writes content and media before it reports the commit.
          if (changes.size) rebuild('files changed', [...changes].some((file) => !file || file === config ||
            !contentDirs.some((dir) => file === dir || file.startsWith(dir + path.sep))));
          changes = new Set();
        }, 100);
      }, (error) => log(`Watch failed: ${error.message}`));
    },
    committed(paths) {
      for (const file of paths) changes.delete(path.resolve(root, file));
    },
    built(error, reloadAdmin) {
      refreshEditor ||= reloadAdmin;
      if (error !== null) state.error = error;
      else {
        state.page = randomUUID();
        if (refreshEditor) state.admin = randomUUID();
        refreshEditor = false;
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
