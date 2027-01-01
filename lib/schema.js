// What the admin edits, derived from the site and its theme, so a site never describes its admin by
// hand: one entry per kind of content with its fields. `editable` (from the gateway's /me) leaves
// out what the signed-in role cannot change; the gateway enforces the same rules on every save.
import { string, text, boolean, number, select, image, object, list, relation, optional, seo, newWindow, status as statusFields } from './fields.js';
import { siteLanguages, languageDir, postTypesOf, taxonomiesOf, toolsOf, isPublic, hasInvalidSchedule } from './content.js';
import { resolveEmbed, providersOf } from './embeds.js';
import { safeURL } from './html.js';
import { markdown } from './markdown.js';
import { isAllowedFieldName } from './forms.js';
export { nextFormFieldName, freezeFormFieldNames } from './forms.js';

const SETTINGS_FIELDS = [
  string('title', 'Name der Website'),
  optional(string('title_suffix', 'Anhang an jeden Seitentitel', { hint: 'z. B. „| Firmenname“, mit Leerzeichen angehängt' })),
  optional(string('lang', 'Sprache (Code)', { default: 'de' })),
  optional(string('url', 'Adresse der Website', { hint: 'https://… (die Startseite), für Sitemap, robots.txt, die Vorschau beim Teilen und die Rückkehr nach dem Absenden eines Formulars' })),
  optional(image('icon', 'Symbol der Website (Favicon)', { hint: 'Erscheint im Browser-Tab und auf dem Startbildschirm von Handys. Quadratisch, am besten ein PNG mit 512 × 512 Pixeln' })),
  optional(image('share_image', 'Bild beim Teilen', { hint: 'Für jede Seite ohne eigenes Bild beim Teilen (unter „Suchmaschinen“ der Seite)' })),
  select('search_visibility', 'Suchmaschinen', [{ label: 'Indexieren erlaubt', value: 'index' }, { label: 'Nicht indexieren', value: 'noindex' }], { default: 'index' }),
];

// Default field types for forms ("Feld hinzufügen"): Text, E-Mail, Telefon, Auswahl, Ankreuzen,
// Nachricht, Einwilligung. A theme can extend or override form fields through `theme.formFields`.
const fieldType = (name, label, fields) => ({ name, label, widget: 'object', summary: '{{fields.label}}', fields });
const formFieldName = (hint) => optional(string('name', 'Feldname', { hint, formFieldName: true }));
const textLike = (nameHint = 'Leer: wird automatisch vergeben') => [
  string('label', 'Beschriftung'),
  formFieldName(nameHint),
  boolean('required', 'Pflichtfeld'),
  optional(string('placeholder', 'Platzhalter')),
  optional(string('hint', 'Hinweis')),
];
const FORM_FIELD_TYPES = [
  fieldType('text', 'Text', textLike()),
  fieldType('email', 'E-Mail', textLike('Leer: „email“ (oder „email_2“ usw.)')),
  fieldType('tel', 'Telefon', textLike()),
  fieldType('select', 'Auswahl', [
    string('label', 'Beschriftung'),
    formFieldName('Leer: wird automatisch vergeben'),
    text('options', 'Auswahlmöglichkeiten', { hint: 'Eine Möglichkeit pro Zeile' }),
    boolean('required', 'Pflichtfeld'),
    optional(string('hint', 'Hinweis')),
  ]),
  fieldType('checkbox', 'Ankreuzen', [
    string('label', 'Beschriftung'),
    formFieldName('Leer: wird automatisch vergeben'),
    boolean('required', 'Pflichtfeld'),
    optional(string('hint', 'Hinweis')),
  ]),
  fieldType('textarea', 'Nachricht', textLike()),
  fieldType('consent', 'Einwilligung', [
    string('label', 'Text', { default: 'Ich habe die Datenschutzerklärung gelesen und stimme der Verarbeitung meiner Angaben zu.' }),
    optional(string('privacy_url', 'Datenschutzseite', { hint: 'Verlinkt die Datenschutzerklärung. Leer: verwendet die Seite „datenschutz“ oder „privacy“, wenn vorhanden; sonst muss hier eine Seite stehen.', link: true })),
    optional(string('privacy_label', 'Linktext', { hint: 'Leer: „Datenschutzerklärung“. Kommt das Wort im Text oben vor, wird es dort verlinkt.' })),
    formFieldName('Leer: „einwilligung“'),
    boolean('required', 'Pflichtfeld', { default: true }),
    optional(string('hint', 'Hinweis')),
  ]),
];

const DEFAULT_FORM_FIELDS = [
  string('title', 'Titel'),
  { name: 'fields', label: 'Felder', widget: 'list', types: FORM_FIELD_TYPES, typeKey: 'type', required: false, formFieldsList: true },
  optional(string('button', 'Text der Schaltfläche', { hint: 'Leer: „Absenden“' })),
  optional(string('redirect', 'Weiterleitung nach dem Absenden', { hint: 'Seite nach dem Absenden (z. B. danke.html); leer: Dankesseite von werft', link: true })),
];

// Whether the theme uses forms: declares `formFields` (not `false`) or any relation to `forms`.
function usesForms(theme) {
  if (theme.formFields === false) return false;
  if (theme.formFields) return true;
  const has = (list) => (list ?? []).some((f) => (f.widget === 'relation' && f.collection === 'forms')
    || has(f.fields) || (f.field && has([f.field])) || (f.types ?? []).some((t) => has(t.fields)));
  return Object.values(theme.blocks ?? {}).some((b) => has(b.fields))
    || postTypesOf(theme).some((t) => has(t.fields))
    || has(theme.settingsFields);
}

