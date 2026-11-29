// What the admin edits, derived from the site and its theme, so a site never describes its admin by
// hand: one entry per kind of content with its fields. `editable` (from the gateway's /me) leaves
// out what the signed-in role cannot change; the gateway enforces the same rules on every save.
import { string, text, boolean, number, select, image, object, list, relation, optional, seo, newWindow, status as statusFields } from './fields.js';
import { siteLanguages, languageDir, postTypesOf, taxonomiesOf } from './content.js';
import { resolveEmbed, providersOf } from './embeds.js';

const SETTINGS_FIELDS = [
  string('title', 'Name der Website'),
  optional(string('title_suffix', 'Anhang an jeden Seitentitel', { hint: 'z. B. „| Firmenname“, mit Leerzeichen angehängt' })),
  optional(string('lang', 'Sprache (Code)', { default: 'de' })),
  optional(string('url', 'Adresse der Website', { hint: 'https://… (die Startseite), für Sitemap, robots.txt, die Vorschau beim Teilen und die Rückkehr nach dem Absenden eines Formulars' })),
  optional(image('icon', 'Symbol der Website (Favicon)', { hint: 'Erscheint im Browser-Tab und auf dem Startbildschirm von Handys. Quadratisch, am besten ein PNG mit 512 × 512 Pixeln' })),
  optional(image('share_image', 'Bild beim Teilen', { hint: 'Für jede Seite ohne eigenes Bild beim Teilen (unter „Suchmaschinen“ der Seite)' })),
  select('search_visibility', 'Suchmaschinen', [{ label: 'Indexieren erlaubt', value: 'index' }, { label: 'Nicht indexieren', value: 'noindex' }], { default: 'index' }),
];

// werft's own fields of every form (gateway/submissions.js): whether the gateway takes its
// submissions, the text after sending and e-mail for a new submission. Whether it takes them and
// who gets e-mail are set in the default language (whether it takes them in the translation only
// for a form the default language lacks); a translation has its texts.
function formFields(theme, translated) {
  const declared = theme.formFields ?? [];
  const standard = translated ? 'werfts Text dieser Sprache (Deutsch oder Englisch), sonst der Text der ersten Sprache' : '„Vielen Dank, Ihre Nachricht ist angekommen.“';
  const texts = [
    optional(string('confirm_subject', 'Betreff der Bestätigung', { hint: translated ? 'Leer: werfts Betreff dieser Sprache (Deutsch oder Englisch), sonst der Betreff der ersten Sprache' : 'Leer: „Ihre Nachricht an …“ mit dem Namen der Website' })),
    optional(text('confirm_text', 'Text der Bestätigung', { hint: `Leer: ${standard}${translated ? '. Gesendet wird sie nur, wenn das Formular in der ersten Sprache der Website die Bestätigung einschaltet.' : ''}` })),
  ];
  const own = [
    boolean('receive', 'Einsendungen annehmen', { hint: translated ? 'Gilt nur für ein Formular, das es in der ersten Sprache der Website nicht gibt; sonst gilt die Einstellung dort. Nur einschalten, wenn das Formular auf der Website an werft sendet.' : 'Nur einschalten, wenn das Formular auf der Website an werft sendet. Ausgeschaltet nimmt werft für dieses Formular nichts an.' }),
    boolean('store', 'Einsendungen speichern', { default: true, hint: 'Ausgeschaltet gehen neue Einsendungen nur per E-Mail an das Team. Dafür muss der E-Mail-Versand eingerichtet sein und unten eine Adresse stehen.' }),
    optional(text('thanks', 'Text nach dem Absenden', { hint: `Leer: ${standard}` })),
    translated
      ? object('notify', 'Bestätigung per E-Mail in dieser Sprache', texts, { collapsed: true, required: false })
      : object('notify', 'E-Mail bei neuer Einsendung', [
        optional(string('to', 'Benachrichtigung an', { hint: 'E-Mail-Adressen, durch Komma getrennt; leer: keine E-Mail. Eine Antwort darauf geht an die Adresse, die im Formular steht.' })),
        boolean('confirm', 'Bestätigung an die Person senden, die das Formular abschickt', { hint: 'Höchstens eine am Tag an dieselbe Adresse. Sie enthält nur den Text unten, nichts aus dem Formular.' }),
        ...texts,
      ], { collapsed: true, required: false }),
  ];
  return [...declared, ...own.filter((f) => !declared.some((t) => t.name === f.name))];
}

const menuItem = [string('label', 'Text'), string('url', 'Adresse', { hint: 'Seite (z. B. kontakt.html), Anker (#anfrage) oder volle Adresse', link: true }), newWindow()];

function menuItems(depth) {
  const entries = (label, fields) => list('items', label, fields, { summary: '{{fields.label}}', required: false });
  let fields = menuItem;
  for (let level = 0; level < depth; level++) fields = [...menuItem, entries('Unterpunkte', fields)];
  return entries('Einträge', fields);
}

