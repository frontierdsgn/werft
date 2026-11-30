// The editor: the site's pages, posts and settings in two views that share the sidebar, the top bar
// and the unsaved changes. "Auf der Seite" shows each page as the site will publish it and edits it
// where it appears: texts are changed on the page, images replaced by clicking them, sections and
// list entries added, moved and removed once the layout is unlocked. "Formular" shows the same
// content as large, plain forms beside a live preview (form-view.js). Changes stay in the browser
// until "Speichern", which stores every changed file in one commit through the gateway.
import { schema as adminSchema, schemaForContent, validateField, validateFields, visibleLength, allowsSection, canShiftSections, isFixedSection, nextFormFieldName } from 'werft/schema';
import { createContext, mediaPaths, markdown, raw, escape, imageSize, isPublic, isScheduled, isExpired } from 'werft';
import { downscale, downscaleTarget, maxSize, replaceEverywhere, picturesOf } from 'werft/images';
import { isImage, matchesMediaType, mediaAccept, mediaLimitMB, mediaMaxBytes, mediaType, MAX_MEDIA_BYTES } from 'werft/media';
import { siteLanguages, languageDir, localize, deepMerge, differences, pageFile, siteAddresses, postTypesOf, taxonomiesOf } from 'werft/content';
import { requireUser, loadSite, api, signOut, useLocale } from './session.js';
import { disarm, postPreview } from './preview.js';
import { renderUnknownBlock } from './unknown-section.js';
import { pageRenderer, editableOn, mapDocument, getAt, setAt, textOf, unmark } from './visual-map.js';
import { buildForm, emptyValue, revealField } from './visual-form.js';
import { toMarkdown, formatBar, editableAsRich, restoreLinks } from './visual-rich.js';
import { formView, mediaView, submissionsView, usersView, deletedView, accountView } from './form-view.js';
import { retargetLink, retargetLinks, mentions, movedRedirects, retargetParents } from './rename.js';
import { draftKey, collectDraft, changedSince, applyDraft } from './drafts.js';
import { duplicatePage } from './duplicate.js';
import { entryOf, deletedEntries, restoredEntry } from './deleted.js';
import { textsOf, search } from './search.js';
import { helpContent } from './help.js';
import { chooseLink } from './link-dialog.js';
import { entryTargets, NEW_WINDOW, isWebLink } from './links.js';
import { t, locale, intlLocale, fieldText } from './i18n.js';
import { lengthStatus, listStatus, fieldIssues, collectSaveErrors, saveBlockedMessage } from './limits.js';
import { PHONE_BREAKPOINT, initialPhoneState, transitionViewport, previewMetrics, desktopOnlyVisual, cameraUploadAvailable, resolveImageTarget } from './phone.js';

const REPO = '/api/v1/repos/werft/site';
const { site, theme, base } = await loadSite();
const me = await requireUser(site.name);
const { branch } = await api('/status');
const contentDir = site.contentDir ?? site.content ?? 'content';
const mediaDir = site.mediaDirs?.[0] ?? 'assets/img';
const maxMedia = mediaMaxBytes(site);
const siteURL = new URL(base, location.origin).href;
const can = (kind) => (me.editable ?? []).includes(kind);
const schema = adminSchema({ site, theme, editable: me.editable, statuses: me.statuses, role: me.role });
const resolveSchema = schemaForContent({ site, theme });
const validatedPaths = new Set();
const collection = (name) => schema.collections.find((c) => c.name === name);
const settingsFile = (name) => collection('settings')?.files.find((f) => f.name === name);
// The theme's post types and taxonomies. A post is the source post.<type>:<slug>, a term
// term.<taxonomy>:<slug> (post:<slug>, from earlier addresses, is a post of the first type).
const postTypes = postTypesOf(theme);
const taxonomies = taxonomiesOf(theme);
const postKind = (type) => `post.${type}`;
const typeOfKind = (kind) => (kind === 'post' ? postTypes[0] : String(kind).startsWith('post.') ? postTypes.find((t) => t.name === kind.slice(5)) : undefined);
const taxonomyOfKind = (kind) => (String(kind).startsWith('term.') ? taxonomies.find((t) => t.name === kind.slice(5)) : undefined);
const isPost = (source) => !!typeOfKind(String(source).split(':')[0]);
const isTerm = (source) => !!taxonomyOfKind(String(source).split(':')[0]);
const typeOf = (source) => typeOfKind(String(source).split(':')[0]);
// A site in several languages is edited one language at a time; its first language is the default.
const languages = siteLanguages(site);
const defaultLang = languages[0];
let lang = defaultLang;
const isDefault = (l = lang) => !languages.length || l === defaultLang;
const langDir = (l = lang) => languageDir(contentDir, languages, l);
const langPrefix = (l = lang) => (isDefault(l) ? '' : `${l}/`);
const languageName = (code) => { try { return new Intl.DisplayNames([locale()], { type: 'language' }).of(code); } catch { return code; } };

const $ = (selector) => document.querySelector(selector);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
};
const button = (text, title, onClick, className = 've-tool') => {
  const b = el('button', { type: 'button', className, title: title ?? '' }, text);
  if (title) b.setAttribute('aria-label', title);
  b.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); onClick(event); });
  return b;
};

