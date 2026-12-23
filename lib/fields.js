// Builders for the admin's field definitions, so themes describe their blocks and settings briefly.
// Every builder returns a plain object { name, label, widget, … }; extra options pass straight
// through (`hint`, `default`, `required`, `maxLength`, `recommendedLength`, `pattern`,
// `patternHint`, `min`, `max`, `minItems`, `maxItems`, `summary: '{{fields.label}}'`).

const field = (widget) => (name, label, options = {}) => ({ name, label, widget, ...options });

export const string = field('string');
export const text = field('text');
export const number = field('number');
export const boolean = (name, label, options = {}) => ({ name, label, widget: 'boolean', required: false, ...options });
export const datetime = field('datetime');
// A calendar date without time. The browser shows it in the editor's locale (14.11.2026 in a German
// browser); the file stores "2026-11-14", which sorts and parses everywhere.
export const date = (name, label, options = {}) => ({ name, label, widget: 'datetime', type: 'date', ...options });
export const hidden = field('hidden');
export const markdown = field('richtext');
export const image = field('image');
export const file = field('file');
export const embed = field('embed');
export const select = (name, label, options, more = {}) => ({ name, label, widget: 'select', options, ...more });
export const object = (name, label, fields, options = {}) => ({ name, label, widget: 'object', fields, ...options });
export const list = (name, label, fields, options = {}) =>
  Array.isArray(fields) ? { name, label, widget: 'list', fields, ...options } : { name, label, widget: 'list', field: fields, ...options };
export const relation = (name, label, collection, options = {}) => ({ name, label, widget: 'relation', collection, ...options });

export const optional = (definition) => ({ ...definition, required: false });

// A post's terms of one of the theme's taxonomies (e.g. its categories), picked in the editor from
// the taxonomy's terms; stored as their slugs, ["konzerte", "lesungen"]. The field is named after
// the taxonomy unless `name` says otherwise.
export const terms = (taxonomy, label, { name = taxonomy, ...options } = {}) => ({ name, label, widget: 'relation', collection: taxonomy, multiple: true, taxonomy, required: false, ...options });

const LINK_HINT = 'Seite (z. B. kontakt.html), Anker (#anfrage) oder volle Adresse';

// Common shapes shared by many themes. A text field with `link: true` (as `url` here) is chosen in
// the editor's link dialog: a page, a document, a place on the page, a phone number, an e-mail
// address or another website. A field `new_window` beside it (`newWindow()`) keeps the dialog's
// "In neuem Fenster öffnen", offered for another website only: true, or left out; the theme then
// writes target="_blank" rel="noopener".
export const newWindow = () => hidden('new_window', 'In neuem Fenster öffnen');
export const link = (name = 'link', label = 'Link', options = {}) => object(name, label, [
  string('label', 'Text'),
  string('url', 'Adresse', { hint: LINK_HINT, link: true }),
  newWindow(),
  select('style', 'Darstellung', [{ label: 'Textlink', value: 'text' }, { label: 'Schaltfläche', value: 'button' }], { default: 'text', required: false }),
  select('arrow', 'Pfeil', [{ label: 'keiner', value: '' }, { label: '↗', value: '↗' }, { label: '→', value: '→' }], { default: '', required: false }),
], { summary: '{{fields.label}}', ...options });

// `focus` (on unless false) lets the editor mark the part of the image that must stay visible when
// the theme crops it; it is stored as "30% 70%" and ctx.img() turns it into object-position.
export const picture = (name = 'image', label = 'Bild', { caption = true, focus = true, ...options } = {}) => object(name, label, [
  image('src', 'Datei'),
  string('alt', 'Alternativtext', { hint: 'Beschreibt das Bild für Menschen, die es nicht sehen.' }),
  ...(caption ? [optional(string('caption', 'Bildunterschrift'))] : []),
  ...(focus ? [{ name: 'focus', label: 'Wichtiger Bildteil', widget: 'focus', image: 'src', required: false, hint: 'Klicken Sie auf das, was immer zu sehen sein soll, wenn die Website das Bild zuschneidet.' }] : []),
], { summary: '{{fields.alt}}', ...options });