// werft's default and submission fields of every form (lib/forms.js, gateway/submissions.js),
// merged with any fields the theme declares in `formFields`. Whether a form takes submissions and
// who gets e-mail are set in the default language (whether it takes them in the translation only
// for a form the default language lacks); a translation has its texts.
function formFields(theme, translated) {
  const declared = Array.isArray(theme.formFields) ? theme.formFields : [];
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
  const taken = new Set(declared.map((f) => f.name));
  return [
    ...declared,
    ...DEFAULT_FORM_FIELDS.filter((f) => !taken.has(f.name)),
    ...own.filter((f) => !taken.has(f.name)),
  ];
}

const menuItem = [string('label', 'Text'), string('url', 'Adresse', { hint: 'Seite (z. B. kontakt.html), Anker (#anfrage) oder volle Adresse', link: true }), newWindow()];

function menuItems(depth) {
  const entries = (label, fields) => list('items', label, fields, { summary: '{{fields.label}}', required: false });
  let fields = menuItem;
  for (let level = 0; level < depth; level++) fields = [...menuItem, entries('Unterpunkte', fields)];
  return entries('Einträge', fields);
}

// The theme can replace a built-in setting by declaring a field with the same name.
export function siteFields(theme, defaults = SETTINGS_FIELDS) {
  const fields = new Map(defaults.map((field) => [field.name, field]));
  for (const field of theme.settingsFields ?? []) fields.set(field.name, field);
  return [...fields.values()];
}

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

// With the theme's `fixedPages`, editors change what the sections of a page hold and nothing else: the
// fields each block declares. `blocks`: the names of those fields by block. Whether the page differs elsewhere.
export const fixedPageBlocks = (theme) => (theme?.fixedPages === true
  ? Object.fromEntries(Object.entries(theme.blocks ?? {}).map(([name, block]) => [name, (block.fields ?? []).map((field) => field.name)])) : undefined);
export function changesPageFrame(before, after, blocks) {
  if (!record(before) || !record(after)) return true;
  const { sections: was = [], ...frame } = before;
  const { sections: now = [], ...newFrame } = after;
  if (!same(frame, newFrame)) return true;
  if (!Array.isArray(was) || !Array.isArray(now) || was.length !== now.length) return true;
  return now.some((section, i) => {
    if (!record(section) || !record(was[i])) return !same(section, was[i]);
    const open = new Set(own(blocks, section.type) ?? []);
    open.delete('type');
    const kept = (value) => Object.fromEntries(Object.entries(value).filter(([key]) => !open.has(key)));
    return !same(kept(was[i]), kept(section));
  });
}

// What an editor may take over from `after` in an entry of `folder` with fixed pages: a page's sections, if
// nothing but their fields differs; else the entry stays `before`.
export function withinFixedPage(folder, before, after, blocks) {
  if (!['pages', 'patterns', 'forms'].includes(folder)) return after;
  if (folder !== 'pages' || !before.sections || !after.sections) return before;
  const next = { ...before, sections: after.sections };
  return changesPageFrame(before, next, blocks) ? before : next;
}

const unpublishDate = () => statusFields().find((f) => f.name === 'unpublish_date');

function sectionTypes(theme, { patterns = true, locked = false } = {}) {
  const types = Object.entries(theme.blocks).map(([name, block]) => ({
    name, label: block.label, widget: 'object', fields: [...(block.fields ?? []), ...(locked ? [] : [unpublishDate()])], ...(block.summary && { summary: block.summary }),
  }));
  if (patterns) types.push({ name: 'pattern', label: 'Muster (auf mehreren Seiten)', widget: 'object', fields: locked ? [] : [relation('pattern', 'Muster', 'patterns'), unpublishDate()] });
  return types;
}

const sections = (theme, options = {}) => ({
  name: 'sections', label: 'Abschnitte', widget: 'list', types: sectionTypes(theme, options), typeKey: 'type', required: false,
  ...(options.allowed !== undefined && { allowed: options.allowed }),
  ...(options.locked && { locked: true, allowed: [] }),
});

export const allowsSection = (field, type) => field.allowed === undefined || field.allowed.includes(type);
// A `locked` list keeps all its sections as they are (the theme's `fixedPages`, for editors).
export const isFixedSection = (field, section) => field?.locked === true || (field?.fixed?.has(section?.template_slot) === true
  && field.fixed.get(section.template_slot) === section.type);

export function canShiftSections(field, list, from, to = from) {
  if (field?.locked) return false;
  return !field?.fixed?.size || !list.slice(Math.min(from, to), Math.max(from, to) + 1).some((section) => isFixedSection(field, section));
}