// ---- Content: every JSON file of the content directory, as stored and as edited ----
const files = new Map(); // path → { sha, saved: text | null, data: object | null }
// The last save in this tab and whether it is online: { commit, paths, titles, state, since, reason,
// until, tries, timer, busy }.
let live = null;
const canon = (data) => JSON.stringify(data);
const fileText = (data) => `${JSON.stringify(data, null, 2)}\n`;
const decodeBase64 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
function encodeBase64(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

const { tree } = await api(`${REPO}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
const contentPaths = tree.map((e) => e.path).filter((p) => p.startsWith(`${contentDir}/`) && p.endsWith('.json'));
for (const f of (await api(`${REPO}/file-contents?ref=${encodeURIComponent(branch)}`, { method: 'POST', body: { files: contentPaths } })).filter(Boolean)) {
  const text = decodeBase64(f.content);
  files.set(f.path, { sha: f.sha, saved: canon(JSON.parse(text)), data: JSON.parse(text) });
}
const media = await fetch(`${base}_werft/media.json`).then((r) => (r.ok ? r.json() : {}), () => ({}));
for (const { path, size } of tree) {
  const type = mediaType(path);
  if (type && site.mediaDirs?.some((dir) => path.startsWith(`${dir}/`))) media[path] ??= { type, size };
}
const uploads = new Map(); // site-relative path → { base64, url }
const removed = new Set(); // media files to delete with the next save
const pendingMediaBytes = () => [...uploads].reduce((total, [path, upload]) => total + (upload.saved ? 0 : media[path].size), 0);
const uploadLimitMessage = () => t('upload.totalTooLarge', { mb: mediaLimitMB(MAX_MEDIA_BYTES, intlLocale()) });

const FOLDERS = { page: 'pages', pattern: 'patterns', form: 'forms',
  ...Object.fromEntries(postTypes.map((t) => [postKind(t.name), t.name])), ...Object.fromEntries(taxonomies.map((t) => [`term.${t.name}`, t.name])) };
const SETTINGS = { settings: 'site', menus: 'menus', redirects: 'redirects' };
const slugOf = (path) => path.split('/').pop().replace(/\.json$/, '');
const slugsAt = (dir) => [...files].filter(([p, f]) => f.data && p.startsWith(`${dir}/`)).map(([p]) => slugOf(p));
// A language's posts of a type: its own once it has some, else the default language's, shared by all.
const postDir = (l = lang, type = postTypes[0]?.name) => (isDefault(l) || !slugsAt(`${langDir(l)}/${type}`).length ? `${contentDir}/${type}` : `${langDir(l)}/${type}`);
// The file of a source in a language (the editor's, unless named). Redirects are shared.
function fileOf(source, l = lang) {
  const [kind, slug] = source.split(':');
  if (kind === 'redirects') return `${contentDir}/settings/redirects.json`;
  if (SETTINGS[kind]) return `${langDir(l)}/settings/${SETTINGS[kind]}.json`;
  if (typeOfKind(kind)) return `${postDir(l, typeOfKind(kind).name)}/${slug}.json`;
  return `${langDir(l)}/${FOLDERS[kind]}/${slug}.json`;
}
// Patterns and forms another language has not translated yet are the default language's; one is
// copied into the language when it is first opened there, and saved only once it was changed.
const copies = new Map(); // path → the copied text
function dataOf(source) {
  const kind = source.split(':')[0];
  if (!isDefault() && (kind === 'settings' || kind === 'menus')) return viewOf(kind);
  const path = fileOf(source);
  const original = !isDefault() && !files.has(path) && (kind === 'pattern' || kind === 'form' || isTerm(source)) && files.get(fileOf(source, defaultLang))?.data;
  if (original) {
    files.set(path, { sha: null, saved: null, data: structuredClone(original) });
    copies.set(path, canon(original));
  }
  if (!files.has(path)) files.set(path, { sha: null, saved: null, data: SETTINGS[source] ? (source === 'redirects' ? { redirects: [] } : {}) : null });
  return files.get(path).data;
}
// A copy that was not changed is no change.
const unchangedCopy = (path, f) => f.saved === null && f.data !== null && copies.get(path) === canon(f.data);
// The slugs of a folder (pages, patterns, forms, the post type) in a language. A language shows
// the default language's patterns and forms it has not translated.
function slugsIn(folder, l = lang) {
  if (postTypes.some((t) => t.name === folder)) return slugsAt(postDir(l, folder));
  const own = slugsAt(`${langDir(l)}/${folder}`);
  return isDefault(l) || folder === 'pages' ? own : [...new Set([...own, ...slugsAt(`${contentDir}/${folder}`)])];
}

// Site settings and menus of a language other than the default are edited complete, as the site
// shows them; their file keeps only what differs from the default language (and what it held
// before), so a value changed in the default language still reaches every language.
const views = new Map(); // "lang:kind" → { kind, lang, data }
function viewOf(kind) {
  const key = `${lang}:${kind}`;
  if (!views.has(key)) {
    const base = files.get(fileOf(kind, defaultLang))?.data ?? {};
    const own = files.get(fileOf(kind))?.data ?? {};
    // Menus are replaced per location, settings merged key by key.
    views.set(key, { kind, lang, data: kind === 'menus' ? structuredClone({ ...base, ...own }) : deepMerge(base, own) });
  }
  return views.get(key).data;
}
function syncViews() {
  for (const { kind, lang: l, data } of views.values()) {
    const path = fileOf(kind, l);
    const f = files.get(path);
    const own = differences(data, files.get(fileOf(kind, defaultLang))?.data ?? {}, f?.saved ? JSON.parse(f.saved) : null, kind === 'menus' ? 1 : Infinity);
    if (f && (f.saved !== null || Object.keys(own).length)) f.data = own;
    else if (f) files.delete(path);
    else if (Object.keys(own).length) files.set(path, { sha: null, saved: null, data: own });
  }
}

// The content as the theme sees it, in the editor's language (or another).
function content(l = lang) {
  syncViews();
  const revive = mediaPaths(site);
  const copy = (data) => JSON.parse(JSON.stringify(data), revive);
  const folder = (dir) => [...files].filter(([p, f]) => f.data && p.startsWith(`${dir}/`)).map(([p, f]) => ({ ...copy(f.data), slug: slugOf(p) })).sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const one = (path, fallback) => (files.get(path)?.data ? copy(files.get(path).data) : fallback);
  const of = (dir) => {
    const types = Object.fromEntries(postTypes.map((t) => [t.name, folder(`${dir}/${t.name}`)]));
    return {
      pages: folder(`${dir}/pages`), posts: types[postTypes[0]?.name] ?? [], types, patterns: folder(`${dir}/patterns`), forms: folder(`${dir}/forms`),
      terms: Object.fromEntries(taxonomies.map((t) => [t.name, folder(`${dir}/${t.name}`)])),
      settings: one(`${dir}/settings/site.json`, {}), menus: one(`${dir}/settings/menus.json`, {}),
    };
  };
  const all = { ...of(contentDir), redirects: one(`${contentDir}/settings/redirects.json`, { redirects: [] }).redirects ?? [] };
  if (languages.length) all.languages = Object.fromEntries(languages.slice(1).map((l) => [l, of(langDir(l))]));
  return localize(all, { site, lang: l });
}

const changedPaths = () => {
  syncViews();
  return [...files].filter(([p, f]) => (f.data === null ? f.saved !== null : canon(f.data) !== (f.saved ?? copies.get(p)))).map(([p]) => p);
};
const isDirty = () => changedPaths().length > 0 || [...uploads.values()].some((u) => !u.saved) || removed.size > 0;

// ---- Schema: the field definitions the CMS uses, looked up by path ----
function topFields(source, root) {
  const kind = source.split(':')[0];
  if (kind === 'page') return collection('pages')?.fieldsFor(root ?? dataOf(source));
  if (kind === 'pattern') return collection('patterns')?.fields;
  if (kind === 'form') return collection('forms')?.fields;
  if (typeOfKind(kind) || taxonomyOfKind(kind)) return collection(FOLDERS[kind])?.fields;
  return settingsFile(SETTINGS[kind])?.fields;
}
// `root`: the entry's data where the caller has it (the preview's), else it is read with dataOf().
function schemaAt(source, path, root) {
  let node = { widget: 'object', fields: topFields(source, root) ?? [], label: sourceLabel(source) };
  for (let i = 0; i < path.length && node; i++) {
    const key = path[i];
    if (typeof key === 'number') {
      if (node.widget !== 'list') return null;
      if (node.types) {
        const item = getAt(root ?? dataOf(source), path.slice(0, i + 1));
        const type = node.types.find((t) => t.name === item?.[node.typeKey ?? 'type']);
        node = type && { widget: 'object', fields: type.fields, label: type.label };
      } else if (node.field) node = node.field;
      else node = { widget: 'object', fields: node.fields, label: node.label };
    } else node = node.fields?.find((f) => f.name === key) ?? null;
  }
  return node;
}
function sourceLabel(source) {
  const [kind, slug] = source.split(':');
  if (kind === 'pattern') return t('source.pattern', { title: dataOf(source)?.title ?? slug });
  if (kind === 'settings') return t('site');
  if (kind === 'menus') return t('menus');
  if (kind === 'redirects') return t('redirects');
  if (kind === 'form') return t('source.form', { title: dataOf(source)?.title ?? slug });
  if (typeOfKind(kind)) return t('source.post', { kind: typeOfKind(kind).singular ?? t('post'), title: dataOf(source)?.title ?? slug });
  if (taxonomyOfKind(kind)) return t('source.post', { kind: taxonomyOfKind(kind).singular ?? t('term'), title: dataOf(source)?.title ?? slug });
  return t('page');
}
// Whether a pattern or form is shown in the default language because the editor's language has
// none of its own yet.
const untranslated = (source) => !isDefault() && (!files.get(fileOf(source))?.data || unchangedCopy(fileOf(source), files.get(fileOf(source))));
function sharedNote(source) {
  const kind = source.split(':')[0];
  const note = {
    pattern: t('shared.pattern'),
    settings: t('shared.settings'),
    menus: t('shared.menus'),
    form: t('shared.form'),
    ...(taxonomyOfKind(kind) && { [kind]: t('shared.term', { label: taxonomyOfKind(kind).label }) }),
  }[kind];
  if (!note || isDefault()) return note;
  const language = languageName(defaultLang);
  if (kind === 'settings') return `${note} ${t('shared.settingsFrom', { language })}`;
  if (kind === 'menus') return `${note} ${t('shared.menusFrom', { language })}`;
  return untranslated(source) ? `${note} ${t('shared.untranslated', { language })}` : note;
}

// ---- Editor state ----
// The language comes from the address too (#view/source/lang).
const [hashView, hashSource, hashLang] = decodeURIComponent(location.hash.slice(1)).split('/');
const hashOpen = hashSource?.startsWith('post:') && postTypes.length ? `${postKind(postTypes[0].name)}:${hashSource.slice(5)}` : hashSource;
if (languages.includes(hashLang)) lang = hashLang;
let current = slugsIn('pages').includes('index') ? 'index' : slugsIn('pages')[0];
// What the form view opens when the language has no page yet: the default language's home page,
// which it offers to translate.
const pageSource = () => `page:${current ?? (slugsIn('pages', defaultLang).includes('index') ? 'index' : slugsIn('pages', defaultLang)[0] ?? 'index')}`;
// The view, and what the form view shows: a source (page:<slug>, post:<slug>, settings, …), or
// `media`, `submissions`, `users` or `account`. Both come from the address, then from the last visit.
const phoneQuery = matchMedia(`(max-width: ${PHONE_BREAKPOINT}px)`);
const isPhone = () => phoneQuery.matches;
const initial = initialPhoneState({ width: innerWidth, hashOpen, hashView, savedView: localStorage.getItem('werft.view') });
let view = initial.view;
let phoneScreen = initial.phoneScreen;
let selection = pageSource();
let showPreview = initial.showPreview;
let desktopPreview = initial.desktopPreview;
let editing = false;
let locked = true;
let device = 'desktop';
let model = null; // what the page shows where: mapDocument's lookups plus texts and images
let hover = {};
let selected = null; // section index
let active = null; // { el, source, path, mode }
const undoStack = [];
const redoStack = [];
const onPage = () => editing && view === 'visual';

const snapshot = () => { syncViews(); return JSON.stringify([...files].map(([p, f]) => [p, f.data]).concat([['', [...removed]]])); };
function restore(snap) {
  views.clear();
  const data = new Map(JSON.parse(snap));
  removed.clear();
  for (const path of data.get('') ?? []) removed.add(path);
  data.delete('');
  for (const [path, f] of [...files]) {
    if (data.has(path)) f.data = data.get(path);
    else if (f.saved === null) files.delete(path);
    else f.data = null;
  }
  for (const [path, d] of data) if (!files.has(path)) files.set(path, { sha: null, saved: null, data: d });
}
function checkpoint() {
  undoStack.push(snapshot());
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
}
// After a change outside a form: the page and the form are drawn again.
function refresh() {
  closePanel();
  draw();
  if (view === 'form') drawForm();
}
// A change made by a toolbar or dialog: one undo step, then the page is drawn again.
function change(fn) {
  checkpoint();
  fn();
  refresh();
}
function undo() {
  if (!undoStack.length) return;
  redoStack.push(snapshot());
  restore(undoStack.pop());
  refresh();
}
function redo() {
  if (!redoStack.length) return;
  undoStack.push(snapshot());
  restore(redoStack.pop());
  refresh();
}

// ---- Page frame ----
const frame = $('#ve-frame');
await new Promise((resolve) => { frame.addEventListener('load', resolve, { once: true }); frame.srcdoc = '<!doctype html><html><head></head><body></body></html>'; });
const doc = frame.contentDocument;
const win = frame.contentWindow;
const baseEl = Object.assign(doc.createElement('base'), { href: siteURL });
const frameStyle = doc.createElement('style');
frameStyle.textContent = `html.ve-editing [data-werft-field][contenteditable]{cursor:text;outline:none}
  html.ve-editing a,html.ve-editing button,html.ve-editing summary{cursor:default}
  html.ve-editing [data-werft-image],html.ve-editing [data-werft-part]{cursor:pointer}
  html.ve-editing :is([data-werft-image],[data-werft-section]):focus-visible{outline:3px solid #2563eb!important;outline-offset:3px}
  [contenteditable]:empty::before{content:"…";opacity:.4}
  .ve-preview-note,.ve-unknown-section{margin:0;padding:10px 16px;background:#1f1c19;color:#fff;font:600 15px/1.4 system-ui,sans-serif}
  .ve-preview-note{position:sticky;top:0;z-index:1000}
  [data-werft-focus]{outline:4px solid #2563eb!important;outline-offset:4px}`;
for (const node of [baseEl, frameStyle]) node.dataset.ve = '';

const PLAIN = (() => { const d = document.createElement('div'); d.contentEditable = 'plaintext-only'; return d.contentEditable === 'plaintext-only' ? 'plaintext-only' : 'true'; })();
const mediaURL = (value) => {
  const path = String(value).replace(/^\/+/, '').replace(base.slice(1), '');
  return uploads.get(path)?.url ?? new URL(path, siteURL).href;
};

const renderer = pageRenderer({
  site, theme, media,
  // An editor changes only the settings and menus the theme opens to editors.
  editable: editableOn({ can, fieldAt: schemaAt }),
});

// The page the form view previews for its selection: the page itself; for a pattern or a form the
// first page that shows it; for site settings and menus the page last open.
function previewPage(data) {
  const [kind, slug] = selection.split(':');
  if (kind === 'page') return slug;
  const shows = (sections, seen = new Set()) => (sections ?? []).some((s) => (kind === 'pattern' ? s.pattern === slug : s.form === slug)
    || (s.type === 'pattern' && !seen.has(s.pattern) && seen.add(s.pattern) && shows(data.patterns.find((p) => p.slug === s.pattern)?.sections, seen)));
  if (kind === 'pattern' || kind === 'form') {
    const page = [...data.pages].sort((a, b) => (b.slug === current) - (a.slug === current)).find((p) => shows(p.sections));
    if (page) return page.slug;
    // A pattern no page uses yet is shown alone.
    if (kind === 'pattern') { data.pages.push({ slug: '', title: dataOf(selection)?.title ?? '', sections: [{ type: 'pattern', pattern: slug }] }); return ''; }
  }
  return current;
}
const hasPreview = () => view === 'visual' || !['media', 'submissions', 'users', 'account', 'redirects', 'deleted'].includes(selection);

function draw() {
  const pageList = slugsIn('pages');
  if (!pageList.includes(current)) current = pageList.includes('index') ? 'index' : pageList[0];
  if (view === 'form' && selection.startsWith('page:') && pageList.includes(selection.slice(5))) current = selection.slice(5);
  const data = content();
  let result;
  // Relative addresses on the page lead from where the page is published (its folder, below <lang>/
  // for a language other than the default); links in the content from the language's folder, on a
  // post's page from the post's address as the theme gives it.
  const addresses = siteAddresses({ site, theme, content: data, preview: true });
  let file = `${langPrefix()}index.html`;
  let from = file;
  if (view === 'form' && isPost(selection) && dataOf(selection)) {
    // A post as the site shows it: its own page, or marked on the page that lists it. A post all
    // languages share is shown in the default language, where it is published.
    const shared = !isDefault() && languageOf(selection) !== lang;
    const shownIn = shared ? defaultLang : lang;
    if (shared) file = from = 'index.html';
    const entry = { ...JSON.parse(JSON.stringify(dataOf(selection)), mediaPaths(site)), slug: selection.split(':')[1] };
    const type = typeOf(selection);
    const post = postPreview(entry, shared ? content(defaultLang) : data, { site, theme, media, type });
    const own = !post.note && addresses.post(entry, shownIn, type.name);
    if (own) ({ file, key: from } = own);
    else if (post.focus) file = addresses.page(post.focus, shownIn).file;
    result = { html: post.html, texts: [], images: [], note: post.note };
  } else {
    const slug = view === 'form' ? previewPage(data) : current;
    if (slug) file = addresses.page(slug, lang).file;
    result = slug === undefined
      ? { html: '<!doctype html><html><head></head><body></body></html>', texts: [], images: [], note: t('preview.noPage', { language: languageName(lang) }) }
      : renderer(data, slug);
  }
  baseEl.href = new URL(file.replace(/[^/]*$/, ''), siteURL).href;
  const parsed = new DOMParser().parseFromString(result.html, 'text/html');
  if (result.note) parsed.body.prepend(Object.assign(parsed.createElement('p'), { className: 've-preview-note', textContent: result.note }));
  // Nothing of the page runs in the editor: no scripts, handlers, redirects or frames.
  parsed.querySelectorAll('script, noscript, base, meta[http-equiv], iframe, object, embed').forEach((n) => n.remove());
  disarm(parsed);
  // Links the content writes ("kontakt.html") lead to their pages, and to the default language's
  // where the language lacks one, as on the site.
  for (const a of parsed.querySelectorAll('a[href]')) {
    const href = unmark(a.getAttribute('href'));
    const next = addresses.link(href, file, from);
    if (next !== href) a.setAttribute('href', next);
  }
  // Files uploaded but not saved yet come from the browser's copy.
  const pending = [...uploads].filter(([, u]) => !u.saved).map(([path, u]) => [new URL(path, siteURL).href, u.url, path]);
  if (pending.length) {
    for (const node of parsed.querySelectorAll('[src], [srcset], [poster], a[href]')) {
      for (const attr of ['src', 'poster', ...(node.localName === 'a' ? ['href'] : [])]) {
        const src = node.getAttribute(attr);
        const upload = src && pending.find(([href]) => href === new URL(unmark(src), baseEl.href).href);
        if (upload) node.setAttribute(attr, upload[1]);
      }
      if (pending.some(([, , path]) => node.getAttribute('srcset')?.includes(path))) node.removeAttribute('srcset');
    }
  }
  const scroll = win.scrollY;
  // Head elements that did not change stay where they are: a stylesheet that is moved loads again,
  // and until it has, the page is unstyled (it flashes, and sections are measured in wrong places).
  const kept = new Map([...doc.head.children].filter((n) => !n.dataset.ve).map((n) => [n.outerHTML, n]));
  const nodes = [...parsed.head.children].map((n) => {
    const node = kept.get(n.outerHTML);
    kept.delete(n.outerHTML);
    return node ?? doc.importNode(n, true);
  });
  kept.forEach((n) => n.remove());
  if (!baseEl.isConnected) doc.head.prepend(baseEl);
  let at = baseEl;
  for (const node of nodes) {
    if (at.nextElementSibling !== node) at.after(node);
    at = node;
  }
  if (!frameStyle.isConnected) doc.head.append(frameStyle);
  doc.documentElement.lang = parsed.documentElement.lang;
  doc.body.replaceWith(doc.importNode(parsed.body, true));
  model = { ...mapDocument(doc, result), texts: new Map(result.texts.map((t) => [t.id, t])), imageList: result.images };
  win.scrollTo(0, scroll);
  // A post marked on its listing page comes into view when it is first shown, not on every change.
  const focus = doc.querySelector('[data-werft-focus]');
  if (focus && focused !== selection) focus.scrollIntoView({ block: 'center' });
  focused = view === 'form' ? selection : null;
  hover = {};
  active = null;
  applyMode();
  drawBar();
  drawPages();
}
let focused = null;

// How a text is edited: in place as plain text, in place as rich text, or in a small dialog.
function modeOf(text, entry) {
  if (!entry.el) return 'dialog';
  const def = schemaAt(text.source, text.path);
  const block = entry.el.dataset.werftField !== undefined && entry.el.localName !== 'span' && !/^(a|button|label)$/.test(entry.el.localName);
  if (def?.widget === 'richtext' && block) return editableAsRich(text.value) ? 'rich' : 'dialog';
  return entry.plain ? 'plain' : 'dialog';
}

function applyMode() {
  doc.documentElement.classList.toggle('ve-editing', onPage());
  for (const target of doc.querySelectorAll('[data-werft-image], [data-werft-section]')) {
    if (onPage()) {
      if (!target.hasAttribute('data-ve-tabindex')) target.dataset.veTabindex = target.getAttribute('tabindex') ?? '';
      target.tabIndex = 0;
    } else if (target.hasAttribute('data-ve-tabindex')) {
      const previous = target.dataset.veTabindex;
      if (previous) target.setAttribute('tabindex', previous); else target.removeAttribute('tabindex');
      delete target.dataset.veTabindex;
    }
  }
  for (const [id, entries] of model.fields) {
    const text = model.texts.get(id);
    for (const entry of entries) {
      if (!entry.el) continue;
      const mode = modeOf(text, entry);
      if (onPage() && mode !== 'dialog') entry.el.contentEditable = mode === 'rich' ? 'true' : PLAIN;
      else entry.el.removeAttribute('contenteditable');
      entry.el.spellcheck = true;
    }
  }
  paint();
}

const fieldOf = (node) => node?.closest?.('[data-werft-field]');
const textFor = (node) => model.texts.get(Number(node.dataset.werftField ?? node.dataset.werftPart));
const entryFor = (node) => model.fields.get(Number(node.dataset.werftField))?.find((e) => e.el === node);
const sectionOf = (node) => { const s = node?.closest?.('[data-werft-section]'); return s ? Number(s.dataset.werftSection) : null; };
const itemOf = (node) => { const i = node?.closest?.('[data-werft-item]'); return i ? model.items.get(i.dataset.werftItem) : null; };

// Writes a text into the content and into its other places on the page.
let typed = false;
function setText(text, value, except) {
  setAt(dataOf(text.source), text.path, value);
  text.value = value;
  for (const entry of model.fields.get(text.id) ?? []) {
    if (!entry.el || entry.el === except || !entry.plain) continue;
    entry.el.replaceChildren(...value.split('\n').flatMap((line, i) => (i ? [doc.createElement('br'), line] : [line])));
  }
  drawBar();
}

doc.addEventListener('focusin', (event) => {
  const node = fieldOf(event.target);
  if (!onPage() || !node?.isContentEditable) return;
  // Back in the text it was editing (after the link dialog), the editor keeps how it edits it.
  if (active?.el === node) { paint(); return; }
  const text = textFor(node);
  active = { el: node, source: text.source, path: text.path, mode: modeOf(text, entryFor(node)), started: false };
  if (active.mode === 'rich') restoreLinks(node, text.value);
  paint();
});
doc.addEventListener('input', (event) => {
  const node = fieldOf(event.target);
  if (!active || node !== active.el) return;
  if (!active.started) { checkpoint(); active.started = true; }
  const text = textFor(node);
  let value;
  if (active.mode === 'rich') value = toMarkdown(node);
  else {
    value = textOf(node).replace(/ /g, ' ').replace(/\n$/, '');
    if (schemaAt(text.source, text.path)?.widget !== 'text') value = value.replace(/\n/g, ' ');
  }
  setText(text, value, node);
  typed = true;
  paint();
});
doc.addEventListener('keydown', (event) => {
  const target = event.target;
  if (onPage() && (event.key === 'Enter' || event.key === ' ') && !target.isContentEditable
      && target.matches?.('[data-werft-image], [data-werft-section]')) {
    event.preventDefault();
    if (event.repeat) return;
    if (target.hasAttribute('data-werft-image')) openImage(target);
    else {
      selected = sectionOf(target);
      hover = {};
      openSectionPanel(selected);
      paint();
    }
    if (!panel.hidden) {
      panelReturnFocus = target;
      if (!panel.contains(document.activeElement)) panel.querySelector('header button')?.focus();
    }
    return;
  }
  const node = fieldOf(event.target);
  if (node && active?.el === node) {
    const multi = active.mode === 'rich' || schemaAt(active.source, active.path)?.widget === 'text';
    if (event.key === 'Escape' || (event.key === 'Enter' && !multi && !event.shiftKey)) { event.preventDefault(); node.blur(); return; }
  }
  shortcuts(event, !!node);
});
doc.addEventListener('paste', (event) => {
  if (active?.mode !== 'rich') return;
  event.preventDefault();
  doc.execCommand('insertText', false, event.clipboardData.getData('text/plain'));
});
// After typing, the page is drawn again once nothing is edited, so the theme shows the new text
// everywhere and drops empty parts.
doc.addEventListener('focusout', () => {
  setTimeout(() => {
    if (linking || fieldOf(doc.activeElement)?.isContentEditable) return;
    active = null;
    if (typed) { typed = false; draw(); } else paint();
  }, 150);
});

doc.addEventListener('mousemove', (event) => {
  const node = event.target;
  const next = {
    section: sectionOf(node), item: itemOf(node),
    field: onPage() ? (fieldOf(node) ?? node.closest?.('[data-werft-part]')) : null,
    image: onPage() ? node.closest?.('[data-werft-image]') : null,
  };
  if (next.section !== hover.section || next.item !== hover.item || next.field !== hover.field || next.image !== hover.image) { hover = next; paint(); }
});
win.addEventListener('scroll', () => paint(), { passive: true });
win.addEventListener('resize', () => paint());
doc.addEventListener('submit', (event) => event.preventDefault(), true);
doc.addEventListener('click', (event) => {
  const node = event.target;
  const link = node.closest?.('a[href]');
  if (view === 'form') {
    // A click on a section of the previewed page opens it in the form.
    event.preventDefault();
    const index = sectionOf(node);
    if (index != null && selection === `page:${current}`) {
      if (isPhone() && showPreview) { showPreview = false; layout(); drawBar(); }
      formHandle?.reveal(['sections', index]);
    }
    return;
  }
  if (!editing) {
    if (!link) return;
    event.preventDefault();
    const target = pageOfURL(link.href);
    if (target && target.lang !== lang) switchLanguage(target.lang, `page:${target.slug}`);
    else if (target) openPage(target.slug);
    else if (link.hash && new URL(link.href).pathname === new URL(pageURL(current)).pathname) doc.querySelector(link.hash)?.scrollIntoView({ behavior: 'smooth' });
    return;
  }
  if (node.closest?.('a, button, label, summary')) event.preventDefault();
  const image = node.closest?.('[data-werft-image]');
  const field = fieldOf(node);
  const part = node.closest?.('[data-werft-part]');
  if (field?.isContentEditable) return;
  if (image && !field) { openImage(image); return; }
  if (field || part) { openTextDialog(textFor(field ?? part), field ?? part); return; }
  const index = sectionOf(node);
  selected = index;
  paint();
}, true);

// The page a link leads to, { slug, lang }, when it is another page of the site.
function pageOfURL(href) {
  const url = new URL(href, siteURL);
  const root = new URL(siteURL);
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return null;
  const rest = decodeURIComponent(url.pathname.slice(root.pathname.length));
  const addresses = siteAddresses({ site, theme, content: content(), preview: true });
  for (const l of languages.length ? languages : [lang]) {
    const slug = slugsIn('pages', l).find((s) => { const at = addresses.page(s, l); return [at.url, at.url.replace(/\/$/, ''), at.file, `${langPrefix(l)}${pageFile(s)}`].includes(rest); });
    if (slug) return slug !== current || l !== lang ? { slug, lang: l } : null;
  }
  return null;
}

// ---- Overlay: outlines and tool bars over the page frame ----
const overlay = $('#ve-overlay');
let painting = false;
function paint() {
  if (painting) return;
  painting = true;
  requestAnimationFrame(() => { painting = false; paintNow(); });
}
function rectOf(els) {
  const rects = els.filter((n) => n?.isConnected).map((n) => n.getBoundingClientRect()).filter((r) => r.width || r.height);
  if (!rects.length) return null;
  const left = Math.min(...rects.map((r) => r.left));
  const top = Math.min(...rects.map((r) => r.top));
  return { left, top, width: Math.max(...rects.map((r) => r.right)) - left, height: Math.max(...rects.map((r) => r.bottom)) - top };
}
function box(rect, className) {
  const node = el('div', { className: `ve-box ${className}` });
  Object.assign(node.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  return node;
}
function place(node, x, y) {
  node.style.left = `${Math.max(4, Math.min(x, overlay.clientWidth - node.offsetWidth - 4))}px`;
  node.style.top = `${Math.max(4, Math.min(y, overlay.clientHeight - node.offsetHeight - 4))}px`;
}

const pageData = () => (current ? dataOf(`page:${current}`) : null);
const pageSections = () => schemaAt(`page:${current}`, ['sections']);
const hasSectionChoices = (field) => field?.types?.some(({ name }) =>
  allowsSection(field, name) && (name !== 'pattern' || slugsIn('patterns').length > 0));

function paintNow() {
  overlay.replaceChildren();
  const page = pageData();
  if (!model || !page) return;
  const field = pageSections();
  const canAdd = hasSectionChoices(field);
  if (onPage() && !page.sections?.length) {
    // The empty page gets room where its sections will be.
    const main = doc.querySelector('main') ?? doc.body;
    main.style.minHeight = '320px';
    const rect = rectOf([main]);
    const empty = box(rect, 've-empty');
    empty.append(el('p', {}, t('page.noSections')));
    if (canAdd) empty.append(button(t('section.addPlus'), null, () => addSection(0), 've-primary'));
    overlay.append(empty);
  }
  if (!onPage()) return;

  const index = hover.section ?? selected;
  const sectionRect = index != null && rectOf(model.sections.get(index) ?? []);
  if (sectionRect) {
    const section = page.sections[index];
    const def = schemaAt(`page:${current}`, ['sections', index]);
    const expired = isExpired(section) || (section.type === 'pattern' && isPatternExpired(section.pattern));
    overlay.append(box(sectionRect, 've-section'));
    const label = section.type === 'pattern' ? sourceLabel(`pattern:${section.pattern}`) : (fieldText(def?.label) ?? section.type);
    const chip = el('div', { className: 've-chip' }, expired ? `${label} · ${t('status.expired')}` : label);
    const fixed = isFixedSection(field, section);
    if (fixed) chip.append(` · ${t('section.fixed')}`);
    overlay.append(chip);
    place(chip, sectionRect.left + 8, sectionRect.top + 8);
    const bar = el('div', { className: 've-bar ve-section-bar' });
    if (def) bar.append(button(`✎ ${t('section.edit')}`, null, () => openSectionPanel(index), 've-tool ve-wide'));
    if (!locked) {
      const row = el('div', { className: 've-row' });
      if (!fixed && field && allowsSection(field, section.type)) {
        row.append(button('⧉', t('duplicate'), () => sectionTo(index + 1, () => {
          const copy = structuredClone(section);
          delete copy.template_slot;
          page.sections.splice(index + 1, 0, copy);
        })));
      }
      if (!fixed && field) {
        for (const [offset, arrow, label] of [[-1, '↑', t('moveUp')], [1, '↓', t('moveDown')]]) {
          const at = index + offset;
          const move = button(arrow, label, () => sectionTo(at, () => page.sections.splice(at, 0, ...page.sections.splice(index, 1))));
          move.disabled = at < 0 || at >= page.sections.length || !canShiftSections(field, page.sections, index, at);
          row.append(move);
        }
      }
      if (row.childElementCount) bar.append(row);
      if (field && !fixed) {
        bar.append(button(t('remove'), null, () => confirmDialog(t('section.removeTitle'), t('section.removeText'), t('remove'))
          .then((ok) => ok && change(() => { page.sections.splice(index, 1); selected = null; })), 've-tool ve-wide ve-danger'));
      }
      for (const [where, at] of [['top', index], ['bottom', index + 1]]) {
        if (!canAdd || (where === 'top' && fixed && section.template_slot === 0)) continue;
        const add = button(t('section.addPlus'), null, () => addSection(at), 've-add');
        overlay.append(add);
        place(add, sectionRect.left + sectionRect.width / 2 - add.offsetWidth / 2, (where === 'top' ? sectionRect.top : sectionRect.top + sectionRect.height) - add.offsetHeight / 2);
      }
    }
    if (bar.childElementCount) {
      overlay.append(bar);
      place(bar, sectionRect.left + sectionRect.width - bar.offsetWidth - 12, Math.max(sectionRect.top + 12, 12));
    }
  }

  // A list entry, when the layout may be changed.
  const item = hover.item;
  if (!locked && item?.el.isConnected) {
    const rect = rectOf([item.el]);
    const list = getAt(dataOf(item.source), item.path.slice(0, -1));
    const listDef = schemaAt(item.source, item.path.slice(0, -1));
    const i = item.path.at(-1);
    if (rect && Array.isArray(list)) {
      const status = listStatus(list.length, listDef);
      const { errors } = fieldIssues(list, listDef, validateField, { includeEmpty: true });
      overlay.append(box(rect, errors.length ? 've-item ve-invalid' : 've-item'));
      const up = button('↑', t('item.moveUp'), () => change(() => list.splice(i - 1, 0, ...list.splice(i, 1))));
      const down = button('↓', t('item.moveDown'), () => change(() => list.splice(i + 1, 0, ...list.splice(i, 1))));
      const dup = button('⧉', t('item.duplicate'), () => change(() => list.splice(i + 1, 0, structuredClone(list[i]))));
      const del = button('✕', t('item.remove'), () => change(() => list.splice(i, 1)), 've-tool ve-danger');
      up.disabled = i === 0;
      down.disabled = i === list.length - 1;
      dup.disabled = typeof listDef?.maxItems === 'number' && Number.isFinite(listDef.maxItems) && list.length >= listDef.maxItems;
      const bar = el('div', { className: 've-bar ve-item-bar' },
        status ? el('span', { className: `ve-field-limit ve-limit-${status.state}`, title: errors[0]?.message ?? '' }, status.text)
          : errors.length ? el('span', { className: 've-field-limit ve-limit-error' }, errors[0].message) : null,
        up, down, dup, del);
      overlay.append(bar);
      place(bar, rect.left + rect.width - bar.offsetWidth, rect.top - bar.offsetHeight - 4);
    }
  }

  const invalidLists = new Map();
  for (const entry of model.items.values()) {
    if (!entry.el?.isConnected || (!locked && entry === hover.item)) continue;
    const listPath = entry.path.slice(0, -1);
    const key = `${entry.source}:${JSON.stringify(listPath)}`;
    if (!invalidLists.has(key)) {
      const list = getAt(dataOf(entry.source), listPath);
      const listDef = schemaAt(entry.source, listPath);
      invalidLists.set(key, fieldIssues(list, listDef, validateField, { includeEmpty: validatedPaths.has(fileOf(entry.source)) }).errors.length > 0);
    }
    if (!invalidLists.get(key)) continue;
    const rect = rectOf([entry.el]);
    if (rect) overlay.append(box(rect, 've-field-invalid'));
  }

  for (const [id, entries] of model.fields) {
    const text = model.texts.get(id);
    if (!text) continue;
    const def = schemaAt(text.source, text.path);
    const value = getAt(dataOf(text.source), text.path);
    const { errors } = fieldIssues(value, def, validateField, { includeEmpty: validatedPaths.has(fileOf(text.source)) });
    if (!errors.length) continue;
    for (const entry of entries) {
      if (!entry.el?.isConnected || entry.el === active?.el) continue;
      const rect = rectOf([entry.el]);
      if (rect) overlay.append(box(rect, 've-field-invalid'));
    }
  }

  if (hover.image && hover.image !== active?.el) {
    const rect = rectOf([hover.image]);
    if (rect) {
      overlay.append(box(rect, 've-image'));
      const tag = el('div', { className: 've-chip ve-image-chip' }, t('image.clickToChange'));
      overlay.append(tag);
      place(tag, rect.left + 8, rect.top + rect.height - 34);
    }
  }
  if (hover.field && hover.field !== active?.el) {
    const part = hover.field.dataset.werftPart;
    const rect = rectOf(part !== undefined ? [...doc.querySelectorAll(`[data-werft-part="${part}"]`)] : [hover.field]);
    if (rect) overlay.append(box(rect, 've-field'));
  }
  if (active?.el.isConnected) {
    const rect = rectOf([active.el]);
    if (rect) {
      const def = schemaAt(active.source, active.path);
      const value = getAt(dataOf(active.source), active.path);
      const counter = lengthStatus(value, def, visibleLength);
      const { errors, warnings } = fieldIssues(value, def, validateField, { includeEmpty: active.started || validatedPaths.has(fileOf(active.source)) });
      const stateClass = errors.length ? ' ve-invalid' : (warnings.length || counter?.state === 'warning') ? ' ve-warning' : '';
      overlay.append(box(rect, `ve-active${stateClass}`));
      const owner = ownerOf(active.source, active.path);
      // A text of a part within a section (a link, an entry) is named with that part.
      const inPart = owner && owner.path.length > (/^(page|pattern):/.test(active.source) ? 2 : 0);
      const bar = el('div', { className: 've-bar ve-field-bar' }, el('span', { className: 've-field-label' }, `${inPart ? `${owner.label} · ` : ''}${fieldText(def?.label) ?? t('text')}`));
      if (counter) bar.append(el('span', { className: `ve-field-limit ve-limit-${counter.state}` }, counter.text));
      if (errors.length && (errors[0].detail?.kind !== 'maxLength' || !counter)) bar.append(el('span', { className: 've-field-limit ve-limit-error' }, errors[0].message));
      else if (warnings.length && !counter) bar.append(el('span', { className: 've-field-limit ve-limit-warning' }, warnings[0].message));
      if (active.mode === 'rich') {
        const { el: at, source } = active;
        bar.append(formatBar(doc, () => at.dispatchEvent(new Event('input', { bubbles: true })), (current, options) => pickLink(current, { ...options, source })));
      }
      if (owner) bar.append(button(t('options'), t('editThing', { name: owner.label }), () => openPanel(owner.title, owner.source, owner.path)));
      const note = sharedNote(active.source);
      if (note) bar.append(el('span', { className: 've-note' }, note));
      overlay.append(bar);
      place(bar, rect.left, rect.top - bar.offsetHeight - 6 < 0 ? rect.top + rect.height + 6 : rect.top - bar.offsetHeight - 6);
    }
  }
}

// The object a text belongs to (a link, an image, a section), for its "Optionen".
function ownerOf(source, path) {
  let at = path.slice(0, -1);
  while (at.length && typeof at.at(-1) === 'number' && typeof getAt(dataOf(source), at) !== 'object') at = at.slice(0, -1);
  const def = schemaAt(source, at);
  if (!def?.fields?.length) return null;
  return { source, path: at, label: fieldText(def.label) ?? t('section'), title: fieldText(def.label) ?? sourceLabel(source) };
}

// What a form needs from the editor (see buildForm).
const titleOf = (folder, slug, l = lang) => {
  const source = `${Object.keys(FOLDERS).find((k) => FOLDERS[k] === folder)}:${slug}`;
  return (files.get(fileOf(source, l))?.data ?? files.get(fileOf(source, defaultLang))?.data)?.title ?? slug;
};
const isPatternExpired = (slug) => {
  const data = files.get(fileOf(`pattern:${slug}`))?.data ?? files.get(fileOf(`pattern:${slug}`, defaultLang))?.data;
  return !!data && isExpired(data);
};
// source: the entry the form edits, for the link dialog.
const formContext = (onChange, source) => ({
  onChange, pickImage, pickFile, pickLink: (current, options) => pickLink(current, { ...options, source }), mediaURL, isPatternExpired, embeds: theme.embeds,
  phone: isPhone(),
  uploadImage: can('media') ? async (file, current, { path, isConnected } = {}) => {
    const accept = mediaAccept('image/*');
    const targetLang = lang;
    let uploadedPath = null;
    const dropPending = () => {
      if (!uploadedPath) return;
      const u = uploads.get(uploadedPath);
      if (u && !u.saved) {
        URL.revokeObjectURL(u.url);
        uploads.delete(uploadedPath);
        delete media[uploadedPath];
        drawBar();
      }
    };
    try {
      if (!accept.some((suffix) => file.name.toLowerCase().endsWith(suffix))) throw new Error(t('upload.type'));
      const { path: savedPath, note } = await upload(file);
      uploadedPath = savedPath;
      const picked = current && !current.startsWith('/') ? savedPath : `${base}${savedPath}`;
      if (!isConnected || isConnected()) {
        if (note) toast(note, false, true);
        return picked;
      }
      // The form was rebuilt while the photo was prepared (e.g. undo): re-resolve the live entry and field.
      const liveRoot = lang === targetLang ? dataOf(source) : null;
      const resolved = resolveImageTarget({
        root: liveRoot,
        path,
        schemaAt: (at) => schemaAt(source, at, liveRoot),
      });
      if (!resolved) {
        dropPending();
        return null;
      }
      if (note) toast(note, false, true);
      change(() => { resolved.apply(dataOf(source), picked); });
      return null;
    } catch (error) {
      dropPending();
      toast(t('images.uploadFailed', { message: error.message }), true);
      return null;
    }
  } : null,
  suggest: (field) => (field.name === 'url' ? slugsIn('pages').map((slug) => ({ value: `${slug}.html`, label: titleOf('pages', slug) })) : []),
  choices: (name) => slugsIn(name).map((slug) => ({ label: titleOf(name, slug), value: slug })),
  // A new entry of a list with several kinds: sections get visual previews, other typed lists
  // (such as form fields) open a plain choice dialog.
  pickItem: (field, path, existing) => (path.length === 1 && field.name === 'sections' ? pickSection(field) : pickType(field, existing)),
  canPickItem: (field, path) => (path.length !== 1 || field.name !== 'sections' || hasSectionChoices(field)),
});

// ---- Side panel ----
const panel = $('#ve-panel');
let panelReturnFocus = null;
function closePanel() {
  const returnFocus = panel.contains(document.activeElement) ? panelReturnFocus : null;
  panelReturnFocus = null;
  panel.hidden = true;
  panel.replaceChildren();
  returnFocus?.focus();
}
let drawSoon;
function openPanel(title, source, path, { fields, extra } = {}) {
  startEditing();
  const holder = path.length ? getAt(dataOf(source), path) : dataOf(source);
  const defs = fields ?? schemaAt(source, path)?.fields ?? [];
  const snapshotBefore = snapshot();
  let started = false;
  const form = buildForm(defs, holder, {
    ...formContext(() => {
      if (!started) { undoStack.push(snapshotBefore); redoStack.length = 0; started = true; }
      drawBar();
      clearTimeout(drawSoon);
      drawSoon = setTimeout(() => { const keep = panel.scrollTop; draw(); panel.scrollTop = keep; }, 300);
    }, source),
    showErrors: showErrorsFor(source),
  }, path);
  const note = sharedNote(source);
  panel.replaceChildren(
    el('header', {}, el('h2', {}, title), button(t('done'), null, closePanel, 've-primary')),
    ...(note ? [el('p', { className: 've-note' }, note)] : []),
    form, ...(extra ? [extra] : []));
  panel.hidden = false;
  panel.querySelector('input, textarea, select')?.focus();
}
function openSectionPanel(index) {
  const section = pageData().sections[index];
  const def = schemaAt(`page:${current}`, ['sections', index]);
  openPanel(fieldText(def?.label) ?? t('section'), `page:${current}`, ['sections', index]);
}

// A text that cannot be edited on the page (formatted parts, values the theme reworks).
function openTextDialog(text, node) {
  const def = schemaAt(text.source, text.path);
  const rich = def?.widget === 'richtext' && editableAsRich(text.value);
  const snapshotBefore = snapshot();
  let started = false;
  const msg = el('small', { className: 've-field-msg', hidden: true });
  const count = el('small', { className: 've-field-count', hidden: true });
  const meta = el('div', { className: 've-field-meta', hidden: true }, msg, count);
  let editor;
  const updateFeedback = (val, markTouched = false) => {
    const counter = lengthStatus(val, def, visibleLength);
    const { errors, warnings } = fieldIssues(val, def, validateField, { includeEmpty: markTouched || started || showErrorsFor(text.source) });
    if (counter) {
      count.textContent = counter.text;
      count.className = `ve-field-count${counter.state === 'error' ? ' ve-invalid-text' : counter.state === 'warning' ? ' ve-warn-text' : ''}`;
      count.hidden = false;
    } else { count.textContent = ''; count.hidden = true; }
    if (errors.length) { msg.textContent = errors[0].message; msg.className = 've-field-msg'; msg.hidden = false; }
    else if (warnings.length && !counter) { msg.textContent = warnings[0].message; msg.className = 've-field-msg ve-warn-text'; msg.hidden = false; }
    else { msg.textContent = ''; msg.hidden = true; }
    meta.hidden = msg.hidden && count.hidden;
    editor.classList.toggle('ve-invalid', errors.length > 0);
    editor.classList.toggle('ve-warning', !errors.length && (warnings.length > 0 || counter?.state === 'warning'));
    if (errors.length) editor.setAttribute('aria-invalid', 'true');
    else editor.removeAttribute('aria-invalid');
  };
  const save = (value) => {
    if (!started) { undoStack.push(snapshotBefore); redoStack.length = 0; started = true; }
    setAt(dataOf(text.source), text.path, value);
    updateFeedback(value, true);
    clearTimeout(drawSoon);
    drawSoon = setTimeout(draw, 300);
    drawBar();
  };
  // A link's address keeps its window beside it; only another website opens in a new one.
  const at = text.path.slice(0, -1);
  const holder = def?.link ? getAt(dataOf(text.source), at) : null;
  const windowChoice = !!holder && !!schemaAt(text.source, at)?.fields?.some((f) => f.name === NEW_WINDOW);
  if (rich) {
    editor = el('div', { className: 've-rich', contentEditable: 'true' });
    editor.innerHTML = markdown(text.value);
    editor.addEventListener('input', () => save(toMarkdown(editor)));
    editor.addEventListener('paste', (event) => { event.preventDefault(); document.execCommand('insertText', false, event.clipboardData.getData('text/plain')); });
  } else {
    editor = el('textarea', { value: text.value, rows: def?.widget === 'richtext' ? 10 : 4 });
    editor.addEventListener('input', () => {
      if (windowChoice && !isWebLink(editor.value)) delete holder[NEW_WINDOW];
      save(editor.value);
    });
  }
  updateFeedback(text.value, false);
  const owner = ownerOf(text.source, text.path);
  const note = sharedNote(text.source);
  const hintText = def?.hint ? fieldText(def.hint) : def?.patternHint ? fieldText(def.patternHint) : null;
  panel.replaceChildren(
    el('header', {}, el('h2', {}, fieldText(def?.label) ?? t('text')), button(t('done'), null, closePanel, 've-primary')),
    ...(note ? [el('p', { className: 've-note' }, note)] : []),
    ...(hintText ? [el('p', { className: 've-hint' }, hintText)] : []),
    ...(rich ? [formatBar(document, () => editor.dispatchEvent(new Event('input')), (current, options) => pickLink(current, { ...options, source: text.source }))] : []),
    editor,
    meta,
    ...(def?.link ? [el('p', {}, button(t('link.choose'), null, async () => {
      const picked = await pickLink(editor.value, { source: text.source, windowChoice, newWindow: !!holder?.[NEW_WINDOW] });
      if (picked) {
        if (windowChoice) { if (picked.newWindow) holder[NEW_WINDOW] = true; else delete holder[NEW_WINDOW]; }
        editor.value = picked.href;
        save(picked.href);
      }
      editor.focus();
    }, 've-button'))] : []),
    ...(owner ? [el('p', {}, button(t('moreDetails', { name: owner.label }), null, () => openPanel(owner.title, owner.source, owner.path), 've-link'))] : []));
  panel.hidden = false;
  editor.focus();
}

// ---- Images ----
function openImage(node) {
  const image = model.imageList[Number(node.dataset.werftImage)];
  const holderPath = image.path.slice(0, -1);
  const holder = getAt(dataOf(image.source), holderPath);
  const key = image.path.at(-1);
  const preview = el('img', { className: 've-preview', src: mediaURL(holder[key]), alt: '' });
  const extra = el('div', { className: 've-image-panel' }, preview, button(t('image.change'), null, async () => {
    const picked = await pickImage(holder[key]);
    if (!picked) return;
    change(() => { holder[key] = picked; });
    openImage(doc.querySelector(`[data-werft-image="${image.id}"]`) ?? node);
  }, 've-primary'));
  const def = schemaAt(image.source, holderPath);
  const fields = (def?.widget === 'object' ? def.fields : []).filter((f) => f.name !== key && f.widget !== 'image');
  if (holder && !Array.isArray(holder) && fields.length) openPanel(fieldText(def.label) ?? t('image'), image.source, holderPath, { fields, extra });
  else {
    panel.replaceChildren(el('header', {}, el('h2', {}, t('image')), button(t('done'), null, closePanel, 've-primary')), extra);
    panel.hidden = false;
  }
  panel.querySelector('header').after(extra);
}

function pickImage(current) {
  return pickMedia(current, { accept: mediaAccept('image/*'), image: true });
}

async function pickFile(current, accept) {
  const path = await pickMedia(current?.src, { accept: mediaAccept(accept) });
  if (!path) return null;
  const src = path.startsWith(base) ? path.slice(base.length) : path;
  return { src: path, title: '', size: media[src]?.size, type: mediaType(src) };
}

function pickMedia(current, { accept, image = false }) {
  return new Promise((resolve) => {
    const dialog = $('#ve-media');
    const grid = dialog.querySelector('.ve-media-grid');
    const uploadWrap = dialog.querySelector('.ve-upload:not(.ve-camera)');
    const label = uploadWrap.querySelector('span');
    const cameraWrap = dialog.querySelector('.ve-camera');
    const cameraLabel = cameraWrap.querySelector('span');
    const heading = image ? t('image.pick') : t('file.pick');
    $('#ve-media-title').textContent = heading;
    label.textContent = image ? t('image.uploadNew') : t('file.uploadNew');
    cameraLabel.textContent = t('image.takePhoto');
    const errorMessage = dialog.querySelector('[role="alert"]');
    errorMessage.textContent = '';
    const matches = (path) => accept.some((suffix) => path.toLowerCase().endsWith(suffix));
    let chosen = null;
    const choose = (path) => {
      chosen = current && !current.startsWith('/') ? path : `${base}${path}`;
      dialog.close();
    };
    const paths = mediaFiles().filter(matches);
    grid.replaceChildren(...paths.map((path) => {
      const name = path.split('/').pop();
      const b = button('', name, () => choose(path), 've-media-item');
      if (isImage(path)) b.append(el('img', { src: mediaURL(path), alt: '', loading: 'lazy' }));
      b.append(el('span', {}, name));
      if (current === path || current === `${base}${path}`) b.classList.add('ve-current');
      return b;
    }));
    if (!paths.length && !image) grid.append(el('p', {}, t('file.none')));
    const input = uploadWrap.querySelector('input[type=file]');
    const cameraInput = cameraWrap.querySelector('input[type=file]');
    input.accept = accept.join(',');
    uploadWrap.hidden = !can('media') || !accept.length;
    cameraWrap.hidden = !cameraUploadAvailable({ image, canMedia: can('media'), accept });
    input.value = '';
    cameraInput.value = '';
    const controls = [...dialog.querySelectorAll('button, input')];
    let busy = false;
    dialog.oncancel = (event) => { if (busy) event.preventDefault(); };
    const handleUpload = (sourceInput, sourceLabel) => async () => {
      const file = sourceInput.files[0];
      if (!file) return;
      errorMessage.textContent = '';
      const text = sourceLabel.textContent;
      busy = true;
      sourceLabel.textContent = image ? t('image.preparing') : t('file.preparing');
      controls.forEach((c) => { c.disabled = true; });
      try {
        if (!matches(file.name)) throw new Error(t('upload.type'));
        const { path, note } = await upload(file);
        if (note) toast(note, false, true);
        choose(path);
      } catch (error) {
        errorMessage.textContent = t('images.uploadFailed', { message: error.message });
      } finally {
        sourceInput.value = '';
        busy = false;
        sourceLabel.textContent = text;
        controls.forEach((c) => { c.disabled = false; });
      }
    };
    input.onchange = handleUpload(input, label);
    cameraInput.onchange = handleUpload(cameraInput, cameraLabel);
    dialog.querySelector('.ve-cancel').onclick = () => dialog.close();
    dialog.onclose = () => resolve(chosen);
    dialog.showModal();
  });
}

// A change to the page's sections that leaves the section at `index` selected and in view.
function sectionTo(index, fn) {
  change(fn);
  selected = index;
  const top = rectOf(model.sections.get(index) ?? [])?.top;
  if (top != null && (top < 0 || top > win.innerHeight - 80)) win.scrollBy({ top: top - 40, behavior: 'smooth' });
  paint();
}

// ---- Links ----
// What a link in `source` can lead to, in its language: the pages and posts there (named as the
// build reads links from where the source is shown), the documents among the media, and the places
// with a name (id) on the page shown.
function linkTargets(source) {
  const l = languageOf(source) ?? lang;
  const prefix = langPrefix(l);
  const [kind, slug] = String(source).split(':');
  const addresses = siteAddresses({ site, theme, content: content(l), preview: true });
  // Links in a page are read from the language's folder, on a post's page from its address.
  let from = `${prefix}index.html`;
  let file = kind === 'page' ? addresses.page(slug, l).file : null;
  const data = isPost(source) && theme.renderPost && files.get(fileOf(source, l))?.data;
  const own = data && addresses.post({ ...data, slug }, l, typeOf(source).name);
  if (own) ({ key: from, file } = own);
  const pages = slugsIn('pages', l).map((page) => ({ slug: page, title: titleOf('pages', page, l) }));
  const posts = Object.fromEntries(postTypes.map((type) => [type.name, slugsIn(type.name, l)
    .map((post) => ({ ...files.get(fileOf(`${postKind(type.name)}:${post}`, l))?.data, slug: post }))]));
  const postPrefix = Object.fromEntries(postTypes.map((type) => [type.name, postDir(l, type.name) === `${contentDir}/${type.name}` ? '' : prefix]));
  const documents = mediaFiles().filter((path) => !isImage(path)).sort().map((path) => ({ kind: 'document', value: path, label: path.split('/').pop(), note: t('link.documentNote') }));
  const anchors = [...doc.querySelectorAll('body [id]')].filter((node) => !node.id.startsWith('ve-')).map((node) => {
    const text = (node.querySelector('h1, h2, h3, h4, h5, h6, legend, label') ?? node).textContent.replace(/\s+/g, ' ').trim();
    return { kind: 'anchor', value: `#${node.id}`, label: text.slice(0, 60) || `#${node.id}`, note: t('link.anchorNote') };
  });
  return [...entryTargets(theme, { pages, posts }, { prefix, postPrefix, from, file, page: t('link.pageNote') }).map((target) => ({ ...target, note: fieldText(target.note) })),
    ...documents, ...new Map(anchors.map((a) => [a.value, a])).values()];
}
// The link dialog for a link in `source` (options: windowChoice, newWindow); while it is open, the
// text being edited on the page stays as it is.
let linking = false;
async function pickLink(current, { source = selection, ...options } = {}) {
  linking = true;
  try { return await chooseLink($('#ve-link'), { current, targets: linkTargets(source), ...options }); } finally { linking = false; }
}

// ---- Adding sections ----
// Each kind of section is offered with an example from the site itself, as it looks there.
function examples() {
  const found = new Map();
  for (const [path, f] of files) {
    if (!f.data?.sections || !(path.includes('/pages/') || path.includes('/patterns/'))) continue;
    for (const s of f.data.sections) if (s.type !== 'pattern' && !found.has(s.type)) {
      const { unpublish_date: _, ...clean } = s;
      delete clean.template_slot;
      found.set(s.type, clean);
    }
  }
  return found;
}
function pickerHTML(entry, onlySections = false) {
  const data = content();
  const page = JSON.parse(JSON.stringify(entry), mediaPaths(site));
  data.pages = [...data.pages.filter((p) => p.slug !== page.slug), page];
  const ctx = createContext({ site, theme, content: data, media, now: new Date(), preview: true, renderUnknownBlock }).for(page);
  if (onlySections) {
    const blocks = ctx.blocks;
    ctx.blocks = (sections) => (sections === page.sections ? raw(`<!--ve-->${blocks(sections).value}<!--/ve-->`) : blocks(sections));
  }
  const out = new DOMParser().parseFromString(theme.renderPage(page, ctx).value, 'text/html');
  out.querySelectorAll('script').forEach((n) => n.remove());
  disarm(out);
  const { file } = siteAddresses({ site, theme, content: data, preview: true }).page(page.slug, lang);
  const base = `<base href="${escape(new URL(file.replace(/[^/]*$/, ''), siteURL).href)}">`;
  const thumbnailStyle = '<style>html,body{overflow:hidden;pointer-events:none}</style>';
  if (!onlySections) {
    out.querySelectorAll('base, meta[http-equiv], iframe, object, embed').forEach((node) => node.remove());
    out.head.insertAdjacentHTML('afterbegin', base);
    out.head.insertAdjacentHTML('beforeend', thumbnailStyle);
    return `<!doctype html>${out.documentElement.outerHTML}`;
  }
  const body = out.body.innerHTML;
  const inner = body.slice(body.indexOf('<!--ve-->') + 9, body.indexOf('<!--/ve-->'));
  const styles = [...out.head.querySelectorAll('link[rel~="stylesheet"], style')].map((n) => n.outerHTML).join('');
  return `<!doctype html><html lang="${escape(out.documentElement.lang)}"><head>${base}${styles}${thumbnailStyle}</head><body class="${escape(out.body.className)}"><main>${inner}</main></body></html>`;
}
function addSection(at) {
  pickSection(pageSections()).then((section) => section && sectionTo(at, () => (pageData().sections ??= []).splice(at, 0, section)));
}
function pickCards(title, hint, cards) {
  const dialog = $('#ve-sections');
  const grid = dialog.querySelector('.ve-section-grid');
  dialog.querySelector('h2').textContent = title;
  Object.assign(dialog.querySelector('.ve-hint'), { textContent: hint, hidden: !hint });
  let choice = null;
  const picked = new Promise((resolve) => dialog.addEventListener('close', () => resolve(choice), { once: true }));
  grid.replaceChildren(...cards.map(({ label, note, value, preview }, index) => {
    const b = button('', fieldText(label), () => { choice = value; dialog.close(); }, 've-section-card');
    const thumb = el('div', { className: 've-thumb-frame' });
    let html = '';
    try { html = preview?.(); } catch { /* the theme can require content missing from a preview */ }
    if (html) thumb.append(Object.assign(document.createElement('iframe'), { sandbox: '', srcdoc: html, tabIndex: -1, loading: 'lazy', title: '' }));
    else if (hint) thumb.append(el('span', {}, t('section.empty')));
    const description = note && el('small', { id: `ve-card-note-${index}` }, fieldText(note));
    if (description) b.setAttribute('aria-describedby', description.id);
    b.append(thumb, el('strong', {}, fieldText(label)));
    if (description) b.append(description);
    return b;
  }));
  dialog.querySelector('.ve-cancel').onclick = () => dialog.close();
  dialog.showModal();
  for (const thumb of grid.querySelectorAll('.ve-thumb-frame')) thumb.style.setProperty('--ve-scale', thumb.clientWidth / 1200);
  return picked;
}

// Resolves with a new section chosen from the allowed blocks or patterns, or null.
function pickSection(field) {
  const found = examples();
  const card = (label, value, note) => ({
    label, value, note, preview: () => pickerHTML({ slug: current, title: '', sections: [value] }, true),
  });
  const cards = field.types.filter(({ name }) => name !== 'pattern' && allowsSection(field, name)).map(({ name: type, label, fields }) => {
    const example = found.get(type);
    return card(label ?? type, structuredClone(example ?? { type, ...emptyValue({ widget: 'object', fields }) }), example ? t('section.withExample') : null);
  });
  if (field.types.some(({ name }) => name === 'pattern') && allowsSection(field, 'pattern')) {
    cards.push(...slugsIn('patterns').map((slug) => card(t('section.pattern', { title: titleOf('patterns', slug) }), { type: 'pattern', pattern: slug }, t('section.patternNote'))));
  }
  return pickCards(t('sections.add'), t('sections.pickHint'), cards);
}

// Resolves with a new entry of a typed list (such as form fields), or null when cancelled.
function pickType(field, existing = []) {
  const dialog = $('#ve-types');
  const list = dialog.querySelector('.ve-type-list');
  const title = dialog.querySelector('#ve-types-title');
  title.textContent = field.formFieldsList ? t('formField.add') : fieldText(field.label) ?? t('item.add');
  let resolve;
  const picked = new Promise((r) => { resolve = r; });
  const choose = (type) => {
    const item = { [field.typeKey ?? 'type']: type.name, ...emptyValue({ widget: 'object', fields: type.fields }) };
    if (field.formFieldsList && type.fields?.some((f) => f.name === 'name') && !item.name) {
      item.name = nextFormFieldName(type.name, existing);
    }
    resolve(item);
    dialog.close();
  };
  dialog.addEventListener('close', () => resolve(null), { once: true });
  list.replaceChildren(...(field.types ?? []).map((type) => button(fieldText(type.label) ?? type.name, null, () => choose(type), 've-type-choice')));
  dialog.querySelector('.ve-cancel').onclick = () => dialog.close();
  dialog.showModal();
  list.querySelector('button')?.focus();
  return picked;
}

// ---- Dialogs ----
function confirmDialog(title, text, yes, { other, cancel = t('cancel') } = {}) {
  const dialog = $('#ve-confirm');
  dialog.querySelector('h2').textContent = title;
  dialog.querySelector('p').textContent = text;
  const actions = dialog.querySelector('.ve-actions');
  actions.replaceChildren(
    ...(other ? [el('button', { value: 'other', className: 've-tool' }, other)] : []),
    el('button', { value: 'yes', className: [t('remove'), t('discard'), t('delete')].includes(yes) ? 've-primary ve-danger' : 've-primary' }, yes),
    el('button', { value: 'cancel', className: 've-tool', autofocus: true }, cancel));
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes' ? true : dialog.returnValue === 'other' ? 'other' : false), { once: true }));
}
// With `choice` ({ label, value, options: [{ value, label }] }) the dialog also offers a choice, and
// the answer is { text, choice }.
function promptDialog(title, label, value = '', { yes = t('create'), hint = '', choice } = {}) {
  const dialog = $('#ve-prompt');
  dialog.querySelector('h2').textContent = title;
  Object.assign(dialog.querySelector('.ve-hint'), { textContent: hint, hidden: !hint });
  dialog.querySelector('label span').textContent = label;
  dialog.querySelector('button[value=ok]').textContent = yes;
  const input = dialog.querySelector('input');
  input.value = value;
  const select = choice && el('select', {}, ...choice.options.map((o) => el('option', { value: o.value, selected: o.value === choice.value }, o.label)));
  const extra = choice && el('label', {}, el('span', {}, choice.label), select);
  if (extra) input.closest('label').after(extra);
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => {
    extra?.remove();
    const text = dialog.returnValue === 'ok' && input.value.trim() ? input.value.trim() : null;
    resolve(choice && text ? { text, choice: select.value } : text);
  }, { once: true }));
}

function startEditing() {
  if (editing) return;
  editing = true;
  selected = null;
  applyMode();
  drawBar();
}

// ---- Top bar ----
const statusName = (status) => ({ draft: t('status.draft'), pending: t('status.pending'), published: t('status.published') })[status] ?? status;
const statusOf = (entry) => {
  const status = entry?.status ?? 'published';
  if (status === 'published' && isExpired(entry)) return t('status.expired');
  if (isScheduled(entry)) return t('status.scheduled');
  return statusName(status);
};
const pageURL = (slug) => `${siteURL}${siteAddresses({ site, theme, content: content(), preview: true }).page(slug, lang).url}`;

// The name of a source and what it is, for the top bar and the sidebar.
function describe(source) {
  const [kind, slug] = source.split(':');
  const data = slug !== undefined ? dataOf(source) : null;
  // A page not translated yet is named as in the language it exists in.
  const name = data?.title ?? (FOLDERS[kind] ? titleOf(FOLDERS[kind], slug) : slug);
  return {
    page: { kind: t('page'), title: name },
    ...(typeOfKind(kind) && { [kind]: { kind: typeOfKind(kind).singular ?? t('post'), title: name } }),
    ...(taxonomyOfKind(kind) && { [kind]: { kind: taxonomyOfKind(kind).singular ?? t('term'), title: name } }),
    pattern: { kind: t('pattern'), title: name },
    form: { kind: t('form'), title: name },
    settings: { kind: t('site'), title: t('settings') },
    menus: { kind: t('site'), title: t('menus') },
    redirects: { kind: t('site'), title: t('redirects') },
    media: { kind: t('site'), title: t('images') },
    submissions: { kind: t('site'), title: t('submissions') },
    users: { kind: t('site'), title: t('users') },
    deleted: { kind: t('site'), title: t('deleted') },
    account: { kind: t('account.kind'), title: t('account') },
  }[kind];
}

// The language whose file a source is: none for what all languages share; the default language's
// for posts of a language that has none of its own.
function languageOf(source) {
  if (!languages.length || /^(redirects|media|submissions|users|deleted|account)$/.test(source)) return null;
  return isPost(source) && postDir(lang, typeOf(source).name) === `${contentDir}/${typeOf(source).name}` ? defaultLang : lang;
}

function drawBar() {
  keepDraft();
  const sideSave = $('#ve-side-save');
  if (sideSave) sideSave.hidden = !isDirty();
  const bar = $('#ve-top');
  const shown = view === 'form' ? selection : current ? `page:${current}` : null;
  const { kind, title } = (shown && describe(shown)) ?? {};
  const language = shown && languageOf(shown);
  const data = /^(page|post(\.[^:]*)?|term\.[^:]*|pattern|form):/.test(shown) ? dataOf(shown) : null;
  const state = el('span', { className: isDirty() ? 've-state ve-unsaved' : 've-state' }, isDirty() ? t('state.unsaved') : t('state.saved'));
  // Beside an entry of that save only: another entry's title would claim it.
  const online = !isDirty() && shown && live?.paths.includes(fileOf(shown)) && liveText();
  if (online) state.append(' · ', el('span', { className: `ve-live ve-live-${live.state}`, title: live.state === 'stopped' ? stoppedText() : '' }, online));
  const entryStatus = data && (shown.startsWith('page:') || isPost(shown)) ? statusOf(data) : data && shown.startsWith('pattern:') && isExpired(data) ? t('status.expired') : '';
  const center = el('div', { className: 've-top-center' }, el('strong', {}, title ?? ''),
    el('span', {}, `${kind ?? ''}${language ? ` · ${languageName(language)}` : ''}${entryStatus ? ` · ${entryStatus}` : ''} · `, state));
  const makeSave = () => {
    const b = button(t('save'), t('save.shortcut'), save, 've-primary ve-save');
    b.disabled = !isDirty();
    return b;
  };
  const makeUndoRedo = () => {
    const undoButton = button('', t('undo.shortcut'), undo);
    const redoButton = button('', t('redo.shortcut'), redo);
    undoButton.append(el('span', { ariaHidden: 'true' }, '↶'), el('span', { className: 've-btn-text' }, t('undo')));
    redoButton.append(el('span', { ariaHidden: 'true' }, '↷'), el('span', { className: 've-btn-text' }, t('redo')));
    undoButton.disabled = !undoStack.length;
    redoButton.disabled = !redoStack.length;
    return [undoButton, redoButton];
  };
  if (isPhone()) {
    const back = button('', null, () => {
      phoneScreen = 'list';
      showPreview = false;
      layout();
      drawPages();
      drawBar();
      $('#ve-pages button[aria-current="page"]')?.focus();
    }, 've-tool ve-top-back');
    back.append(el('span', { ariaHidden: 'true' }, '←'), el('span', {}, t('side.label')));
    const left = el('div', { className: 've-top-left' }, back);
    const right = el('div', { className: 've-top-right' });
    if (desktopOnlyVisual({ phone: true, view })) {
      if (isDirty()) right.append(makeSave());
      const visualCenter = el('div', { className: 've-top-center' }, el('strong', {}, t('view.visual')), el('span', {}, state));
      bar.replaceChildren(left, right, el('div', { className: 've-top-meta' }, visualCenter));
      return;
    }
    if (hasPreview()) {
      const toggle = button(showPreview ? t('edit') : t('preview.short'), null, () => {
        showPreview = !showPreview;
        if (showPreview && drawSoon) { clearTimeout(drawSoon); drawSoon = null; draw(); }
        layout();
        drawBar();
        updatePreviewScale();
      }, `ve-tool${showPreview ? ' ve-on' : ''}`);
      toggle.setAttribute('aria-pressed', String(showPreview));
      right.append(toggle);
    }
    right.append(makeSave());
    const tools = el('div', { className: 've-top-tools' });
    if (showPreview && hasPreview()) {
      if (shown?.startsWith('page:') && data) tools.append(el('a', { href: pageURL(shown.slice(5)), target: '_blank', rel: 'noopener', className: 've-tool', title: t('page.viewTitle') }, t('page.view')));
    } else tools.append(...makeUndoRedo());
    bar.replaceChildren(left, right, el('div', { className: 've-top-meta' }, center, tools));
    return;
  }
  const left = el('div', { className: 've-top-left' });
  if (editing || view === 'form') {
    const [undoButton, redoButton] = makeUndoRedo();
    left.append(makeSave(), ...(view === 'visual' ? [button(t('finish'), null, finish, 've-tool')] : []), undoButton, redoButton);
  } else left.append(button(t('edit'), null, startEditing, 've-primary'));
  const right = el('div', { className: 've-top-right' });
  if (view === 'form') {
    if (hasPreview()) {
      const toggle = button(showPreview ? t('preview.hide') : t('preview.show'), null, () => { showPreview = !showPreview; desktopPreview = showPreview; layout(); drawBar(); }, `ve-tool${showPreview ? ' ve-on' : ''}`);
      toggle.setAttribute('aria-pressed', String(showPreview));
      right.append(toggle);
    }
    if (shown.startsWith('page:') && data) right.append(el('a', { href: pageURL(shown.slice(5)), target: '_blank', rel: 'noopener', className: 've-tool', title: t('page.viewTitle') }, t('page.view')));
    bar.replaceChildren(left, center, right);
    return;
  }
  if (editing) {
    const lock = button(locked ? t('layout.locked') : t('layout.unlocked'), locked ? t('layout.unlock') : t('layout.lock'), () => { locked = !locked; drawBar(); paint(); }, `ve-tool ve-lock${locked ? '' : ' ve-unlocked'}`);
    lock.setAttribute('aria-pressed', String(!locked));
    right.append(lock);
  }
  const devices = el('div', { className: 've-devices', role: 'group' });
  for (const [name, icon, label] of [['desktop', t('device.desktop'), t('device.desktopTitle')], ['mobile', t('device.mobile'), t('device.mobileTitle')]]) {
    const b = button(icon, label, () => { device = name; $('#ve-stage').dataset.device = name; drawBar(); setTimeout(paint, 50); }, `ve-tool${device === name ? ' ve-on' : ''}`);
    b.setAttribute('aria-pressed', String(device === name));
    devices.append(b);
  }
  right.append(devices, current ? el('a', { href: pageURL(current), target: '_blank', rel: 'noopener', className: 've-tool', title: t('page.viewTitle') }, t('page.view')) : '');
  bar.replaceChildren(left, center, right);
}

const showErrorsFor = (source) => validatedPaths.has(fileOf(source));
function sourceOfPath(path) {
  let rest = path.slice(contentDir.length + 1).replace(/\.json$/, '');
  const l = languages.slice(1).find((code) => rest.startsWith(`${code}/`));
  if (l) rest = rest.slice(l.length + 1);
  const [folder, slug] = rest.split('/');
  if (folder === 'settings') {
    const kind = Object.keys(SETTINGS).find((k) => SETTINGS[k] === slug);
    return kind ? { source: kind, lang: kind === 'redirects' ? lang : (l ?? defaultLang) } : null;
  }
  const kind = KIND[folder];
  return kind ? { source: `${kind}:${slug}`, lang: l ?? defaultLang } : null;
}

function revealError(error) {
  if (!error?.source) return;
  const switchedFromVisual = isPhone() && view !== 'form';
  if (isPhone()) { phoneScreen = 'edit'; showPreview = false; }
  if (switchedFromVisual) view = 'form';
  if (languages.length && error.lang && error.lang !== lang) switchLanguage(error.lang, error.source);
  else if (switchedFromVisual) setView('form', error.source);
  if (view === 'form') {
    if (selection !== error.source) open(error.source);
    else if (!switchedFromVisual) { layout(); drawForm(); drawBar(); }
    formHandle?.revealField?.(error.fieldPath);
    return;
  }
  if (error.source.startsWith('page:')) {
    if (error.source !== `page:${current}`) openPage(error.source.slice(5));
    const key = JSON.stringify(error.fieldPath);
    const text = [...(model?.texts.values() ?? [])].find((item) => item.source === error.source && JSON.stringify(item.path) === key);
    const editable = text && (model.fields.get(text.id) ?? []).find((e) => e.el?.isConnected && e.el.isContentEditable);
    if (editable) {
      startEditing();
      editable.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      editable.el.focus();
      paint();
      return;
    }
    if (error.fieldPath[0] === 'sections' && typeof error.fieldPath[1] === 'number') openSectionPanel(error.fieldPath[1]);
    else pageSettings();
    revealField(panel, error.fieldPath);
    paint();
    return;
  }
  open(error.source);
  if (view === 'form') formHandle?.revealField?.(error.fieldPath);
  else if (!panel.hidden) revealField(panel, error.fieldPath);
}

let saving = null;
async function save() {
  // One save at a time; a click during a save saves what changed meanwhile once it is done.
  if (saving) { await saving; return save(); }
  if (pendingMediaBytes() > MAX_MEDIA_BYTES) { toast(uploadLimitMessage(), true); return; }
  const changed = changedPaths();
  const toValidate = [];
  for (const path of changed) {
    const f = files.get(path);
    if (!f || f.data === null) continue;
    const resolved = resolveSchema(path, f.data);
    if (!resolved?.fields) continue;
    const meta = sourceOfPath(path);
    toValidate.push({
      path,
      source: meta?.source ?? null,
      lang: meta?.lang ?? defaultLang,
      entryTitle: entryTitle(path, f.data) ?? path.split('/').pop(),
      data: f.data,
      fields: resolved.fields,
      partial: resolved.partial,
    });
  }
  const errors = collectSaveErrors(toValidate, validateFields);
  if (errors.length) {
    for (const error of errors) validatedPaths.add(error.path);
    const shown = view === 'form' ? selection : current ? `page:${current}` : null;
    const preferred = shown && !['media', 'submissions', 'users', 'account', 'deleted'].includes(shown) ? fileOf(shown) : null;
    const { first, text } = saveBlockedMessage(errors, preferred);
    toast(text, true, true);
    revealError(first);
    return;
  }
  const changes = [];
  // What each file is saved as: edits made while the request runs stay unsaved.
  const sent = new Map();
  for (const path of changed) {
    const f = files.get(path);
    sent.set(path, f.data === null ? null : canon(f.data));
    if (f.data === null) changes.push({ operation: 'delete', path, sha: f.sha });
    else changes.push({ operation: f.saved === null ? 'create' : 'update', path, ...(f.sha && { sha: f.sha }), content: encodeBase64(new TextEncoder().encode(fileText(f.data))) });
  }
  for (const [path, u] of uploads) if (!u.saved) changes.push({ operation: 'create', path, content: u.base64 });
  for (const path of removed) changes.push({ operation: 'delete', path });
  if (!changes.length) return;
  const titles = changes.filter((c) => c.path.endsWith('.json')).map((c) => {
    const data = files.get(c.path)?.data ?? JSON.parse(files.get(c.path)?.saved ?? '{}');
    return data.title ?? describe(Object.keys(SETTINGS).find((k) => fileOf(k) === c.path) ?? '')?.title ?? c.path.split('/').pop().replace(/\.json$/, '');
  });
  const images = changes.filter((c) => !c.path.endsWith('.json')).map((c) => c.path.split('/').pop());
  toast(t('saving'));
  const named = [...new Set(titles), ...images].join(', ');
  const message = `Geändert: ${named}`;
  const request = api(`${REPO}/contents`, { method: 'POST', body: { branch, message, files: changes } });
  saving = request.catch(() => {});
  try {
    const result = await request;
    for (const [i, c] of changes.entries()) {
      if (uploads.has(c.path)) { uploads.get(c.path).saved = true; continue; }
      if (removed.has(c.path)) { removed.delete(c.path); delete media[c.path]; continue; }
      const f = files.get(c.path);
      if (!f) continue;
      if (c.operation === 'delete') {
        if (f.data === null) files.delete(c.path);
        else Object.assign(f, { saved: null, sha: undefined });
      } else Object.assign(f, { saved: sent.get(c.path), sha: result.files?.[i]?.sha ?? f.sha });
    }
    validatedPaths.clear();
    toast(t('saved'));
    watchLive(result.commit?.sha, changes.map((c) => c.path), named);
  } catch (error) {
    toast(error.status === 403 ? t('save.denied', { message: error.message }) : t('save.failed', { message: error.message }), true);
  } finally {
    saving = null;
  }
  drawBar();
  drawPages();
  if (view === 'form' && selection === 'media') drawForm();
}

// ---- Whether the last save is online (gateway/live.js) ----
// Asked after a save until it is online or stopped, sooner at first, for at most LIVE_WATCH, and
// once more whenever the tab comes back into view; not while the tab is hidden.
const LIVE_WATCH = 15 * 60 * 1000;
const liveText = () => {
  if (!live?.state) return '';
  if (live.state === 'online') {
    if (!live.since) return '';
    const at = new Date(live.since);
    const today = at.toDateString() === new Date().toDateString();
    return t('live.online', { time: at.toLocaleString(intlLocale(), today ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' }) });
  }
  return { publishing: t('live.publishing'), waiting: t('live.waiting'), stopped: t('live.stopped') }[live.state] ?? '';
};
// Names what was saved: the message may come while another entry is open.
const stoppedText = () => {
  const titles = live?.titles ?? '';
  return ({ check: t('live.stopped.check', { titles }), deploy: t('live.stopped.deploy', { titles }), build: t('live.stopped.build', { titles }) }[live?.reason?.kind] ?? t('live.stopped.other', { titles }));
};

function watchLive(commit, paths, titles) {
  if (!commit) return;
  clearTimeout(live?.timer);
  live = { commit, paths, titles, state: null, until: Date.now() + LIVE_WATCH, tries: 0 };
  checkLive();
}

async function checkLive() {
  const watched = live;
  if (!watched || watched.busy || document.hidden) return;
  clearTimeout(watched.timer);
  watched.busy = true;
  let status;
  try { status = await api(`/live?commit=${watched.commit}`); } catch { status = null; } finally { watched.busy = false; }
  if (live !== watched) return;
  const before = watched.state;
  if (status) Object.assign(watched, { state: status.state === 'unknown' ? null : status.state, since: status.since ?? null, reason: status.reason ?? null });
  if (watched.state === 'stopped' && before !== 'stopped') toast(stoppedText(), true);
  drawBar();
  // Also on `unknown`: the first build that names its commit may be the one this save started.
  if (['online', 'stopped'].includes(watched.state) || Date.now() > watched.until) return;
  watched.timer = setTimeout(checkLive, Math.min(15, 3 * 2 ** watched.tries++) * 1000);
}

// Not on the window's focus: it returns from the preview's frame on every click there.
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkLive(); });

async function finish() {
  if (isDirty()) {
    const choice = await confirmDialog(t('finish.title'), t('finish.text'), t('discard'), { other: t('save') });
    if (!choice) return;
    if (choice === 'other') { await save(); if (isDirty()) return; } else {
      for (const [path, f] of [...files]) { if (f.saved === null) files.delete(path); else f.data = JSON.parse(f.saved); }
      for (const [path, u] of [...uploads]) if (!u.saved) { uploads.delete(path); delete media[path]; }
      removed.clear();
      views.clear();
      validatedPaths.clear();
    }
  }
  undoStack.length = 0;
  redoStack.length = 0;
  editing = false;
  locked = true;
  closePanel();
  draw();
}

// ---- Unsaved changes kept in the browser (per user, site and branch) ----
const DRAFT = draftKey({ site: `${location.origin}${base}`, branch, email: me.email });
// A draft from an earlier visit the user has not restored or discarded yet; it is kept until then
// or until the next change, which replaces it.
let draftOffered = (() => { try { return JSON.parse(localStorage.getItem(DRAFT)); } catch { return null; } })();
let keepTimer;
let signingOut = false; // signing out leaves nothing behind in the browser
function keepDraft() {
  clearTimeout(keepTimer);
  keepTimer = setTimeout(keepNow, 400);
}
function keepNow() {
  clearTimeout(keepTimer);
  if (signingOut) return;
  if (!isDirty()) { if (!draftOffered) localStorage.removeItem(DRAFT); return; }
  draftOffered = null;
  const pending = [...uploads].filter(([, u]) => !u.saved).map(([path, u]) => ({ path, base64: u.base64, size: media[path] ?? {} }));
  const draft = collectDraft({ files, changed: changedPaths(), uploads: pending, removed });
  try { localStorage.setItem(DRAFT, JSON.stringify(draft)); } catch {
    // Too large for the browser's storage: the texts at least.
    try { localStorage.setItem(DRAFT, JSON.stringify({ ...draft, uploads: [], uploads_dropped: pending.length })); } catch { /* nothing more to keep */ }
  }
}
window.addEventListener('pagehide', keepNow);
document.addEventListener('visibilitychange', () => { if (document.hidden) keepNow(); });

// Offers the changes left unsaved last time, saying what was saved since by someone else.
async function offerDraft(draft) {
  const label = (path, data) => entryTitle(path, data ?? JSON.parse(files.get(path)?.saved ?? '{}')) ?? path.split('/').pop();
  const names = [...new Set([...(draft.files ?? []).map((f) => label(f.path, f.data)), ...(draft.uploads ?? []).map((u) => u.path.split('/').pop())])];
  const since = changedSince(draft, files).map((path) => label(path, files.get(path)?.data));
  const when = new Date(draft.saved_at).toLocaleString(intlLocale(), { dateStyle: 'long', timeStyle: 'short' });
  const choice = await confirmDialog(t('draft.title'), [
    t('draft.left', { when, names: names.join(', ') || t('draft.deletedImages') }),
    since.length ? t('draft.since', { names: since.join(', ') }) : t('draft.noneSince'),
    draft.uploads_dropped ? t('draft.uploadsDropped') : '',
    t('draft.later'),
  ].filter(Boolean).join(' '), t('restore'), { other: t('discard'), cancel: t('later') });
  if (choice === 'other') { draftOffered = null; localStorage.removeItem(DRAFT); return; }
  if (!choice) return;
  startEditing();
  change(() => {
    views.clear();
    applyDraft(draft, files);
    for (const u of draft.uploads ?? []) {
      if (u.path in media) continue; // a file of that name was saved since
      const bytes = Uint8Array.from(atob(u.base64), (c) => c.charCodeAt(0));
      const type = mediaType(u.path);
      if (!type) continue;
      uploads.set(u.path, { base64: u.base64, url: URL.createObjectURL(new Blob([bytes], { type })), saved: false });
      media[u.path] = { ...u.size, type, size: bytes.byteLength };
    }
    for (const path of draft.removed ?? []) if (path in media) removed.add(path);
  });
  draftOffered = null;
  keepNow();
  toast(t('draft.restored'));
}

let toastTimer;
function toast(text, error = false, long = error) {
  const node = $('#ve-toast');
  node.textContent = text;
  node.className = error ? 've-error' : '';
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, long ? 8000 : 3000);
}

function shortcuts(event, inField) {
  const mod = event.ctrlKey || event.metaKey;
  const on = editing || view === 'form';
  if (mod && event.key.toLowerCase() === 's') { event.preventDefault(); if (on) save(); return; }
  if (!on || inField || !mod) return;
  if (event.key.toLowerCase() === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
  if (event.key.toLowerCase() === 'y') { event.preventDefault(); redo(); }
}
document.addEventListener('keydown', (event) => {
  const field = event.target.closest?.('input, textarea, [contenteditable], select');
  const undoAddition = field?.hasAttribute('data-undo-addition') && !event.shiftKey && event.key.toLowerCase() === 'z';
  shortcuts(event, !!field && !undoAddition);
});
window.addEventListener('beforeunload', (event) => { if (isDirty()) event.preventDefault(); });
document.addEventListener('werft:reload', (event) => { if (saving || isDirty()) event.preventDefault(); });
$('#ve-stage').addEventListener('mouseleave', () => { hover = {}; paint(); });

// ---- Sidebar: everything that can be opened, the same in both views ----
function openPage(slug) {
  current = slug;
  if (isPhone()) {
    phoneScreen = 'edit';
    showPreview = false;
    if (view === 'visual') return setView('form', `page:${slug}`);
  }
  if (view === 'form') selection = `page:${slug}`;
  selected = null;
  closePanel();
  win.scrollTo(0, 0);
  draw();
  if (view === 'form') drawForm(); else layout();
}

// Opens a source (page:<slug>, post:<slug>, pattern:<slug>, form:<slug>, settings, menus,
// redirects) or `media` / `submissions` / `users` / `account`. The page view shows pages and opens
// the rest in its side panel; what has no page of its own (patterns, images, submissions, users, the
// account) opens in the form view.
function open(source) {
  const [kind, slug] = source.split(':');
  if (view === 'visual' && !isPhone()) {
    if (kind === 'page') return openPage(slug);
    if (typeOfKind(kind)) return openPost(slug, typeOfKind(kind).name);
    if (['settings', 'menus', 'redirects', 'form'].includes(kind)) return openPanel(describe(source).title, source, []);
    return setView('form', source);
  }
  if (isPhone()) { phoneScreen = 'edit'; showPreview = false; }
  if (view === 'visual') return setView('form', source);
  if (kind === 'page') return openPage(slug);
  selection = source;
  closePanel();
  win.scrollTo(0, 0);
  draw();
  drawForm();
}

function setView(next, source) {
  const target = source ?? (next === 'form' ? pageSource() : selection);
  view = next;
  if (!isPhone() || view === 'form') localStorage.setItem('werft.view', view);
  hover = {};
  selected = null;
  closePanel();
  if (desktopOnlyVisual({ phone: isPhone(), view })) { phoneScreen = 'edit'; showPreview = false; }
  // Unsaved changes made in the form keep "Speichern" in view on the page.
  if (view === 'visual' && isDirty()) editing = true;
  if (view === 'form') selection = target;
  else if (target.startsWith('page:') && dataOf(target)) current = target.slice(5);
  layout();
  draw();
  if (view === 'form') drawForm();
  else if (!isPhone() && !target.startsWith('page:') && (isPost(target) || /^(settings|menus|redirects|form)\b/.test(target)) && dataOf(target)) open(target);
}

// The view and whether the form view shows its preview, for the stylesheet; the address keeps both.
function layout() {
  const app = $('#ve-app');
  const phone = isPhone();
  const visualBlocked = desktopOnlyVisual({ phone, view });
  app.dataset.view = view;
  app.dataset.phone = phoneScreen;
  app.dataset.preview = String(!visualBlocked && (view === 'visual' || (showPreview && hasPreview())));
  for (const b of document.querySelectorAll('.ve-views button[data-view]')) b.setAttribute('aria-pressed', String(b.dataset.view === view));
  $('#ve-form').hidden = view !== 'form' || (phone && showPreview && hasPreview());
  $('#ve-visual-desktop').hidden = !visualBlocked;
  history.replaceState(null, '', `#${view}/${encodeURIComponent(view === 'form' ? selection : pageSource())}${isDefault() ? '' : `/${lang}`}`);
}

// The form view's preview: the page at a common laptop width, scaled down to the room beside the
// form (or 1:1 viewport width on a phone).
const stage = $('#ve-stage');
const PREVIEW_WIDTH = 1200;
function updatePreviewScale() {
  const metrics = previewMetrics({ phone: isPhone(), stageWidth: stage.clientWidth, stageHeight: stage.clientHeight, desktopWidth: PREVIEW_WIDTH });
  if (!metrics) return;
  const style = $('#ve-app').style;
  style.setProperty('--ve-preview-width', `${metrics.width}px`);
  style.setProperty('--ve-preview-scale', metrics.scale);
  style.setProperty('--ve-preview-height', `${metrics.height}px`);
}
new ResizeObserver(updatePreviewScale).observe(stage);
phoneQuery.addEventListener('change', () => {
  const next = transitionViewport({ toPhone: isPhone(), width: innerWidth, showPreview, desktopPreview });
  showPreview = next.showPreview;
  desktopPreview = next.desktopPreview;
  if (isPhone()) closePanel();
  layout();
  drawBar();
  drawPages();
  updatePreviewScale();
  if (!isPhone() && view === 'visual') paint();
});

let formHandle = null;
let formShows = null;
function drawForm() {
  const main = $('#ve-form');
  const scroll = formShows === selection ? main.scrollTop : 0;
  const pages = { media: mediaView, submissions: submissionsView, users: usersView, deleted: deletedView, account: accountView };
  const show = Object.hasOwn(pages, selection) ? pages[selection] : formView;
  formHandle = show(app, main);
  main.scrollTop = scroll;
  formShows = selection;
  layout();
}

const postsOpen = new Set(); // the post types whose list is open in the sidebar
let moreOpen = false;
function drawPages() {
  const list = $('#ve-pages');
  const shown = view === 'form' ? selection : `page:${current}`;
  const changed = new Set(changedPaths());
  const order = (a, b) => (b.slug === 'index') - (a.slug === 'index') || String(a.data.title ?? a.slug).localeCompare(String(b.data.title ?? b.slug), locale());
  const pages = slugsIn('pages').map((slug) => ({ slug, data: files.get(fileOf(`page:${slug}`)).data })).sort(order);
  // Pages below their parent page, in the same order there, indented.
  const listed = new Set(pages.map((p) => p.slug));
  const addresses = siteAddresses({ site, theme, content: content(), preview: true });
  const parentsOf = (slug) => addresses.ancestors(slug).filter((s) => listed.has(s));
  const rank = new Map(pages.map((p, i) => [p.slug, i]));
  const place = (slug) => [...parentsOf(slug), slug].map((s) => rank.get(s));
  pages.sort((a, b) => {
    const [x, y] = [place(a.slug), place(b.slug)];
    const i = x.findIndex((n, j) => n !== y[j]);
    return i < 0 || i >= y.length ? x.length - y.length : x[i] - y[i];
  });
  // The second line names only what is worth noticing: the home page, a status other than published.
  const note = (...parts) => parts.filter(Boolean).join(' · ');
  const unusual = (data) => (statusOf(data) === statusName('published') ? '' : statusOf(data));
  const item = (source, label, sub, onSettings) => {
    const isCurrent = source === shown;
    const row = el('li', { className: isCurrent ? 've-current' : '' });
    const openButton = button('', null, () => open(source), 've-page');
    const edited = /:/.test(source) && changed.has(fileOf(source));
    openButton.append(el('span', {}, label));
    if (sub || edited) openButton.append(el('small', {}, sub, edited ? el('b', { className: 've-edited' }, `${sub ? ' · ' : ''}${t('changed')}`) : null));
    if (isCurrent) openButton.setAttribute('aria-current', 'page');
    row.append(openButton);
    if (onSettings && view === 'visual' && !isPhone()) row.append(button('⚙', t('settingsOf', { name: label }), onSettings, 've-icon'));
    return row;
  };
  const group = (title, ...children) => el('section', { className: 've-group' }, el('h2', {}, title), ...children);
  const folded = (title, isOpen, onToggle, ...children) => {
    const details = el('details', { className: 've-group ve-folded', open: isOpen }, el('summary', {}, title), ...children);
    details.addEventListener('toggle', () => onToggle(details.open));
    return details;
  };
  // While something is typed into the search, the sidebar lists what matches.
  if (query) {
    found = search(searchable(), query);
    list.replaceChildren(group(t('search.results', { count: found.length }), found.length
      ? el('ul', { className: 've-results' }, ...found.map((r) => item(r.source, r.title, `${r.kindName}${r.snippet ? ` · ${r.snippet}` : ''}`)))
      : el('p', { className: 've-hint' }, t('search.none'))));
    drawLanguages();
    return;
  }
  const sections = [];
  // The languages a page is missing in, worth noticing.
  const missing = (slug) => {
    const without = languages.filter((l) => l !== lang && !slugsIn('pages', l).includes(slug)).map(languageName);
    return without.length ? t('page.missingIn', { languages: without.join(', ') }) : '';
  };
  if (can('content')) {
    sections.push(group(t('pages'), el('ul', {}, ...pages.map(({ slug, data }) => {
      const row = item(`page:${slug}`, data.title ?? slug, note(slug === 'index' && t('page.home'), unusual(data), missing(slug)),
        () => { if (slug !== current) openPage(slug); pageSettings(); });
      if (parentsOf(slug).length) row.style.paddingInlineStart = `${parentsOf(slug).length * 16}px`;
      return row;
    })),
    button(t('page.new'), null, newPage, 've-tool ve-wide')));
    // Pages of other languages this one lacks, offered as a copy to translate.
    const untranslatedPages = [...new Set(languages.filter((l) => l !== lang).flatMap((l) => slugsIn('pages', l)))].filter((slug) => !slugsIn('pages').includes(slug))
      .map((slug) => ({ slug, data: { title: titleOf('pages', slug) } })).sort(order);
    if (untranslatedPages.length) {
      sections.push(group(t('untranslated'), el('p', { className: 've-hint' }, t('untranslated.hint', { language: languageName(lang) })),
        el('ul', {}, ...untranslatedPages.map(({ slug, data }) => {
          const row = item(`page:${slug}`, data.title, slug === 'index' ? t('page.home') : '');
          row.append(button(t('translate'), t('translate.title', { title: data.title, language: languageName(lang) }), () => translate(slug), 've-tool'));
          return row;
        }))));
    }
  }
  for (const postType of can('post') ? postTypes : []) {
    const kind = postKind(postType.name);
    const date = postType.date ?? 'publish_date';
    const posts = slugsIn(postType.name).map((slug) => ({ slug, data: files.get(fileOf(`${kind}:${slug}`)).data }))
      .sort((a, b) => String(b.data[date] ?? '').localeCompare(String(a.data[date] ?? '')));
    const when = (data) => (data[date] ? new Date(data[date]).toLocaleDateString(intlLocale()) : '');
    // A language without posts of its own shows the default language's; its first own post ends that.
    const shared = !isDefault() && languageOf(`${kind}:`) !== lang;
    // Own posts of the language that are not public yet: the site still shows the default ones.
    const waiting = !isDefault() && !shared && !posts.some(({ data }) => isPublic(data));
    // Starting own posts changes what the public site shows, so it is for roles that may publish.
    const mayPublish = (me.statuses ?? []).includes('published');
    sections.push(folded(`${postType.label} (${posts.length})`, postsOpen.has(postType.name) || shown.startsWith(`${kind}:`), (o) => { if (o) postsOpen.add(postType.name); else postsOpen.delete(postType.name); },
      shared && el('p', { className: 've-hint' }, t('posts.shared', { label: postType.label, language: languageName(lang), defaultLanguage: languageName(defaultLang) })),
      waiting && el('p', { className: 've-hint' }, t('posts.waiting', { label: postType.label, language: languageName(lang), defaultLanguage: languageName(defaultLang) })),
      button(shared ? t('posts.newShared', { kind: postType.singular ?? t('post') }) : t('posts.new', { kind: postType.singular ?? t('post') }), null, () => newPost({ type: postType.name }), 've-tool ve-wide'),
      shared && mayPublish && button(t('posts.startOwn', { label: postType.label, language: languageName(lang) }), null, () => newPost({ own: true, type: postType.name }), 've-tool ve-wide'),
      el('ul', {}, ...posts.map(({ slug, data }) => item(`${kind}:${slug}`, data.title ?? slug, note(when(data), unusual(data)))))));
  }
  const siteList = el('ul', {});
  if (settingsFile('site')) siteList.append(item('settings', t('settings'), t('settings.sub')));
  if (settingsFile('menus')) siteList.append(item('menus', t('menus'), t('menus.sub')));
  if (can('media')) siteList.append(item('media', t('images'), t('images.sub')));
  if (can('content') && slugsIn('forms').length) siteList.append(item('submissions', t('submissions'), t('submissions.sub')));
  if (me.role === 'administrator') siteList.append(item('users', t('users'), t('users.sub')));
  siteList.append(item('account', t('account'), t('account.sub')));
  if (siteList.children.length) sections.push(group(t('site'), siteList));
  const more = [];
  if (can('content')) {
    more.push(el('h3', {}, t('patterns')), el('p', { className: 've-hint' }, t('patterns.hint')),
      el('ul', {}, ...slugsIn('patterns').map((slug) => item(`pattern:${slug}`, titleOf('patterns', slug), note(untranslated(`pattern:${slug}`) ? t('pattern.untranslated') : t('pattern'), isPatternExpired(slug) && t('status.expired'))))),
      button(t('pattern.new'), null, () => newEntry('pattern'), 've-tool ve-wide'));
    if (collection('forms')) {
      more.push(el('h3', {}, t('forms')), el('ul', {}, ...slugsIn('forms').map((slug) => item(`form:${slug}`, titleOf('forms', slug), untranslated(`form:${slug}`) ? t('form.untranslated') : t('form')))),
        button(t('form.new'), null, () => newEntry('form'), 've-tool ve-wide'));
    }
    // The terms of each taxonomy (categories, tags, …) that posts are given.
    for (const taxonomy of taxonomies) {
      const kind = `term.${taxonomy.name}`;
      more.push(el('h3', {}, taxonomy.label), el('ul', {}, ...slugsIn(taxonomy.name).map((slug) => item(`${kind}:${slug}`, titleOf(taxonomy.name, slug), untranslated(`${kind}:${slug}`) ? t('term.untranslated', { kind: taxonomy.singular ?? t('term') }) : taxonomy.singular ?? t('term')))),
        button(t('posts.new', { kind: taxonomy.singular ?? t('term') }), null, () => newEntry(kind), 've-tool ve-wide'));
    }
  }
  if (can('structure')) more.push(el('h3', {}, t('redirects')), el('ul', {}, item('redirects', t('redirects'), t('redirects.sub'))));
  if (can('content')) more.push(el('h3', {}, t('deleted')), el('ul', {}, item('deleted', t('deleted'), t('deleted.sub'))));
  if (more.length) sections.push(folded(t('more'), moreOpen || /^(pattern|form:|term\.|redirects|deleted)/.test(shown), (o) => { moreOpen = o; }, ...more));
  list.replaceChildren(...sections);
  drawLanguages();
}

// ---- Search in the sidebar ----
// Titles and texts of what the user may edit, in the language being edited, and image names.
let query = '';
let found = [];
function searchable() {
  const out = [];
  const add = (kind, folder) => {
    for (const slug of slugsIn(folder)) {
      const source = `${kind}:${slug}`;
      // A pattern or form not translated yet shows the default language's.
      const data = files.get(fileOf(source))?.data ?? files.get(fileOf(source, defaultLang))?.data;
      if (data) out.push({ source, title: data.title ?? slug, kindName: kindName(kind), texts: textsOf(data) });
    }
  };
  if (can('content')) add('page', 'pages');
  if (can('post')) for (const type of postTypes) add(postKind(type.name), type.name);
  if (can('content')) { add('pattern', 'patterns'); if (collection('forms')) add('form', 'forms'); for (const tax of taxonomies) add(`term.${tax.name}`, tax.name); }
  if (can('media')) for (const path of mediaFiles()) out.push({ source: 'media', title: path.split('/').pop(), kindName: isImage(path) ? t('image') : t('file'), texts: [] });
  return out;
}
const searchBox = $('#ve-search');
searchBox.addEventListener('input', () => { query = searchBox.value.trim(); drawPages(); });
searchBox.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { searchBox.value = ''; query = ''; drawPages(); }
  if (event.key === 'Enter' && found.length) { event.preventDefault(); open(found[0].source); }
});

// The language switch at the top of the sidebar, for a site in several languages.
function drawLanguages() {
  const box = $('#ve-languages');
  box.hidden = languages.length < 2;
  box.querySelector('.ve-views').replaceChildren(...languages.map((l) => {
    const b = el('button', { type: 'button' }, languageName(l));
    b.setAttribute('aria-pressed', String(l === lang));
    b.addEventListener('click', () => switchLanguage(l));
    return b;
  }));
}

// Edits another language: the same page, or what else is open, in that language where it exists.
function switchLanguage(next, source) {
  if (next === lang) { if (source) open(source); return; }
  syncViews();
  views.clear();
  // Copies of patterns and forms that were not changed are made again when needed.
  for (const [path, f] of [...files]) if (unchangedCopy(path, f)) files.delete(path);
  lang = next;
  closePanel();
  selected = null;
  const target = source ?? (view === 'form' ? selection : pageSource());
  const [kind, slug] = target.split(':');
  if (kind === 'page') current = slug;
  if (view === 'visual') return setView(view, target.startsWith('page:') ? target : pageSource());
  setView(view, typeOfKind(kind) && !slugsIn(typeOfKind(kind).name).includes(slug) ? pageSource() : target);
}

// A page of another language as a copy in the editor's language, to be translated in place. It is
// a draft until it is published.
function translate(slug) {
  const from = languages.find((l) => l !== lang && slugsIn('pages', l).includes(slug));
  const original = files.get(fileOf(`page:${slug}`, from))?.data;
  if (!original) return;
  startEditing();
  change(() => { files.set(fileOf(`page:${slug}`), { sha: null, saved: null, data: { ...structuredClone(original), status: 'draft' } }); });
  openPage(slug);
  toast(t('translate.done'));
}

function pageSettings() {
  const fields = (collection('pages')?.fields ?? []).filter((f) => f.name !== 'sections');
  const extra = el('div', { className: 've-page-extra' }, addressCard(current),
    el('div', { className: 've-actions-row' }, button(t('page.duplicateMore'), null, () => duplicate(current), 've-tool'),
      current === 'index' ? null : button(t('page.delete'), null, () => removeEntry(`page:${current}`), 've-tool ve-danger')));
  openPanel(t('page.settings'), `page:${current}`, [], { fields, extra });
}

// ---- A page's address ----
// The address of a page on the site, from the host's root.
const addressesNow = () => siteAddresses({ site, theme, content: content(), preview: true });
const pageAddress = (slug, l = lang, addresses = addressesNow()) => `${base}${addresses.page(slug, l).url}`;
// A page's parent page (the default language's page decides, as in the build), '' for none.
const parentOf = (slug) => (files.get(fileOf(`page:${slug}`, defaultLang))?.data ?? files.get(fileOf(`page:${slug}`))?.data)?.parent ?? '';
// Changing an address adds a redirect, and redirects are for administrators (gateway/roles.js).
const mayRename = (slug) => slug !== 'index' && can('content') && can('structure');
function addressCard(slug) {
  const why = slug === 'index' ? t('address.home') : mayRename(slug) ? t('address.rename') : t('address.adminsOnly');
  return el('div', { className: 've-address' }, el('span', { className: 've-label' }, t('address')), el('code', {}, pageAddress(slug)), el('small', { className: 've-hint' }, why),
    mayRename(slug) ? button(t('address.changeMore'), null, () => renamePage(slug), 've-tool') : null);
}

// Moves a page (with its translations, which share its slug) to a new address as one unsaved
// change: the files are renamed, links in the content lead to the new address, and a page that was
// published gets a redirect from its old address.
async function renamePage(slug) {
  // The parent pages on offer: any page but the home page, the not-found page and the page itself
  // with the pages below it.
  const before = addressesNow();
  const below = (s) => before.ancestors(s).includes(slug);
  const parents = slugsIn('pages').filter((s) => !['index', '404', slug].includes(s) && !below(s))
    .map((s) => ({ value: s, label: `${titleOf('pages', s)} (${pageAddress(s, lang, before)})` })).sort((a, b) => a.label.localeCompare(b.label, locale()));
  const answer = await promptDialog(t('address.change'), t('address.new'), slug, {
    yes: t('change'),
    hint: `${t('address.hint')}${languages.length ? ` ${t('address.allLanguages')}` : ''}`,
    choice: { label: t('address.parent'), value: parentOf(slug), options: [{ value: '', label: t('address.topLevel') }, ...parents] },
  });
  if (!answer) return;
  const next = slugify(answer.text.replace(/^\/+|\/+$|\.html$/gi, ''));
  const parent = answer.choice;
  if (next === slug && parent === parentOf(slug)) return;
  const all = languages.length ? languages : [lang];
  if (next !== slug && all.some((l) => files.has(fileOf(`page:${next}`, l)))) { toast(t('address.taken', { file: next }), true); return; }
  startEditing();
  let unresolved = [];
  let redirected = false;
  change(() => {
    // Every published page whose address changes (the page and the pages below it, in each
    // language) gets a redirect from its old address.
    const published = all.flatMap((l) => slugsIn('pages', l).filter((s) => {
      const saved = files.get(fileOf(`page:${s}`, l))?.saved;
      return saved && (JSON.parse(saved).status ?? 'published') === 'published';
    }).map((s) => ({ s, l, from: pageAddress(s, l, before) })));
    for (const l of all) {
      const path = fileOf(`page:${slug}`, l);
      const f = files.get(path);
      if (!f?.data) continue;
      if (parent) f.data.parent = parent; else delete f.data.parent;
      if (next === slug) continue;
      files.set(fileOf(`page:${next}`, l), { sha: null, saved: null, data: f.data });
      if (f.saved === null) files.delete(path); else f.data = null;
    }
    // The pages below it stay below it, in every language.
    if (next !== slug) retargetParents(all.flatMap((l) => slugsIn('pages', l).map((s) => files.get(fileOf(`page:${s}`, l))?.data)), slug, next);
    const after = addressesNow();
    const moves = published.map(({ s, l, from }) => ({ from, to: pageAddress(s === slug ? next : s, l, after) })).filter((m) => m.from !== m.to);
    // Settings and menus of other languages are rewritten in their files; untouched copies of
    // patterns and forms are made again from the rewritten originals.
    syncViews();
    views.clear();
    for (const [path, f] of [...files]) if (unchangedCopy(path, f)) files.delete(path);
    const retarget = retargetLink(slug, next, { base, languages });
    for (const [path, f] of files) {
      if (next === slug || !f.data || path === fileOf('redirects')) continue;
      const result = retargetLinks(f.data, retarget);
      if (result.changed) f.data = result.data;
      if (mentions(f.data, slug)) unresolved.push(entryTitle(path, f.data) ?? path);
    }
    if (moves.length) {
      const redirects = dataOf('redirects');
      redirects.redirects = movedRedirects(redirects.redirects, moves);
      redirected = true;
    }
    if (current === slug) current = next;
    if (selection === `page:${slug}`) selection = `page:${next}`;
  });
  unresolved = [...new Set(unresolved)];
  toast([t('address.moved', { address: pageAddress(next) }), redirected && t('address.redirected'), t('address.saveToApply'),
    unresolved.length && t('address.unresolved', { entries: unresolved.join(', ') })].filter(Boolean).join(' '), unresolved.length > 0);
}

// Deletes a page, post, pattern or form with the next save, after asking.
async function removeEntry(source) {
  const { kind, title } = describe(source);
  const language = languageOf(source);
  if (!(await confirmDialog(t('delete.title', { kind }), (language ? t('delete.textIn', { title, language: languageName(language) }) : t('delete.text', { title })), t('delete')))) return;
  // Leave the entry first: the preview cannot render a page that is gone.
  const home = slugsIn('pages').find((slug) => slug === 'index') ?? slugsIn('pages').find((slug) => `page:${slug}` !== source);
  if (source === `page:${current}`) open(`page:${home}`);
  else if (view === 'form' && selection === source) open(`page:${current}`);
  change(() => { files.get(fileOf(source)).data = null; });
}

const slugify = (title) => title.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'seite';
// A slug no entry of the folder has; a new page also takes none another language uses, which would
// make it that page's translation.
const KIND = Object.fromEntries(Object.entries(FOLDERS).map(([kind, folder]) => [folder, kind]));
const taken = (folder, slug) => (folder === 'pages' && languages.length ? languages : [lang]).some((l) => slugsIn(folder, l).includes(slug)) || files.has(fileOf(`${KIND[folder]}:${slug}`));
const unique = (folder, slug) => { let s = slug; for (let n = 2; taken(folder, s); n++) s = `${slug}-${n}`; return s; };

async function newPage() {
  const templates = Object.entries(theme.templates ?? {});
  let template = '';
  if (templates.length) {
    template = await pickCards(t('page.pickTemplate'), '', [
      { label: t('page.blank'), value: '' },
      ...templates.map(([id, { label = id, description, sections = [] }]) => ({
        label, note: description, value: id,
        preview: () => pickerHTML({ slug: unique('pages', slugify(fieldText(label))), title: fieldText(label), template: id, sections }),
      })),
    ]);
    if (template === null) return;
  }
  const title = await promptDialog(t('page.newTitle'), t('page.titleLabel'));
  if (!title) return;
  const slug = unique('pages', slugify(title));
  startEditing();
  const data = { title, status: 'draft', sections: [] };
  if (template) {
    const definition = theme.templates[template];
    data.template = template;
    data.sections = structuredClone(definition.sections ?? []);
    for (const index of definition.fixed ?? []) if (data.sections[index]) data.sections[index].template_slot = index;
  }
  change(() => { files.set(fileOf(`page:${slug}`), { sha: null, saved: null, data }); });
  openPage(slug);
}

// A draft copy of a page in the editor's language, under a new title and address, opened in place
// of the original.
async function duplicate(slug) {
  const page = dataOf(`page:${slug}`);
  if (!page) return;
  const title = await promptDialog(t('page.duplicate'), t('page.copyTitle'), t('page.copyOf', { title: page.title ?? slug }), {
    yes: t('duplicate'), hint: t('page.duplicateHint'),
  });
  if (!title) return;
  const next = unique('pages', slugify(title));
  startEditing();
  change(() => { files.set(fileOf(`page:${next}`), { sha: null, saved: null, data: duplicatePage(page, title) }); });
  openPage(next);
  toast(t('page.duplicated', { title, file: pageFile(next) }));
}

// A new pattern or form, opened in the form view.
async function newEntry(kind) {
  const taxonomy = taxonomyOfKind(kind);
  const title = await promptDialog(taxonomy ? t('post.newTitle', { kind: taxonomy.singular ?? t('term') }) : kind === 'pattern' ? t('pattern.newTitle') : t('form.newTitle'), t('name'));
  if (!title) return;
  const slug = unique(FOLDERS[kind], slugify(title));
  change(() => { files.set(fileOf(`${kind}:${slug}`), { sha: null, saved: null, data: kind === 'pattern' ? { title, sections: [] } : { title } }); });
  if (isPhone()) { phoneScreen = 'edit'; showPreview = false; }
  setView('form', `${kind}:${slug}`);
}

function openPost(slug, type = postTypes[0].name) {
  const source = `${postKind(type)}:${slug}`;
  if (view === 'form' || isPhone()) { open(source); return; }
  const postType = typeOfKind(postKind(type));
  // The page that lists the posts stays in view beside the post's details.
  const listing = postType.previewPage;
  if (listing && listing !== current && slugsIn('pages').includes(listing)) openPage(listing);
  openPanel(t('post.panelTitle', { kind: postType.singular ?? t('post'), title: titleOf(type, slug) }), source, [], {
    extra: button(t('delete'), null, () => removeEntry(source), 've-tool ve-danger'),
  });
}
// own: the first post of a language that has shown the default language's posts of the type so far.
async function newPost({ own = false, type = postTypes[0].name } = {}) {
  const postType = typeOfKind(postKind(type));
  const names = { label: postType.label, language: languageName(lang), defaultLanguage: languageName(defaultLang) };
  if (own && !(await confirmDialog(t('posts.ownTitle', names), t('posts.ownText', names), t('continue')))) return;
  const title = await promptDialog(t('post.newTitle', { kind: postType.singular ?? t('post') }), t('title'));
  if (!title) return;
  const slug = unique(type, slugify(title));
  const path = own ? `${langDir()}/${type}/${slug}.json` : fileOf(`${postKind(type)}:${slug}`);
  change(() => { files.set(path, { sha: null, saved: null, data: { title, status: 'draft' } }); });
  openPost(slug, type);
}

// ---- Deleted entries ----
// Found in the history of the content directory through the gateway: the files each commit left,
// compared in order (admin/deleted.js). Each commit's files are read once per visit.
const historyTrees = new Map(); // commit sha → [{ path, sha }]
const entryAt = (path) => entryOf(path, { contentDir, languages, folders: FOLDERS });
const kindName = (kind) => ({ page: t('page'), pattern: t('pattern'), form: t('form') })[kind] ?? typeOfKind(kind)?.singular ?? taxonomyOfKind(kind)?.singular ?? t('post');
// limit: how many of the latest commits that changed the content are searched (the gateway gives
// at most 100). Returns { entries, searched, more }.
async function findDeleted(limit) {
  const commits = await api(`${REPO}/commits?sha=${encodeURIComponent(branch)}&path=${encodeURIComponent(contentDir)}&limit=${limit}`);
  const snapshots = [];
  for (let i = 0; i < commits.length; i += 6) {
    snapshots.push(...await Promise.all(commits.slice(i, i + 6).map(async (c) => {
      if (!historyTrees.has(c.sha)) {
        historyTrees.set(c.sha, api(`${REPO}/git/trees/${c.sha}?recursive=1`).then((r) => r.tree.map(({ path, sha }) => ({ path, sha })), (e) => { historyTrees.delete(c.sha); throw e; }));
      }
      return { commit: { sha: c.sha, date: c.commit.author.date, author: c.commit.author.name }, files: await historyTrees.get(c.sha) };
    })));
  }
  const mayRestore = (path) => { const e = entryAt(path); return !!e && can(typeOfKind(e.kind) ? 'post' : 'content'); };
  // A page whose old address redirects was moved (a new address), not deleted.
  const redirected = new Set((files.get(fileOf('redirects'))?.data?.redirects ?? []).map((r) => r.from));
  const moved = (path) => { const e = entryAt(path); return e?.kind === 'page' && [pageAddress(e.slug, e.lang ?? defaultLang), `${base}${langPrefix(e.lang ?? defaultLang)}${pageFile(e.slug)}`].some((a) => redirected.has(a)); };
  const found = deletedEntries(snapshots, { isEntry: mayRestore, exists: (path) => files.has(path) || moved(path) });
  // The last versions, one request per commit that holds some.
  for (const sha of new Set(found.map((e) => e.from))) {
    const list = found.filter((e) => e.from === sha);
    const contents = await api(`${REPO}/file-contents?ref=${sha}`, { method: 'POST', body: { files: list.map((e) => e.path) } });
    list.forEach((e, i) => { try { e.data = JSON.parse(decodeBase64(contents[i].content)); } catch { e.data = null; } });
  }
  const entries = found.filter((e) => e.data).map((e) => {
    const entry = { ...e, ...entryAt(e.path) };
    return { ...entry, title: e.data.title ?? entry.slug, kindName: kindName(entry.kind), language: languages.length ? languageName(entry.lang ?? defaultLang) : null };
  });
  return { entries, searched: commits.length, more: commits.length === limit && limit < 100 };
}
// Brings a deleted entry back as an unsaved change (a page or post as a draft) and opens it.
function restoreDeleted(entry) {
  if (files.get(entry.path)?.data) { toast(t('restore.exists', { title: entry.title }), true); return; }
  startEditing();
  change(() => { files.set(entry.path, { sha: null, saved: null, data: restoredEntry(entry.data, entry.kind) }); });
  const source = `${entry.kind}:${entry.slug}`;
  const target = entry.lang ?? defaultLang;
  if (languages.length && target !== lang) switchLanguage(target, source); else open(source);
  toast(entry.kind === 'page' || typeOfKind(entry.kind) ? t('restore.draft', { title: entry.title }) : t('restore.done', { title: entry.title }));
}

// ---- Media ----
// Adds a file as an upload that is saved with the next save, scaled down first when it is larger
// than the site allows (images.js); returns its path on the site and, if it was scaled, a sentence
// that says so.
async function upload(file) {
  const type = mediaType(file.name);
  if (!type) throw new Error(t('upload.type'));
  const tooLarge = () => new Error(t('upload.tooLarge', { mb: mediaLimitMB(maxMedia, intlLocale()) }));
  if (!isImage(file.name) && file.size > maxMedia) throw tooLarge();
  let bytes = new Uint8Array(await file.arrayBuffer());
  if (!matchesMediaType(bytes, type)) throw new Error(t('upload.mediaType'));
  let note = '';
  if (isImage(file.name) && downscaleTarget(bytes, maxSize(site))) {
    toast(t('upload.scaling', { name: file.name }));
    const smaller = await downscale(bytes, maxSize(site)).catch(() => null);
    if (smaller) {
      const mb = (n) => `${(n / 1e6).toLocaleString(intlLocale(), { maximumFractionDigits: 1 })} MB`;
      note = t('upload.scaled', { name: file.name, size: `${smaller.width} × ${smaller.height}`, from: `${smaller.from.width} × ${smaller.from.height}`, bytes: mb(smaller.bytes.length), fromBytes: mb(bytes.length) });
      bytes = smaller.bytes;
    } else note = t('upload.notScaled', { name: file.name });
  }
  if (bytes.byteLength > maxMedia) throw tooLarge();
  if (pendingMediaBytes() + bytes.byteLength > MAX_MEDIA_BYTES) throw new Error(uploadLimitMessage());
  const dot = file.name.lastIndexOf('.');
  const ext = file.name.slice(dot).toLowerCase();
  const stem = file.name.slice(0, dot).toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'file';
  let path = `${mediaDir}/${stem}${ext}`;
  for (let n = 2; path in media; n++) path = `${mediaDir}/${stem}-${n}${ext}`;
  uploads.set(path, { base64: encodeBase64(bytes), url: URL.createObjectURL(new Blob([bytes], { type })), saved: false });
  media[path] = { size: bytes.byteLength, type, ...(isImage(path) && imageSize(bytes)) };
  drawBar();
  return { path, note };
}
const mediaFiles = () => Object.keys(media).filter((path) => mediaType(path) && !removed.has(path));
// The name of a content file's entry for a list, with its language; undefined for other files.
function entryTitle(path, data) {
  let rest = path.slice(contentDir.length + 1).replace(/\.json$/, '');
  const language = languages.slice(1).find((l) => rest.startsWith(`${l}/`));
  if (language) rest = rest.slice(language.length + 1);
  const [folder, slug] = rest.split('/');
  const setting = folder === 'settings' && Object.keys(SETTINGS).find((k) => SETTINGS[k] === slug);
  const title = KIND[folder] ? data.title ?? slug : setting && describe(setting).title;
  return title ? (language ? `${title} (${languageName(language)})` : title) : undefined;
}
// The entries that name a media file, by their title.
const entriesWith = (path) => [...files].filter(([p, f]) => f.data && !unchangedCopy(p, f) && JSON.stringify(f.data).includes(path));
const usesOf = (path) => entriesWith(path).map(([p, f]) => entryTitle(p, f.data)).filter(Boolean);
// The image's alternative texts where it is shown as a picture, and the entries that show it
// without one.
function altsOf(path) {
  const pictures = entriesWith(path).map(([p, f]) => [entryTitle(p, f.data), picturesOf(f.data, path, { root: base })]);
  return {
    alts: [...new Set(pictures.flatMap(([, list]) => list.map((pic) => String(pic.alt ?? '').trim()).filter(Boolean)))],
    missing: [...new Set(pictures.filter(([title, list]) => title && list.some((pic) => !String(pic.alt ?? '').trim())).map(([title]) => title))],
  };
}
// What a content file holds, as the gateway sees it (gateway/roles.js), for what the editor may change.
function kindOf(path) {
  let rest = path.slice(contentDir.length + 1);
  const language = languages.slice(1).find((l) => rest.startsWith(`${l}/`));
  if (language) rest = rest.slice(language.length + 1);
  if (rest === 'settings/site.json') return 'settings';
  if (rest.startsWith('settings/')) return 'structure';
  if (postTypes.some((type) => rest.startsWith(`${type.name}/`))) return 'post';
  return ['pages', 'patterns', 'forms', ...taxonomies.map((tax) => tax.name)].some((d) => rest.startsWith(`${d}/`)) ? 'content' : 'code';
}
// Every use of a media file in the entries the editor may change names another one. The old file
// is deleted with the next save once nothing names it any more (an unsaved upload stays in the
// library, unused); else returns the entries that still show it.
function replaceFile(from, to) {
  let left = false;
  change(() => {
    views.clear();
    // Untranslated copies are made again from their original when needed.
    for (const [p, f] of [...files]) if (unchangedCopy(p, f)) files.delete(p);
    const result = replaceEverywhere([...files].map(([p, f]) => [p, f.data]), from, to, {
      root: base, may: (p) => can(kindOf(p)), file: media[to],
    });
    for (const [p, data] of result.changed) files.get(p).data = data;
    left = result.left;
    if (!left && (!uploads.get(from) || uploads.get(from).saved)) removed.add(from);
  });
  return left ? usesOf(from) : [];
}
async function removeFile(path) {
  if (saving) await saving;
  if (removed.has(path) || !Object.hasOwn(media, path) || entriesWith(path).length) return;
  const u = uploads.get(path);
  if (u && !u.saved) { uploads.delete(path); delete media[path]; refresh(); drawBar(); } else change(() => removed.add(path));
}

// What the form view, the image library and the user list use of the editor.
const app = {
  site, theme, me, can, schema, branch, REPO, api, el, button,
  get selection() { return selection; },
  dataOf, describe, topFields, schemaAt, statusOf, sharedNote, fileOf, showErrorsFor,
  savedText: (source) => files.get(fileOf(source))?.saved ?? null,
  // The file's content as it will be saved (for a language's settings: what differs).
  fileData: (source) => { syncViews(); return files.get(fileOf(source))?.data ?? null; },
  // For a page the editor's language lacks: the language it exists in, to translate it from.
  translatableFrom: (source) => source.startsWith('page:') && !dataOf(source) && languages.find((l) => l !== lang && slugsIn('pages', l).includes(source.slice(5))),
  translate, languageName, addressCard, duplicate, findDeleted, restoreDeleted,
  snapshot, pushUndo: (snap) => { undoStack.push(snap); if (undoStack.length > 100) undoStack.shift(); redoStack.length = 0; },
  // After a change in a form: the top bar at once, the preview once typing pauses.
  changed() { drawBar(); clearTimeout(drawSoon); drawSoon = setTimeout(draw, 300); },
  change, open, removeEntry, confirmDialog, toast, formContext,
  replaceData: (source, data) => {
    syncViews();
    const path = fileOf(source);
    if (!files.has(path)) files.set(path, { sha: null, saved: null, data: null });
    files.get(path).data = data;
    views.clear();
  },
  mediaFiles, mediaURL, mediaInfo: (path) => media[path], upload, usesOf, altsOf, removeFile, replaceFile,
  mayDeleteMedia: ['administrator', 'editor'].includes(me.role),
  isUnsaved: (path) => uploads.has(path) && !uploads.get(path).saved,
  // The texts in the user's language (Mein Konto), drawn again.
  useLocale: () => { useLocale(me); refresh(); },
  // Ends this session ({ everywhere: true }: all of the user's) and leaves for the sign-in page; on
  // a failure it says so and stays.
  signOut: async (options) => {
    try { await signOut(options); } catch (e) { toast(e.message, true); return; }
    signingOut = true;
    localStorage.removeItem(DRAFT);
    location.href = './';
  },
};

function openHelp() {
  const dialog = $('#ve-help');
  const { contact, guide } = helpContent(site, theme);
  $('#ve-help-contact').hidden = !contact.length;
  $('#ve-help-contact ul').replaceChildren(...contact.map(({ label, href }) =>
    el('li', {}, href ? el('a', { href }, label) : label)));
  $('#ve-help-guide').replaceChildren(...guide.map(({ title, text }) =>
    el('details', {}, el('summary', {}, title), el('p', {}, text))));
  $('#ve-help-offer').hidden = true;
  dialog.showModal();
}

// ---- Start ----
$('#ve-user').textContent = me.name ?? me.email;
$('#ve-site').textContent = site.name;
$('#ve-signout').addEventListener('click', () => app.signOut());
$('#ve-side-save').addEventListener('click', save);
$('#ve-use-form').addEventListener('click', () => { phoneScreen = 'edit'; setView('form', selection); });
for (const b of document.querySelectorAll('.ve-views button[data-view]')) {
  b.addEventListener('click', () => {
    if (b.dataset.view !== view) setView(b.dataset.view);
    else if (isPhone() && b.dataset.view === 'visual') { phoneScreen = 'edit'; layout(); drawBar(); }
  });
}
$('#ve-help-open').addEventListener('click', openHelp);
$('#ve-help-close').addEventListener('click', () => $('#ve-help').close());
const helpKey = `werft.helpSeen:${base}:${me.email.toLowerCase()}`;
try {
  if (!localStorage.getItem(helpKey)) {
    localStorage.setItem(helpKey, '1');
    $('#ve-help-offer').hidden = false;
  }
} catch { /* The help button also works without browser storage. */ }
$('#ve-app').hidden = false;
if (hashOpen && /^(page|post\.[^:]+|term\.[^:]+|pattern|form):/.test(hashOpen) && FOLDERS[hashOpen.split(':')[0]] ? dataOf(hashOpen) : ['settings', 'menus', 'redirects', 'media', 'submissions', 'users', 'deleted', 'account'].includes(hashOpen)) {
  if (hashOpen.startsWith('page:')) current = hashOpen.slice(5);
  selection = hashOpen;
} else if (isPhone() && view !== 'visual') phoneScreen = 'list';
setView(view, selection);
if (draftOffered) offerDraft(draftOffered);
// Publishes due scheduled entries; administrators learn when the host cannot (e.g. a missing permission).
api('/tick').catch((e) => { if (e.status === 502 && me.role === 'administrator') toast(e.message, true); });