// The fields of the site settings: werft's own, then the theme's.
export const siteFields = (theme) => [...SETTINGS_FIELDS, ...(theme.settingsFields ?? [])];

// One group per menu location the theme declares (`menus`: location → label, or → { label, depth,
// edit, show }; `edit` and `show` open the location to editors or keep it for administrators).
export const menuFields = (theme) => Object.entries(theme.menus ?? {}).map(([id, menu]) => {
  const { label, depth, ...options } = typeof menu === 'string' ? { label: menu } : menu;
  return object(id, label, [
    string('label', 'Bezeichnung (für Screenreader)'),
    menuItems(Number.isSafeInteger(depth) && depth >= 0 ? depth : 1),
  ], options);
});

// Site settings and menus are the administrators'. A theme opens a field or group of its
// `settingsFields` or a menu location to editors with `edit: 'editor'` (everything inside it too);
// `show: 'administrator'` keeps a field and everything inside it for administrators, even inside
// an opened group. Groups are compared key by key, also when opened; any other field (a list, an
// image) is opened only as a whole.
const adminOnly = (field) => field.show === 'administrator';
const keepsSome = (field) => adminOnly(field) || [...(field.fields ?? []), ...(field.field ? [field.field] : []), ...(field.types ?? [])].some(keepsSome);
const isGroup = (field) => field.widget === 'object' && Array.isArray(field.fields);

// The fields an editor sees and may change.
export function forEditors(fields, open = false) {
  return fields.flatMap((field) => {
    if (adminOnly(field)) return [];
    const may = open || field.edit === 'editor';
    if (isGroup(field)) {
      const inner = forEditors(field.fields, may);
      return inner.length ? [{ ...field, fields: inner }] : [];
    }
    return may && !keepsSome(field) ? [field] : [];
  });
}

// Whether two stored values are the same, whatever the order of their keys.
function same(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (record(a) && record(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
  }
  return a === b;
}

// What an editor changed in a settings or menus file (`before` and `after` as stored, undefined for
// no file) that `fields` do not open to editors: null when nothing, else the labels (or keys) of the
// path to the first such value. Keys the fields do not declare are the administrators'.
export function refusedForEditors(before, after, fields) {
  const groupValue = (value) => value === undefined || record(value);
  function walk(a = {}, b = {}, fields, open, path) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const x = own(a, key);
      const y = own(b, key);
      if (same(x, y)) continue;
      const field = fields.find((f) => f.name === key);
      const at = [...path, typeof field?.label === 'string' && field.label ? field.label : key];
      if (!field || adminOnly(field)) return at;
      const may = open || field.edit === 'editor';
      if (!isGroup(field)) {
        if (may && !keepsSome(field)) continue;
        return at;
      }
      // A language's settings may hold null for a group (no value there); setting it again
      // compares with an empty group.
      const from = x === null ? undefined : x;
      if (!groupValue(from) || !groupValue(y)) return at;
      const refused = walk(from, y, field.fields, may, at);
      if (refused) return refused;
    }
    return null;
  }
  if (!groupValue(before) || !record(after)) return [];
  return walk(before, after, fields, false, []);
}

const unpublishDate = () => statusFields().find((f) => f.name === 'unpublish_date');

function sectionTypes(theme, { patterns = true } = {}) {
  const types = Object.entries(theme.blocks).map(([name, block]) => ({
    name, label: block.label, widget: 'object', fields: [...(block.fields ?? []), unpublishDate()], ...(block.summary && { summary: block.summary }),
  }));
  if (patterns) types.push({ name: 'pattern', label: 'Muster (auf mehreren Seiten)', widget: 'object', fields: [relation('pattern', 'Muster', 'patterns'), unpublishDate()] });
  return types;
}

const sections = (theme, options) => ({ name: 'sections', label: 'Abschnitte', widget: 'list', types: sectionTypes(theme, options), typeKey: 'type', required: false });

