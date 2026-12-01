// The editor: one surface for every entry. The page (the preview frame, rendered by the site's
// theme) stands beside a content panel with the entry's fields (form-view.js). A click on a section
// on the page selects it and opens its fields in the panel; a click on a text edits it in place;
// typing in the panel changes the page at once. Sections are added, moved, duplicated and removed
// from the panel's section menu or the tool bar on the selected section. What has no page (settings,
// menus, images, submissions, users, the account) fills the panel's whole width. Changes stay in the
// browser until "Speichern", which stores every changed file in one commit through the gateway and
// then follows the site's build until the change is online.
import { schema as adminSchema, schemaForContent, validateField, validateFields, visibleLength, allowsSection, canShiftSections, isFixedSection, nextFormFieldName } from 'werft/schema';
import { createContext, mediaPaths, markdown, raw, escape, imageSize, isPublic, isScheduled, isExpired } from 'werft';
import { downscale, downscaleTarget, maxSize, replaceEverywhere, picturesOf } from 'werft/images';
import { isImage, matchesMediaType, mediaAccept, mediaLimitMB, mediaMaxBytes, mediaType, MAX_MEDIA_BYTES } from 'werft/media';
import { siteLanguages, languageDir, localize, deepMerge, differences, pageFile, siteAddresses, postTypesOf, taxonomiesOf, hasInvalidSchedule } from 'werft/content';
import { requireUser, loadSite, api, signOut, useLocale } from './session.js';
import { disarm, postPreview } from './preview.js';
import { renderUnknownBlock } from './unknown-section.js';
import { pageRenderer, editableOn, mapDocument, documentRect, getAt, setAt, textOf, unmark } from './visual-map.js';
import { buildForm, emptyValue } from './visual-form.js';
import { toMarkdown, trimRichText, formatBar, editableAsRich, restoreLinks } from './visual-rich.js';
import { formView, mediaView, submissionsView, usersView, deletedView, accountView } from './form-view.js';
import { retargetLink, retargetLinks, mentions, movedRedirects, retargetParents } from './rename.js';
import { draftKey, collectDraft, changedSince, applyDraft } from './drafts.js';
import { duplicatePage } from './duplicate.js';
import { menuNames, menuEntry } from './menus.js';
import { entryOf, deletedEntries, restoredEntry } from './deleted.js';
import { textsOf, search } from './search.js';
import { helpContent } from './help.js';
import { chooseLink } from './link-dialog.js';
import { entryTargets, NEW_WINDOW, isWebLink } from './links.js';
import { t, locale, intlLocale, fieldText } from './i18n.js';
import { lengthStatus, listStatus, fieldIssues, collectSaveErrors, saveBlockedMessage } from './limits.js';
import { PHONE_BREAKPOINT, initialPhoneState, frameMetrics, cameraUploadAvailable, resolveImageTarget } from './phone.js';
import { saveState, changeCount, newSince, cutToLength } from './changes.js';
import { entryChanges, describeChanges, markedTargets, formMarks } from './unsaved.js';
import { changeList, showCompare, markForm } from './change-view.js';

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
// The last save in this tab and whether it is online: { commit, titles, state, since, reason,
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

async function readFiles(paths, ref, editPermissions = false) {
  const request = (files) => api(`${REPO}/file-contents?ref=${encodeURIComponent(ref)}${editPermissions ? '&permissions=edit' : ''}`, { method: 'POST', body: { files } });
  // Ownership checks add storage calls. Keep each restricted-role request small for edge hosts.
  const batchSize = editPermissions ? 8 : 200;
  const encoder = new TextEncoder();
  const overhead = encoder.encode(JSON.stringify({ files: [] })).length;
  const results = [];
  let batch = [];
  let bytes = overhead;
  for (const path of paths) {
    const size = encoder.encode(JSON.stringify(path)).length;
    if (batch.length && (batch.length === batchSize || bytes + size + 1 > 64 * 1024)) {
      results.push(...await request(batch));
      batch = [];
      bytes = overhead;
    }
    bytes += size + (batch.length ? 1 : 0);
    batch.push(path);
  }
  if (batch.length) results.push(...await request(batch));
  return results;
}