function templateSections(field, template) {
  const fixed = new Map((template.fixed ?? []).map((index) => [index, template.sections?.[index]?.type]));
  return { ...field, allowed: template.allowed, fixed };
}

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
  // The gateway refuses editors everything else (gateway/roles.js).
  const fixedPages = theme.fixedPages === true && role === 'editor';
  if (can('content') && fixedPages) {
    const fields = [sections(theme, { locked: true })];
    collections.push(folder('pages', 'Seiten', 'Seite', fields, { fieldsFor: () => fields }));
  } else if (can('content')) {
    const templates = Object.entries(theme.templates ?? {});
    const common = [string('title', 'Titel'), ...status(), seo(),
      { name: 'template', label: 'Seitenvorlage', widget: 'hidden', templateNames: templates.map(([name]) => name) }];
    const list = sections(theme);
    const markedList = { ...list, types: list.types.map((type) => ({
      ...type, fields: [...type.fields, { name: 'template_slot', widget: 'hidden' }],
    })) };
    const byTemplate = new Map(templates.map(([name, template]) => [name, [...common, templateSections(markedList, template)]]));
    const fields = [...common, list];
    const markedFields = [...common, markedList];
    collections.push(folder('pages', 'Seiten', 'Seite', fields, { fieldsFor: (page) => page?.template === undefined ? fields : (byTemplate.get(page.template) ?? markedFields) }));
  }
  if (can('post')) for (const type of postTypesOf(theme)) {
    const fields = type.allowed === undefined ? type.fields : [
      ...type.fields.filter((field) => field.name !== 'sections'), sections(theme, { allowed: type.allowed }),
    ];
    collections.push(folder(type.name, type.label, type.singular, [...fields, ...status()], { postType: true }));
  }
  if (can('content')) {
    // The terms of each taxonomy (categories, tags, …), which posts are given with fields.terms().
    for (const taxonomy of taxonomiesOf(theme)) {
      collections.push(folder(taxonomy.name, taxonomy.label, taxonomy.singular, [string('title', 'Name'), optional(text('description', 'Beschreibung')), ...(taxonomy.fields ?? [])], { taxonomy: true }));
    }
    if (!fixedPages) collections.push(folder('patterns', 'Muster', 'Muster', [string('title', 'Name'), unpublishDate(), sections(theme, { patterns: false, allowed: theme.patterns?.allowed })], {
      description: 'Abschnitte, die auf mehreren Seiten gleich erscheinen. Eine Änderung wirkt überall.',
    }));
    if (!fixedPages && usesForms(theme)) collections.push(folder('forms', 'Formulare', 'Formular', formFields(theme, contentDir !== sharedDir)));
  }
  const files = [];
  // In a site with languages, each version's language is the one werft.config.js names.
  // One icon serves every language: only the default language's settings offer it.
  const own = contentDir !== sharedDir;
  const settingsFields = languages.length ? SETTINGS_FIELDS.filter((f) => f.name !== 'lang' && !(own && f.name === 'icon')) : SETTINGS_FIELDS;
  const editor = role === 'editor';
  const available = siteFields(theme, settingsFields);
  const siteSettings = can('settings') ? available : editor ? forEditors(available) : [];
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
const finiteNumber = (n) => typeof n === 'number' && Number.isFinite(n);
const minItemsMessage = (min) => `Mindestens ${min} ${min === 1 ? 'Eintrag' : 'Einträge'}.`;
const maxItemsMessage = (max, count) => `Höchstens ${max} ${max === 1 ? 'Eintrag' : 'Einträge'} (aktuell ${count}).`;

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const ENTITIES = Object.assign(Object.create(null), {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', shy: '\u00ad',
  ndash: '\u2013', mdash: '\u2014', hellip: '\u2026', thinsp: '\u2009', ensp: '\u2002', emsp: '\u2003',
  lsquo: '\u2018', rsquo: '\u2019', sbquo: '\u201a', ldquo: '\u201c', rdquo: '\u201d', bdquo: '\u201e',
  laquo: '\u00ab', raquo: '\u00bb', lsaquo: '\u2039', rsaquo: '\u203a', bull: '\u2022', middot: '\u00b7',
  copy: '\u00a9', reg: '\u00ae', trade: '\u2122', euro: '\u20ac', pound: '\u00a3', yen: '\u00a5', cent: '\u00a2',
  sect: '\u00a7', para: '\u00b6', deg: '\u00b0', plusmn: '\u00b1', times: '\u00d7', divide: '\u00f7',
  frac12: '\u00bd', frac14: '\u00bc', frac34: '\u00be', sup1: '\u00b9', sup2: '\u00b2', sup3: '\u00b3',
  iexcl: '\u00a1', iquest: '\u00bf',
  Agrave: '\u00c0', Aacute: '\u00c1', Acirc: '\u00c2', Atilde: '\u00c3', Auml: '\u00c4', Aring: '\u00c5', AElig: '\u00c6',
  Ccedil: '\u00c7', Egrave: '\u00c8', Eacute: '\u00c9', Ecirc: '\u00ca', Euml: '\u00cb',
  Igrave: '\u00cc', Iacute: '\u00cd', Icirc: '\u00ce', Iuml: '\u00cf', ETH: '\u00d0', Ntilde: '\u00d1',
  Ograve: '\u00d2', Oacute: '\u00d3', Ocirc: '\u00d4', Otilde: '\u00d5', Ouml: '\u00d6', Oslash: '\u00d8', OElig: '\u0152',
  Ugrave: '\u00d9', Uacute: '\u00da', Ucirc: '\u00db', Uuml: '\u00dc', Yacute: '\u00dd', THORN: '\u00de', szlig: '\u00df',
  agrave: '\u00e0', aacute: '\u00e1', acirc: '\u00e2', atilde: '\u00e3', auml: '\u00e4', aring: '\u00e5', aelig: '\u00e6',
  ccedil: '\u00e7', egrave: '\u00e8', eacute: '\u00e9', ecirc: '\u00ea', euml: '\u00eb',
  igrave: '\u00ec', iacute: '\u00ed', icirc: '\u00ee', iuml: '\u00ef', eth: '\u00f0', ntilde: '\u00f1',
  ograve: '\u00f2', oacute: '\u00f3', ocirc: '\u00f4', otilde: '\u00f5', ouml: '\u00f6', oslash: '\u00f8', oelig: '\u0153',
  ugrave: '\u00f9', uacute: '\u00fa', ucirc: '\u00fb', uuml: '\u00fc', yacute: '\u00fd', thorn: '\u00fe', yuml: '\u00ff', Yuml: '\u0178',
});
const decodeEntities = (s) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z][a-z0-9]*));/gi, (m, hex, dec, name) => {
  if (hex) { const cp = parseInt(hex, 16); return cp <= 0x10ffff ? String.fromCodePoint(cp) : m; }
  if (dec) { const cp = Number(dec); return cp <= 0x10ffff ? String.fromCodePoint(cp) : m; }
  return ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? m;
});