export const seo = () => object('seo', 'Suchmaschinen (SEO)', [
  optional(string('title', 'Titel im Browser und in Suchmaschinen', { hint: 'Leer: Seitentitel' })),
  optional(text('description', 'Beschreibung für Suchmaschinen')),
  optional(image('image', 'Bild beim Teilen', { hint: 'Erscheint, wenn jemand die Seite in einem Messenger oder sozialen Netzwerk teilt. Leer: das Bild aus den Einstellungen der Website' })),
  boolean('noindex', 'Nicht von Suchmaschinen indexieren'),
], { collapsed: true, required: false });

// The days of the week as stored (Mo … So) with the schema.org day each stands for.
export const WEEKDAYS = { Mo: 'Monday', Di: 'Tuesday', Mi: 'Wednesday', Do: 'Thursday', Fr: 'Friday', Sa: 'Saturday', So: 'Sunday' };
const DAY_NAMES = { Mo: 'Montag', Di: 'Dienstag', Mi: 'Mittwoch', Do: 'Donnerstag', Fr: 'Freitag', Sa: 'Samstag', So: 'Sonntag' };
const days = Object.keys(WEEKDAYS).map((day) => ({ label: DAY_NAMES[day], value: day }));

// Site settings for search engines: who runs the site, where and when it is open. A theme adds
// `fields.organization()` to its `settingsFields`; ctx.head() writes them as structured data
// (JSON-LD) on each language's home page and on every page with other structured data, and
// ctx.organization() returns the same normalized
// details and hours for the theme. `types` replaces the kinds editors choose from with schema.org
// types (e.g. [{ label: 'Friseursalon', value: 'HairSalon' }]); other options pass through
// (`edit: 'editor'`).
// Stored as `organization`: { type, name, description, street, postal_code, city, country, phone,
// email, hours: [{ from: 'Mo', to: 'Fr', opens: '09:00', closes: '18:00' }],
// special_hours: [{ from: '2026-12-24', to: '2026-12-26', closed: true, opens, closes, note }],
// profiles: ['https://…'], service_area, price_range, latitude, longitude }.
const KINDS = [{ label: 'Geschäft, Praxis oder Lokal mit Adresse', value: 'LocalBusiness' }, { label: 'Firma, Verein oder Organisation', value: 'Organization' }];
const TIME_HINT = 'Uhrzeit wie 09:00 oder 9.30; sonst erscheint die Zeile nicht';
const SPECIAL_TIME_HINT = 'Uhrzeit wie 09:00 oder 9.30 (leer, wenn geschlossen); sonst erscheint die Zeile nicht';
export const organization = ({ label = 'Firma, Adresse und Öffnungszeiten für Suchmaschinen', types, ...options } = {}) => {
  const kinds = types?.length ? types.map((t) => (typeof t === 'string' ? { label: t, value: t } : t)) : KINDS;
  return object('organization', label, [
    select('type', 'Art', kinds, { default: kinds[0].value }),
    optional(string('name', 'Name', { hint: 'Leer: Name der Website' })),
    optional(text('description', 'Kurzbeschreibung', { hint: 'Ein bis zwei Sätze über den Betrieb für Suchmaschinen' })),
    optional(string('street', 'Straße und Hausnummer')),
    optional(string('postal_code', 'Postleitzahl')),
    optional(string('city', 'Ort')),
    optional(string('country', 'Land', { default: 'DE', hint: 'Kürzel, z. B. DE, AT oder CH' })),
    optional(string('phone', 'Telefon')),
    optional(string('email', 'E-Mail')),
    list('hours', 'Öffnungszeiten', [
      select('from', 'Von Tag', days, { default: 'Mo' }),
      optional(select('to', 'Bis Tag', days, { hint: 'Leer: nur dieser Tag' })),
      string('opens', 'Öffnet um', { hint: TIME_HINT }),
      string('closes', 'Schließt um', { hint: TIME_HINT }),
    ], { required: false, summary: '{{fields.from}} {{fields.to}} {{fields.opens}}–{{fields.closes}}' }),
    list('special_hours', 'Abweichende Öffnungszeiten', [
      date('from', 'Von Datum'),
      optional(date('to', 'Bis Datum', { hint: 'Leer: nur dieser Tag' })),
      boolean('closed', 'Geschlossen'),
      optional(string('opens', 'Öffnet um', { hint: SPECIAL_TIME_HINT })),
      optional(string('closes', 'Schließt um', { hint: SPECIAL_TIME_HINT })),
      optional(string('note', 'Hinweis', { hint: 'z. B. Betriebsferien oder Feiertag' })),
    ], { required: false, summary: '{{fields.from}} {{fields.to}} {{fields.note}}' }),
    list('profiles', 'Profile im Netz', string('url', 'Adresse', { hint: 'Volle Adresse mit https://, z. B. Google-Eintrag, Instagram oder Facebook' }), { required: false }),
    optional(string('service_area', 'Einzugsgebiet', { hint: 'Ort oder Region, in der Sie tätig sind' })),
    optional(string('price_range', 'Preisspanne', { hint: 'z. B. €, €€ oder 20–50 €' })),
    optional(string('latitude', 'Breitengrad', { hint: 'z. B. 52.5200; für Karten und Suchmaschinen, zusammen mit Längengrad' })),
    optional(string('longitude', 'Längengrad', { hint: 'z. B. 13.4050' })),
  ], { collapsed: true, required: false, structuredData: true, ...options });
};