// editable: kinds the user may change. statuses: the statuses the user may save (contributors
// cannot publish). role: for an editor, the settings and menus the theme opens to editors.
// lang: for a site in several languages, the language whose files are edited (default: the
// first); redirects are shared by all languages.
export function schema({ site, theme, editable = ['settings', 'structure', 'content', 'post', 'media'], statuses, role, lang }) {
  const sharedDir = site.contentDir ?? site.content ?? 'content';
  const languages = siteLanguages(site);
  const contentDir = languageDir(sharedDir, languages, lang);
  const can = (kind) => editable.includes(kind);
  const status = () => statusFields().map((f) => (f.name === 'status' && statuses ? { ...f, options: f.options.filter((o) => statuses.includes(o.value)) } : f));
  const folder = (name, label, singular, fields, more = {}) => ({ name, label, singular, folder: `${contentDir}/${name}`, fields, ...more });

  const collections = [];
  if (can('content')) collections.push(folder('pages', 'Seiten', 'Seite', [string('title', 'Titel'), ...status(), seo(), sections(theme)]));
  if (can('post')) for (const type of postTypesOf(theme)) collections.push(folder(type.name, type.label, type.singular, [...type.fields, ...status()], { postType: true }));
  if (can('content')) {
    // The terms of each taxonomy (categories, tags, …), which posts are given with fields.terms().
    for (const taxonomy of taxonomiesOf(theme)) {
      collections.push(folder(taxonomy.name, taxonomy.label, taxonomy.singular, [string('title', 'Name'), optional(text('description', 'Beschreibung')), ...(taxonomy.fields ?? [])], { taxonomy: true }));
    }
    collections.push(folder('patterns', 'Muster', 'Muster', [string('title', 'Name'), unpublishDate(), sections(theme, { patterns: false })], {
      description: 'Abschnitte, die auf mehreren Seiten gleich erscheinen. Eine Änderung wirkt überall.',
    }));
    if (theme.formFields) collections.push(folder('forms', 'Formulare', 'Formular', formFields(theme, contentDir !== sharedDir)));
  }
  const files = [];
  // In a site with languages, each version's language is the one werft.config.js names.
  // One icon serves every language: only the default language's settings offer it.
  const own = contentDir !== sharedDir;
  const settingsFields = languages.length ? SETTINGS_FIELDS.filter((f) => f.name !== 'lang' && !(own && f.name === 'icon')) : SETTINGS_FIELDS;
  const editor = role === 'editor';
  const siteSettings = can('settings') ? [...settingsFields, ...(theme.settingsFields ?? [])] : editor ? forEditors(theme.settingsFields ?? []) : [];
  if (siteSettings.length) files.push({ name: 'site', label: 'Website', file: `${contentDir}/settings/site.json`, fields: siteSettings });
  // A theme without menus gets no Menüs entry.
  const menus = can('structure') ? menuFields(theme) : editor ? forEditors(menuFields(theme)) : [];
  if (menus.length) files.push({ name: 'menus', label: 'Menüs', file: `${contentDir}/settings/menus.json`, fields: menus });
  if (can('structure')) {
    files.push({
      name: 'redirects', label: 'Weiterleitungen', file: `${sharedDir}/settings/redirects.json`,
      fields: [list('redirects', 'Weiterleitungen', [
        string('from', 'Von', { hint: 'Pfad, z. B. /alt.html; /alt/* nimmt alles darunter mit' }),
        string('to', 'Nach', { hint: 'Pfad oder volle Adresse; :splat steht für den Teil, den * erfasst hat' }),
        select('status', 'Art', [{ label: 'Dauerhaft (301)', value: 301 }, { label: 'Vorübergehend (302)', value: 302 }], { default: 301 }),
      ], { required: false, summary: '{{fields.from}} → {{fields.to}}' })],
    });
  }
  if (files.length) collections.push({ name: 'settings', label: 'Einstellungen', files });
  return { collections };
}

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const FILE_FIELDS = [string('src'), string('title'), number('size'), string('type'), image('poster')];
const own = (value, key) => Object.hasOwn(value, key) ? value[key] : undefined;