const BLOCK_CLOSE = new Set(['/p', '/h1', '/h2', '/h3', '/h4', '/h5', '/h6', '/li', '/blockquote', '/pre', '/tr', '/div']);
function renderedText(html) {
  let out = '';
  for (let i = 0; i < html.length;) {
    if (html[i] === '<') {
      const end = html.indexOf('>', i + 1);
      if (end === -1) { out += html.slice(i); break; }
      let tag = html.slice(i + 1, end).trim().toLowerCase();
      if (tag.endsWith('/')) tag = tag.slice(0, -1).trimEnd();
      if (tag === 'br' || (BLOCK_CLOSE.has(tag) && html[end + 1] === '<')) out += '\n';
      i = end + 1;
      continue;
    }
    const next = html.indexOf('<', i);
    out += next === -1 ? html.slice(i) : html.slice(i, next);
    i = next === -1 ? html.length : next;
  }
  return decodeEntities(out);
}

// Counts user-perceived characters (grapheme clusters), stripping Markdown syntax and link targets
// for richtext fields so the editor counter and `werft check` measure what people see.
export function visibleLength(value, field) {
  if (typeof value !== 'string' || !value) return 0;
  const text = field?.widget === 'richtext' ? renderedText(markdown(value)) : value;
  if (!text) return 0;
  let count = 0;
  for (const _ of segmenter.segment(text)) count++;
  return count;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|([+-])(\d{2}):(\d{2}))?$/;