const { tree, sha: treeRef } = await api(`${REPO}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
const contentPaths = tree.map((e) => e.path).filter((p) => p.startsWith(`${contentDir}/`) && p.endsWith('.json'));
const permissionPaths = [];
const regularPaths = [];
const postDirectories = new Set((can('post') && !can('content') ? postTypes : []).flatMap(({ name }) =>
  [defaultLang, ...languages.slice(1)].map((language) => `${langDir(language)}/${name}`)));
for (const path of contentPaths) {
  const directory = path.slice(0, path.lastIndexOf('/'));
  (postDirectories.has(directory) ? permissionPaths : regularPaths).push(path);
}
const contentFiles = (await readFiles(regularPaths, treeRef)).concat(await readFiles(permissionPaths, treeRef, true));
for (const f of contentFiles.filter(Boolean)) {
  const text = decodeBase64(f.content);
  files.set(f.path, { canEdit: f.canEdit, sha: f.sha, saved: canon(JSON.parse(text)), data: JSON.parse(text) });
}
const media = await fetch(`${base}_werft/media.json`).then((r) => (r.ok ? r.json() : {}), () => ({}));
for (const { path, size } of tree) {
  const type = mediaType(path);
  if (type && site.mediaDirs?.some((dir) => path.startsWith(`${dir}/`))) media[path] ??= { type, size };
}
const uploads = new Map(); // site-relative path → { base64, url }
const removed = new Set(); // media files to delete with the next save
// Uploads from a field follow its content through undo and redo. Library uploads can stand alone.
const uploadInUse = (path, upload) => upload?.saved || !upload?.attached || entriesWith(path).length > 0;
const pendingUploads = () => [...uploads].filter(([path, upload]) => !upload.saved && uploadInUse(path, upload));
const pendingMediaBytes = () => pendingUploads().reduce((total, [path]) => total + media[path].size, 0);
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
// The gateway supplies the edit decision for existing posts with ownership restrictions.
function canEditEntry(source) {
  if (isPost(source)) {
    if (can('content')) return true;
    const file = files.get(fileOf(source));
    return can('post') && (file?.saved === null || file?.canEdit === true);
  }
  if (source === 'settings') return !!settingsFile('site');
  if (source === 'menus') return !!settingsFile('menus');
  if (source === 'redirects') return can('structure');
  return can('content');
}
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
const isDirty = () => changedPaths().length > 0 || pendingUploads().length > 0 || removed.size > 0;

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
// What is open comes from the address (#<source>/<lang>; earlier addresses put the view first:
// #form/<source>), then from the home page.
function readAddress() {
  const parts = location.hash.slice(1).split('/').map(decodeURLPart);
  if (['form', 'visual'].includes(parts[0])) parts.shift();
  const [entry, language] = parts;
  const source = entry?.startsWith('post:') && postTypes.length ? `${postKind(postTypes[0].name)}:${entry.slice(5)}` : entry;
  return { source, language: languages.includes(language) ? language : defaultLang };
}
const { source: hashOpen, language: hashLang } = readAddress();
lang = hashLang;
let current = slugsIn('pages').includes('index') ? 'index' : slugsIn('pages')[0];
// The page to open when the language has no page yet: the default language's home page, which the
// panel offers to translate.
const pageSource = () => `page:${current ?? (slugsIn('pages', defaultLang).includes('index') ? 'index' : slugsIn('pages', defaultLang)[0] ?? 'index')}`;
// The entry open in the panel: a source (page:<slug>, post.<type>:<slug>, settings, …), or `media`,
// `submissions`, `users` or `account`.
const phoneQuery = matchMedia(`(max-width: ${PHONE_BREAKPOINT}px)`);
const isPhone = () => phoneQuery.matches;
const initial = initialPhoneState({ width: innerWidth, hashOpen });
let phoneScreen = initial.phoneScreen;
let selection = pageSource();
// On a phone the entry shows either its content (false) or the page ("Vorschau", true).
let showPreview = initial.showPreview;
let sideOpen = false;
let device = 'desktop';
let model = null; // what the page shows where: mapDocument's lookups plus texts and images
let hover = {};
let selected = null; // section index
let active = null; // { el, source, path, mode }
const undoStack = [];
const redoStack = [];
// Entries without a page fill the panel's whole width; the others show the page beside it.
const SHEETS = ['settings', 'menus', 'redirects', 'media', 'submissions', 'users', 'deleted', 'account'];
const hasCanvas = (source = selection) => !SHEETS.includes(source) && !isTerm(source);
// Texts are edited on the page where the page is shown beside the panel (not on a phone, whose
// "Vorschau" shows the page and opens a tapped section in "Inhalt").
const inlineOn = () => !isPhone() && hasCanvas() && canEditEntry(selection) && !!model;
// Sections are selected, moved and added on the page while it shows the page that is open.
const structureOn = () => can('content') && inlineOn() && selection === `page:${current}`;

// Object identities stay with entries and list items when undo restores a copy.
const identities = new WeakMap();
function identity(object) {
  if (!object || typeof object !== 'object') return null;
  if (!identities.has(object)) identities.set(object, Symbol());
  return identities.get(object);
}
function visitObjects(value, visit) {
  if (!value || typeof value !== 'object') return;
  visit(value);
  for (const child of Object.values(value)) visitObjects(child, visit);
}
function snapshot() {
  syncViews();
  const data = [...files].map(([path, file]) => [path, file.data]);
  const ids = [];
  const json = JSON.stringify(data, (_key, value) => {
    if (value && typeof value === 'object') ids.push(identity(value));
    return value;
  });
  return { json, ids, removed: [...removed] };
}
function restore(snap) {
  views.clear();
  const entries = JSON.parse(snap.json);
  let index = 0;
  visitObjects(entries, (object) => identities.set(object, snap.ids[index++]));
  const data = new Map(entries);
  removed.clear();
  for (const path of snap.removed) removed.add(path);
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
  drawForm();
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
// The editor's own rules in the page's frame, never the theme's: a long word wraps instead of
// widening the page (which would shift the overlay), and an emptied text keeps a place to click,
// named after its field, while it is edited and afterwards.
frameStyle.textContent = `html.ve-editing [data-werft-field][contenteditable]{cursor:text;outline:none}
  html.ve-editing a,html.ve-editing button,html.ve-editing summary{cursor:default}
  html.ve-editing [data-werft-image],html.ve-editing [data-werft-part]{cursor:pointer}
  html.ve-editing,html.ve-editing body{overflow-x:hidden}
  html.ve-editing [data-werft-field]{overflow-wrap:anywhere}
  html.ve-editing [data-werft-field]:is(:empty,[data-ve-empty]){min-width:6em;min-height:1lh}
  html.ve-editing span[data-werft-field]:is(:empty,[data-ve-empty]),html.ve-editing a[data-werft-field]:is(:empty,[data-ve-empty]){display:inline-block}
  html.ve-editing [data-werft-field]:is(:empty,[data-ve-empty])::before{content:attr(data-ve-placeholder);opacity:.5;font-style:italic;pointer-events:none}
  html.ve-editing :is([data-werft-image],[data-werft-section]):focus-visible{outline:3px solid #2563eb!important;outline-offset:3px!important}
  .ve-preview-note,.ve-unknown-section{margin:0;padding:10px 16px;background:#1f1c19;color:#fff;font:600 15px/1.4 system-ui,sans-serif}
  .ve-preview-note{position:sticky;top:0;z-index:1000}
  [data-werft-focus]{outline:4px solid #2563eb!important;outline-offset:4px}`;
for (const node of [baseEl, frameStyle]) node.dataset.ve = '';

// One overlay layer inside the preview document (Shadow DOM host on <html>, sibling of <body>):
// outlines, chips, toolbars and "+ Abschnitt" live in document coordinates, so the compositor
// scrolls them with the page without script repositioning, isolated from theme CSS and never part
// of saved content.
const overlayHost = doc.createElement('div');
overlayHost.id = 've-overlay-host';
overlayHost.dataset.ve = '';
const overlayShadow = overlayHost.attachShadow({ mode: 'open' });
const overlayStyle = doc.createElement('style');
overlayStyle.textContent = `:host{all:initial;position:absolute!important;top:0!important;left:0!important;width:0!important;height:0!important;overflow:visible!important;pointer-events:none!important;z-index:2147483647!important;color-scheme:dark;
  --ve-surface:#2a2e34;--ve-hover:#343940;--ve-ink:#eceef1;--ve-muted:#a4abb5;--ve-line-strong:#4a505a;
  --ve-accent:#8fb0ff;--ve-accent-dark:#a9c2ff;--ve-accent-ink:#0f1626;--ve-warn:#f0b860;--ve-warn-soft:#3d3017;--ve-danger:#ff8a73;
  --ve-mark:#3d6fff;--ve-mark-soft:rgba(61,111,255,.08);--ve-changed:#e08600;
  --ve-sans:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--ve-radius-s:8px;--ve-control:36px;
  --ve-shadow:0 8px 28px rgba(0,0,0,.45),0 0 0 1px rgba(255,255,255,.04)}
  #ve-overlay{position:relative;width:0;height:0;overflow:visible;pointer-events:none;font:14px/1.4 var(--ve-sans);color:var(--ve-ink);-webkit-font-smoothing:antialiased}
  #ve-overlay>*{position:absolute;box-sizing:border-box}
  #ve-overlay button,#ve-overlay .ve-bar,#ve-overlay .ve-bridge{pointer-events:auto}
  button{font:inherit;color:inherit;margin:0}
  :focus-visible{outline:2px solid var(--ve-accent);outline-offset:2px}
  .ve-box{border-radius:calc(2 * var(--ve-px,1px));pointer-events:none}
  .ve-section{outline:calc(2 * var(--ve-px,1px)) solid var(--ve-mark);outline-offset:calc(-2 * var(--ve-px,1px))}
  .ve-section.ve-hover{outline:calc(1.5 * var(--ve-px,1px)) dashed var(--ve-mark);outline-offset:calc(-1.5 * var(--ve-px,1px))}
  .ve-item{outline:calc(1 * var(--ve-px,1px)) dashed var(--ve-mark);outline-offset:calc(2 * var(--ve-px,1px))}
  .ve-item.ve-invalid{outline-color:#d92d20}
  .ve-field{outline:calc(1 * var(--ve-px,1px)) solid rgba(61,111,255,.6);outline-offset:calc(3 * var(--ve-px,1px))}
  .ve-field-invalid{outline:calc(2 * var(--ve-px,1px)) solid #d92d20;outline-offset:calc(3 * var(--ve-px,1px));background:rgba(217,45,32,.05)}
  .ve-active{outline:calc(2 * var(--ve-px,1px)) solid var(--ve-mark);outline-offset:calc(3 * var(--ve-px,1px))}
  .ve-active.ve-invalid{outline-color:#d92d20}
  .ve-active.ve-warning{outline-color:#b7791f}
  .ve-image{outline:calc(2 * var(--ve-px,1px)) solid var(--ve-mark);outline-offset:calc(-2 * var(--ve-px,1px));background:var(--ve-mark-soft)}
  .ve-changed{background:var(--ve-changed);box-shadow:0 0 0 calc(1 * var(--ve-px,1px)) rgba(255,255,255,.9)}
  .ve-chip,.ve-bar,.ve-add{transform-origin:0 0;transform:scale(var(--ve-inv-scale,1))}
  .ve-tool,.ve-primary,.ve-add{cursor:pointer;border-radius:var(--ve-radius-s);font-weight:600;font-size:14px;text-decoration:none;white-space:nowrap;box-sizing:border-box}
  .ve-tool{border:1px solid var(--ve-line-strong);background:var(--ve-surface);padding:6px 12px;min-height:var(--ve-control);color:var(--ve-ink);display:inline-flex;align-items:center;justify-content:center;gap:6px}
  .ve-tool:hover:not(:disabled){background:var(--ve-hover)}
  .ve-tool:disabled{opacity:.4;cursor:default}
  .ve-primary{border:1px solid var(--ve-accent);background:var(--ve-accent);color:var(--ve-accent-ink);padding:6px 16px;min-height:var(--ve-control);display:inline-flex;align-items:center;justify-content:center}
  .ve-primary:hover:not(:disabled){background:var(--ve-accent-dark);border-color:var(--ve-accent-dark)}
  .ve-danger{color:var(--ve-danger)}
  .ve-chip{background:var(--ve-mark);color:#fff;font-size:12px;font-weight:650;padding:3px 8px;border-radius:4px;pointer-events:none;white-space:nowrap}
  .ve-chip-soft{background:#fff;color:var(--ve-mark);border:1px solid var(--ve-mark)}
  .ve-image-chip{background:rgba(23,25,29,.88)}
  .ve-changed-chip{background:#7a4100}
  .ve-bar{display:flex;align-items:center;gap:2px;background:var(--ve-surface);border:1px solid var(--ve-line-strong);border-radius:var(--ve-radius-s);padding:4px;box-shadow:var(--ve-shadow)}
  .ve-bar .ve-tool{border-color:transparent;background:none;min-height:30px;padding:3px 8px;font-size:13px}
  .ve-bar .ve-tool:hover:not(:disabled){background:var(--ve-hover)}
  .ve-section-bar .ve-tool span[aria-hidden]{font-size:15px;line-height:1}
  .ve-wide-tool{gap:5px}
  .ve-field-bar{max-width:min(720px,calc(var(--ve-stage-w,720px) - 8px));flex-wrap:wrap}
  .ve-field-bar .ve-format{border-left:1px solid var(--ve-line-strong);padding-left:4px}
  .ve-field-bar .ve-format button{border-color:transparent;background:none}
  .ve-field-bar .ve-done{color:var(--ve-accent)}
  .ve-field-label{font-size:12px;font-weight:650;color:var(--ve-muted);padding:0 6px}
  .ve-field-limit{font-size:12px;font-weight:650;color:var(--ve-muted);padding:0 6px;border-left:1px solid var(--ve-line-strong);font-variant-numeric:tabular-nums}
  .ve-item-bar .ve-field-limit{border-left:0;border-right:1px solid var(--ve-line-strong)}
  .ve-field-limit.ve-limit-error{color:var(--ve-danger)}
  .ve-field-limit.ve-limit-warning{color:var(--ve-warn)}
  .ve-note{display:block;font-size:12px;color:var(--ve-warn);background:var(--ve-warn-soft);border-radius:6px;padding:4px 8px;margin:0}
  .ve-format{display:flex;flex-wrap:wrap;gap:3px}
  .ve-format button{border:1px solid var(--ve-line-strong);background:var(--ve-surface);border-radius:6px;padding:3px 8px;min-height:30px;cursor:pointer;font-size:12.5px;font-weight:500}
  .ve-format button:hover{background:var(--ve-hover)}
  .ve-format .ve-fmt-bold{font-weight:800}.ve-format .ve-fmt-italic{font-style:italic}
  .ve-add{border:0;background:var(--ve-mark);color:#fff;padding:5px 12px 5px 10px;border-radius:999px;box-shadow:0 2px 10px rgba(0,0,0,.3);z-index:2;font-size:13px}
  .ve-add:hover{background:#2552d9}
  .ve-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:auto;color:#5a5f68;outline:calc(2 * var(--ve-px,1px)) dashed #c9cdd4;outline-offset:calc(-16 * var(--ve-px,1px))}
  .ve-empty-inner{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;transform:scale(var(--ve-inv-scale,1))}
  .ve-empty-inner p{margin:0}
  .ve-item-bar .ve-tool{font-size:16px;line-height:1;padding:4px 8px}`;
const overlay = doc.createElement('div');
overlay.id = 've-overlay';
overlay.addEventListener('click', (event) => event.stopPropagation());
overlayShadow.append(overlayStyle, overlay);
doc.documentElement.append(overlayHost);
const isOverlayEvent = (event) => event.target === overlayHost || event.composedPath?.().includes(overlayHost);
const bodyResizeObserver = new ResizeObserver(() => paint());
doc.addEventListener('load', () => paint(), true);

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

let previewFile;
function draw() {
  const pageList = slugsIn('pages');
  if (!pageList.includes(current)) current = pageList.includes('index') ? 'index' : pageList[0];
  if (selection.startsWith('page:') && pageList.includes(selection.slice(5))) current = selection.slice(5);
  const data = content();
  let result;
  // Relative addresses on the page lead from where the page is published (its folder, below <lang>/
  // for a language other than the default); links in the content from the language's folder, on a
  // post's page from the post's address as the theme gives it.
  const addresses = siteAddresses({ site, theme, content: data, preview: true });
  let file = `${langPrefix()}index.html`;
  let from = file;
  if (isPost(selection) && dataOf(selection)) {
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
    const slug = previewPage(data);
    // A page the language lacks has no preview (the panel offers to translate it).
    if (data.pages.some((page) => page.slug === slug)) {
      if (slug) file = addresses.page(slug, lang).file;
      result = renderer(data, slug);
    } else {
      result = { html: '<!doctype html><html><head></head><body></body></html>', texts: [], images: [], note: data.pages.length ? null : t('preview.noPage', { language: languageName(lang) }) };
    }
  }
  previewFile = file;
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
  const pending = pendingUploads().map(([path, u]) => [new URL(path, siteURL).href, u.url, path]);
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
  if (!overlayHost.isConnected || doc.documentElement.lastElementChild !== overlayHost) doc.documentElement.append(overlayHost);
  bodyResizeObserver.disconnect();
  bodyResizeObserver.observe(doc.body);
  doc.fonts?.ready.then(() => paint());
  model = { ...mapDocument(doc, result), texts: new Map(result.texts.map((t) => [t.id, t])), imageList: result.images };
  win.scrollTo(0, scroll);
  // A post marked on its listing page comes into view when it is first shown, not on every change.
  const focus = doc.querySelector('[data-werft-focus]');
  if (focus && focused !== selection) focus.scrollIntoView({ block: 'center' });
  focused = selection;
  hover = {};
  active = null;
  applyMode();
  drawRibbon();
  drawBar();
  drawPages();
}
let focused = null;

// A page or post that visitors do not see yet says so above the page, outside the theme's markup.
function drawRibbon() {
  const status = hasCanvas() && (selection.startsWith('page:') || isPost(selection)) ? dataOf(selection)?.status : null;
  const ribbon = $('#ve-ribbon');
  ribbon.textContent = status === 'draft' ? t('ribbon.draft') : status === 'pending' ? t('ribbon.pending') : '';
  ribbon.hidden = !ribbon.textContent;
}

// How a text is edited: in place as plain text, in place as rich text, or in a small dialog.
function modeOf(text, entry) {
  if (!entry.el) return 'dialog';
  const def = schemaAt(text.source, text.path);
  const block = entry.el.dataset.werftField !== undefined && entry.el.localName !== 'span' && !/^(a|button|label)$/.test(entry.el.localName);
  if (def?.widget === 'richtext' && block) return editableAsRich(text.value) ? 'rich' : 'dialog';
  return entry.plain ? 'plain' : 'dialog';
}

function applyMode() {
  doc.documentElement.classList.toggle('ve-editing', inlineOn());
  for (const target of doc.querySelectorAll('[data-werft-image], [data-werft-section]')) {
    if (target.hasAttribute('data-werft-image') ? inlineOn() : structureOn()) {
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
      if (inlineOn() && mode !== 'dialog') entry.el.contentEditable = mode === 'rich' ? 'true' : PLAIN;
      else entry.el.removeAttribute('contenteditable');
      entry.el.spellcheck = true;
      // An emptied text shows its field's name in its place (see frameStyle).
      entry.el.dataset.vePlaceholder = fieldText(schemaAt(text.source, text.path)?.label) ?? t('text');
      entry.el.toggleAttribute('data-ve-empty', !text.value);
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
  if (isOverlayEvent(event)) return;
  const node = fieldOf(event.target);
  if (!inlineOn() || !node?.isContentEditable) return;
  // Back in the text it was editing (after the link dialog), the editor keeps how it edits it.
  if (active?.el === node) { paint(); return; }
  const text = textFor(node);
  active = { el: node, source: text.source, path: text.path, mode: modeOf(text, entryFor(node)), started: false };
  if (active.mode === 'rich') restoreLinks(node, text.value);
  paint();
});
doc.addEventListener('input', (event) => {
  if (isOverlayEvent(event)) return;
  const node = fieldOf(event.target);
  if (!active || node !== active.el) return;
  if (!active.started) { checkpoint(); active.started = true; }
  const text = textFor(node);
  const def = schemaAt(text.source, text.path);
  let value;
  let flatten = false;
  if (active.mode === 'rich') value = toMarkdown(node);
  else {
    value = textOf(node).replace(/\u00a0/g, ' ').replace(/\n$/, '');
    if (def?.widget !== 'text' && value.includes('\n')) { value = value.replace(/\n/g, ' '); flatten = true; }
  }
  const count = (v) => visibleLength(v, def);
  const over = typeof def?.maxLength === 'number' && count(value) > def.maxLength;
  if (over || flatten) {
    if (active.mode === 'rich') value = trimRichText(node, def.maxLength, count);
    else {
      value = cutToLength(value, def?.maxLength, count);
      node.replaceChildren(...value.split('\n').flatMap((line, i) => (i ? [doc.createElement('br'), line] : [line])));
    }
    const range = doc.createRange();
    range.selectNodeContents(node);
    range.collapse(false);
    win.getSelection().removeAllRanges();
    win.getSelection().addRange(range);
    if (over) toast(t('limit.inline', { max: def.maxLength }));
  }
  setText(text, value, node);
  node.toggleAttribute('data-ve-empty', !value);
  typed = true;
  syncFormSoon();
  paint();
});
// The panel follows what is typed on the page once typing pauses.
let syncTimer;
function syncFormSoon() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => { if (hasCanvas()) drawForm(); }, 250);
}
doc.addEventListener('keydown', (event) => {
  if (isOverlayEvent(event)) {
    if (event.key === 'Escape' && closeEditorLayer()) event.preventDefault();
    else shortcuts(event, false);
    return;
  }
  const target = event.target;
  const image = target.matches?.('[data-werft-image]');
  const section = structureOn() && target.matches?.('[data-werft-section]');
  if (inlineOn() && (image || section) && !target.isContentEditable && ['Enter', ' '].includes(event.key)) {
    event.preventDefault();
    if (event.repeat) return;
    if (section) {
      selected = sectionOf(target);
      hover = {};
      formHandle?.reveal(['sections', selected], { only: true });
    }
    if (image) {
      openImage(target);
      panel.querySelector('header button')?.focus();
    }
    paint();
    return;
  }
  const node = fieldOf(event.target);
  if (node && active?.el === node) {
    const multi = active.mode === 'rich' || schemaAt(active.source, active.path)?.widget === 'text';
    if (event.key === 'Escape' || (event.key === 'Enter' && !multi && !event.shiftKey)) { event.preventDefault(); node.blur(); return; }
  }
  if (event.key === 'Escape' && closeEditorLayer()) { event.preventDefault(); return; }
  shortcuts(event, !!node && !(active?.el === node && active.savedWhileFocused));
});
doc.addEventListener('paste', (event) => {
  if (isOverlayEvent(event) || !active || !event.clipboardData) return;
  event.preventDefault();
  const text = event.clipboardData.getData('text/plain');
  const multiline = active.mode === 'rich' || schemaAt(active.source, active.path)?.widget === 'text';
  doc.execCommand('insertText', false, multiline ? text : text.replace(/\r\n?|\n/g, ' '));
});
// After typing, the page is drawn again once nothing is edited, so the theme shows the new text
// everywhere and drops empty parts.
doc.addEventListener('focusout', () => {
  setTimeout(() => {
    if (linking || fieldOf(doc.activeElement)?.isContentEditable) return;
    active = null;
    if (typed) { typed = false; clearTimeout(syncTimer); draw(); drawForm(); } else paint();
  }, 150);
});

let previewPointer;
function updateHover(node) {
  const next = {
    section: sectionOf(node), item: itemOf(node),
    field: inlineOn() ? (fieldOf(node) ?? node?.closest?.('[data-werft-part]') ?? null) : null,
    image: inlineOn() ? (node?.closest?.('[data-werft-image]') ?? null) : null,
  };
  if (next.section === hover.section && next.item === hover.item && next.field === hover.field && next.image === hover.image) return false;
  hover = next;
  return true;
}
doc.addEventListener('mousemove', (event) => {
  previewPointer = [event.clientX, event.clientY];
  if (isOverlayEvent(event)) return;
  if (updateHover(event.target)) paint();
});
frame.addEventListener('mouseleave', () => {
  previewPointer = undefined;
  if (updateHover(null)) paint();
});
// Overlays live in document coordinates and scroll with the compositor. On scroll, only re-hit-test
// a stationary pointer so hover moves to the new element beneath it (or refresh if an active or
// hovered target is inside a sticky/fixed ancestor).
doc.addEventListener('scroll', () => {
  if (!inlineOn()) return;
  const hit = previewPointer
    ? doc.elementsFromPoint(...previewPointer).find((node) => node !== overlayHost) ?? null
    : null;
  if ((previewPointer && updateHover(hit)) || hasPinnedOverlay) paint();
}, { capture: true, passive: true });
win.addEventListener('resize', () => paint());
doc.addEventListener('submit', (event) => event.preventDefault(), true);
doc.addEventListener('click', (event) => {
  if (isOverlayEvent(event)) return;
  const node = event.target;
  // Nothing on the page leads away or sends anything in the editor; a link to another page of the
  // site opens it here: a link that is not a text to edit at once, any link with Strg (⌘).
  if (node.closest?.('a, button, label, summary, input, select, textarea')) event.preventDefault();
  const link = node.closest?.('a[href]');
  if (link && (event.ctrlKey || event.metaKey || !(fieldOf(node) ?? node.closest?.('[data-werft-part]')))) {
    const href = link.getAttribute('href').trim();
    const target = href.startsWith('#') ? null : pageOfURL(link.href);
    const samePage = href.startsWith('#') || target?.file === previewFile;
    if (samePage) {
      const fragment = decodeURLPart(link.hash.slice(1));
      if (fragment) doc.getElementById(fragment)?.scrollIntoView({ behavior: 'smooth' });
      else win.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (target && (target.slug !== current || target.lang !== lang)) {
      if (target.lang !== lang) switchLanguage(target.lang, `page:${target.slug}`); else open(`page:${target.slug}`);
      return;
    }
  }
  const index = sectionOf(node);
  const onEntry = selection === `page:${current}`;
  if (isPhone()) {
    // "Vorschau" on a phone: a tapped section opens in "Inhalt".
    event.preventDefault();
    if (index != null && onEntry) { showPreview = false; selected = index; layout(); drawBar(); formHandle?.reveal(['sections', index], { only: true }); }
    return;
  }
  if (!inlineOn()) return;
  // A click within a section selects it and opens its fields in the panel.
  if (index != null && structureOn() && selected !== index) { selected = index; formHandle?.reveal(['sections', index], { only: true }); }
  const image = node.closest?.('[data-werft-image]');
  const field = fieldOf(node);
  const part = node.closest?.('[data-werft-part]');
  if (field?.isContentEditable) { paint(); return; }
  if (image && !field) { openImage(image); paint(); return; }
  if (field || part) {
    // A text that is not edited in place: its field in the panel, else a small panel of its own.
    const text = textFor(field ?? part);
    if (text.source !== selection || !formHandle?.revealField?.(text.path)) openTextDialog(text, field ?? part);
    paint();
    return;
  }
  if (index != null && structureOn()) formHandle?.reveal(['sections', index], { only: true });
  else if (index == null) selected = null;
  paint();
}, true);

function decodeURLPart(value) {
  try { return decodeURIComponent(value); } catch { return value; }
}

// The build's public address, output file and content spelling can all name the same page.
function pageOfURL(href) {
  const url = new URL(href, siteURL);
  const root = new URL(siteURL);
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return null;
  const rest = decodeURLPart(url.pathname.slice(root.pathname.length));
  const addresses = siteAddresses({ site, theme, content: content(), preview: true });
  for (const l of languages.length ? languages : [lang]) {
    for (const slug of slugsIn('pages', l)) {
      const { url, file } = addresses.page(slug, l);
      if ([url, url.replace(/\/$/, ''), file, `${langPrefix(l)}${pageFile(slug)}`].includes(rest)) return { slug, lang: l, file };
    }
  }
  return null;
}

// ---- The frame in the room it has (phone.js frameMetrics) ----
let frameScale = 1;
const canvas = $('#ve-canvas');
function fitFrame() {
  const metrics = frameMetrics({ width: canvas.clientWidth, height: canvas.clientHeight, mobile: device === 'mobile', phone: isPhone() });
  if (!metrics) return;
  frameScale = metrics.scale;
  overlayHost.style.setProperty('--ve-px', `${1 / frameScale}px`);
  overlayHost.style.setProperty('--ve-inv-scale', `${1 / frameScale}`);
  overlayHost.style.setProperty('--ve-stage-w', `${canvas.clientWidth}px`);
  Object.assign(frame.style, { width: `${metrics.width}px`, height: `${metrics.height}px`, transform: metrics.scale === 1 ? '' : `scale(${metrics.scale})` });
  paint();
}
new ResizeObserver(fitFrame).observe(canvas);

// ---- Overlay: outlines and tool bars inside the preview document ----
let paintFrame = null;
let hasPinnedOverlay = false;
function paint() {
  if (paintFrame !== null) return;
  paintFrame = requestAnimationFrame(() => { paintFrame = null; paintNow(); });
}
function isPinned(node) {
  for (let current = node; current && current !== doc.documentElement; current = current.parentElement) {
    const position = win.getComputedStyle(current).position;
    if (position === 'fixed' || position === 'sticky') return true;
  }
  return false;
}
function rectOf(els) {
  return documentRect(els, overlayHost.getBoundingClientRect());
}
// A bar placed beside its element leaves a gap; on the way to the bar the pointer crosses it and
// would leave the element, which hides the bar. An invisible strip over the gap, as wide as both,
// belongs to the overlay, so the hover stays until the pointer reaches the bar.
function bridge(bar, rect) {
  const left = parseFloat(bar.style.left);
  const top = parseFloat(bar.style.top);
  const width = bar.offsetWidth / frameScale;
  const height = bar.offsetHeight / frameScale;
  const from = top + height <= rect.top ? top + height : rect.top + rect.height;
  const to = top + height <= rect.top ? rect.top : top;
  if (!(to > from)) return;
  const x = Math.min(left, rect.left);
  overlay.append(box({ left: x, top: from, width: Math.max(left + width, rect.left + rect.width) - x, height: to - from }, 've-bridge'));
}
function box(rect, className) {
  const node = el('div', { className: `ve-box ${className}` });
  Object.assign(node.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
  return node;
}
function place(node, x, y, { clampBottom = true } = {}) {
  const inv = 1 / frameScale;
  const pad = 4 * inv;
  const docW = doc.documentElement.clientWidth;
  const docH = Math.max(doc.documentElement.scrollHeight, doc.body?.scrollHeight ?? 0, win.innerHeight);
  const w = node.offsetWidth * inv;
  const h = node.offsetHeight * inv;
  node.style.left = `${Math.max(pad, Math.min(x, Math.max(pad, docW - w - pad)))}px`;
  node.style.top = `${Math.max(pad, clampBottom ? Math.min(y, Math.max(pad, docH - h - pad)) : y)}px`;
}

const pageData = () => (current ? dataOf(`page:${current}`) : null);
const pageSections = () => schemaAt(`page:${current}`, ['sections']);
const hasSectionChoices = (field) => field?.types?.some(({ name }) =>
  allowsSection(field, name) && (name !== 'pattern' || slugsIn('patterns').length > 0));

function paintNow() {
  overlay.replaceChildren();
  hasPinnedOverlay = false;
  formHandle?.select?.(structureOn() ? selected : null);
  const page = pageData();
  if (!model || !page || !inlineOn()) return;
  const inv = 1 / frameScale;
  const field = pageSections();
  const canAdd = hasSectionChoices(field);
  paintMarks(inv);
  if (structureOn() && !page.sections?.length) {
    // The empty page gets room where its sections will be.
    const main = doc.querySelector('main') ?? doc.body;
    main.style.minHeight = '320px';
    const rect = rectOf([main]);
    if (rect) {
      const empty = el('div', { className: 've-empty' });
      Object.assign(empty.style, { left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      const inner = el('div', { className: 've-empty-inner' }, el('p', {}, t('page.noSections')));
      if (canAdd) inner.append(button(t('section.addPlus'), null, () => addSection(0), 've-primary'));
      empty.append(inner);
      overlay.append(empty);
    }
  }

  const sectionLabel = (index) => {
    const section = page.sections[index];
    const def = schemaAt(`page:${current}`, ['sections', index]);
    const expired = isExpired(section) || (section.type === 'pattern' && isPatternExpired(section.pattern));
    const label = section.type === 'pattern' ? sourceLabel(`pattern:${section.pattern}`) : (fieldText(def?.label) ?? section.type);
    return `${label}${expired ? ` · ${t('status.expired')}` : ''}${isFixedSection(field, section) ? ` · ${t('section.fixed')}` : ''}`;
  };
  // The section under the pointer, outlined and named.
  const hoverSection = structureOn() && hover.section != null && hover.section !== selected
    ? model.sections.get(hover.section) ?? [] : [];
  const hovered = rectOf(hoverSection);
  if (hovered && page.sections[hover.section]) {
    overlay.append(box(hovered, 've-section ve-hover'));
    const chip = el('div', { className: 've-chip ve-chip-soft' }, sectionLabel(hover.section));
    overlay.append(chip);
    place(chip, hovered.left + 8 * inv, hovered.top + 8 * inv);
  }
  // The selected section: its name, its tools (words in their tooltips) and "+ Abschnitt" on both
  // edges; while one of its texts is edited, only its outline (the text's bar is enough).
  const index = structureOn() && selected != null && page.sections[selected] ? selected : null;
  const selectedSection = index != null ? model.sections.get(index) ?? [] : [];
  const sectionRect = rectOf(selectedSection);
  if (sectionRect) overlay.append(box(sectionRect, 've-section'));
  if (sectionRect && !active) {
    const section = page.sections[index];
    const def = schemaAt(`page:${current}`, ['sections', index]);
    const fixed = isFixedSection(field, section);
    const chip = el('div', { className: 've-chip' }, sectionLabel(index));
    overlay.append(chip);
    place(chip, sectionRect.left + 8 * inv, sectionRect.top + 8 * inv);
    const tool = (glyph, words, fn, { disabled = false, danger = false, wide = false } = {}) => {
      const b = button('', words, fn, `ve-tool${danger ? ' ve-danger' : ''}${wide ? ' ve-wide-tool' : ''}`);
      b.append(el('span', { ariaHidden: 'true' }, glyph));
      if (wide) b.append(el('span', { className: 've-btn-text' }, words));
      b.disabled = disabled;
      return b;
    };
    const bar = el('div', { className: 've-bar ve-section-bar', role: 'toolbar', ariaLabel: t('section') });
    const compact = sectionRect.width * frameScale < 500;
    if (def) bar.append(tool('✎', t('section.edit'), () => editSection(index), { wide: !compact }));
    if (!fixed && field) {
      for (const [offset, glyph, words] of [[-1, '↑', t('moveUp')], [1, '↓', t('moveDown')]]) {
        const at = index + offset;
        bar.append(tool(glyph, words, () => sectionTo(at, () => page.sections.splice(at, 0, ...page.sections.splice(index, 1))),
          { disabled: at < 0 || at >= page.sections.length || !canShiftSections(field, page.sections, index, at) }));
      }
      if (def && allowsSection(field, section.type)) {
        bar.append(tool('⧉', t('duplicate'), () => sectionTo(index + 1, () => {
          const copy = structuredClone(section);
          delete copy.template_slot;
          page.sections.splice(index + 1, 0, copy);
        })));
      }
      bar.append(tool('🗑', t('remove'), () => removeSection(index), { danger: true }));
    }
    overlay.append(bar);
    const barW = bar.offsetWidth * inv;
    const barH = bar.offsetHeight * inv;
    const top = compact ? sectionRect.top - barH - 22 * inv : sectionRect.top + 10 * inv;
    const below = top < 4 * inv && compact;
    place(bar, sectionRect.left + sectionRect.width - barW - 10 * inv,
      below ? sectionRect.top + sectionRect.height + 22 * inv : Math.max(top, 10 * inv),
      { clampBottom: !below });
    if (compact) bridge(bar, sectionRect);
    for (const [where, at] of [['top', index], ['bottom', index + 1]]) {
      if (!canAdd || (where === 'top' && fixed && section.template_slot === 0)) continue;
      const add = Object.assign(button(`+ ${t('section')}`, null, () => addSection(at), 've-add'), { title: t('section.addHere') });
      overlay.append(add);
      place(add, sectionRect.left + sectionRect.width / 2 - (add.offsetWidth * inv) / 2,
        (where === 'top' ? sectionRect.top : sectionRect.top + sectionRect.height) - (add.offsetHeight * inv) / 2);
    }
  }

  // A list entry, when the layout may be changed.
  const item = hover.item;
  if (item?.el.isConnected) {
    const rect = rectOf([item.el]);
    const list = getAt(dataOf(item.source), item.path.slice(0, -1));
    const listDef = schemaAt(item.source, item.path.slice(0, -1));
    const i = item.path.at(-1);
    if (rect && Array.isArray(list)) {
      if (isPinned(item.el)) hasPinnedOverlay = true;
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
      place(bar, rect.left + rect.width - bar.offsetWidth * inv, rect.top - (bar.offsetHeight + 4) * inv);
      bridge(bar, rect);
    }
  }

  const invalidLists = new Map();
  for (const entry of model.items.values()) {
    if (!entry.el?.isConnected || entry === hover.item) continue;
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
      if (isPinned(hover.image)) hasPinnedOverlay = true;
      overlay.append(box(rect, 've-image'));
      const tag = el('div', { className: 've-chip ve-image-chip' }, t('image.clickToChange'));
      overlay.append(tag);
      place(tag, rect.left + 8 * inv, rect.top + rect.height - 34 * inv);
    }
  }
  if (hover.field && hover.field !== active?.el) {
    const part = hover.field.dataset.werftPart;
    const elements = part !== undefined ? [...doc.querySelectorAll(`[data-werft-part="${part}"]`)] : [hover.field];
    const rect = rectOf(elements);
    if (rect) {
      if (isPinned(hover.field)) hasPinnedOverlay = true;
      overlay.append(box(rect, 've-field'));
    }
  }
  if (active?.el.isConnected) {
    const rect = rectOf([active.el]);
    if (rect) {
      if (isPinned(active.el)) hasPinnedOverlay = true;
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
      // A part the panel does not show (a menu entry with its link) opens in a panel of its own.
      if (owner?.path.length && active.source !== selection) bar.append(button(t('options'), t('editThing', { name: owner.label }), () => openPanel(owner.title, owner.source, owner.path)));
      const note = sharedNote(active.source);
      if (note) bar.append(el('span', { className: 've-note' }, note));
      const link = active.el.closest('a[href]');
      if (link && pageOfURL(link.href)) bar.append(el('span', { className: 've-field-label' }, t('link.follow')));
      const done = Object.assign(button(t('done'), null, () => active?.el.blur(), 've-tool ve-done'), { title: t('done.inline') });
      done.addEventListener('mousedown', (event) => event.preventDefault());
      bar.append(done);
      overlay.append(bar);
      const barH = bar.offsetHeight * inv;
      const above = rect.top - barH - 6 * inv;
      place(bar, rect.left, above < 4 * inv ? rect.top + rect.height + 6 * inv : above);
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

// Unsaved changes on the page (markChanges): a bar beside each changed place, and "geändert" beside
// the innermost one under the pointer (above it where the page has no margin).
function paintMarks(inv) {
  let pointed = null;
  for (const mark of changeMarks) {
    const rect = rectOf(mark.els);
    if (!rect) continue;
    if (mark.pinned) hasPinnedOverlay = true;
    overlay.append(box({ left: Math.max(0, rect.left - 6 * inv), top: rect.top, width: 3 * inv, height: rect.height }, 've-changed'));
    const hovered = mark.section !== undefined ? hover.section === mark.section : mark.els.some((node) => node === hover.field || node === hover.image || node === hover.item?.el);
    if (hovered && !(pointed && pointed.mark.path.length > mark.path.length)) pointed = { mark, rect };
  }
  if (!pointed) return;
  const { rect } = pointed;
  const chip = el('div', { className: 've-chip ve-changed-chip' }, t('changed'));
  overlay.append(chip);
  const x = rect.left - 10 * inv - chip.offsetWidth * inv;
  place(chip, x >= 4 * inv ? x : rect.left, x >= 4 * inv ? rect.top : rect.top - (chip.offsetHeight + 4) * inv);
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
  uploadImage: can('media') ? async (file, current, path) => {
    const accept = mediaAccept('image/*');
    const targetLang = lang;
    const root = dataOf(source);
    const entryId = identity(root);
    const items = path.map((key, index) => typeof key === 'number' ? identity(getAt(root, path.slice(0, index + 1))) : null);
    try {
      if (!accept.some((suffix) => file.name.toLowerCase().endsWith(suffix))) throw new Error(t('upload.type'));
      const { note } = await upload(file, { attached: true, attach(savedPath) {
        const liveRoot = lang === targetLang ? dataOf(source) : null;
        if (!entryId || identity(liveRoot) !== entryId) return false;
        const livePath = [];
        for (const [index, key] of path.entries()) {
          if (typeof key !== 'number') { livePath.push(key); continue; }
          const list = getAt(liveRoot, livePath);
          const liveIndex = items[index] && Array.isArray(list) ? list.findIndex((item) => identity(item) === items[index]) : -1;
          if (liveIndex === -1) return false;
          livePath.push(liveIndex);
        }
        const resolved = resolveImageTarget({
          root: liveRoot, path: livePath, schemaAt: (at) => schemaAt(source, at, liveRoot),
        });
        if (!resolved) return false;
        checkpoint();
        resolved.apply(liveRoot, current && !current.startsWith('/') ? savedPath : `${base}${savedPath}`);
        return true;
      } });
      if (note) toast(note, false, true);
    } catch (error) {
      toast(t('images.uploadFailed', { message: error.message }), true);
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
  const returnFocus = panelReturnFocus;
  panelReturnFocus = null;
  panel.hidden = true;
  panel.replaceChildren();
  returnFocus?.focus();
}
let drawSoon;
function openPanel(title, source, path, { fields, extra } = {}) {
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
// "Abschnitt bearbeiten": the section's fields at the top of the panel, the only section open
// there, with the keyboard on it; a text's or an image's own panel, which covers them, closes.
function editSection(index) {
  if (!panel.hidden) closePanel();
  formHandle?.reveal(['sections', index], { only: true, focus: true });
}
// Removes a section of the page after asking; the message offers to take it back.
async function removeSection(index) {
  if (!(await confirmDialog(t('section.removeTitle'), t('section.removeText'), t('remove')))) return;
  change(() => { pageData().sections.splice(index, 1); selected = null; });
  toast(t('section.removed'), false, true, { label: t('undo'), run: undo });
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
  panelReturnFocus = node;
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
        const { path, note } = await upload(file, { attached: true });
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

// A change to the page's sections that leaves the section at `index` selected, in view and open in
// the panel.
function sectionTo(index, fn) {
  change(fn);
  selected = index;
  formHandle?.reveal(['sections', index], { only: true });
  const top = documentRect(model.sections.get(index) ?? [])?.top;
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
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes' ? true : dialog.returnValue === 'other' ? 'other' : false), { once: true }));
}
// With `choice` ({ label, value, options: [{ value, label }] }) the dialog also offers a choice, and
// with `check` ({ label, hint, checked }) a box to tick; the answer is then { text, choice, check }.
function promptDialog(title, label, value = '', { yes = t('create'), hint = '', choice, check } = {}) {
  const dialog = $('#ve-prompt');
  dialog.querySelector('h2').textContent = title;
  Object.assign(dialog.querySelector('.ve-hint'), { textContent: hint, hidden: !hint });
  dialog.querySelector('label span').textContent = label;
  dialog.querySelector('button[value=ok]').textContent = yes;
  const input = dialog.querySelector('input');
  input.value = value;
  const select = choice && el('select', {}, ...choice.options.map((o) => el('option', { value: o.value, selected: o.value === choice.value }, o.label)));
  const extra = choice && el('label', {}, el('span', {}, choice.label), select);
  const box = check && el('input', { type: 'checkbox', checked: !!check.checked });
  const boxLabel = check && el('div', { className: 've-prompt-check' }, el('label', { className: 've-radio' }, box, el('span', {}, check.label)), check.hint ? el('small', { className: 've-hint' }, check.hint) : null);
  for (const added of [boxLabel, extra]) if (added) input.closest('label').after(added);
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => {
    extra?.remove();
    boxLabel?.remove();
    const text = dialog.returnValue === 'ok' && input.value.trim() ? input.value.trim() : null;
    resolve((choice || check) && text ? { text, choice: select?.value, check: !!box?.checked } : text);
  }, { once: true }));
}

// ---- Top bar ----
const statusName = (status) => ({ draft: t('status.draft'), pending: t('status.pending'), published: t('status.published') })[status] ?? status;
const statusOf = (entry) => {
  const status = entry?.status ?? 'published';
  if (status === 'published' && hasInvalidSchedule(entry)) return t('status.invalidSchedule');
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
    page: { kind: t('page'), title: (kind === 'page' && navNames(lang).get(slug)?.label) || name },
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

// What "Speichern" stores, named for people: each changed entry (with its language and what changed
// in it), each new and each deleted file. source and lang: where the entry opens.
function pendingChanges() {
  const items = [];
  for (const path of changedPaths()) {
    const f = files.get(path);
    const data = f.data ?? JSON.parse(f.saved ?? 'null') ?? {};
    const meta = sourceOfPath(path);
    const source = meta?.source;
    const title = entryTitle(path, data) ?? slugOf(path);
    const kind = source?.includes(':') ? describe(source)?.kind : null;
    const isNew = f.saved === null && !copies.has(path) && !!kind;
    items.push({ path, source, lang: meta?.lang, canOpen: !!source && f.data !== null, changes: fieldChanges(path, meta),
      text: `${kind ? `${kind} „${title}“` : title}${f.data === null ? ` (${t('changes.deleted')})` : isNew ? ` (${t('changes.new')})` : ''}` });
  }
  const file = (path, state) => ({ path, source: 'media', canOpen: can('media'), text: `${isImage(path) ? t('image') : t('file')} „${path.split('/').pop()}“ (${state})` });
  for (const [path] of pendingUploads()) items.push(file(path, t('changes.new')));
  for (const path of removed) items.push(file(path, t('changes.deleted')));
  return items;
}

// What changed in an entry since its last save, in words (unsaved.js), worked out once per change
// of the entry. A new entry has nothing to compare with; a language's own settings and menus start
// from none.
const changeCache = new Map(); // path → { base, now, changes }
function fieldChanges(path, meta) {
  const f = files.get(path);
  const base = f.saved ?? copies.get(path) ?? (meta && !meta.source.includes(':') ? '{}' : null);
  if (!meta || base === null || f.data === null) return null;
  const now = canon(f.data);
  const known = changeCache.get(path);
  if (known?.base === base && known.now === now) return known.changes;
  const before = JSON.parse(base);
  const changes = describeChanges(entryChanges(before, f.data), { fields: (root) => topFields(meta.source, root), before, after: f.data });
  changeCache.set(path, { base, now, changes });
  return changes;
}

// The places of the open page that differ from the saved state, marked by paint() (worked out
// here, on each change, not on each paint), and those of the entry in the panel.
let changeMarks = []; // [{ source, path, els, section, pinned }]
let panelMarks = null;
function markChanges(entries) {
  const bySource = new Map(entries.filter((e) => e.changes?.length && e.path === fileOf(e.source)).map((e) => [e.source, e.changes]));
  if (!bySource.size) changeCache.clear();
  panelMarks = bySource.has(selection) ? formMarks(bySource.get(selection)) : null;
  markForm($('#ve-form'), panelMarks);
  const next = [];
  if (model && bySource.size) {
    const targets = [];
    for (const [id, entries] of model.fields) {
      const text = model.texts.get(id);
      if (text) targets.push({ source: text.source, path: text.path, els: entries.flatMap((e) => e.parts ?? [e.el]) });
    }
    for (const [id, els] of model.images) if (model.imageList[id]) targets.push({ source: model.imageList[id].source, path: model.imageList[id].path, els });
    for (const item of model.items.values()) targets.push({ source: item.source, path: item.path, els: [item.el] });
    if (selection === `page:${current}`) for (const [section, els] of model.sections) targets.push({ source: selection, path: ['sections', section], els, section });
    for (const [source, changes] of bySource) {
      const own = targets.filter((target) => target.source === source);
      for (const i of markedTargets(own, changes)) next.push({ ...own[i], pinned: own[i].els.some((node) => node?.isConnected && isPinned(node)) });
    }
  }
  if (changeMarks.length || next.length) paint();
  changeMarks = next;
}

// Opens an entry from the list of changes, at the changed place when one is given: its field in
// the panel, its section and text on the page.
function showChange(entry, change) {
  changesOpen = false;
  if (isPhone()) { phoneScreen = 'edit'; showPreview = false; }
  if (languages.length && entry.lang && entry.lang !== lang && entry.source !== 'redirects') switchLanguage(entry.lang, entry.source);
  else if (selection !== entry.source) open(entry.source);
  else { layout(); drawBar(); }
  if (!change) return;
  const at = change.kind === 'removed' ? change.path.slice(0, -1) : change.path;
  if (at[0] === 'sections' && typeof at[1] === 'number') app.showSection(at[1]);
  const mark = changeMarks.filter((m) => m.source === entry.source && JSON.stringify(m.path) === JSON.stringify(at.slice(0, m.path.length)))
    .sort((a, b) => b.path.length - a.path.length)[0];
  mark?.els.find((node) => node?.isConnected)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  for (let n = at.length; n > 0; n--) {
    const path = at.slice(0, n);
    if (formHandle?.revealField?.(path)) break;
    if (typeof path.at(-1) === 'number' && [...document.querySelectorAll('#ve-form [data-path]')].some((node) => node.dataset.path === JSON.stringify(path))) { formHandle.reveal(path); break; }
  }
}

// "Vorher / Nachher" of an entry; closed, "Änderungen" has the focus again.
function compareChanges(entry) {
  changesOpen = false;
  drawBar();
  showCompare($('#ve-compare'), entry, { show: showChange, mediaURL, onClose: () => $('#ve-top .ve-pill')?.focus() });
}

const initials = (name) => String(name).split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
let changesOpen = false;
function drawBar() {
  keepDraft();
  const bar = $('#ve-top');
  const phone = isPhone();
  const shown = selection;
  const { kind, title } = describe(shown) ?? {};
  const language = languageOf(shown);
  const data = /^(page|post(\.[^:]*)?|term\.[^:]*|pattern|form):/.test(shown) ? dataOf(shown) : null;
  const entryStatus = data && (shown.startsWith('page:') || isPost(shown)) ? statusOf(data) : data && shown.startsWith('pattern:') && isExpired(data) ? t('status.expired') : '';
  const dirty = isDirty();
  const changes = dirty ? pendingChanges() : [];
  const count = changeCount(changes, dirty);
  if (!count) changesOpen = false;
  markChanges(changes);

  const stateName = saveState({ saving: !!saving, dirty, live });
  const state = el('span', { className: `ve-state ve-state-${stateName}` });
  if (stateName === 'saving') state.append(el('span', { className: 've-spin', ariaHidden: 'true' }), t('saving'));
  else if (stateName === 'unsaved') state.append(t('state.unsaved'));
  else {
    state.append(t('state.saved'));
    const online = stateName !== 'saved' && liveText();
    if (online) state.append(' · ', el('span', { className: `ve-live ve-live-${live.state}`, title: live.state === 'stopped' ? stoppedText() : '' }, online));
  }
  const makeSave = () => {
    const b = button(saving ? t('saving') : count > 1 ? t('save.count', { count }) : t('save'), t('save.shortcut'), save, 've-primary ve-save');
    b.disabled = !dirty || !!saving;
    return b;
  };
  const makeUndoRedo = () => {
    const undoButton = button('', t('undo.shortcut'), undo);
    const redoButton = button('', t('redo.shortcut'), redo);
    undoButton.append(el('span', { ariaHidden: 'true' }, '↶'));
    redoButton.append(el('span', { ariaHidden: 'true' }, '↷'));
    undoButton.disabled = !undoStack.length;
    redoButton.disabled = !redoStack.length;
    return [undoButton, redoButton];
  };

  const left = el('div', { className: 've-top-left' });
  if (phone) {
    const back = button('', null, () => {
      phoneScreen = 'list';
      showPreview = false;
      layout();
      drawPages();
      drawBar();
      $('#ve-pages button[aria-current="page"]')?.focus();
    }, 've-tool ve-top-back');
    back.append(el('span', { ariaHidden: 'true' }, '←'), el('span', {}, t('side.label')));
    left.append(back);
  } else {
    const side = el('button', { type: 'button', className: 've-tool ve-side-toggle', title: t('side.toggleTitle') }, el('span', { className: 've-burger', ariaHidden: 'true' }), el('span', {}, t('pages')));
    side.setAttribute('aria-expanded', String(sideOpen));
    side.setAttribute('aria-controls', 've-side');
    side.addEventListener('click', (event) => { event.stopPropagation(); setSide(!sideOpen); });
    left.append(side, el('div', { className: 've-site-id' }, el('strong', {}, site.name), el('small', {}, new URL(siteURL).host)));
  }
  const center = el('div', { className: 've-top-center' },
    el('span', { className: 've-crumb-kind' }, `${kind ?? ''}${language ? ` · ${languageName(language)}` : ''}`),
    el('strong', { className: 've-crumb-title' }, title ?? ''),
    entryStatus ? el('span', { className: `ve-tag ve-tag-${isScheduled(data) ? 'scheduled' : data?.status ?? 'published'}` }, entryStatus) : null);

  // The view tools: below the page on a large screen, in the top bar on a phone and for entries
  // without a page.
  const dock = el('div', { className: 've-dock', role: 'group', ariaLabel: t('dock.label') });
  if (hasCanvas()) {
    const devices = el('div', { className: 've-seg ve-devices', role: 'group', ariaLabel: t('device.label') });
    for (const [name, icon, label] of [['desktop', t('device.desktop'), t('device.desktopTitle')], ['mobile', t('device.mobile'), t('device.mobileTitle')]]) {
      const b = button(icon, label, () => { device = name; $('#ve-stage').dataset.device = name; drawBar(); setTimeout(fitFrame, 50); }, 've-tool');
      b.setAttribute('aria-pressed', String(device === name));
      devices.append(b);
    }
    dock.append(devices);
  }
  dock.append(el('div', { className: 've-history' }, ...makeUndoRedo()));
  if (shown.startsWith('page:') && data) dock.append(el('a', { href: pageURL(shown.slice(5)), target: '_blank', rel: 'noopener', className: 've-tool ve-view-live', title: t('page.viewTitle') }, t('page.view')));

  const saveArea = el('div', { className: 've-save-area' });
  if (count) {
    const pill = button(t('changes.count', { count }), null, () => { changesOpen = !changesOpen; drawBar(); }, 've-pill');
    pill.setAttribute('aria-expanded', String(changesOpen));
    pill.setAttribute('aria-controls', 've-changes');
    saveArea.append(pill);
  }
  saveArea.append(state, makeSave());
  const help = button(t('help'), null, toggleHelp, 've-tool ve-help-btn');
  help.setAttribute('aria-expanded', String($('#ve-help').open));
  const avatar = button(initials(me.name || me.email), t('account'), () => open('account'), 've-avatar');
  avatar.title = `${me.name ?? me.email} · ${t('account')}`;
  const right = el('div', { className: 've-top-right' }, dock, saveArea, help, avatar);
  const pop = changesOpen && count ? el('div', { id: 've-changes', className: 've-changes', role: 'region', ariaLabel: t('changes.title') },
    el('h3', {}, t('changes.title')), changeList(changes, { show: showChange, compare: compareChanges }), el('p', { className: 've-hint' }, t('changes.hint')),
    el('div', { className: 've-actions-row' }, button(t('changes.discard'), null, discardAll, 've-tool ve-danger'))) : null;
  bar.replaceChildren(left, center, right, ...(pop ? [pop] : []));

  // The phone's bottom bar: the content, the page, and "Speichern".
  const tab = (preview, text) => {
    const b = button(text, null, () => {
      showPreview = preview;
      if (showPreview && drawSoon) { clearTimeout(drawSoon); drawSoon = null; draw(); }
      layout();
      drawBar();
      paint();
    }, 've-tab');
    b.setAttribute('aria-pressed', String(showPreview === preview));
    return b;
  };
  $('#ve-phonebar').replaceChildren(tab(false, t('phone.content')), ...(hasCanvas() ? [tab(true, t('preview.short'))] : []), makeSave());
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
  if (isPhone()) { phoneScreen = 'edit'; showPreview = false; }
  if (languages.length && error.lang && error.lang !== lang) switchLanguage(error.lang, error.source);
  else if (selection !== error.source) open(error.source);
  else { layout(); drawForm(); drawBar(); }
  formHandle?.revealField?.(error.fieldPath);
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
      embeds: theme.embeds,
    });
  }
  const errors = collectSaveErrors(toValidate, validateFields);
  if (errors.length) {
    for (const error of errors) validatedPaths.add(error.path);
    const preferred = !['media', 'submissions', 'users', 'account', 'deleted'].includes(selection) ? fileOf(selection) : null;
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
  for (const [path, u] of pendingUploads()) changes.push({ operation: 'create', path, content: u.base64 });
  for (const path of removed) changes.push({ operation: 'delete', path });
  if (!changes.length) return;
  if (active) {
    active.started = false;
    active.savedWhileFocused = true;
  }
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
  changesOpen = false;
  drawBar();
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
      } else Object.assign(f, { saved: sent.get(c.path), canEdit: true, sha: result.files?.[i]?.sha ?? f.sha });
    }
    validatedPaths.clear();
    toast(t('saved'));
    watchLive(result.commit?.sha, named);
  } catch (error) {
    if (error.status === 409) {
      keepNow();
      toast(t('save.conflict'), true);
    } else if (error.network) toast(t('save.network'), true);
    else if (error.status >= 500 && !error.hasMessage) toast(t('save.server'), true);
    else toast(error.status === 403 ? t('save.denied', { message: error.message }) : t('save.failed', { message: error.message }), true);
  } finally {
    saving = null;
  }
  drawBar();
  drawPages();
  if (selection === 'media') drawForm();
}

// ---- Whether the last save is online (gateway/live.js) ----
// Asked after a save until it is online or stopped, sooner at first, for at most LIVE_WATCH, and
// once more whenever the tab comes back into view; not while the tab is hidden.
const LIVE_WATCH = 15 * 60 * 1000;
const timeOf = (iso) => {
  const at = new Date(iso);
  const today = at.toDateString() === new Date().toDateString();
  return at.toLocaleString(intlLocale(), today ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' });
};
const liveText = () => {
  if (!live?.state) return '';
  if (live.state === 'online') return live.since ? t('live.online', { time: timeOf(live.since) }) : '';
  return { publishing: t('live.publishing'), waiting: t('live.waiting'), stopped: t('live.stopped') }[live.state] ?? '';
};
// Names what was saved: the message may come while another entry is open.
const stoppedText = () => {
  const titles = live?.titles ?? '';
  return ({ check: t('live.stopped.check', { titles }), deploy: t('live.stopped.deploy', { titles }), build: t('live.stopped.build', { titles }) }[live?.reason?.kind] ?? t('live.stopped.other', { titles }));
};

function watchLive(commit, titles) {
  if (!commit) return;
  clearTimeout(live?.timer);
  live = { commit, titles, state: null, until: Date.now() + LIVE_WATCH, tries: 0 };
  drawBanner();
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
  if (status) Object.assign(watched, { state: status.state === 'unknown' ? null : status.state, since: status.since ?? null, reason: status.reason ?? null, shows: status.live?.built_at ?? null });
  if (watched.state === 'stopped' && before !== 'stopped') watched.dismissed = false;
  if (watched.state === 'online' && before !== 'online' && watched.since) toast(t('live.onlineToast', { time: timeOf(watched.since), titles: watched.titles }), false, true);
  drawBar();
  drawBanner();
  // Also on `unknown`: the first build that names its commit may be the one this save started.
  if (['online', 'stopped'].includes(watched.state) || Date.now() > watched.until) return;
  watched.timer = setTimeout(checkLive, Math.min(15, 3 * 2 ** watched.tries++) * 1000);
}

// A save whose build failed stays in view, above the page, until it is online or put away: what
// stays saved, what the website shows meanwhile, and asking again once the cause is fixed.
function drawBanner() {
  const banner = $('#ve-banner');
  const show = live?.state === 'stopped' && !live.dismissed;
  banner.hidden = !show;
  if (!show) { banner.replaceChildren(); return; }
  banner.replaceChildren(el('span', { className: 've-banner-icon', ariaHidden: 'true' }, '!'),
    el('p', {}, el('strong', {}, stoppedText()), ' ', live.shows ? t('live.shows', { time: timeOf(live.shows) }) : t('live.showsEarlier')),
    Object.assign(button(t('live.retry'), null, retryLive, 've-tool'), { title: t('live.retryTitle') }),
    button(t('live.dismiss'), null, () => { live.dismissed = true; drawBanner(); }, 've-tool'));
}
function retryLive() {
  if (!live) return;
  clearTimeout(live.timer);
  Object.assign(live, { state: null, tries: 0, until: Date.now() + LIVE_WATCH, dismissed: false });
  drawBanner();
  drawBar();
  checkLive();
}

// Not on the window's focus: it returns from the preview's frame on every click there.
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkLive(); });

// Drops every unsaved change after asking (from the list of changes).
async function discardAll() {
  if (!(await confirmDialog(t('changes.discardTitle'), t('changes.discardText'), t('discard')))) return;
  for (const [path, f] of [...files]) { if (f.saved === null) files.delete(path); else f.data = JSON.parse(f.saved); }
  for (const [path, u] of [...uploads]) if (!u.saved) { uploads.delete(path); delete media[path]; }
  removed.clear();
  views.clear();
  validatedPaths.clear();
  undoStack.length = 0;
  redoStack.length = 0;
  changesOpen = false;
  if (!hasCanvas() || dataOf(selection) || SHEETS.includes(selection)) refresh(); else open(pageSource());
  toast(t('changes.discarded'));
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
  const pending = pendingUploads().map(([path, u]) => ({ path, base64: u.base64, size: media[path] ?? {}, ...(u.attached && { attached: true }) }));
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
  change(() => {
    views.clear();
    applyDraft(draft, files);
    for (const u of draft.uploads ?? []) {
      if (u.path in media) continue; // a file of that name was saved since
      const bytes = Uint8Array.from(atob(u.base64), (c) => c.charCodeAt(0));
      const type = mediaType(u.path);
      if (!type) continue;
      uploads.set(u.path, { base64: u.base64, url: URL.createObjectURL(new Blob([bytes], { type })), saved: false, attached: u.attached });
      media[u.path] = { ...u.size, type, size: bytes.byteLength };
    }
    for (const path of draft.removed ?? []) if (path in media) removed.add(path);
  });
  draftOffered = null;
  keepNow();
  toast(t('draft.restored'));
}

let toastTimer;
// action: { label, run }, a button in the message (e.g. "Rückgängig" after a removal).
function toast(text, error = false, long = error, action = null) {
  const node = $('#ve-toast');
  node.replaceChildren(el('span', {}, text));
  if (action) node.append(button(action.label, null, () => { node.hidden = true; action.run(); }, 've-link ve-toast-action'));
  node.className = error ? 've-error' : '';
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, action ? 10000 : long ? 8000 : 3000);
}

function shortcuts(event, inField) {
  const mod = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (mod && key === 's') { event.preventDefault(); save(); return; }
  if (mod && key === 'k') { event.preventDefault(); searchFor(); return; }
  if (inField || !mod) return;
  if (key === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
  if (key === 'y') { event.preventDefault(); redo(); }
}
function closeEditorLayer() {
  if (document.querySelector('dialog[open]:modal')) return false;
  if (changesOpen) { changesOpen = false; drawBar(); $('#ve-top .ve-pill')?.focus(); }
  else if ($('#ve-help').open) closeHelp();
  else if (sideOpen) setSide(false);
  else if (!panel.hidden) closePanel();
  else return false;
  return true;
}
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && closeEditorLayer()) { event.preventDefault(); return; }
  const field = event.target.closest?.('input, textarea, [contenteditable], select');
  const undoAddition = field?.hasAttribute('data-undo-addition') && !event.shiftKey && event.key.toLowerCase() === 'z';
  shortcuts(event, !!field && !undoAddition);
});
document.addEventListener('click', (event) => {
  if (changesOpen && !event.target.closest?.('.ve-changes, .ve-pill')) { changesOpen = false; drawBar(); }
});
window.addEventListener('beforeunload', (event) => { if (!signingOut && isDirty()) event.preventDefault(); });
document.addEventListener('werft:reload', (event) => { if (saving || isDirty()) event.preventDefault(); });
$('#ve-stage').addEventListener('click', (event) => { if (event.target.id === 've-stage') { selected = null; paint(); } });

// ---- Sidebar: a drawer beside the entry ("Seiten"), the first screen on a phone ----
function setSide(next) {
  sideOpen = next && !isPhone();
  changesOpen = false;
  layout();
  drawBar();
  if (sideOpen) ($('#ve-pages button[aria-current="page"]') ?? searchBox).focus({ preventScroll: true });
  else $('.ve-side-toggle')?.focus();
}
$('#ve-side').addEventListener('keydown', (event) => {
  if (!sideOpen || event.key !== 'Tab') return;
  const first = $('#ve-languages:not([hidden]) button') ?? searchBox;
  const last = $('#ve-side .ve-signout');
  if (event.target !== (event.shiftKey ? first : last)) return;
  event.preventDefault();
  (event.shiftKey ? last : first).focus();
});
// Strg K: the search in the sidebar.
function searchFor() {
  if (isPhone()) { phoneScreen = 'list'; layout(); drawBar(); } else if (!sideOpen) setSide(true);
  searchBox.focus();
  searchBox.select();
}
$('#ve-scrim').addEventListener('click', () => setSide(false));

function openPage(slug) {
  open(`page:${slug}`);
}

// Opens a source (page:<slug>, post.<type>:<slug>, pattern:<slug>, form:<slug>, settings, menus,
// redirects) or `media` / `submissions` / `users` / `deleted` / `account`, and closes the sidebar.
function open(source) {
  const [kind, slug] = source.split(':');
  // Chosen from the sidebar or the list: the keyboard goes on in the panel.
  const fromList = sideOpen || (isPhone() && phoneScreen === 'list');
  clearSearch();
  if (kind === 'page') current = slug;
  selection = source;
  selected = null;
  if (isPhone()) { phoneScreen = 'edit'; showPreview = false; }
  sideOpen = false;
  closePanel();
  win.scrollTo(0, 0);
  draw();
  drawForm();
  if (source === 'submissions') seeSubmissions();
  if (fromList) {
    const heading = $('#ve-form h1');
    if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
  }
}

// What the stylesheet needs to know; the address keeps what is open.
function layout() {
  const app = $('#ve-app');
  app.dataset.phone = phoneScreen;
  app.dataset.canvas = String(hasCanvas());
  app.dataset.tab = showPreview && hasCanvas() ? 'preview' : 'content';
  app.dataset.side = sideOpen ? 'open' : 'closed';
  $('#ve-side').inert = !isPhone() && !sideOpen;
  $('#ve-body').inert = sideOpen;
  $('#ve-scrim').hidden = !sideOpen;
  history.replaceState(null, '', `#${encodeURIComponent(selection)}${isDefault() ? '' : `/${lang}`}`);
}
phoneQuery.addEventListener('change', () => {
  showPreview = false;
  sideOpen = false;
  if (isPhone()) closePanel();
  applyMode();
  layout();
  drawBar();
  drawPages();
});

// The first visit: three steps above the content, until "Verstanden" (remembered in this browser).
const firstRunKey = `werft.firstRun:${base}:${me.email.toLowerCase()}`;
const firstRunSeen = () => { try { return !!localStorage.getItem(firstRunKey); } catch { return true; } };
function firstRunCard() {
  // On a phone and where no text of the page can be edited in place (the role, the entry), the
  // steps go through the panel.
  const inPlace = inlineOn() && [...(model?.fields.values() ?? [])].some((entries) => entries.some((e) => e.el?.isContentEditable));
  const steps = isPhone() ? [t('firstRun.clickPhone'), t('firstRun.changePhone')] : inPlace ? [t('firstRun.click'), t('firstRun.change')] : [t('firstRun.clickPanel'), t('firstRun.change')];
  const card = el('section', { className: 've-card ve-firstrun', ariaLabel: t('firstRun.title') },
    el('h2', {}, t('firstRun.title')),
    el('ol', {}, ...[...steps, t('firstRun.save')].map((step) => el('li', {}, step))));
  card.append(button(t('firstRun.ok'), null, () => {
    try { localStorage.setItem(firstRunKey, '1'); } catch { /* shown again next time */ }
    card.remove();
  }, 've-tool'));
  return card;
}

let formHandle = null;
let formShows = null;
function drawForm() {
  const main = $('#ve-form');
  const scroll = formShows === selection ? main.scrollTop : 0;
  const pages = { media: mediaView, submissions: submissionsView, users: usersView, deleted: deletedView, account: accountView };
  const show = Object.hasOwn(pages, selection) ? pages[selection] : formView;
  formHandle = show(app, main);
  if (hasCanvas() && canEditEntry(selection) && !firstRunSeen()) main.querySelector('.ve-form-head')?.after(firstRunCard());
  markForm(main, panelMarks);
  main.scrollTop = scroll;
  formShows = selection;
  layout();
}

// Submissions that came in since this browser last showed them, counted on "Einsendungen".
const seenKey = `werft.submissionsSeen:${base}:${me.email.toLowerCase()}`;
let unread = 0;
function seeSubmissions() {
  try { localStorage.setItem(seenKey, new Date().toISOString()); } catch { /* counted again next time */ }
  unread = 0;
  drawPages();
}
async function countSubmissions() {
  if (!can('content') || !slugsIn('forms').length) return;
  let seen = null;
  try { seen = localStorage.getItem(seenKey); } catch { /* all count as new */ }
  try { unread = selection === 'submissions' ? 0 : newSince((await api('/submissions')).forms, seen); } catch { unread = 0; }
  drawPages();
}

const postsOpen = new Set(); // the post types whose list is open in the sidebar
let moreOpen = false;
function drawPages() {
  const list = $('#ve-pages');
  const shown = selection;
  const changed = new Set(changedPaths());
  const order = (a, b) => (b.slug === 'index') - (a.slug === 'index') || String(a.data.title ?? a.slug).localeCompare(String(b.data.title ?? b.slug), locale());
  // The home page first, then the pages in a menu in the menu's order, then the others.
  const names = navNames(lang);
  const menuRank = (slug) => names.get(slug)?.rank ?? Infinity;
  const pageOrder = (a, b) => (b.slug === 'index') - (a.slug === 'index') || (menuRank(a.slug) > menuRank(b.slug)) - (menuRank(a.slug) < menuRank(b.slug)) || order(a, b);
  const pages = slugsIn('pages').map((slug) => ({ slug, data: files.get(fileOf(`page:${slug}`)).data })).sort(pageOrder);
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
  // extra: a status or a count beside the title.
  const item = (source, label, sub, extra = null) => {
    const isCurrent = source === shown;
    const row = el('li', { className: isCurrent ? 've-current' : '' });
    const openButton = button('', null, () => open(source), 've-page');
    const edited = /:/.test(source) && changed.has(fileOf(source));
    openButton.append(el('span', { className: 've-page-title' }, el('span', {}, label), extra));
    if (sub || edited) openButton.append(el('small', {}, sub, edited ? el('b', { className: 've-edited' }, `${sub ? ' · ' : ''}${t('changed')}`) : null));
    if (isCurrent) openButton.setAttribute('aria-current', 'page');
    row.append(openButton);
    return row;
  };
  const tag = (data) => { const text = unusual(data); return text ? el('span', { className: `ve-tag ve-tag-${isScheduled(data) ? 'scheduled' : data.status ?? 'published'}` }, text) : null; };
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
      // Named as the navigation names it, with the full title as a tooltip.
      const label = names.get(slug)?.label ?? data.title ?? slug;
      const row = item(`page:${slug}`, label, note(slug === 'index' && t('page.home'), missing(slug)), tag(data));
      if (data.title && data.title !== label) row.firstChild.title = data.title;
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
      el('ul', {}, ...posts.map(({ slug, data }) => item(`${kind}:${slug}`, data.title ?? slug, when(data), tag(data))))));
  }
  const siteList = el('ul', {});
  if (settingsFile('site')) siteList.append(item('settings', t('settings'), t('settings.sub')));
  if (settingsFile('menus')) siteList.append(item('menus', t('menus'), t('menus.sub')));
  if (can('media')) siteList.append(item('media', t('images'), t('images.count', { count: mediaFiles().length })));
  if (can('content') && slugsIn('forms').length) {
    siteList.append(item('submissions', t('submissions'), t('submissions.sub'), unread ? el('span', { className: 've-count', title: t('submissions.new', { count: unread }) }, String(unread)) : null));
  }
  if (me.role === 'administrator') siteList.append(item('users', t('users'), t('users.sub')));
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
  // The account at the bottom, for every role.
  const account = item('account', t('account'), me.name || me.email);
  $('#ve-side-foot').replaceChildren(el('ul', {}, account), button(t('signOut'), null, () => app.signOut(), 've-link ve-signout'));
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
function clearSearch() {
  searchBox.value = query = '';
  found = [];
}
searchBox.addEventListener('input', () => { query = searchBox.value.trim(); drawPages(); });
searchBox.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && searchBox.value) {
    event.preventDefault();
    event.stopPropagation();
    clearSearch();
    drawPages();
  }
  if (event.key === 'Enter' && found.length) { event.preventDefault(); open(found[0].source); }
});