// A temporary announcement near the top of the site (an event, holidays, a move), which editors
// switch on and off without losing its texts. A theme adds `fields.announcement()` to its
// `settingsFields` and places ctx.announcement() in its page frame; other options pass through
// (`edit: 'editor'`, `collapsed: true`). `templates` ([{ id, label }]) lets editors choose between
// looks the theme offers; the first is the default, and without it there is no choice.
// Stored as `announcement`: { enabled, template, heading, date_line, text, image: { src, alt }, link: { label,
// url, new_window } }.
export const announcement = ({ label = 'Ankündigung oben auf der Website', templates = [], ...options } = {}) => object('announcement', label, [
  boolean('enabled', 'Ankündigung anzeigen', { hint: 'Erscheint, sobald ein Titel, ein Text oder ein Bild eingetragen ist. Zum Ausblenden den Haken entfernen und speichern; der Inhalt bleibt für das nächste Mal erhalten.' }),
  ...(templates.length ? [select('template', 'Darstellung', templates.map((t) => ({ label: t.label ?? t.id, value: t.id })), { default: templates[0].id, hint: 'So sieht die Ankündigung auf der Website aus. Ohne Auswahl gilt die erste.' })] : []),
  optional(string('heading', 'Titel')),
  optional(string('date_line', 'Datum, Uhrzeit oder Ort', { hint: 'So, wie es auf der Website stehen soll, z. B. „Sonntag, 14. Juni, 15 Uhr“' })),
  optional(markdown('text', 'Kurzer Text')),
  picture('image', 'Bild oder Logo', { caption: false, focus: false, required: false }),
  object('link', 'Link', [optional(string('label', 'Text')), optional(string('url', 'Adresse', { hint: LINK_HINT, link: true })), newWindow()], { required: false }),
], { required: false, ...options });

const unpublishDate = () => optional(datetime('unpublish_date', 'Ausblenden am', { hint: 'Leer: bleibt sichtbar. Ab diesem Zeitpunkt nicht mehr auf der Website.' }));

export const status = () => [
  select('status', 'Status', [
    { label: 'Entwurf', value: 'draft' },
    { label: 'Zur Prüfung', value: 'pending' },
    { label: 'Veröffentlicht', value: 'published' },
  ], { default: 'draft' }),
  // Entered in the editor's time zone, stored in UTC: build hosts and Workers run in UTC and would
  // read a time without offset as UTC.
  optional(datetime('publish_date', 'Veröffentlichen am', { hint: 'Leer: sofort. Ein Datum in der Zukunft plant die Veröffentlichung.' })),
  unpublishDate(),
];