function validCalendarDate(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

export function parseISODate(value, { dateOnly = false, endOfDay = false } = {}) {
  if (typeof value !== 'string') return NaN;
  const s = value.trim();
  const d = ISO_DATE.exec(s);
  if (d) {
    const [y, mo, day] = [+d[1], +d[2], +d[3]];
    if (!validCalendarDate(y, mo, day)) return NaN;
    return !dateOnly && endOfDay ? Date.UTC(y, mo - 1, day, 23, 59, 59, 999) : Date.UTC(y, mo - 1, day);
  }
  const dt = ISO_DATETIME.exec(s);
  if (!dt) return NaN;
  const [y, mo, day, hh, mm, ss, ms] = [+dt[1], +dt[2], +dt[3], +dt[4], +dt[5], +(dt[6] ?? 0), Number((dt[7] ?? '0').padEnd(3, '0'))];
  if (!validCalendarDate(y, mo, day) || hh > 23 || mm > 59 || ss > 59) return NaN;
  if (dateOnly) return Date.UTC(y, mo - 1, day);
  let offset = 0;
  if (dt[9]) {
    const oh = +dt[10], om = +dt[11];
    if (oh > 23 || om > 59) return NaN;
    offset = (dt[9] === '+' ? 1 : -1) * (oh * 60 + om) * 60000;
  }
  return Date.UTC(y, mo - 1, day, hh, mm, ss, ms) - offset;
}

// Normalizes an ISO date/datetime bound once so the picker, messages and validator share one value.
export function normalizeDateBound(bound, { dateOnly = false, endOfDay = false } = {}) {
  if (typeof bound !== 'string') return null;
  const ms = parseISODate(bound, { dateOnly, endOfDay });
  if (Number.isNaN(ms)) return null;
  const iso = dateOnly ? new Date(ms).toISOString().slice(0, 10) : new Date(ms).toISOString();
  return { iso, ms, dateOnly };
}

const fieldLimitsCache = new WeakMap();

// Compiles pattern and date/number bounds once per field definition. Invalid theme limits are
// recorded in `schemaErrors` (reported by `werft check`) and skipped during editing.
export function fieldLimits(field) {
  if (!field || typeof field !== 'object') return { pattern: null, minDate: null, maxDate: null, schemaErrors: [] };
  let cached = fieldLimitsCache.get(field);
  if (cached) return cached;
  const schemaErrors = [];
  let pattern = null;
  if (field.pattern !== undefined) {
    try {
      if (field.pattern instanceof RegExp) {
        pattern = new RegExp(field.pattern.source, field.pattern.flags.replace(/[gy]/g, ''));
      } else if (typeof field.pattern === 'string') {
        pattern = new RegExp(field.pattern);
      } else {
        schemaErrors.push(`Das Feld „${field.label || field.name}“ hat ein ungültiges Muster.`);
      }
    } catch {
      schemaErrors.push(`Das Feld „${field.label || field.name}“ hat ein ungültiges Muster („${field.pattern}“).`);
    }
  }
  let minDate = null;
  let maxDate = null;
  if (field.widget === 'datetime') {
    const dateOnly = field.type === 'date';
    if (field.min !== undefined) {
      minDate = normalizeDateBound(field.min, { dateOnly, endOfDay: false });
      if (!minDate) schemaErrors.push(`Das Feld „${field.label || field.name}“ hat ein ungültiges Mindestdatum („${field.min}“).`);
    }
    if (field.max !== undefined) {
      maxDate = normalizeDateBound(field.max, { dateOnly, endOfDay: true });
      if (!maxDate) schemaErrors.push(`Das Feld „${field.label || field.name}“ hat ein ungültiges Höchstdatum („${field.max}“).`);
    }
  } else if (field.widget === 'number') {
    if (field.min !== undefined && !finiteNumber(field.min)) schemaErrors.push(`Das Feld „${field.label || field.name}“ hat einen ungültigen Mindestwert („${field.min}“).`);
    if (field.max !== undefined && !finiteNumber(field.max)) schemaErrors.push(`Das Feld „${field.label || field.name}“ hat einen ungültigen Höchstwert („${field.max}“).`);
  }
  cached = { pattern, minDate, maxDate, schemaErrors };
  fieldLimitsCache.set(field, cached);
  return cached;
}

function checkFixedSections(value, field, path, report) {
  const seen = new Set();
  const detail = { kind: 'fixedSection', severity: 'error', field };
  let previous = -1;
  if (Array.isArray(value)) value.forEach((section, index) => {
    if (!record(section) || !Object.hasOwn(section, 'template_slot')) return;
    const slot = section.template_slot;
    const at = [...path, index];
    if (!isFixedSection(field, section)) return report(at, 'Dieser feste Abschnitt passt nicht zur Seitenvorlage.', detail);
    if (seen.has(slot)) return report(at, 'Dieser feste Abschnitt darf nur einmal vorkommen.', detail);
    if (slot === 0 && index !== 0) report(at, 'Der erste feste Abschnitt muss ganz oben stehen.', detail);
    else if (slot < previous) report(at, 'Die festen Abschnitte stehen in der falschen Reihenfolge.', detail);
    seen.add(slot);
    previous = slot;
  });
  for (const slot of field.fixed.keys()) {
    if (!seen.has(slot)) report(path, `Der feste Abschnitt aus der Vorlage fehlt (Abschnitt ${slot + 1}).`, detail);
  }
}

function checkValue(value, field, path, report, partial = false, embeds) {
  const { widget, types, typeKey = 'type' } = field;
  const required = field.required === true;
  const isList = widget === 'list' || (widget === 'relation' && field.multiple);
  const hasMinItems = isList && finiteNumber(field.minItems) && field.minItems > 0;
  const hasMaxItems = isList && finiteNumber(field.maxItems) && field.maxItems >= 0;

  if (field.templateNames && value !== undefined && !field.templateNames.includes(value)) {
    return report(path, 'Diese Seitenvorlage gibt es in diesem Design nicht.', { kind: 'unknownTemplate', severity: 'error', field });
  }
  if (field.fixed) checkFixedSections(value, field, path, report);

  if (value === undefined) {
    if (partial) return;
    if (hasMinItems) return report(path, minItemsMessage(field.minItems), { kind: 'minItems', severity: 'error', field, min: field.minItems, count: 0 });
    if (required) return report(path, 'Dieses Feld muss ausgefüllt werden.', { kind: 'required', severity: 'error', field });
    return;
  }
  if (value === null) {
    if (hasMinItems) return report(path, minItemsMessage(field.minItems), { kind: 'minItems', severity: 'error', field, min: field.minItems, count: 0 });
    if (required) return report(path, 'Dieses Feld muss ausgefüllt werden.', { kind: 'required', severity: 'error', field });
    if (partial) return;
  }
  // The editor can omit an unfinished field or save an empty string from a text input.
  if (value === '' && widget !== 'object' && widget !== 'list' && widget !== 'boolean' && !field.multiple) {
    if (required) return report(path, 'Dieses Feld muss ausgefüllt werden.', { kind: 'required', severity: 'error', field });
    return;
  }

  switch (widget) {
    case 'object':
      if (!record(value)) return report(path, 'Hier muss eine Gruppe von Feldern stehen.', { kind: 'object', severity: 'error', field });
      if (required && Object.keys(value).length === 0) {
        return report(path, 'Dieses Feld muss ausgefüllt werden.', { kind: 'required', severity: 'error', field });
      }
      return fieldsOf(value, field.fields ?? [], path, report, partial, undefined, embeds);
    case 'file':
      if (!record(value)) return report(path, 'Hier muss eine Gruppe von Feldern stehen.', { kind: 'object', severity: 'error', field });
      if (required && !String(value.src ?? '').trim()) {
        return report(path, 'Dieses Feld muss ausgefüllt werden.', { kind: 'required', severity: 'error', field });
      }
      return fieldsOf(value, FILE_FIELDS, path, report, partial, undefined, embeds);
    case 'embed': {
      if (!record(value)) return report(path, 'Hier muss eine Einbettung stehen.', { kind: 'embed', severity: 'error', field });
      for (const key of Object.keys(value)) {
        if (key !== 'provider' && key !== 'url') report([...path, key], 'Dieses Feld ist im Design nicht vorgesehen.', { kind: 'unknownField', severity: 'error' });
      }
      const provider = own(value, 'provider');
      const url = own(value, 'url');
      if (provider === undefined && url === undefined) {
        if (required) report(path, 'Dieses Feld muss ausgefüllt werden.', { kind: 'required', severity: 'error', field });
        return;
      }
      const providers = providersOf(embeds);
      if (typeof provider !== 'string' || !Object.hasOwn(providers, provider) || (Array.isArray(field.providers) && !field.providers.includes(provider))) {
        return report([...path, 'provider'], 'Dieser Anbieter ist hier nicht erlaubt.', { kind: 'embed', severity: 'error', field, controlPath: path });
      }
      if (typeof url !== 'string' || !resolveEmbed({ provider, url }, embeds, field.providers)) {
        return report([...path, 'url'], 'Diese Adresse passt nicht zu diesem Anbieter oder beginnt nicht mit https://.', { kind: 'embed', severity: 'error', field, controlPath: path });
      }
      return;
    }
    case 'list':
      if (!Array.isArray(value)) return report(path, 'Hier muss eine Liste stehen.', { kind: 'list', severity: 'error', field });
      if (hasMinItems && value.length < field.minItems) {
        report(path, minItemsMessage(field.minItems), { kind: 'minItems', severity: 'error', field, min: field.minItems, count: value.length });
      } else if (required && value.length === 0) {
        report(path, 'Dieses Feld muss ausgefüllt werden.', { kind: 'required', severity: 'error', field });
      }
      if (hasMaxItems && value.length > field.maxItems) {
        report(path, maxItemsMessage(field.maxItems, value.length), { kind: 'maxItems', severity: 'error', field, max: field.maxItems, count: value.length });
      }
      if (field.formFieldsList) {
        const seenNames = new Map();
        value.forEach((item, index) => {
          const rawName = record(item) && typeof item.name === 'string' ? item.name.trim() : '';
          if (!isAllowedFieldName(rawName)) return;
          if (!seenNames.has(rawName)) { seenNames.set(rawName, index); return; }
          const nameField = types?.find((t) => t.name === own(item, typeKey))?.fields?.find((f) => f.name === 'name') ?? field;
          report([...path, index, 'name'], `Der Feldname „${rawName}“ ist doppelt vergeben. Bitte vergeben Sie einen eindeutigen Feldnamen.`, { kind: 'duplicateFieldName', severity: 'warning', field: nameField, name: rawName });
        });
      }
      return value.forEach((item, index) => {
        const at = [...path, index];
        if (field.field) return checkValue(item, field.field, at, report, false, embeds);
        if (!record(item)) return report(at, 'Hier muss eine Gruppe von Feldern stehen.', { kind: 'object', severity: 'error', field });
        if (!types) return fieldsOf(item, field.fields ?? [], at, report, false, undefined, embeds);
        const name = own(item, typeKey);
        const type = types.find((type) => type.name === name);
        if (!type) return report([...at, typeKey], typeof name === 'string'
          ? `Den Abschnitt „${name}“ gibt es in diesem Design nicht.`
          : 'Hier fehlt der Abschnittstyp oder er ist kein Text.', { kind: 'unknownType', severity: 'error', field });
        if (!isFixedSection(field, item) && !allowsSection(field, name)) {
          report([...at, typeKey], 'Dieser Abschnitt ist hier nicht erlaubt.', { kind: 'disallowedSection', severity: 'error', field });
        }
        fieldsOf(item, type.fields ?? [], at, report, false, typeKey, embeds);
      });
    case 'relation':
      if (!field.multiple) {
        if (typeof value !== 'string') return report(path, 'Hier muss der Name eines Eintrags stehen.', { kind: 'relation', severity: 'error', field });
        if (required && !value.trim()) report(path, 'Dieses Feld muss ausgefüllt werden.', { kind: 'required', severity: 'error', field });
      } else if (!Array.isArray(value)) report(path, 'Hier muss eine Liste von Einträgen stehen.', { kind: 'relation', severity: 'error', field });
      else {
        if (hasMinItems && value.length < field.minItems) {
          report(path, minItemsMessage(field.minItems), { kind: 'minItems', severity: 'error', field, min: field.minItems, count: value.length });
        } else if (required && value.length === 0) {
          report(path, 'Dieses Feld muss ausgefüllt werden.', { kind: 'required', severity: 'error', field });
        }
        if (hasMaxItems && value.length > field.maxItems) {
          report(path, maxItemsMessage(field.maxItems, value.length), { kind: 'maxItems', severity: 'error', field, max: field.maxItems, count: value.length });
        }
        value.forEach((item, index) => {
          if (typeof item !== 'string' || !item.trim()) report([...path, index], 'Hier muss der Name eines Eintrags stehen.', { kind: 'relation', severity: 'error', field });
        });
      }
      return;
    case 'select':
      if (!field.options?.some((option) => (record(option) ? option.value : option) === value)) {
        report(path, 'Dieser Wert steht nicht zur Auswahl.', { kind: 'select', severity: 'error', field });
      }
      return;
    case 'number':
      if (!Number.isFinite(value)) return report(path, 'Hier muss eine Zahl stehen.', { kind: 'number', severity: 'error', field });
      if (finiteNumber(field.min) && value < field.min) {
        report(path, `Mindestens ${field.min}.`, { kind: 'min', severity: 'error', field, min: field.min, value });
      }
      if (finiteNumber(field.max) && value > field.max) {
        report(path, `Höchstens ${field.max}.`, { kind: 'max', severity: 'error', field, max: field.max, value });
      }
      return;
    case 'boolean':
      if (typeof value !== 'boolean') return report(path, 'Hier muss Ja oder Nein stehen.', { kind: 'boolean', severity: 'error', field });
      if (required && !value) report(path, 'Dieses Feld muss ausgefüllt werden.', { kind: 'required', severity: 'error', field });
      return;
    case 'datetime': {
      if (required && typeof value === 'string' && !value.trim()) return report(path, 'Dieses Feld muss ausgefüllt werden.', { kind: 'required', severity: 'error', field });
      const dateOnly = field.type === 'date';
      const ts = parseISODate(value, { dateOnly });
      if (Number.isNaN(ts)) return report(path, 'Hier muss ein gültiges Datum stehen.', { kind: 'date', severity: 'error', field, value });
      const { minDate, maxDate } = fieldLimits(field);
      if (minDate && ts < minDate.ms) report(path, `Frühestens ${minDate.iso}.`, { kind: 'minDate', severity: 'error', field, min: minDate.iso, ms: minDate.ms, dateOnly, value });
      if (maxDate && ts > maxDate.ms) report(path, `Spätestens ${maxDate.iso}.`, { kind: 'maxDate', severity: 'error', field, max: maxDate.iso, ms: maxDate.ms, dateOnly, value });
      return;
    }
    case 'hidden':
      return; // A theme may store any JSON value in a hidden field.
    default: {
      if (typeof value !== 'string') return report(path, 'Hier muss Text stehen.', { kind: 'string', severity: 'error', field });
      if (required && !value.trim()) return report(path, 'Dieses Feld muss ausgefüllt werden.', { kind: 'required', severity: 'error', field });
      const hasMax = finiteNumber(field.maxLength) && field.maxLength >= 0;
      const hasRec = finiteNumber(field.recommendedLength) && field.recommendedLength >= 0;
      if (hasMax || hasRec) {
        const length = visibleLength(value, field);
        if (hasMax && length > field.maxLength) {
          report(path, `Höchstens ${field.maxLength} Zeichen (aktuell ${length}).`, { kind: 'maxLength', severity: 'error', field, max: field.maxLength, length });
        } else if (hasRec && length > field.recommendedLength) {
          report(path, `Empfohlen sind höchstens ${field.recommendedLength} Zeichen (aktuell ${length}).`, { kind: 'recommendedLength', severity: 'warning', field, recommended: field.recommendedLength, length });
        }
      }
      if (field.formFieldName && value.trim() && !isAllowedFieldName(value.trim())) {
        return report(path, 'Feldnamen dürfen nicht mit „_“ beginnen oder „cf-turnstile-response“ lauten.', { kind: 'reservedFieldName', severity: 'error', field });
      }
      const { pattern } = fieldLimits(field);
      if (pattern && !pattern.test(value)) {
        report(path, field.patternHint || 'Dieser Wert passt nicht zum erwarteten Format.', { kind: 'pattern', severity: 'error', field, hint: field.patternHint });
      }
    }
  }
}

export function validateSchedule(value, field, report, path = [field.name]) {
  if (hasInvalidSchedule(value)) {
    report(path, '„Ausblenden am“ muss nach „Veröffentlichen am“ liegen.', { kind: 'scheduleOrder', severity: 'warning', field });
  }
}

function fieldsOf(value, fields, path, report, partial, typeKey, embeds) {
  if (!record(value)) return report(path, 'Hier muss eine Gruppe von Feldern stehen.', { kind: 'object', severity: 'error' });
  const known = new Map(fields.map((field) => [field.name, field]));
  for (const key of Object.keys(value)) {
    if (key !== typeKey && !known.has(key)) report([...path, key], 'Dieses Feld ist im Design nicht vorgesehen.', { kind: 'unknownField', severity: 'error' });
  }
  for (const [name, field] of known) {
    if (name === 'unpublish_date' && known.has('publish_date')) validateSchedule(value, field, report, [...path, name]);
    if (name !== typeKey) checkValue(own(value, name), field, [...path, name], report, partial, embeds);
  }
}

// Validate a single value against its field definition (shared by the editor's live feedback).
export function validateField(value, field, report, { partial = false, path = [field.name], embeds } = {}) {
  checkValue(value, field, path, report, partial, embeds);
}

// The findings the editor shows at a field and, unless they only advise, that a save must not add
// (admin/limits.js in the browser, gateway/validate.js on the server).
export const LIMIT_KINDS = new Set([
  'required', 'maxLength', 'recommendedLength', 'pattern',
  'min', 'max', 'minDate', 'maxDate', 'date', 'minItems', 'maxItems',
  'duplicateFieldName', 'reservedFieldName', 'scheduleOrder', 'embed',
]);
export const blocksSave = (detail) => LIMIT_KINDS.has(detail?.kind) && (detail.severity !== 'warning' || detail.kind === 'scheduleOrder');

// Walk stored values with their schema. Paths point to the field (or list entry) in the JSON.
// Translated site settings are a patch: objects may omit keys or remove them with null, while
// lists replace the whole list.
export function validateFields(value, fields, report, { partial = false, embeds } = {}) {
  fieldsOf(value, fields, [], report, partial, undefined, embeds);
}

function validateThemeLimits(theme, file, report) {
  const walk = (fields, path) => {
    for (const field of fields ?? []) {
      const at = [...path, field.name];
      for (const message of fieldLimits(field).schemaErrors) {
        report(file, at, message, { kind: 'invalidLimit', severity: 'error', field });
      }
      if (field.widget === 'object') walk(field.fields, at);
      else if (field.widget === 'list') {
        if (field.field) walk([field.field], at);
        else if (field.types) for (const type of field.types) walk(type.fields, [...at, type.name]);
        else walk(field.fields, at);
      }
    }
  };
  for (const [name, block] of Object.entries(theme.blocks ?? {})) walk(block.fields, ['blocks', name]);
  for (const type of postTypesOf(theme)) walk(type.fields, ['postTypes', type.name]);
  for (const taxonomy of taxonomiesOf(theme)) walk(taxonomy.fields, ['taxonomies', taxonomy.name]);
  walk(theme.settingsFields, ['settingsFields']);
  if (Array.isArray(theme.formFields)) walk(theme.formFields, ['formFields']);
  for (const problem of toolsOf(theme).problems) report(file, [], problem, { kind: 'invalidTool', severity: 'error' });
}

// Resolves a content file's path to its schema fields, language and whether it is a partial patch.
export function schemaForContent({ site, theme }) {
  const dir = site.contentDir ?? site.content ?? 'content';
  const languages = siteLanguages(site);
  const byLanguage = new Map([undefined, ...languages.slice(1)].map((lang) => {
    const { collections } = schema({ site, theme, lang });
    const root = languageDir(dir, languages, lang);
    const folders = new Map(collections.filter((c) => c.folder).map((c) => [c.folder, (value) => c.fieldsFor?.(value) ?? c.fields]));
    const files = new Map(collections.flatMap((c) => c.files ?? []).map((f) => [f.file, f.fields]));
    // The address editor owns the parent. The file loader supplies the slug from its name.
    const pageFields = folders.get(`${root}/pages`);
    folders.set(`${root}/pages`, (value) => [...pageFields(value), optional(string('parent', ''))]);
    if (!folders.has(`${root}/forms`)) folders.set(`${root}/forms`, () => formFields(theme, !!lang));
    const settings = `${root}/settings/site.json`;
    if (languages.length) files.set(settings, [...files.get(settings), SETTINGS_FIELDS.find((f) => f.name === 'lang')]);
    const menus = `${root}/settings/menus.json`;
    if (!files.has(menus)) files.set(menus, []);
    if (lang) files.delete(`${dir}/settings/redirects.json`);
    return [lang, { files, folders, settings }];
  }));

  return (path, value) => {
    if (!path.startsWith(`${dir}/`) || !path.endsWith('.json')) return null;
    const lang = languages.slice(1).find((code) => path.startsWith(`${dir}/${code}/`));
    const { files, folders, settings } = byLanguage.get(lang);
    const fields = files.get(path) ?? [...folders].find(([folder]) => path.startsWith(`${folder}/`))?.[1](value);
    return fields ? { fields, lang, partial: !!lang && path === settings } : { fields: null, lang, partial: false };
  };
}

export function validateContent({ site, theme, sources, report, now = new Date() }) {
  validateThemeLimits(theme, site.theme ?? 'theme', report);
  const dir = site.contentDir ?? site.content ?? 'content';
  const languages = siteLanguages(site);
  const privacyPages = new Set();
  for (const { path, text } of sources) {
    if (!path.startsWith(`${dir}/`) || !path.endsWith('.json')) continue;
    const rest = path.slice(dir.length + 1);
    const lang = languages.slice(1).find((code) => rest.startsWith(`${code}/`)) ?? '';
    const rel = lang ? rest.slice(lang.length + 1) : rest;
    if (rel !== 'pages/datenschutz.json' && rel !== 'pages/privacy.json') continue;
    try {
      const data = JSON.parse(text);
      if (record(data) && isPublic(data, now)) privacyPages.add(lang);
    } catch { /* reported below */ }
  }
  const resolve = schemaForContent({ site, theme });
  for (const { path, text } of sources) {
    let value;
    try { value = JSON.parse(text); } catch { /* invalid JSON has no value */ }
    const entry = resolve(path, value);
    if (!entry) continue;
    if (!entry.fields) {
      report(path, [], 'Für diese Datei gibt es im Design keine passenden Felder.', { kind: 'unknownFile', severity: 'error' });
      continue;
    }
    if (value === undefined) {
      report(path, [], 'Diese Datei enthält ungültiges JSON.', { kind: 'json', severity: 'error' });
      continue;
    }
    validateFields(value, entry.fields, (field, message, detail) => report(path, field, message, detail), { partial: entry.partial, embeds: theme.embeds });
    // A consent field needs either an explicit safe privacy_url or a published datenschutz/privacy page.
    const formList = entry.fields.find((f) => f.formFieldsList);
    if (formList && Array.isArray(value?.fields)) {
      value.fields.forEach((item, index) => {
        if (!record(item) || item.type !== 'consent') return;
        const rawUrl = typeof item.privacy_url === 'string' ? item.privacy_url.trim() : '';
        if (rawUrl) {
          if (!safeURL(rawUrl)) report(path, ['fields', index, 'privacy_url'], 'Diese Adresse ist als Link zur Datenschutzseite nicht erlaubt.', { kind: 'consentPrivacy', severity: 'error' });
        } else if (!privacyPages.has(entry.lang ?? '') && !privacyPages.has('')) {
          report(path, ['fields', index, 'privacy_url'], 'Ein Einwilligungsfeld braucht einen Link zur Datenschutzseite: wählen Sie hier eine Seite oder legen Sie eine Seite „datenschutz“ an.', { kind: 'consentPrivacy', severity: 'error' });
        }
      });
    }
  }
}