// The language switch at the top of the sidebar, for a site in several languages.
function drawLanguages() {
  const box = $('#ve-languages');
  box.hidden = languages.length < 2;
  box.querySelector('.ve-seg').replaceChildren(...languages.map((l) => {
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
  const target = source ?? selection;
  const [kind, slug] = target.split(':');
  if (kind === 'page') current = slug;
  open(typeOfKind(kind) && !slugsIn(typeOfKind(kind).name).includes(slug) ? pageSource() : target);
}

// A page of another language as a copy in the editor's language, to be translated in place. It is
// a draft until it is published.
function translate(slug) {
  const from = languages.find((l) => l !== lang && slugsIn('pages', l).includes(slug));
  const original = files.get(fileOf(`page:${slug}`, from))?.data;
  if (!original) return;
  change(() => { files.set(fileOf(`page:${slug}`), { sha: null, saved: null, data: { ...structuredClone(original), status: 'draft' } }); });
  openPage(slug);
  toast(t('translate.done'));
}

// ---- A page's address ----
// The address of a page on the site, from the host's root.
const addressesNow = () => siteAddresses({ site, theme, content: content(), preview: true });
const pageAddress = (slug, l = lang, addresses = addressesNow()) => `${base}${addresses.page(slug, l).url}`;
// A page's parent page (the default language's page decides, as in the build), '' for none.
const parentOf = (slug) => (files.get(fileOf(`page:${slug}`, defaultLang))?.data ?? files.get(fileOf(`page:${slug}`))?.data)?.parent ?? '';
// The menus as a language shows them: its own menus, else the default language's of each location.
function menusIn(l) {
  if (!isDefault(l) && l === lang && views.has(`${lang}:menus`)) return views.get(`${lang}:menus`).data;
  return { ...files.get(fileOf('menus', defaultLang))?.data, ...(isDefault(l) ? {} : files.get(fileOf('menus', l))?.data) };
}
// The pages' addresses, from their slugs and parents only, and how the menus of a language name
// the pages (admin/menus.js); kept until the menus or the pages change.
const navigation = new Map(); // language → { key, addresses, pageOf, names }
function navigationOf(l) {
  const pagesOf = (code) => slugsIn('pages', code).map((slug) => ({ slug, parent: files.get(fileOf(`page:${slug}`, code))?.data?.parent }));
  const pages = pagesOf(defaultLang);
  const others = Object.fromEntries(languages.slice(1).map((code) => [code, { pages: pagesOf(code) }]));
  const menus = menusIn(l);
  const key = JSON.stringify([l, pages, others, menus]);
  if (navigation.get(l)?.key !== key) {
    const addresses = siteAddresses({ site, theme, content: { pages, languages: others }, preview: true });
    const pageOf = (url) => addresses.pageOf(url, `${langPrefix(l)}index.html`)?.slug ?? null;
    navigation.set(l, { key, addresses, pageOf, names: menuNames(menus, pageOf) });
  }
  return navigation.get(l);
}
// slug → { label, rank }: the label of the first menu item that leads to the page, and its place.
const navNames = (l) => navigationOf(l).names;
// The first menu location the user may change: { id, label }, null without one.
function firstMenu() {
  const location = settingsFile('menus')?.fields?.find((f) => f.fields?.some((field) => field.name === 'items'));
  return location ? { id: location.name, label: fieldText(location.label) ?? location.name } : null;
}
// Adds a page of the editor's language to the end of the first menu's links into the site, named
// `label`, with its address in the form the menu's other items use (admin/menus.js). Part of the
// caller's change, after the page is added: the addresses must know it.
function addToMenu(slug, label) {
  const location = firstMenu();
  if (!location) return;
  const { addresses, pageOf } = navigationOf(lang);
  const prefix = langPrefix();
  const formsOf = (s) => {
    const at = addresses.page(s, lang);
    const local = (path) => (path.startsWith(prefix) ? path.slice(prefix.length) : path);
    return { name: pageFile(s), address: local(at.url), file: local(at.file) };
  };
  const menus = dataOf('menus');
  const menu = menus[location.id] && typeof menus[location.id] === 'object' ? menus[location.id] : (menus[location.id] = {});
  if (!Array.isArray(menu.items)) menu.items = [];
  const { at, item } = menuEntry(menu.items, { slug, label, pageOf, formsOf });
  menu.items.splice(at, 0, item);
}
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
  else if (selection === source) open(`page:${current}`);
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
  // A new page can go straight into the first menu the user may change.
  const menu = firstMenu();
  const answer = await promptDialog(t('page.newTitle'), t('page.titleLabel'), '', menu ? { check: { label: t('page.inNavigation'), hint: t('page.inNavigationHint', { menu: menu.label }), checked: true } } : {});
  const title = menu ? answer?.text : answer;
  if (!title) return;
  const slug = unique('pages', slugify(title));
  const data = { title, status: 'draft', sections: [] };
  if (template) {
    const definition = theme.templates[template];
    data.template = template;
    data.sections = structuredClone(definition.sections ?? []);
    for (const index of definition.fixed ?? []) if (data.sections[index]) data.sections[index].template_slot = index;
  }
  change(() => {
    files.set(fileOf(`page:${slug}`), { sha: null, saved: null, data });
    if (menu && answer.check) addToMenu(slug, title);
  });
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
  open(`${kind}:${slug}`);
}

function openPost(slug, type = postTypes[0].name) {
  open(`${postKind(type)}:${slug}`);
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
  // The last versions, grouped by the commit that holds them.
  for (const sha of new Set(found.map((e) => e.from))) {
    const list = found.filter((e) => e.from === sha);
    const contents = await readFiles(list.map((e) => e.path), sha);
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
async function upload(file, { attached = false, attach } = {}) {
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
  // The sanitized name is ASCII, so its character count is also its byte count.
  const pathWith = (suffix) => `${mediaDir}/${stem.slice(0, 255 - ext.length - suffix.length)}${suffix}${ext}`;
  let path = pathWith('');
  for (let n = 2; path in media; n++) path = pathWith(`-${n}`);
  if (attach && !attach(path)) throw new Error(t('image.targetGone'));
  uploads.set(path, { base64: encodeBase64(bytes), url: URL.createObjectURL(new Blob([bytes], { type })), saved: false, attached });
  media[path] = { size: bytes.byteLength, type, ...(isImage(path) && imageSize(bytes)) };
  if (attach) refresh(); else drawBar();
  return { path, note };
}
const mediaFiles = () => Object.keys(media).filter((path) => mediaType(path) && !removed.has(path) && uploadInUse(path, uploads.get(path)));
// The name of a content file's entry for a list, with its language; undefined for other files.
function entryTitle(path, data) {
  let rest = path.slice(contentDir.length + 1).replace(/\.json$/, '');
  const language = languages.slice(1).find((l) => rest.startsWith(`${l}/`));
  if (language) rest = rest.slice(language.length + 1);
  const [folder, slug] = rest.split('/');
  const setting = folder === 'settings' && Object.keys(SETTINGS).find((k) => SETTINGS[k] === slug);
  const named = folder === 'pages' && navNames(language ?? defaultLang).get(slug)?.label;
  const title = named || (KIND[folder] ? data.title ?? slug : setting && describe(setting).title);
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
  dataOf, describe, topFields, schemaAt, statusOf, sharedNote, fileOf, showErrorsFor, isPhone,
  savedText: (source) => files.get(fileOf(source))?.saved ?? null,
  // The file's content as it will be saved (for a language's settings: what differs).
  fileData: (source) => { syncViews(); return files.get(fileOf(source))?.data ?? null; },
  // For a page the editor's language lacks: the language it exists in, to translate it from.
  translatableFrom: (source) => source.startsWith('page:') && !dataOf(source) && languages.find((l) => l !== lang && slugsIn('pages', l).includes(source.slice(5))),
  translate, languageName, addressCard, duplicate, findDeleted, restoreDeleted,
  snapshot, pushUndo: (snap) => { undoStack.push(snap); if (undoStack.length > 100) undoStack.shift(); redoStack.length = 0; },
  // After a change in a form: the top bar at once, the page as soon as typing pauses.
  changed() { drawBar(); drawRibbon(); clearTimeout(drawSoon); drawSoon = setTimeout(draw, 150); },
  change, open, removeEntry, confirmDialog, toast, formContext, undo, canEditEntry,
  // A section opened in the panel is selected on the page and brought into view.
  showSection(index) {
    if (!structureOn()) return;
    selected = index;
    const rect = documentRect(model.sections.get(index) ?? []);
    if (rect && (rect.top < 0 || rect.top > win.innerHeight - 80)) win.scrollBy({ top: rect.top - 40, behavior: 'smooth' });
    paint();
  },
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
    if (isDirty() && !(await confirmDialog(t('signOut.unsavedTitle'), t('changes.discardText'), t('discard')))) return;
    try { await signOut(options); } catch (e) { toast(e.message, true); return; }
    signingOut = true;
    localStorage.removeItem(DRAFT);
    location.href = './';
  },
};

// "Hilfe": a drawer beside the work, with the site's contact person and the short guides.
function toggleHelp() {
  const dialog = $('#ve-help');
  if (dialog.open) { closeHelp(); return; }
  const { contact, guide } = helpContent(site, theme);
  $('#ve-help-contact').hidden = !contact.length;
  $('#ve-help-contact ul').replaceChildren(...contact.map(({ label, href }) =>
    el('li', {}, href ? el('a', { href }, label) : label)));
  $('#ve-help-guide').replaceChildren(...guide.map(({ title, text }) =>
    el('details', {}, el('summary', {}, title), el('p', {}, text))));
  dialog.show();
  drawBar();
  $('#ve-help-close').focus();
}

// ---- Start ----
$('#ve-user').textContent = me.name ?? me.email;
$('#ve-site').textContent = site.name;
// Closed, "Hilfe" has the focus again.
function closeHelp() {
  $('#ve-help').close();
  drawBar();
  $('#ve-top .ve-help-btn')?.focus();
}
$('#ve-help-close').addEventListener('click', closeHelp);
$('#ve-app').hidden = false;
function validEntry(source, language) {
  if (SHEETS.includes(source)) return true;
  if (!source) return false;
  const [kind, slug] = source.split(':');
  if (!slug || !Object.hasOwn(FOLDERS, kind)) return false;
  return slugsIn(FOLDERS[kind], language).includes(slug)
    || (kind === 'page' && languages.some((l) => slugsIn('pages', l).includes(slug)));
}

function startEntry() {
  if (can('content')) return pageSource();
  for (const { name } of postTypes) {
    const kind = postKind(name);
    const slug = slugsIn(name).find((slug) => canEditEntry(`${kind}:${slug}`));
    if (slug) return `${kind}:${slug}`;
  }
  return 'account';
}

let addressConfirmation = null;
window.addEventListener('hashchange', async () => {
  const { source, language } = readAddress();
  layout(); // Keep the address of the open entry until the new address is accepted.
  // The dialog closes visually before its close event resolves the previous request.
  if (addressConfirmation) await addressConfirmation;
  if (!validEntry(source, language) || (source === selection && language === lang)) return;
  if (isDirty()) {
    if ($('#ve-confirm').open) return;
    addressConfirmation = confirmDialog(t('address.unsavedTitle'), t('address.unsavedText'), t('continue'));
    const accepted = await addressConfirmation;
    addressConfirmation = null;
    if (!accepted) return;
  }
  switchLanguage(language, source);
});

if (validEntry(hashOpen, lang)) selection = hashOpen;
else {
  selection = startEntry();
  if (isPhone()) phoneScreen = 'list';
}
const startScreen = phoneScreen;
open(selection);
phoneScreen = startScreen;
layout();
drawBar();
if (draftOffered) offerDraft(draftOffered);
countSubmissions();
// Publishes due scheduled entries; administrators learn when the host cannot (e.g. a missing permission).
api('/tick').catch((e) => { if (e.status === 502 && me.role === 'administrator') toast(e.message, true); });
