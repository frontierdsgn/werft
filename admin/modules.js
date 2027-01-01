// What the editor consists of: one module per collection, settings file and tool. The sidebar, the
// search, the help, the address and the entry's panels are drawn from this list, so a theme's post
// type, taxonomy or tool (`tools`, README "Tools in the editor") takes part like a built-in one.
//
//   id         a collection's entries are the sources <id>:<slug>, a tool or settings file is <id>
//   available  whether this user may open it; the gateway checks every save and request by itself
//   offered(entry) whether there is something to open, in the menu or (entry: its source) on an entry;
//              the address opens it either way
//   relatedTo  the collections whose entries offer this tool; opened from one, the tool's source is
//              <id>:<entry's source>, which stays in the address
//   render     (app, root, { entry }) draws a tool; settings and entries share form-view.js
//   immediate  nothing here waits for "Speichern"
import { toolsOf } from 'werft/content';
import { t, fieldText } from './i18n.js';

// The entry a tool was opened from: "submissions:form:anfrage" → "form:anfrage", else null.
export function contextOf(source) {
  const [, kind, ...slug] = source.split(':');
  return slug.length ? [kind, ...slug].join(':') : null;
}

export function editorModules({ role, can, settingsFile, collection, theme, postTypes, taxonomies, newPage, newPost, newEntry, hasSubmissions, countMedia, countSubmissions, views }) {
  const content = can('content');
  // The theme's `fixedPages`: editors change what the sections hold; the rest is the administrators'.
  const fixed = theme?.fixedPages === true && role !== 'administrator';
  const modules = [
    { id: 'page', kind: 'collection', label: t('pages'), singular: t('page'), icon: 'pages', group: 'content', available: content,
      folder: 'pages', preview: true, address: !fixed, share: true, duplicate: !fixed, remove: !fixed, revisions: true, create: fixed ? undefined : newPage, createLabel: t('page.new') },
    ...postTypes.map((type) => ({
      id: `post.${type.name}`, kind: 'collection', label: type.label, singular: type.singular ?? t('post'), icon: 'post', group: 'content', available: can('post'),
      folder: type.name, preview: true, share: true, revisions: true, post: type, create: () => newPost({ type: type.name }),
      createLabel: t('posts.new', { kind: type.singular ?? t('post') }),
    })),
    { id: 'media', kind: 'tool', label: t('images'), icon: 'media', group: 'site', available: can('media'), sub: () => t('images.count', { count: countMedia() }), render: views.media },
    { id: 'submissions', kind: 'tool', label: t('submissions'), icon: 'inbox', group: 'site', available: content, offered: hasSubmissions,
      hint: t('submissions.sub'), relatedTo: ['form'], showAll: t('submissions.all'), count: countSubmissions, render: views.submissions, immediate: true },
    { id: 'menus', kind: 'settings', file: 'menus', lead: t('lead.menus'), label: t('menus'), icon: 'menu', group: 'site', available: !!settingsFile('menus'), hint: t('menus.sub'), localized: true },
    { id: 'settings', kind: 'settings', file: 'site', lead: t('lead.settings'), label: t('settings'), icon: 'settings', group: 'site', available: !!settingsFile('site'), hint: t('settings.sub'), localized: true },
    { id: 'users', kind: 'tool', label: t('users'), icon: 'users', group: 'site', available: role === 'administrator', hint: t('users.sub'), render: views.users, immediate: true },
    { id: 'pattern', kind: 'collection', lead: t('lead.pattern'), label: t('patterns'), singular: t('pattern'), icon: 'layers', group: 'more', available: content && !fixed,
      folder: 'patterns', preview: true, hint: t('patterns.hint'), untranslated: t('pattern.untranslated'), create: () => newEntry('pattern'), createLabel: t('pattern.new') },
    { id: 'form', kind: 'collection', lead: t('lead.form'), label: t('forms'), singular: t('form'), icon: 'form', group: 'more', available: content && !fixed && !!collection('forms'),
      folder: 'forms', preview: true, untranslated: t('form.untranslated'), create: () => newEntry('form'), createLabel: t('form.new') },
    ...taxonomies.map((type) => ({
      id: `term.${type.name}`, kind: 'collection', label: type.label, lead: t('lead.term'), singular: type.singular ?? t('term'), icon: 'tag', group: 'more', available: content,
      folder: type.name, untranslated: t('term.untranslated', { kind: type.singular ?? t('term') }), create: () => newEntry(`term.${type.name}`), createLabel: t('posts.new', { kind: type.singular ?? t('term') }),
    })),
    { id: 'redirects', kind: 'settings', file: 'redirects', lead: t('lead.redirects'), label: t('redirects'), icon: 'redirect', group: 'more', available: can('structure'), hint: t('redirects.sub') },
    { id: 'deleted', kind: 'tool', label: t('deleted'), icon: 'trash', group: 'more', available: content && !(fixed && !postTypes.length && !taxonomies.length), hint: t('deleted.sub'), render: views.deleted },
    { id: 'account', kind: 'tool', label: t('account'), icon: 'account', group: 'account', available: true, render: views.account, immediate: true },
  ];
  const kindOf = Object.fromEntries(modules.filter((m) => m.folder).map((m) => [m.folder, m.id]));
  // A tool of the theme only appears; what it changes goes through the same unsaved changes, roles
  // and gateway checks as everything else (theme-tool.js).
  modules.splice(-1, 0, ...toolsOf(theme).tools.map((tool) => ({
    id: `tool.${tool.id}`, kind: 'tool', label: fieldText(tool.label), hint: fieldText(tool.hint ?? ''), icon: tool.icon, group: tool.group,
    available: tool.roles.includes(role), relatedTo: tool.relatedTo.map((folder) => kindOf[folder]).filter(Boolean), render: views.theme(tool), immediate: true,
  })));
  return new Map(modules.map((module) => [module.id, module]));
}

// The tools an entry offers, those this user may open.
export const toolsFor = (modules, source) => [...modules.values()].filter((m) => m.available && (m.offered?.(source) ?? true) && m.relatedTo?.includes(source.split(':')[0]));

export function entryPanels(modules, source, fields) {
  const module = modules.get(source.split(':')[0]);
  const panels = [];
  const assigned = new Set();
  const panel = (id, pane, names) => {
    const matches = fields.filter((field) => names.includes(field.name));
    if (!matches.length) return;
    for (const field of matches) assigned.add(field);
    panels.push({ id, pane, fields: matches });
  };
  panel('sections', 'content', ['sections']);
  panel('visibility', 'settings', ['status', 'publish_date', 'unpublish_date']);
  if (module.address) panels.push({ id: 'address', pane: 'settings' });
  panel('seo', 'settings', ['seo']);
  panels.push({ id: 'versions', pane: 'settings' });
  if (module.share) panels.push({ id: 'previewLinks', pane: 'settings' });
  const remove = module.remove !== false && source !== 'page:index';
  if (module.kind === 'collection' && (module.duplicate || remove)) panels.push({ id: 'actions', pane: 'settings', duplicate: !!module.duplicate, remove });
  const main = fields.filter((field) => !assigned.has(field));
  if (main.length) panels.unshift({ id: 'fields', pane: 'content', fields: main });
  const tools = toolsFor(modules, source);
  if (tools.length) panels.unshift({ id: 'tools', pane: 'content', tools });
  return panels;
}
