// Roles, modelled on WordPress's default roles. The gateway checks every change against them; the
// admin only uses them to hide what a user cannot change.
//
//   administrator  everything: site settings, menus, redirects, users, theme and code
//   editor         all pages, posts, patterns, forms and media, including other people's, and
//                  the site settings and menus the theme opens to editors (lib/schema.js); with the
//                  theme's `fixedPages` of the pages only what their sections hold, no patterns or forms
//   author         their own posts, published or not, and uploading media
//   contributor    their own posts as draft or pending review; no publishing, no uploads

import { mediaType } from '../lib/media.js';
import { changesPageFrame, forEditors, refusedForEditors } from '../lib/schema.js';

export const ROLES = {
  administrator: { label: 'Administrator' },
  editor: { label: 'Redakteur' },
  author: { label: 'Autor' },
  contributor: { label: 'Mitarbeiter' },
};

// What a repository path holds, relative to the site directory. The content of a language other
// than the default (content/<lang>/…) is what the same path in the default language holds. Posts of
// every post type (`postTypes`, or the one `postType`) are posts; the terms of a taxonomy
// (`taxonomies`, e.g. categories) are content, which only editors and administrators change.
export function classify(path, { contentDir = 'content', postType, postTypes = postType ? [postType] : [], taxonomies = [], mediaDirs = [], languages = [] }) {
  if (path === '.werft' || path.startsWith('.werft/')) return 'private';
  const lang = languages.slice(1).find((l) => path.startsWith(`${contentDir}/${l}/`));
  if (lang) path = `${contentDir}/${path.slice(contentDir.length + lang.length + 2)}`;
  if (path === `${contentDir}/settings/site.json`) return 'settings';
  if (path.startsWith(`${contentDir}/settings/`)) return 'structure';
  for (const [kind, folders] of [['post', postTypes], ['content', ['pages', 'patterns', 'forms', ...taxonomies]]]) {
    const folder = folders.map((name) => `${contentDir}/${name}/`).find((dir) => path.startsWith(dir));
    if (folder) return /^[^/]+\.json$/.test(path.slice(folder.length)) ? kind : 'code';
  }
  // Active file types (HTML, SVG, scripts) are code even inside a media directory.
  if (mediaDirs.some((d) => path.startsWith(`${d}/`)) && mediaType(path)) return 'media';
  return 'code';
}

// The fields of a settings file a theme can open to editors: its `settingsFields` for the site
// settings (content/settings/site.json, also of another language), its menus for menus.json;
// none for any other file.
function openableFields(path, { contentDir = 'content', languages = [], settingsFields = [], menuFields = [] }) {
  const lang = languages.slice(1).find((l) => path.startsWith(`${contentDir}/${l}/`));
  if (lang) path = `${contentDir}/${path.slice(contentDir.length + lang.length + 2)}`;
  if (path === `${contentDir}/settings/site.json`) return settingsFields;
  if (path === `${contentDir}/settings/menus.json`) return menuFields;
  return [];
}

const parse = (text) => {
  if (text === undefined) return undefined;
  try { return JSON.parse(text); } catch { return null; }
};

// An editor's change to the site settings or the menus: only what the theme opens to editors.
// Deleting or renaming the file is the administrators'.
function editorSettings(change, site) {
  const fields = openableFields(change.path, site);
  if (!forEditors(fields).length) return 'denied.adminsOnly';
  if (change.operation === 'delete' || (change.operation !== 'create' && change.before === undefined)) return 'denied.adminsOnly';
  const refused = refusedForEditors(parse(change.before), parse(change.text ?? ''), fields);
  if (!refused) return null;
  return refused.length ? { key: 'denied.editorField', field: refused.join(' › ') } : 'denied.adminsOnly';
}

// Whether a path holds a page, pattern or form, whose frame `fixedPages` keeps to administrators.
export function isFixedPage(path, site) {
  if (!site.fixedPages || classify(path, site) !== 'content') return false;
  return ['pages', 'patterns', 'forms'].includes(path.split('/').at(-2));
}

// An editor's change to a page with fixed pages: only the fields of its sections.
function fixedPage(change, site) {
  const page = change.path.split('/').at(-2) === 'pages';
  if (!page || change.operation !== 'update' || change.before === undefined) return 'denied.adminsOnly';
  return changesPageFrame(parse(change.before), parse(change.text ?? ''), site.fixedPages) ? 'denied.pageFrame' : null;
}

// The status an entry's text is saved with; a file without one is published.
const statusOf = (data) => {
  try { return JSON.parse(data).status ?? 'published'; } catch { return 'published'; }
};

// Returns null when `user` may make `change`, otherwise the reason it may not.
// change: { operation: 'create' | 'update' | 'delete', path, text?, before?, creator? }
// `text` is the new content, `before` the file's content before the change (for an editor's change
// to the settings or a fixed page), `creator` the e-mail of whoever added the current file, for existing
// files. Returns null when the user may, else the key of the reason (gateway/messages.js), or
// { key, …values } for a reason with values.
export function denial(user, change, site) {
  const kind = classify(change.path, site);
  const own = change.operation === 'create' || change.creator?.toLowerCase() === user.email.toLowerCase();
  if (kind === 'private') return 'denied.private';
  if (kind === 'code' && change.operation !== 'delete' && ['editor', 'author'].includes(user.role)
      && site.mediaDirs?.some((dir) => change.path.startsWith(`${dir}/`))) return 'denied.mediaType';
  switch (user.role) {
    case 'administrator':
      return null;
    case 'editor':
      if (isFixedPage(change.path, site)) return fixedPage(change, site);
      if (['post', 'content', 'media'].includes(kind)) return null;
      return kind === 'settings' || kind === 'structure' ? editorSettings(change, site) : 'denied.adminsOnly';
    case 'author':
      if (kind === 'media') return change.operation === 'create' ? null : 'denied.authorMedia';
      if (kind !== 'post') return 'denied.authorOwn';
      return own ? null : 'denied.authorOwn';
    case 'contributor':
      if (kind !== 'post' || !own) return 'denied.contributorOwn';
      if (change.wasPublished) return 'denied.contributorPublished';
      if (change.operation !== 'delete' && !statuses(user.role).includes(statusOf(change.text))) return 'denied.contributorStatus';
      return null;
    default:
      return 'users.unknownRole';
  }
}

// The statuses a role may save its entries with, for the admin's status field.
export function statuses(role) {
  return role === 'contributor' ? ['draft', 'pending'] : ['draft', 'pending', 'published'];
}

// Which kinds of content a role can change at all, for the admin's collection list.
export function editable(role) {
  return {
    administrator: ['settings', 'structure', 'content', 'post', 'media', 'code', 'users'],
    editor: ['content', 'post', 'media'],
    author: ['post', 'media'],
    contributor: ['post'],
  }[role] ?? [];
}