// Walk stored values with their schema. Paths point to the field (or list entry) in the JSON.
// Translated site settings are a patch: objects may omit keys or remove them with null, while
// lists replace the whole list.
export function validateFields(value, fields, report, { partial = false, embeds } = {}) {
  function fieldsOf(value, fields, path, partial, typeKey) {
    if (!record(value)) return report(path, 'Hier muss eine Gruppe von Feldern stehen.');
    const known = new Map(fields.map((field) => [field.name, field]));
    for (const key of Object.keys(value)) {
      if (key !== typeKey && !known.has(key)) report([...path, key], 'Dieses Feld ist im Design nicht vorgesehen.');
    }
    for (const [name, field] of known) {
      if (name !== typeKey) check(own(value, name), field, [...path, name], partial);
    }
  }

  function check(value, field, path, partial = false) {
    const { widget, types, typeKey = 'type' } = field;
    // The editor can omit an unfinished field or save an empty string from a text input.
    if (value === undefined || (partial && value === null)) return;
    if (value === '' && widget !== 'object' && widget !== 'list' && widget !== 'boolean' && !field.multiple) return;

    switch (widget) {
      case 'object':
        return fieldsOf(value, field.fields ?? [], path, partial);
      case 'file':
        return fieldsOf(value, FILE_FIELDS, path, partial);
      case 'embed': {
        if (!record(value)) return report(path, 'Hier muss eine Einbettung stehen.');
        for (const key of Object.keys(value)) {
          if (key !== 'provider' && key !== 'url') report([...path, key], 'Dieses Feld ist im Design nicht vorgesehen.');
        }
        const provider = own(value, 'provider');
        const url = own(value, 'url');
        if (provider === undefined && url === undefined) return;
        const providers = providersOf(embeds);
        if (typeof provider !== 'string' || !Object.hasOwn(providers, provider) || (Array.isArray(field.providers) && !field.providers.includes(provider))) {
          return report([...path, 'provider'], 'Dieser Anbieter ist hier nicht erlaubt.');
        }
        if (typeof url !== 'string' || !resolveEmbed({ provider, url }, embeds, field.providers)) {
          return report([...path, 'url'], 'Diese Adresse passt nicht zu diesem Anbieter oder beginnt nicht mit https://.');
        }
        return;
      }
      case 'list':
        if (!Array.isArray(value)) return report(path, 'Hier muss eine Liste stehen.');
        return value.forEach((item, index) => {
          const at = [...path, index];
          if (field.field) return check(item, field.field, at);
          if (!record(item)) return report(at, 'Hier muss eine Gruppe von Feldern stehen.');
          if (!types) return fieldsOf(item, field.fields ?? [], at, false);
          const name = own(item, typeKey);
          const type = types.find((type) => type.name === name);
          if (!type) return report([...at, typeKey], typeof name === 'string'
            ? `Den Abschnitt „${name}“ gibt es in diesem Design nicht.`
            : 'Hier fehlt der Abschnittstyp oder er ist kein Text.');
          fieldsOf(item, type.fields ?? [], at, false, typeKey);
        });
      case 'relation':
        if (!field.multiple) {
          if (typeof value !== 'string') report(path, 'Hier muss der Name eines Eintrags stehen.');
        } else if (!Array.isArray(value)) report(path, 'Hier muss eine Liste von Einträgen stehen.');
        else value.forEach((item, index) => {
          if (typeof item !== 'string' || !item.trim()) report([...path, index], 'Hier muss der Name eines Eintrags stehen.');
        });
        return;
      case 'select':
        if (!field.options?.some((option) => (record(option) ? option.value : option) === value)) report(path, 'Dieser Wert steht nicht zur Auswahl.');
        return;
      case 'number':
        if (!Number.isFinite(value)) report(path, 'Hier muss eine Zahl stehen.');
        return;
      case 'boolean':
        if (typeof value !== 'boolean') report(path, 'Hier muss Ja oder Nein stehen.');
        return;
      case 'hidden':
        return; // A theme may store any JSON value in a hidden field.
      default:
        if (typeof value !== 'string') report(path, 'Hier muss Text stehen.');
    }
  }

  fieldsOf(value, fields, [], partial);
}

export function validateContent({ site, theme, sources, report }) {
  const dir = site.contentDir ?? site.content ?? 'content';
  const languages = siteLanguages(site);
  const byLanguage = new Map([undefined, ...languages.slice(1)].map((lang) => {
    const { collections } = schema({ site, theme, lang });
    const root = languageDir(dir, languages, lang);
    const folders = new Map(collections.filter((c) => c.folder).map((c) => [c.folder, c.fields]));
    const files = new Map(collections.flatMap((c) => c.files ?? []).map((f) => [f.file, f.fields]));
    // The address editor owns the parent. The file loader supplies the slug from its name.
    folders.set(`${root}/pages`, [...folders.get(`${root}/pages`), optional(string('parent', ''))]);
    if (!theme.formFields) folders.set(`${root}/forms`, [optional(string('title', '')), ...formFields(theme, !!lang)]);
    const settings = `${root}/settings/site.json`;
    if (languages.length) files.set(settings, [...files.get(settings), SETTINGS_FIELDS.find((f) => f.name === 'lang')]);
    const menus = `${root}/settings/menus.json`;
    if (!files.has(menus)) files.set(menus, []);
    if (lang) files.delete(`${dir}/settings/redirects.json`);
    return [lang, { files, folders, settings }];
  }));

  for (const { path, text } of sources) {
    if (!path.startsWith(`${dir}/`) || !path.endsWith('.json')) continue;
    const lang = languages.slice(1).find((code) => path.startsWith(`${dir}/${code}/`));
    const { files, folders, settings } = byLanguage.get(lang);
    const fields = files.get(path) ?? [...folders].find(([folder]) => path.startsWith(`${folder}/`))?.[1];
    if (!fields) {
      report(path, [], 'Für diese Datei gibt es im Design keine passenden Felder.');
      continue;
    }
    let value;
    try { value = JSON.parse(text); } catch {
      report(path, [], 'Diese Datei enthält ungültiges JSON.');
      continue;
    }
    validateFields(value, fields, (field, message) => report(path, field, message), { partial: !!lang && path === settings, embeds: theme.embeds });
  }
}
