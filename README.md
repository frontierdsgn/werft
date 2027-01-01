# werft

Git-based, host-independent CMS: static build, theme API, editor and auth gateway.

Status: released. Sites install tagged versions; while werft is 0.y.z, a breaking change raises y and
is listed in the [release notes](https://github.com/frontierdsgn/werft/releases).

[![gate](https://github.com/frontierdsgn/werft/actions/workflows/gate.yml/badge.svg?branch=main)](https://github.com/frontierdsgn/werft/actions/workflows/gate.yml)
[![latest release](https://img.shields.io/github/v/tag/frontierdsgn/werft?sort=semver&label=release)](https://github.com/frontierdsgn/werft/releases)
[![licence: MIT](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

## What it does

A git-based CMS core for small websites. Content lives as JSON files in the site's git repository, a
theme turns it into static HTML, and editors work in a browser admin at `/admin` with their own
logins and WordPress-style roles. The same site runs on Cloudflare Pages, on any Node server, and
(with a build host) on PHP web space such as IONOS.

The admin is werft's own editor, built for people who are not technical: plain German (or English)
labels, one clear action per place, one screen with two views of the same content.
Which existing CMSs were evaluated first: [EVALUATION.md](EVALUATION.md).

### How it fits together

```diagram
 Browser                         Host (Cloudflare Pages, Node, …)
┌──────────────────────┐        ┌──────────────────────────────────────┐
│ /admin               │  HTTP  │ gateway  /api/werft/...              │
│ werft editor:        ├───────▶│  sign-in, users, roles, scheduling,  │
│  the page, edited in │        │  file API (read, save, versions)     │
│  place, beside the   │        └──────────────────┬───────────────────┘
│  content panel       │                           │ one commit per save
└──────────────────────┘                           │
                                                   ▼
                                ┌──────────────────────────────────────┐
                                │ git: local checkout or GitHub (REST) │
                                └──────────────────┬───────────────────┘
                                                   │ push / file change
                                                   ▼
                                ┌──────────────────────────────────────┐
                                │ werft build: content + theme → HTML  │
                                └──────────────────────────────────────┘
```

- **Editor** ([admin/editor.js](admin/editor.js)): one app, one surface: the page as the theme
  renders it, edited in place, beside a content panel with the entry's fields
  ([form-view.js](admin/form-view.js)); the sidebar is a drawer. The fields come from the site's
  schema ([lib/schema.js](lib/schema.js)); page and panel share undo, saving and the unsaved state.
- **Gateway** ([gateway/core.js](gateway/core.js)): a small file API in the shape of Gitea's (tree,
  file contents, one commit for many files, history). It signs editors in with werft's own users
  (`.werft/users.json`, PBKDF2 password hashes), checks every change against the editor's role, and
  stores it through a storage driver. It and the drivers take a file path in one spelling only
  ([paths.js](gateway/paths.js)): relative, without empty, `.`, `..` or `.git` parts and without
  control characters; any other path gets 422. Updates and deletes in the file API require the
  original file's blob SHA and return 409 if it is missing or stale. The editor's media deletes can
  still send just the path. The gateway uses only the Fetch API and Web Crypto, so the same code
  runs on Node and Cloudflare.
- **Storage drivers**: [git.js](gateway/storage/git.js) commits to a local checkout;
  [github.js](gateway/storage/github.js) commits through GitHub's REST API (GraphQL for bulk reads),
  signed in as a GitHub App ([github-app.js](gateway/storage/github-app.js)) or with a token.
- **Mail drivers** ([mail.js](gateway/mail.js)): Cloudflare Email Service, Brevo and Resend through
  their HTTP APIs; [mail-smtp.js](gateway/mail-smtp.js), like git.js, needs Node and runs only in
  `werft serve` and `werft dev`. See [E-mail](#e-mail).
- **Build** ([lib/build.js](lib/build.js)): isomorphic; the CLI builds the site, and the admin uses
  the same code for its live preview, so the preview is the published page.
- **Adapters**: [node.js](adapters/node.js) (`werft dev` / `werft serve`),
  [cloudflare.js](adapters/cloudflare.js) (Pages Functions), [php/werft-publish.php](adapters/php/werft-publish.php)
  (receiver for PHP web space).

### Editor features

| WordPress | werft |
|---|---|
| Login at /admin, users, roles | Own e-mail/password logins, no GitHub account needed. Roles Administrator, Redakteur, Autor, Mitarbeiter with WordPress's rules ([roles.js](gateway/roles.js)), enforced by the gateway; a theme can open chosen site settings and menus to Redakteure and hide technical ones (see [Install](#install)). "Benutzer" in the editor for administrators; "Mein Konto" for everyone. |
| Pages and posts | Pages built from sections (the theme's blocks), plus the theme's post types (e.g. news and events), each in the sidebar, and its taxonomies (categories, tags) under "Weitere Inhalte"; a post's terms are boxes to tick (see [Post types, taxonomies and pages of listings](#post-types-taxonomies-and-pages-of-listings)). Add, delete, reorder sections. "Seite duplizieren" (at the bottom of the page’s "Details") copies a page in the language being edited as a draft under a new title and address, without its publishing date and SEO title. "Adresse ändern …" in the same tab changes its address and the page it sits below ("Unter der Seite", see [Addresses](#addresses)); administrators only, since it adds redirects: in one save the page and its translations are renamed, links in the content follow, every published page whose address changed (the page and those below it) redirects from its old address, and what still names the old address (a full URL) is listed. The sidebar shows pages below their parent page. |
| Draft, pending review, publish, schedule | Status per entry; a future publish date schedules it and an optional end date ("Ausblenden am", also on patterns and single sections) hides it again (see [Scheduling](#scheduling)). Contributors can change their own drafts and posts pending review. They are offered only "Entwurf" and "Zur Prüfung"; when the gateway refuses a change for the editor's role, the admin says so instead of "try again later". Authors and contributors start at a post they may edit, or at their account if they have none. An entry they cannot change opens read-only. |
| Visual editing, preview | One surface in the [editor](#editor): the page, rendered by the site's own theme, beside a content panel with the entry's fields; a click on a section opens it in the panel, a click on a text edits it in place, and the panel's changes show on the page at once. A post without a page of its own (no `renderPost` in the theme) is previewed marked on the page that lists it, else alone in the theme's listing section, else as a card of its fields. |
| Media library, alt text | "Bilder und Dateien" lists [images and documents](#files) with where each is used. Search by file name, alternative text and page, or filter by unused files or images without alternative text ("Ohne Alternativtext auf: …"). |
| Menus, site settings, SEO | [Menu locations](#menus) the theme declares, with editable sub-items; site settings; SEO title, description, share image and noindex per page, written into the page by [`ctx.head()`](#install). |
| Revisions | Every save is a git commit. "Frühere Versionen" under each entry compares a version with the current one by content and brings it back as an unsaved change. "Gelöschte Inhalte" (under "Weitere Inhalte", administrators and editors) lists pages, posts, patterns and forms deleted in the last 30 (on request 100) commits that changed the content, and brings one back as it was last saved, a page or post as a draft, as an unsaved change. |
| Reusable blocks | Patterns: sections shared by several pages. |
| Announcement bar, notice | A theme's [announcement](#announcement) near the top of the site (an event, holidays): the editor ticks "Ankündigung anzeigen" to show it and unticks it to hide it, its texts and image stay. |
| Forms, redirects | Form definitions edited in the admin (default field types or custom `formFields`, rendered with `ctx.formFields()` and `ctx.formHidden()` or custom markup); visitors' submissions kept in the repository and shown under "Einsendungen" (see [Form submissions](#form-submissions)); redirects such as `/alt/*` to `/neu/:splat` work in `_redirects`, `.htaccess` and the Node server. |

### Editor

In `/admin` the page appears in the site's own theme beside its editable fields. Pick a section
on the page to open its fields under "Inhalt". Choose "Details" for publishing, search
engines and earlier versions; the site's own settings are in the menu under "Website". The address identifies the entry and language (`#page:kontakt`,
`#page:kontakt/en`) whichever tab is open.

Each [editor module](admin/modules.js) declares where it appears, who can see it and whether
it needs a preview. The editor builds the drawer, search and help from the available modules.
Theme post types and taxonomies join the built-in collections automatically, and a theme can add
[tools of its own](#tools-in-the-editor). The entry's fields determine which controls appear. A tool
opened from an entry shows that entry only: "Einsendungen" on a form lists that form's messages
(`#submissions:form:anfrage`, also after a reload), with a way back to the form and to all of them.

- **The sidebar** opens with "Menü" at the top left and closes after a choice or with Escape.
  Expand one collection at a time to see its entries and add new ones. The page tree shows each
  page's status and navigation label (the text of the first menu item that leads to the page,
  with the full title as a tooltip). It puts the home page first
  and follows the menu order for linked pages. The drawer also lists each post type, "Website"
  (settings, menus, "Bilder und Dateien" with the number of files, "Einsendungen" with the number
  of submissions this browser has not shown yet, users) and "Weitere Inhalte" (patterns, forms,
  terms, redirects, deleted entries); "Mein Konto" and "Abmelden" at the bottom. Its search
  ("Suchen …", Ctrl+K) finds pages, posts, patterns and forms by their titles and texts in the
  language being edited, and media files by name, ignoring case and accents; Enter opens the first
  match and clears the search. Escape clears a search, then closes the drawer. An address opened
  in the same tab switches to that entry and language after confirmation if there are unsaved changes.
- **The page**: a click on a section selects it and opens its fields at the top of the panel, the
  only section open there, lit up briefly; its tool bar ("Abschnitt bearbeiten", "Nach oben",
  "Nach unten", "Duplizieren", "Entfernen", the words as tooltips) and "+ Abschnitt" on both edges
  change the layout, which follows the theme (no free positioning or resizing). "Abschnitt
  bearbeiten" does the same, closes an image's or a text's own panel over the fields and puts the
  keyboard on the section in the panel. A click on a text edits it in place, with a small bar
  naming the field ("Fertig" ends it; rich text also gets bold, italic, links, headings and
  lists); a field's maximum length holds there too, and an emptied text keeps its place with the
  field's name. A click on an image opens the image picker with upload; texts that cannot be edited in place (a
  link address, a value the theme turns into a class or an anchor) open in the panel. A link to
  another page of the site opens that page (Ctrl+click on a link that is also a text to edit).
  "Desktop" draws the page 1200 px wide, scaled down to the room; "Mobil" at 390 px.
- **The panel** opens on "Inhalt" with the title, main fields and sections. Each section has
  a ⋯ menu to move, duplicate or remove it. "Abschnitt hinzufügen" shows the theme's blocks and
  patterns with thumbnails, filled with an example from the site in the language being edited (from
  another language, which the card names, where it has none). "Details" holds the publishing status, dates under "Zeitplan",
  the page address, SEO and earlier versions where available. Click the status in the top bar
  to jump to "Sichtbarkeit" and choose Entwurf, Zur Prüfung or Veröffentlicht. A ribbon above
  the page marks drafts and pages under review. Site settings, menus, redirects, images,
  submissions, users and the account use the full width. Every removal asks first and the
  message afterwards offers "Rückgängig".
- **Saving**: a pill counts the unsaved changes ("2 Änderungen") and lists them, with "Alle
  Änderungen verwerfen …". Each entry in the list opens it, and below it the changed places are
  named with the fields' labels ("Abschnitte › 2. Text › Überschrift", "Hinzugefügt: …",
  "Entfernt: …", "Verschoben: …") and lead there; "Vorher / Nachher" shows the old and the new value
  of each, removed words struck through and new ones underlined. New and deleted entries are listed
  without details. Until the save, changed texts, list entries and sections carry a bar on the page,
  "geändert" under the pointer; changed fields a bar in the panel; changed pages a dot in the
  sidebar. "Speichern (2)" (Ctrl+S) writes every changed file and upload in one
  commit, then the state beside it goes "Wird gespeichert …", "Wird veröffentlicht …", "Online seit
  14:32", and the message names the entries (see [Whether a save is online](#whether-a-save-is-online)).
- **Two people at once**: a save goes through when someone else changed other entries meanwhile.
  When they changed the same one, nothing is saved and a dialog offers "Zusammenführen": what only
  one side changed is kept from both, places both changed keep your version and are named. The
  result is an unsaved change to look over. "Meine Änderungen verwerfen" takes their version of
  these entries, "Später" changes nothing; after a reload the editor offers your local draft.
- **Changes for later**: "Für später sichern" beside "Speichern" (on a phone in the list of
  changes) keeps the changes to a published page or post without visitors seeing them, for everyone
  who may change it (authors see their own). The entry shows its live version again with a note:
  "Weiterbearbeiten" makes them unsaved changes, together with what was published since,
  "Unterschiede" compares, "Verwerfen …" drops them. "Speichern" publishes them like any other
  change. Each entry has one such version; another person's is replaced only after asking. New
  images in it go into "Bilder und Dateien" at once. The address of a page can be changed once they
  are published or dropped. They are stored on the branch `werft-sessions` ([Personal data](#personal-data)),
  so no build contains them; a [preview link](#preview-links) shows the entry as saved, without them.
- **On a phone** (up to 700 px wide): the sidebar is the first screen, a full-screen list; an entry
  with a preview has "Inhalt", "Details", "Vorschau" and "Speichern" at the bottom, and its status
  and whether everything is saved below its title.
  Touch targets are at least 44 px. Image pickers and the media library offer camera upload
  ("Foto aufnehmen …").
  "Vorschau" shows the page; a tapped section opens in "Inhalt". Texts are edited in the panel there.
- The graphite background frames the page. A light toolbar and panel use 14 px system type
  and teal for the selected tab and primary action. Undo, redo and device controls sit below
  the preview on larger screens.
- Links: "Link" in the bar of rich text, and "Link auswählen …" beside the address of a link field
  (`fields.link()`, menu items, a theme's own text field with `link: true`), open a dialog that
  chooses where the link leads, by keyboard too: a page or post in the language of the entry being
  edited (searched by title; posts of post types with pages), a document from "Bilder und Dateien",
  a place on the page shown (an element with an `id`), a phone number, an e-mail address or another
  website. It stores what the build already resolves: a page or post as a link in the content
  names it from where the entry is read ([Addresses](#addresses): `kontakt.html`, the post type's
  `url` such as `termine/fest.html`, `../kontakt.html` on a post's page, a post's address in folder
  form relative to the entry's page), a document as its site path (`assets/files/preise.pdf`; a
  theme writes it outside Markdown with `ctx.url()`), `#anfrage`, `tel:+49301234567` (spaces,
  separators and `(0)` dropped, `00` as `+`), `mailto:info@beispiel.de` and `https://…`
  (`www.beispiel.de` gets `https://`; `javascript:` and every other scheme are refused). "In neuem
  Fenster öffnen", for another website only, writes the link in rich text as `<a …
  target="_blank" rel="noopener">`, and in a link field or menu item stores `new_window: true`
  beside the address (`fields.newWindow()`, part of `fields.link()`), which the theme renders as
  `target="_blank" rel="noopener"`. A field's address can still be typed; an unchanged safe address
  (`kontakt/`) stays as it is.
- Undo and redo below the page (Ctrl+Z, Ctrl+Shift+Z or Ctrl+Y) cover the page and the panel.
  Ctrl+Z immediately after adding a section removes it. In the section list, moving or removing
  a section returns focus to the ⋯ menu. Tab reaches sections and images on the page, and Enter
  or Space opens their fields. "Benutzer" (administrators only) changes users at once, without
  "Speichern".
- Undoing an upload from a field excludes the file from the next save if nothing uses it.
  Uploads from "Bilder und Dateien" can be saved on their own.
- "Mein Konto" (every role): one's own name, the [admin's language](#the-admins-language), one's
  own password (with the current one; wrong guesses count against the session like
  [sign-in](#sign-in) attempts, 5 then a growing wait; the other devices are then signed out) and
  "Überall abmelden". The gateway takes only the name, the language and the password there, only
  for the signed-in user, and refuses a session the change has ended.
- Unsaved changes are also kept in the browser (its local storage, per user, site and branch), so
  a closed tab or a crash does not lose them. When the admin opens again on that browser, it offers
  "Wiederherstellen", "Verwerfen" or "Später" and names entries someone saved since; restoring
  replaces those with the kept changes, as unsaved changes. New uploads too large for the browser's
  storage are not kept, and the message says so. "Abmelden" asks before discarding them from the browser.

How the editor finds the content on the page ([visual-map.js](admin/visual-map.js)): it renders
the page a second time with each text wrapped in invisible private-use markers and keeps a marker
only where the page without markers is unchanged, so a value the theme compares or slugifies is
never marked (nor an empty text whose element the theme leaves out). Themes need nothing extra. Theme scripts do not run in the editor (e.g. a mobile menu
shows open).

### Help in the editor

“Hilfe” (“Help”) at the top right opens a drawer beside the work with short guides in the admin's
language, German or English. Guides for creating pages, adding posts and changing images appear
when those tools are available. On the first visit (per account and site in the current browser) a
card above the content shows three steps until "Verstanden".

To show who can help with the site, add `support` to `werft.config.js`:

```js
support: {
  name: 'Website team',
  email: 'help@example.org',
  phone: '+49 30 123456',
  url: 'https://example.org/contact',
  hours: 'Monday to Friday, 9 am to 5 pm',
},
```

All five fields are optional strings. Email, phone and an HTTP(S) website address appear as links.
With no contact details, Help shows the guides alone. The editor's configuration is served to
browsers, so use contact details that can be public.

A theme may add `help: [{ title: 'Edit the opening hours', text: 'Open the Opening hours section and choose a day.' }]`
to its export. Entries follow the built-in guides. The title and text are plain strings and appear
as written, like the site's contact details.

### Tools in the editor

A theme can add tools to the editor beside werft's own ("Einsendungen", "Bilder und Dateien"),
without a change to werft. This one lists the pages without a description for search engines and
lets people fill it in:

```js
tools: [
  {
    id: 'beschreibungen', label: 'Beschreibungen', hint: 'Seiten ohne Text für Suchmaschinen', icon: 'search', relatedTo: ['pages'],
    render(root, { el, button, entry, entries, update, open }) {
      const pages = (entry ? [entry] : entries('pages')).filter((page) => page.canEdit && !page.data.seo?.description);
      const row = (page) => {
        const text = el('input', { type: 'text', ariaLabel: `Beschreibung für ${page.title}` });
        const take = () => update(page, (data) => { data.seo = { ...data.seo, description: text.value.trim() }; });
        return el('li', {}, button(page.title, null, () => open(page), 've-link'), text, button('Übernehmen', `Beschreibung für ${page.title} übernehmen`, take));
      };
      root.append(pages.length ? el('ul', {}, ...pages.map(row)) : el('p', {}, 'Hier fehlt keine Beschreibung.'));
    },
  },
],
```

- `id` (lower-case letters, digits, hyphens) names it in the address (`#tool.beschreibungen`),
  `label` and `hint` in the menu; `icon` is one of [icons.js](admin/icons.js), else a wrench.
- `group`: `'more'` ("Weitere Inhalte", default) or `'site'` ("Website").
- `roles` says who gets it (default `['administrator', 'editor']`). This only hides it: what a tool
  changes goes through the same checks as every other edit, in the editor and in the gateway.
- `relatedTo` names collections (`'pages'`, `'patterns'`, `'forms'`, a post type, a taxonomy) whose
  entries offer the tool above their fields. Opened there, `tool.entry` is that entry
  (`#tool.beschreibungen:page:index`).
- `render(root, tool)` draws into `root`, may be async, and is called again after each change.
  A mistake in it shows a message in its place; the rest of the editor goes on.

`tool` offers:

| | |
|---|---|
| `entry` | The entry it was opened from, or `null`. |
| `entries(collection)` | The entries in the language being edited: `{ collection, slug, title, canEdit, data }`. `data` is a copy. |
| `update(entry, (data) => { … })` | Changes an entry as one unsaved change with undo, saved with "Speichern". `false` when it is gone or the user may not change it. |
| `open(entry)` | Opens an entry in the editor. |
| `el(tag, props, ...children)`, `button(text, title, onClick, className)` | Elements in the editor's look. |
| `toast(text, { error })`, `confirm(title, text, yes)` | A message, and a question answered with `true` or `false`. |
| `language`, `locale`, `signal` | The language being edited, the admin's language, and an `AbortSignal` that ends when the tool is left. |

A tool is part of the theme and runs in the browser of everyone who opens it, so add only code you
trust, as for the rest of the theme. It gets no access to the session, and the gateway never runs it.
`werft check` names mistakes in the declaration.

### Whether a save is online

After "Speichern" ("Wird gespeichert …" while the commit is made) the top bar says, beside "Alles
gespeichert", whether that save is on the website, while an entry of that save is open; when it is
online, a message names what was saved; when it stops, a banner above the page stays, names what was
saved, says that it stays saved and which state the website shows, and offers "Noch einmal prüfen"
(asks again, e.g. once the cause is fixed):

| Text | State (`/api/werft/live`) | Means |
|---|---|---|
| "Online seit 14:32" | `online` | the build the host serves contains the save (the time that build was made) |
| "Wird veröffentlicht …" | `publishing` | a build that contains it is under way |
| "Nicht veröffentlicht" | `stopped` | that build failed; the message says whether the check found an error, the website could not be built or could not be transferred, and that the change stays saved |
| "Noch nicht online" | `waiting` | not online yet, and the host cannot tell whether it is under way or stopped |
| nothing | `unknown` | the live build does not name its commit (built without git or by an older werft), and no run is under way or failed |

The editor asks after a save, 3, 6 and 12 seconds later and then every 15 seconds, until the save
is online or stopped, for at most 15 minutes; and once more whenever its tab comes back into view.
It does not ask while the tab is hidden or while the editor is merely open. It keeps asking on
`unknown`: the first build that names its commit may be the one the save started. The build writes the
commit it was made from into `_werft/build.json` (`commit`: the checkout's `HEAD`, else
`GITHUB_SHA`), and the gateway compares it with the save and the branch head. Per host:

- **Cloudflare Pages deployed by the site's workflow**: the live build is the deployment's
  `_werft/build.json`. With `WERFT_DEPLOY_WORKFLOW` set, the gateway reads that workflow's runs on
  the production branch, without those of pull requests (needs "Actions: Read", which the
  scheduling permission includes): while the save is not live, a run of the branch head that is
  queued or running (or not created yet, up to 2 minutes after the commit) is `publishing`, a
  failed one `stopped`, with the first failed job and step (`deploy` is "could not be
  transferred", any other job "the check found an error"), unless the save's own run is still
  going (it deploys when it was the newest commit as its deploy began); a run of the live commit
  that is still running or failed without one that passed counts the same way. Without
  `WERFT_DEPLOY_WORKFLOW` a save that is not live is `waiting`. A check costs three GitHub
  requests (one more for a failed run, for the save's own run and to compare with an older live
  build).
- **`werft serve` and `werft dev`**: the live build is the server's own; `publishing` while it
  rebuilds, `stopped` when the last build failed (the server's log says why). `werft serve` runs
  no `werft check`.
- **PHP web space**: the build host's state counts; the gateway does not contact the web space.
  With Cloudflare Pages as the build host, set `WERFT_PUBLISH_URL` in the Pages project too (a
  variable, the same address as in the `production` environment): `werft publish` uploads after
  the Pages deploy in the same `deploy` job, so a save is `online` only once that run passed, a
  failed `werft publish` is `stopped` ("could not be transferred"), and without
  `WERFT_DEPLOY_WORKFLOW`, or when its runs cannot be read, the save is `waiting`, never `online`
  from the Pages deployment alone. The published `_werft/build.json` names the commit that is on
  the web space. Without the variable the editor shows the Pages deployment's state, which comes
  before the upload. Built and published from the owner's computer, the editor shows that
  computer's `werft dev` build; whether `werft publish` ran after it, it cannot see.

`GET /api/werft/live?commit=<sha>` (any signed-in user; without `commit`, the branch head) answers
`{ state, live: { commit, built_at }, head, since, reason: { kind, job, step, url } }`, `since`
only when online, `reason` only when stopped (`kind`: `check`, `deploy`, `build` or null; `job`,
`step` and the run's `url` from GitHub Actions).

With [e-mail](#e-mail) set up, the gateway also sends "Ihre Änderung ist noch nicht online" once per
stopped commit (and once when a scheduled entry stays due because its rebuild stopped) to the site's
administrators and any comma-separated addresses in `WERFT_ALERT_TO`, with the reason above and a
link to the editor (in the first recipient user's admin language, else the site's first language,
else German). It checks on `/api/werft/live` and `/api/werft/tick`, records what was reported in
`.werft/alerts.json` on `werft-sessions` before sending so concurrent ticks or isolates never send
twice, and logs a failed send without failing the request. Without an e-mail driver nothing is sent.

### The admin's language

The admin speaks German (the default) or English, whatever language the site's content is in (see
[Languages](#languages) for that). Each user picks it under "Mein Konto" ("Sprache der Redaktion");
it is kept with the user in `.werft/users.json` (`"locale": "en"`). Without a choice the admin
follows the browser's languages, and German where none of them is offered. The sign-in page uses
the last choice made on that browser, else the browser's language. A text missing in English shows
in German.

- What the admin says comes from [admin/locales/](admin/locales/) ([de.js](admin/locales/de.js),
  [en.js](admin/locales/en.js)); code shows a text with `t('key', values)` from
  [i18n.js](admin/i18n.js), and the page's static texts carry `data-t` attributes. werft's own field
  labels, hints and choices (from [lib/schema.js](lib/schema.js) and [lib/fields.js](lib/fields.js))
  are translated by their German text (`fields` in `en.js`). A theme's labels, blocks and post type
  names are the theme's and show as the theme writes them, unless a label is one of werft's own
  ("Titel", "Bild").
- The gateway's messages ([gateway/messages.js](gateway/messages.js)) follow the language the admin
  sends as `Accept-Language`. E-mail to an editor (a new password, a form's notice to a recipient who
  is a user) goes out in that user's language (one notice, in the first such recipient's); a notice
  to others in the site's first language where werft has it, else German. What visitors see (form replies, confirmations) is the site's,
  see [Form submissions](#form-submissions). Commit messages stay German.
- A new text gets a key in every locale; [test/locales.test.js](test/locales.test.js) fails on a key
  without a German text, a text no code uses, a locale or the gateway lacking a key, and a werft
  field label without its English text.

## Install

Start a new site from a working skeleton:

```sh
npx @phaseonebig/werft init [dir] [--project <name>]
cd <dir> && npm install && npm run gate
```

`werft init` creates `package.json`, `werft.config.js`, `.gitignore`, a minimal theme (using
`ctx.head()`, `ctx.asset()`, `ctx.img()`, `ctx.menu()`, `fields.organization()` and a gateway
form), starter content (home, contact and 404 pages, form, menu and settings), the Cloudflare Pages
function (`functions/api/werft/[[path]].js`) and `.github/workflows/gate.yml`. When run
interactively without `--project`, it asks for the Cloudflare Pages project name; it never
overwrites an existing file and prints the remaining manual steps. Deploying with Wrangler needs
Node 22.12 or newer.

werft is installed per site, from npm (the package `@phaseonebig/werft`) or from a git tag. A
site is a repository with a `werft.config.js`, a theme and a `content/` folder. The steps below
show every part.

1. **package.json**: depend on a werft version under the name `werft`, so the theme imports
   `werft` and `werft/node` either way, and add the scripts. From npm, as an alias:
   <!-- x-release-please-start-version -->
   ```json
   { "type": "module", "scripts": { "build": "werft build", "dev": "werft dev" },
     "dependencies": { "werft": "npm:@phaseonebig/werft@^0.13.0" } }
   ```
   or from the git tag: `"werft": "github:frontierdsgn/werft#v0.13.0"`.
   <!-- x-release-please-end -->
   While werft is 0.y.z, `^0.y.z` takes the patch releases of that minor (security fixes) and no
   breaking change. A new werft version is a new tag and npm version (see
   [Releasing](#releasing)); sites in the frontierdsgn organization are moved to it with
   `npm run update-sites`. Any other site moves with
   `npm install werft@npm:@phaseonebig/werft@^X.Y.Z` or
   `npm install werft@github:frontierdsgn/werft#vX.Y.Z`, which updates `package.json` and
   `package-lock.json`. Keep the `werft@`: without it npm adds a second dependency
   `@phaseonebig/werft`, and a plain `npm install` keeps the git commit in the lockfile. How
   security fixes reach a site, with a Dependabot or Renovate configuration:
   [SECURITY.md](SECURITY.md). To try an unreleased werft in a site, depend on a local checkout with
   `"werft": "file:../werft"` and add `install-links=true` to the site's `.npmrc`: npm then
   installs a copy of werft with its own dependencies. After changing werft, reinstall it in the
   site: `rm -rf node_modules/werft && npm install`.
2. **werft.config.js**:
   ```js
   export default {
     name: 'Firmenname',
     theme: './theme/index.js',
     content: 'content',            // content directory
     mediaDirs: ['assets/img'],     // the first one receives uploads
     output: '_site',
     base: '',                      // set when the site is served below a path, e.g. 'salon'
     passthrough: [{ from: '.', paths: ['alt'] }], // copied unchanged into the output
     languages: ['de', 'en'],       // optional, the first is the default; see Languages
     images: { maxSize: 2560, widths: [480, 960, 1600], formats: ['webp'] }, // optional; see Images
     twoFactor: true,               // optional: administrators must use two-factor sign-in (or a list of roles)
     urls: 'html',                  // optional: werft 0.6's addresses (kontakt.html); see Addresses
     https: true,                   // optional: http:// to https:// and HSTS; see HTTPS and security headers
     headers: { 'X-Content-Type-Options': 'nosniff' }, // optional, the same section
     turnstileSiteKey: '0x4AAA…',   // optional: Cloudflare Turnstile site key for ctx.formHidden()
   };
   ```
3. **Theme** (`theme/index.js`), a plain object:
   - `blocks`: `{ type: { label, fields, render(section, ctx) } }`. Fields come from `werft`'s
     `fields` helpers (`string`, `text`, `markdown`, `picture`, `link`, `list`, `object`, …); `render`
     returns `ctx.html\`…\`` and escapes by default.
     Wrap interpolated attribute values in single or double quotes. The helper escapes
     apostrophes as `&#39;` and replaces unsafe interpolated URL values with `#`.
     Any field can declare content limits in its options: `required: true` (must be filled in),
     `maxLength` (hard character limit, counting visible grapheme clusters and rendered text for
     `markdown` fields), `recommendedLength` (soft character limit that only warns),
     `pattern` (a regular expression string or `RegExp`) with a plain-language `patternHint`,
     `min`/`max` for `number`, `date` and `datetime` fields (ISO strings, UTC for `datetime`), and
     `minItems`/`maxItems` for `list` (and multi-select `relation`) fields.
     The editor shows character and item counts while typing (on the page a text stops at its
     `maxLength`), marks violations and blocks saving with one message naming the entry and field (`recommendedLength` only warns and does
     not block saving); existing content that breaks a new limit still opens in the editor and saves
     once fixed. `werft check` enforces the same rules before deploy. The gateway refuses a save that
     adds a violation or is not valid JSON, whatever the client; an entry that broke a rule before can
     be repaired bit by bit.
   - `renderPage(page, ctx)`: the page frame around `ctx.blocks(page.sections)`. Render sections
     through `ctx.blocks()` (and check block types with `ctx.uses()`), which omit expired sections
     and patterns.
   - Optional: [`templates`](#page-templates-and-section-rules), [`help`](#help-in-the-editor), [`tools`](#tools-in-the-editor), [`menus`](#menus), `settingsFields`, `formFields`, `postType`
     (`{ name, label, singular, fields, date }`), `staticDir` (CSS, JS, fonts copied as they are; a link
     is copied as what it leads to, a broken one is skipped and named).
   - Site settings and menus are the administrators'. A theme can replace a built-in site setting
     by declaring a field with the same name in `settingsFields`, such as `title`. A field or group in `settingsFields`
     (`fields.string('phone', 'Telefon', { edit: 'editor' })`, `fields.organization({ edit: 'editor' })`)
     and a menu location (`menus: { main: { label: 'Hauptmenü', edit: 'editor' } }`) with
     `edit: 'editor'` can be changed by editors (Redakteure) too, with everything inside it; a group
     without it opens only its fields that have it. `show: 'administrator'` keeps a field (and
     everything inside it) for administrators and hides it from everyone else, also inside an
     opened group, e.g. for a tracking code only the maintainer sets. Editors find what is opened
     to them under "Website" in the menu ("Website-Einstellungen", "Menüs") and on the page; nothing else of the
     settings, no redirects and no users. The gateway compares an editor's save of
     `settings/site.json` or `settings/menus.json` (in any language) with the file before, key by
     key, and refuses it if it changes anything not opened (werft's own settings such as the site's
     name, keys the theme does not declare, a list's entries unless the whole list is opened), or
     deletes or renames the file, naming the field ("Nur Administratoren dürfen „Code“ ändern.").
     Hidden values are not secret: editors can still read the file.
     `date` names the post field that orders posts (default `publish_date`); declare it with
     `fields.date(name, label)`, which stores an ISO date (`2026-11-14`) and shows it in the
     editor's locale (14.11.2026 in a German browser). Older files with "14.11.2026" are read too.
     Once the site setting `url` is set, the build writes `feed.xml` (RSS 2.0, `en/feed.xml` for a
     language with posts of its own) with the 20 newest published posts by their publish date
     (else the date field), leaving out noindex posts: title, link to the post's page (to the home
     page without `renderPost`), date and the text `postType.feed.description(post, ctx)` returns
     (with the post's `ctx` as in `renderPost`; default: the post's SEO description), shown as
     plain text. `postType.feed.title` (text, or
     a function of the language) replaces the title "<site name>: <post type label>". A site set
     to "Nicht indexieren" or without public posts gets no feed. The build's `feed.xml` replaces a
     file of that name from the theme; a theme with its own feed sets `feed: false`, which also
     leaves out the link. Several post types: `postTypes: [ … ]` instead, see
     [Post types, taxonomies and pages of listings](#post-types-taxonomies-and-pages-of-listings);
     the feed lists the first.
   - `ctx` offers `settings`, `menu(id)`, `image(src)` (with width and height), `img(image, options)`
     (a responsive `<img>`, see [Images](#images)), `file(value)` (see [Files](#files)),
     `embed(value, options)` (see [Embeds](#embeds)), `posts()`, `form(slug)`,
     `formFields(form)`, `formHidden(form)` (see [Form submissions](#form-submissions)),
     `organization()`, `announcement()` (see [Announcement](#announcement)), `md()`, `inline()`. `posts()` returns the published posts newest first by their date, posts
     without a date last by slug; `posts({ slugs })` returns the named posts in that order, and
     `limit` cuts the list. The admin lists posts newest first too. `posts({ type })` lists another
     post type, `posts({ taxonomy, term })` only the posts with that term; `postUrl(post)` leads to a
     post of any type (`postUrl(post, type)` for a post the theme copied), `terms(taxonomy, post)` and `paginate(items)` see below.
   - For [languages](#languages), `ctx` (inside `renderPage`, `renderPost` and block renders) also
     offers `lang` (the entry's language; without `languages` the site setting `lang`, else `'de'`),
     `languages` (the configured list, `[]` without the option), `url(path)`, `asset(path)` and
     `translations`.
     `url(path)` turns a path relative to the site's root (`assets/css/site.css`, a media file
     from the content, `en/kontakt.html`, `''` for the home page) into an address that works from
     the page being rendered (`../assets/css/site.css` on `kontakt/` or `en/` pages, unchanged on
     the home page); a page named as in the content (`kontakt.html`, `en/kontakt.html`) becomes its
     [address](#addresses) (`../kontakt/`). Addresses with a scheme or starting with `/`, `#` or `?`
     stay as they are. Every page but the home page lies in a folder of its own, so a theme builds
     every path to its assets and to media files outside Markdown with `url()` (or `asset()`,
     `img()`). `asset(path)` is `url(path)` with a hash
     of the file's content for a stylesheet or script (`.css`, `.js`, `.mjs`) in the theme's
     `staticDir` (`assets/css/site.css?v=3f2a…`), so a visitor's browser does not keep an old copy
     after the file changed. The path is written as the file's path inside `staticDir` (no `./`
     or `/` in front; files below a symbolically linked folder get no hash). Only the build adds
     the hash (not the editor's preview), and only to the address given to `asset()`: files a
     stylesheet or script names itself (fonts in `url()`, `@import`, a module's `import`) keep
     their addresses. A JavaScript module that other modules import is best loaded with `url()`,
     or the browser runs it twice. `translations` is one item per language,
     `{ lang, url, current, exists }`: `url` leads to the entry in that language if it is
     published (`exists`), else to that language's home page, and is ready for an `href`.
   - `search: true` adds [site search](#site-search); `ctx.search()` then renders the search box.
   - `ctx.head(options)` (inside `renderPage` and `renderPost`) writes the tags for `<head>`:
     `<title>` (the SEO title, else the entry's title, with the setting `title_suffix`; the site's
     name for an untitled entry), the description, `robots` noindex (the page's or the site's),
     Open Graph (`og:*`) and `twitter:card` for link previews. The canonical address, `og:url`, a
     share image given as a media path and, for a site in several languages, `hreflang` links to
     the entry's published and indexed versions (with `x-default` for the default language) need
     the default language's site setting `url`, the address of the home page (with the base path,
     e.g. `https://example.org/salon/`). The share image is the page's SEO image, else the site
     setting `share_image`; with width and height when it is a media file. `options`
     (`{ title, description, image, type }`) replace what the entry gives; `image` is a media
     path, an `https://` address or a `fields.picture()` value (its `alt` becomes `og:image:alt`),
     e.g. `ctx.head({ description: post.teaser, image: post.image })` in `renderPost` (a post has
     SEO fields only if its type adds `fields.seo()`). It links the language's feed of posts
     (see `postType` above). With the site setting `icon` ("Symbol der Website (Favicon)", set in
     the default language and used for all), it also writes
     `<link rel="icon">` (with its type, and its size for a PNG, JPEG, GIF or WebP),
     `apple-touch-icon` (for a PNG or JPEG) and `<link rel="manifest">` for
     `manifest.webmanifest`, which the build then writes at the site's root; the icon is used as
     uploaded, so a square PNG of 512 × 512 pixels serves every place. A theme with its own icon
     tags or `manifest.webmanifest` leaves the setting empty, since the build's manifest replaces
     a file of that name. The theme keeps
     writing `<meta charset>`, the viewport and its assets.
   - Structured data: with `fields.organization()` in `settingsFields`, the site settings get
     "Firma, Adresse und Öffnungszeiten für Suchmaschinen" (kind, name, short description, address,
     phone, e-mail, opening hours, special opening hours, web profiles, service area, price range
     and coordinates), and `ctx.head()` writes them on each language's home page as JSON-LD
     (schema.org `LocalBusiness` or `Organization`, with the site's address, icon and share
     image), which search engines read for their results. Nothing is written while the group
     holds no more than its defaults; the address only with a street or a city, and `geo`
     (`GeoCoordinates`) only with both latitude and longitude (decimal dot or comma). A language's
     settings can change single values (another city, other hours). `organization({ types })`
     offers schema.org types of the theme's choice instead, e.g.
     `[{ label: 'Friseursalon', value: 'HairSalon' }]` (or plain names like `'HairSalon'`). Stored as `organization: { type, name,
     description, street, postal_code, city, country, phone, email, hours: [{ from: 'Mo', to: 'Fr', opens:
     '09:00', closes: '18:00' }], special_hours: [{ from: '2026-12-24', to: '2026-12-26', closed: true, opens, closes, note }],
     profiles: ['https://…'], service_area, price_range, latitude, longitude }` (days `Mo` … `So`, `to` empty for a single day; times like
     `09:00` or `9.30`, `24:00` for midnight; a line werft cannot read is left out); `fields.WEEKDAYS` maps the days to schema.org's.
     `special_hours` becomes `specialOpeningHoursSpecification` (past entries are dropped by the
     build; closed days are written with `00:00`–`00:00`, optional `note` as `description`).
     `profiles` becomes `sameAs` (only `http://` and `https://` URLs), `service_area` becomes
     `areaServed`, and `price_range` becomes `priceRange`. `ctx.organization()` returns the
     normalized details (`null` while empty) with `hours` and active/upcoming `specialHours` — the
     same data the JSON-LD gets — so a theme renders visible hours from that exact data. Because a
     page is built at save time, a theme that wants to show today's state (e.g. "heute
     geschlossen") must work it out in the visitor's browser from that data.
   - Structured data of posts and blocks: `postType.structuredData` names the schema.org type of
     a post type's posts, and `ctx.head()` on a post's page writes the post as that type:
     `'BlogPosting'`, `'NewsArticle'` or `'Article'` get `headline` (the title), `datePublished`
     (`publish_date`, else the type's `date` field) and `publisher` (the organization);
     `'Event'` gets `name` and `startDate` (the type's `date` field, never `publish_date`);
     `'Service'` gets `name` and `provider` (the organization); any other type gets `name`. Each
     also gets `url`, `description` and `image` as `ctx.head()` writes them (the description and
     image passed to it, else the SEO fields, else for the image the post's `image` field; no
     share image of the site), which need the site setting `url`. werft takes only what the
     post holds, so a property the content lacks stays out. `{ type: 'Event', map: (post, ctx) =>
     ({ … }) }` lays what `map` returns over these (with the post's `ctx`; a key set to
     `undefined` removes one), e.g.
     `map: (post) => ({ endDate: post.end, location: post.place ? { '@type': 'Place', name: post.place, address: post.address } : undefined })`.
     A post type without a page of its own (no `url`) writes none. A block adds its own with
     `structuredData(section, ctx)` beside `render`, returning a schema.org node, a list of nodes
     or nothing, for each of its sections `ctx.blocks()` shows on the page, e.g. an FAQ block:
     `structuredData: (s) => ({ '@type': 'FAQPage', mainEntity: s.items.map((i) => ({ '@type': 'Question', name: i.question, acceptedAnswer: { '@type': 'Answer', text: i.answer } })) })`;
     several `FAQPage` nodes on one page become one. `ctx.head()` writes all of a page's nodes
     and the organization (`fields.organization()`, then on every page that has nodes) in one
     JSON-LD graph; a page without any writes none, as before. Nothing depends on the day of the
     build: a past event keeps its node. `werft check` warns where Google's required properties
     are missing (rule `structured-data`).
4. **Content**: `content/pages/<slug>.json` (`index` is the home page; addresses: see
   [Addresses](#addresses)), `content/patterns/`,
   `content/forms/` (see [Form submissions](#form-submissions)), `content/<post type>/`, `content/settings/{site,menus,redirects}.json`;
   other languages in `content/<lang>/` (see [Languages](#languages)).
   A page is `{ "title": "Start", "status": "published", "sections": [{ "type": "text", … }] }`.
   The page `404` is the [not-found page](#not-found-page).
   Write the status into files you create by hand: the build publishes a file without one, but the
   admin shows it as "Entwurf" and saving it there would unpublish it.
5. **First administrator**: `npx werft user add you@example.org`, then commit `.werft/users.json`.
   Later users are added on the Benutzer page.
6. **Cloudflare**: add `functions/api/werft/[[path]].js` as in [adapters/cloudflare.js](adapters/cloudflare.js).
7. Run `npm install && npm run dev`, open `http://127.0.0.1:8787/admin/`.

## Usage

```sh
npx @phaseonebig/werft init [dir] [--project <name>]
                               # write a working site skeleton without overwriting files
npx werft build [dir]          # build into the site's output directory
npx werft check [dir] [--strict]
                               # build elsewhere and check links, media and alt texts
npx werft smoke [dir]          # sign in, save a draft and submit forms on a temporary copy
npx werft dev [dir] [--port 8787]
                               # site, /admin and gateway on this checkout; commits locally
npx werft serve [dir]          # the same for production; needs WERFT_SECRET
npx werft user add <email> --role editor --name "Name"
npx werft user list|set|remove
npx werft secret               # a random secret for WERFT_SECRET / WERFT_PUBLISH_SECRET
npx werft publish [dir]        # send the build to werft-publish.php
```

Choose an output directory such as `_site` or `dist/site`. The build protects the site directory
and its parents and only replaces empty directories or previous werft builds. This applies to
`werft dev` and `werft serve` and to the `.next` and `.old` directories used during a build.
`werft publish` requires a built output directory.

`werft dev` rebuilds when you save changes to the theme, its static files, content or
`werft.config.js`. Open pages refresh automatically. Theme and config changes also refresh the
editor when it has no unsaved changes. Build errors appear in the browser and terminal, and the
next successful build refreshes the page.

### Checking a site

A published entry with an active section that references a missing pattern fails the build and
`werft check`. Broken symbolic links in static files are skipped and counted as warnings by
`werft check`.

`werft check` builds the site into a temporary directory (the output directory stays as it is) and
checks every page and stylesheet of the build, without network access. Each problem is printed once
with its places (`file:line:column` in the build) and, where its address is written in the content
or the theme, that file and line (`written in content/settings/menus.json:12`).
Before rendering, it checks content in every configured language, including drafts, and reports
schema findings with the JSON file and field (e.g. `sections[0].type`). Schema errors stop the check
before rendering. With `schema` set to `warning` or `off`, the temporary build skips unknown sections.
A regular `werft build` fails if it encounters an unknown section type.
In the editor, a section of a removed type appears as “Dieser Abschnitt wird
nicht mehr angezeigt” and can be duplicated or removed.

| Rule | Default | Finds |
|---|---|---|
| `schema` | error | an unknown section type, field or content collection, a value that does not match the field or its limits (`required: true`, `maxLength`, `pattern`, `min`/`max`, `minItems`/`maxItems`; `recommendedLength` is a warning), or invalid JSON. Empty fields without `required: true` are allowed. |
| `broken-link` | error | a link (`<a>`, `<area>`, `<iframe>`, `<link rel="alternate">` …) to a page or file that is not in the build, or a redirect chain that ends at a missing destination or loops |
| `broken-anchor` | error | `page.html#name` or `#name` without an element with that `id` (or `<a name>`) on the page |
| `untranslated-link` | error | on a page of a language other than the default, a link to that language's version of a page it does not have, which the build does not rewrite (e.g. `/en/impressum.html`; see [Languages](#languages)) |
| `missing-file` | error | an image, `srcset` candidate, stylesheet, script, video, poster or CSS `url()`/`@import` that is not in the build |
| `missing-alt` | error | `<img>` without an `alt` attribute |
| `empty-alt` | warning | `<img alt="">` not marked as decoration (`role="presentation"` or `"none"`, `aria-hidden="true"`); an image without a source (filled in by a script) passes |
| `heading-order` | warning | a missing or repeated `<h1>`, or a heading that goes down more than one level (e.g. from `<h2>` to `<h4>`); going back up is allowed |
| `unlabelled-control` | warning | a visible input, select or textarea without a label; a placeholder alone does not count |
| `empty-link` | warning | a link with an `href` but no text or other accessible name |
| `vague-link-text` | warning | a link named only “hier”, “hier klicken”, “mehr” or “weiterlesen” in German, or “here”, “click here”, “more” or “read more” in English |
| `missing-lang` | warning | a missing or blank `lang` on `<html>` (themes can use `ctx.lang`) |
| `unnamed-button` | warning | a button, including a button made with `<input>`, without an accessible name |
| `large-file` | warning | a file above 1 MB (`check.maxFileSize`) |
| `structured-data` | warning | JSON-LD that is not valid JSON, an `Event` without `name`, `startDate` or `location` (a `Place` with an `address` or a `VirtualLocation` with a `url`), an `FAQPage` without questions or a question without `name` and `acceptedAnswer.text`: what Google requires for these types (schema.org itself requires none) |

The accessibility rules inspect rendered HTML. They recognize labels associated by `for` or by
wrapping a control, ARIA names, and image alt text in links and buttons. They use the HTML language
for vague link text, falling back to the configured language for that page and then to German.
Each finding names its place in the build and gives a content or theme source when matching text
is found there. CSS visibility and names added by JavaScript are outside these checks.

Addresses on other hosts, `mailto:`/`tel:` and the gateway (`/api/werft/…`) are not checked, nor
are the admin and `_werft/`. A link must name a file or a folder with an `index.html`: `kontakt`
for `kontakt.html` only works on some hosts and is reported. `werft check` exits with 1 when there
is an error, with `--strict` also on a warning. The summary and `--strict` include warnings from
the temporary build. A site changes the rules in `werft.config.js`:

```js
check: {
  rules: { 'empty-alt': 'error', 'large-file': 'off' }, // 'error', 'warning' or 'off'
  maxFileSize: 2_000_000,                               // bytes
  ignore: ['alt/'],                                     // paths in the build that are not checked
},
```

In a site's gate, `werft check` replaces `werft build` (it builds too, but does not write the output
directory; a gate step that needs `_site` still runs `werft build`): `"gate": "werft check"`, or
`npx --no-install werft check` as a step of a gate script. A finding then stops the deploy, also
when an editor's save caused it; warnings do not.

### Checking the gateway

Run `werft smoke` in a Git working tree after installing the site's dependencies. Dependencies
can be installed in the site directory or an ancestor directory. For example, set the site's gate
script to `"gate": "werft check && werft smoke"`. The smoke check starts the dev server on loopback
with a temporary copy of the checkout, signs in as a throwaway administrator, reads the editor's
file list, saves a draft and posts one submission to each form that takes submissions
(`"receive": true`, using the same language fallback as the gateway). It exits with 1 on failure
and prints the failing step with the gateway or build error. The rebuild after saving the draft
must also succeed.

The check leaves the site's working tree, branch and submissions unchanged. It needs no external
network or credentials. Mail uses the local dev log driver and Turnstile is disabled.
If the site's gate runs `werft smoke`, `update-sites` runs it once directly and again in the gate.

## Configuration

A site is configured in `werft.config.js` and its theme (see [Install](#install)) and, per host,
through environment variables.

### Hosting

See [Personal data](#personal-data) for what each host receives and keeps.

#### Cloudflare Pages (default)

The site's GitHub Actions workflow deploys production: every push to `main` runs the site's `gate`,
and once it passed, the `deploy` job uploads that commit's build to Cloudflare Pages and records
the commit it shipped. Cloudflare's own Git integration only builds previews of other branches. The
admin's gateway runs as a Pages Function and commits to the repository through the GitHub API, so
each save is a commit to `main` that goes live once its `gate` passed.

1. Pages → Create → Connect to Git → choose the repository (Cloudflare builds the previews from it).
2. Build settings: root directory = the site's directory (e.g. `classic`), build command
   `npm run build`, output directory `_site`. Environment variable `NODE_VERSION` = `22`.
3. Settings → Builds → Branch control: turn off "Enable automatic production branch deployments",
   so only the `deploy` job puts a build live. Set Preview branches to "Custom branches", include
   `*`, exclude `werft-submissions` and `werft-sessions` (or "None"), so a
   [form submission](#form-submissions) or a [sign-out](#sessions) does not start a build.
4. Environment variables (Production; mark `WERFT_SECRET`, `GITHUB_APP_PRIVATE_KEY` and
   `GITHUB_TOKEN` as secrets):

   | Variable | Value |
   |---|---|
   | `WERFT_SECRET` | output of `npx werft secret` |
   | `GITHUB_APP_ID` | the werft-cms GitHub App's client ID (its app ID works too), see [GitHub App](#github-app) |
   | `GITHUB_APP_PRIVATE_KEY` | the app's private key, converted to PKCS#8 |
   | `GITHUB_TOKEN` | instead of the app: fine-grained token, repository access to this one repository, permission "Contents: Read and write" (and "Actions: Read and write" with `WERFT_DEPLOY_WORKFLOW`) |
   | `WERFT_REPO` | `owner/repository` |
   | `WERFT_DIR` | the site's directory in the repository (e.g. `classic`), empty for the root |
   | `WERFT_BRANCH` | production branch, default `main` |
   | `WERFT_DEPLOY_WORKFLOW` | optional: the deploy workflow's file, `gate.yml`; scheduled entries start it, so they pass `gate` (needs "Actions: Read and write"), see [Scheduling](#scheduling), and the editor reads its runs to tell whether a save is on its way or stopped, see [Whether a save is online](#whether-a-save-is-online) |
   | `WERFT_PUBLISH_URL` | optional, with [PHP web space](#php-web-space-ionos-and-similar) behind this build host: the address of `werft-publish.php` (not contacted), so the editor says online only once the run that publishes there passed, see [Whether a save is online](#whether-a-save-is-online) |
   | `WERFT_DEPLOY_HOOK` | optional, instead: a deploy hook URL (Settings → Builds → Deploy hooks), for scheduled publishing; it bypasses `gate` |
   | `WERFT_TICK_KEY` | optional, secret: lets a cron service publish scheduled entries (see [Scheduling](#scheduling)) |
   | `WERFT_GITHUB_API` | optional: GitHub Enterprise Server API URL |
   | `TURNSTILE_SECRET_KEY` | optional, secret: forms then need [Cloudflare Turnstile](#spam) |
   | `WERFT_MAIL`, `WERFT_MAIL_FROM` | optional: the [e-mail](#e-mail) driver and the sender address |
   | `WERFT_MAIL_KEY`, `WERFT_MAIL_ACCOUNT` | for e-mail through a provider, see [E-mail](#e-mail); the key is a secret |
   | `WERFT_ALERT_TO` | optional: additional e-mail addresses (comma-separated) notified when a save or scheduled entry did not go live, see [Whether a save is online](#whether-a-save-is-online) |

   Optional binding: a KV namespace bound as `WERFT_KV` makes the [sign-in limits](#sign-in)
   count across Cloudflare's isolates.

5. In the site: give its `package.json` a `gate` script (its own checks; at least `werft build`, better
   [`werft check`](#checking-a-site)),
   add Wrangler with `npm install --save-dev wrangler`, and add `.github/workflows/gate.yml`
   (replace `<project>` with the Pages project's name). A site created with `werft init` already
   has Wrangler and `gate.yml`:

   ```yaml
   # The gate on every push to main and every pull request; a push to main deploys once it passed,
   # as does a start by scheduled publishing (WERFT_DEPLOY_WORKFLOW).
   name: gate
   on:
     push:
       branches: [main]
     pull_request:
     workflow_dispatch:
   permissions:
     contents: read
   concurrency:
     group: gate-${{ github.event.pull_request.number || github.sha }}
     cancel-in-progress: ${{ github.event_name == 'pull_request' }}
   jobs:
     gate:
       name: gate
       runs-on: ubuntu-24.04
       timeout-minutes: 10
       steps:
         - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
           with:
             persist-credentials: false
         - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
           with:
             node-version: 22
             cache: npm
         - run: npm ci --no-audit --no-fund
         - run: npm run gate
     deploy:
       needs: gate
       if: github.event_name != 'pull_request' && github.ref == 'refs/heads/main'
       runs-on: ubuntu-24.04
       timeout-minutes: 10
       environment: production
       # One deploy at a time, the others queue in order.
       concurrency:
         group: deploy-production
         cancel-in-progress: false
         queue: max
       steps:
         - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
           with:
             persist-credentials: false
         - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
           with:
             node-version: 22
             cache: npm
         - run: npm ci --no-audit --no-fund
         - run: npm run build
         # Only the newest commit on main deploys: an older one whose gate finished late would
         # otherwise roll production back.
         - id: main
           run: echo "sha=$(gh api "repos/$GITHUB_REPOSITORY/commits/main" --jq .sha)" >> "$GITHUB_OUTPUT"
           env:
             GH_TOKEN: ${{ github.token }}
         # From the site's root, so Wrangler compiles functions/ (the gateway) with the build.
         - if: steps.main.outputs.sha == github.sha
           run: npx wrangler pages deploy _site --project-name <project> --branch main --commit-hash "$GITHUB_SHA"
           env:
             CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
             CLOUDFLARE_ACCOUNT_ID: ${{ vars.CLOUDFLARE_ACCOUNT_ID }}
   ```

   For a site in a subdirectory, add `defaults: { run: { working-directory: <dir> } }` to both
   jobs and `cache-dependency-path: <dir>/package-lock.json` to `setup-node`. A commit that is no
   longer the newest on `main` when its turn comes is not deployed; if the newer one fails its
   gate, production stays as it was until a commit passes.
6. In the site's repository on GitHub: Settings → Environments → New environment `production`,
   deployment branches limited to `main`. Add the environment secret `CLOUDFLARE_API_TOKEN`, a
   Cloudflare API token with the permission "Account → Cloudflare Pages → Edit", and the variable
   `CLOUDFLARE_ACCOUNT_ID`, the Cloudflare account ID. If `main` has a ruleset that requires pull
   requests, add the werft-cms app as a bypass actor, or saves from the admin are refused.
7. Push to `main`; once `gate` and `deploy` passed, open `https://<project>.pages.dev/admin/` and
   sign in with a user from `.werft/users.json`.

With both set, the app is used. Fine-grained tokens expire; renew the token before its expiry date
or saving stops working.

##### GitHub App

frontierdsgn owns one GitHub App for all sites,
[werft-cms](https://github.com/apps/werft-cms) (the name "werft" is taken on GitHub). Commits made
through it show `werft-cms[bot]` as committer and the editor as author; editors still need no
GitHub account. The app has the permissions "Repository contents: Read and write" and, for
[scheduled publishing](#scheduling) through the site's workflow, "Actions: Read and write" (an
installation accepts a new permission once; until then only that publishing waits). It has no
webhook; any account can install it.

1. `GITHUB_APP_ID` is the app's client ID (on its settings page).
2. `GITHUB_APP_PRIVATE_KEY` is one of its private keys. GitHub downloads a key as PKCS#1; Web
   Crypto needs PKCS#8: `openssl pkcs8 -topk8 -nocrypt -in werft-cms.private-key.pem -out
   werft-cms.pkcs8.pem`. Keep the files out of every repository.
3. A new site's repository must be added to the app's installation (organization settings →
   GitHub Apps → werft-cms → Configure). A client with its own organization installs the app
   there.

The gateway signs a JWT with the key, finds the installation on `WERFT_REPO` and gets a token
that lasts an hour and is limited to that repository and contents. It keeps the token until five
minutes before it expires; a new one costs three requests. Starting the deploy workflow (see
[Scheduling](#scheduling)) and reading its runs (see [Whether a save is online](#whether-a-save-is-online))
use a second token limited to actions, kept the same way: two requests for a new one.

Limits of the free plan that apply: Pages Functions share the Workers free plan's daily request
quota, with 50 outgoing requests and 10 ms CPU time per request. The gateway reads up to 100 content
files in one GraphQL request and sends text files with the commit; each image costs one request, so
one save takes at most 30 files (30 images measured against a stand-in GitHub on a new instance with
the GitHub App: 43 requests, 47 once there is a list of ended sessions). Signing in hashes the
password with PBKDF2 (100,000 iterations, the most Workers allow); on this machine that takes about
22 ms in Node.
On the free plan, measured on 17 October 2026 with werft 0.4.0 (inselsalon.pages.dev, Cloudflare's
analytics): a sign-in took 16–18 ms CPU time and went through, as did every other request (opening
the editor, saving, form submissions, up to 16 ms), with no errors. Cloudflare tolerated the excess
then; it does not promise to. If sign-ins fail with error 1102, lower the iterations for a user
(`npx werft user set <email> --password-prompt --iterations 20000`) or use the Workers Paid plan.

#### PHP web space (IONOS and similar)

PHP web space cannot run the gateway or the build, which are JavaScript. The site is built elsewhere
and pushed there:

1. Copy [adapters/php/werft-publish.php](adapters/php/werft-publish.php) into the web root and set
   `WERFT_PUBLISH_SECRET` in it to the output of `npx werft secret`.
2. On the build host, set `WERFT_PUBLISH_URL` (the file's URL) and `WERFT_PUBLISH_SECRET`, and build
   with `npm run build && npx werft publish`.

`werft publish` sends only changed files, signed with HMAC-SHA256 (requests older than 5 minutes are
refused). They wait in `.werft-publish/` in the web root, which is closed to visitors, and the site
changes only once all have arrived. The receiver installs images and styles first, then pages, then
removes obsolete files. An interrupted upload leaves the site as it was, and the next upload resumes
where it stopped. The final request replaces individual files in order. If the host interrupts that
request, visitors can see a mix of versions until you rerun `werft publish`. Of two publishes at the same
time the one that began last counts; the other stops with an error. With a `werft-publish.php` from
werft 0.10 or older, files are replaced one after the other as before, and `werft publish` says so:
copy the current file there and set the secret again. The receiver only writes and deletes files it published itself, refuses PHP and other
code files (also as an inner extension, as in `x.php.html`) and PHP configuration (`php.ini`,
`.user.ini`, any `.ini`), accepts `.htaccess` only with redirect lines and a local `ErrorDocument 404 /….html`
(see [Not-found page](#not-found-page)), the lines of [HTTPS and security headers](#https-and-security-headers)
exactly as werft writes them, and writes nothing through symbolic links.
A file already in the web space with the same name and different content stops the publish:
remove or rename it there first (identical files are taken over). The admin is not published: editors
use the admin on the build host.

With Cloudflare Pages as the build host, the domain points at IONOS, the admin stays at
`https://<project>.pages.dev/admin/`, and every save publishes to IONOS through the `deploy` job:
add `WERFT_PUBLISH_URL` as a variable and `WERFT_PUBLISH_SECRET` as a secret of the `production`
environment, and this step after the Wrangler step, with the same `if`:

```yaml
- if: steps.main.outputs.sha == github.sha
  run: npx werft publish
  env:
    WERFT_PUBLISH_URL: ${{ vars.WERFT_PUBLISH_URL }}
    WERFT_PUBLISH_SECRET: ${{ secrets.WERFT_PUBLISH_SECRET }}
```

Set `WERFT_PUBLISH_URL` as a variable of the Pages project as well, so the editor says a save is
online only once that job passed (see [Whether a save is online](#whether-a-save-is-online)).

Without any build host, the owner can build and publish from their own computer with the same two
commands.

#### HTTPS and security headers

Web space does not send visitors from `http://` to `https://` by itself and sends no security
headers. Two options in `werft.config.js` add them:

```js
https: true,  // redirect http:// to https:// and send Strict-Transport-Security: max-age=31536000
headers: {    // sent with every file
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
},
```

- The build writes them into the root `.htaccess` (Apache: `RewriteRule` for the redirect inside
  `<IfModule mod_rewrite.c>`, `Header always set` inside `<IfModule mod_headers.c>`, so a server
  without the module ignores them instead of failing) and into `_headers` for Cloudflare Pages
  (`https` there only adds `Strict-Transport-Security`; the redirect to https:// is Cloudflare's
  setting, "Always Use HTTPS"). There a `Content-Security-Policy` is left off the admin, which
  needs its inline import map. The build's `.htaccess` and `_headers` replace files of those names
  from the theme or `passthrough`.
  `werft serve` sends neither: set them in the proxy in front of it.
- `headers` takes only these names: `Strict-Transport-Security` (replaces `https`' value, e.g.
  `max-age=63072000; includeSubDomains`), `X-Content-Type-Options`, `Referrer-Policy`,
  `X-Frame-Options`, `Permissions-Policy`, `Content-Security-Policy`,
  `Content-Security-Policy-Report-Only`, `Cross-Origin-Opener-Policy`,
  `Cross-Origin-Resource-Policy`, `Cross-Origin-Embedder-Policy` and
  `X-Permitted-Cross-Domain-Policies`, with values of letters, digits, spaces and
  `= ; , : ' / . _ ( ) * + -`. Anything else stops the build. The receiver accepts exactly these
  lines and nothing that sets a handler, `php_value`, `Options`, `SetEnv`, an expression or another
  rewrite.
- Before switching them on: copy the current `werft-publish.php` to the web space (an older one
  refuses the new `.htaccess` with 422), make sure the domain
  has a certificate, and set `WERFT_PUBLISH_URL` to `https://…`. Once the `.htaccess` is out, a
  publish to `http://` stops with "… redirects to https://…; set WERFT_PUBLISH_URL to that
  address." `Strict-Transport-Security` makes browsers use https:// for the domain for a year, even
  if the option is switched off again.
- After the first publish, open the site: a host that does not allow `Header` or `Rewrite*` in
  `.htaccess` answers every page with an error 500, and one that ends HTTPS in front of Apache (so
  Apache sees every request as http://) redirects in a loop, the receiver too. Then switch the
  option off, delete `.htaccess` in the web space with the host's file manager (the next publish
  writes it again) and publish; use the host's own HTTPS redirect instead.

#### Own server (Node 22 or newer)

```sh
git clone <repository> site && cd site/<site dir> && npm ci
WERFT_SECRET=<werft secret> npx werft serve --port 8787
```

`werft serve` serves the site, the admin and the gateway, commits saves to the local checkout,
rebuilds after each save and checks scheduled entries every 5 minutes. Put a reverse proxy with
HTTPS in front. It does not push: to keep GitHub current, push from the server (for example a cron
job running `git push` with a deploy key).

#### Local

`npm run dev` in the site directory: `http://127.0.0.1:8787/` and `/admin/`. Saves are commits in
the local checkout. Without `WERFT_SECRET`, sessions end when the server stops.

### Languages

A site in several languages names them in `werft.config.js`, the default first:
`languages: ['de', 'en']` (codes that differ only in case are refused). Without the option a site
builds as before. The default language's
content stays where it is; each other language has its own in `content/<lang>/`, laid out the same
way:

| File | In `content/en/` |
|---|---|
| `pages/<slug>.json` | The page in English. A translation has the slug of its original; that is how the two are found. A page may exist in one language only. |
| `patterns/`, `forms/` | Translated patterns and forms; one that is missing comes from the default language (same slug). |
| `<post type>/` | The language's own posts, once one of them is public (published and due). Until then the language lists the default language's posts; their pages are published once, in the default language, and `ctx.postUrl()` on the language's pages leads there. |
| `settings/site.json` | Only what differs: laid over the default settings key by key (lists are replaced as a whole, `null` removes a value), so the phone number and the like are kept once. `lang` is the language's code unless the file sets it. |
| `settings/menus.json` | Replaces the default menu of each location it has. |

Redirects (`content/settings/redirects.json`) and media are shared. The default language is built at
the site's root as before; the others below their code (`en/`, `en/<slug>/`, posts at
`en/<postType.url>`; see [Addresses](#addresses)). Inside a language, links in the content
(`kontakt.html`, `#anfrage`) lead to pages of the same language. On every page and post page of a
language, a relative link that leads to a page the language does not have or has not published
(`impressum.html` from `en/`, `../impressum.html` from `en/termine/`; also `index.html` and `./`,
with `?…` or `#…`), for example from a menu or settings it takes from the default language, leads
to the default language's page of that name (`../impressum/`), in the build and in the editor's
preview. Markdown images from the media folders are made relative to the page.
`sitemap.xml` lists every language and names the versions of an entry with
`<xhtml:link rel="alternate" hreflang="…">`. The theme writes the `lang` attribute, its assets and a
language switch with `ctx.lang`, `ctx.url()` and `ctx.translations` (see [Install](#install)):

```js
html`<html lang="${ctx.lang}"><link rel="stylesheet" href="${ctx.url('assets/css/site.css')}">
  ${ctx.translations.map((t) => html`<a href="${t.url}" hreflang="${t.lang}">${t.lang}</a>`)}`
```

In the editor, "Sprache" at the top of the sidebar picks the language; the sidebar, the page and
the panel then show that language. A page that exists in another language is listed under "Noch
nicht übersetzt"; opened (also from the address, or by switching the language on it), its panel
offers "Übersetzen", which copies it, as a draft with the same slug, for translating in place.
Site settings and menus are edited complete and saved with only what differs from the default
language. A pattern or form that is not translated shows the default language's until it is
changed, which saves it in the language being edited. A language without posts of its own lists
and edits the default language's posts (the sidebar says so); "Eigene … beginnen" (for roles that
may publish) creates its first own post, and once one of its own posts is published the language
shows only its own. The gateway checks `content/<lang>/…` like
the same path of the default language (roles and kinds), and a translated form's submissions go with
its original's. The gateway's thank-you page, its messages and the confirmation e-mail are in the
language of the page the form was on (see [Form submissions](#form-submissions)).

### Page templates and section rules

Declare named layouts in the theme. The block names refer to keys in `theme.blocks`.

```js
templates: {
  service: {
    label: 'Leistung',
    description: 'Eine Leistung mit Überschrift und Beschreibung vorstellen.',
    sections: [
      { type: 'hero', heading: 'Name der Leistung' },
      { type: 'text', body: 'Beschreiben Sie die Leistung.' },
    ],
    allowed: ['text', 'gallery'],
    fixed: [0],
  },
},
patterns: { allowed: ['text', 'gallery'] },
```

- “Neue Seite” offers an empty page or a template with its description and a thumbnail made by
  the theme's `renderPage(page, ctx)` from the starting sections. A template starts a draft and
  its name is stored as `template` in the page file. Blank and existing pages without this field
  use the theme's full section picker.
- `allowed` lists the types that can be added and that may occur outside fixed positions. Omit it
  for all section types, or use `[]` for no additions. Include `'pattern'` to allow references to
  saved patterns alongside blocks. A pattern's own sections follow `patterns.allowed`, with no
  nested pattern references.
- `fixed` lists zero-based positions in the starting `sections`. werft stores those positions as
  `template_slot` identifiers on the fixed sections. They must appear once each, in order.
  Editors can change their fields and add, duplicate or remove other sections between them.
  Moving a section across a fixed section is unavailable. Fixed sections can use types outside
  `allowed`.
- A `postType` or member of `postTypes` with `allowed` gets the standard `sections` list for those
  types, which the theme can render with `ctx.blocks(post.sections)`. With `allowed` omitted, the
  post type uses its own fields as before.

Both editor views apply these rules. `werft check` reports unknown templates, disallowed sections,
and invalid fixed sections as schema errors, including in drafts. If a change to the theme makes
an existing page break those rules, editors can still save it.

#### Pages editors cannot rebuild

A site whose design depends on its sections can keep the pages as they are:

```js
export default {
  fixedPages: true,
  // …
};
```

Editors then change what the sections of the existing pages hold, which is the fields their blocks
declare, and nothing else. Adding, deleting, renaming, duplicating and translating pages, their
title, status, schedule, SEO and template, the order and number of sections, patterns and forms are
the administrators'. The editor does not offer them, and the gateway refuses a save that changes
them. A block without fields (`fields: []`) is a part of the page editors see but cannot change.
Posts, terms, media and the settings opened to editors stay as described elsewhere. An earlier
version of a page can only be restored by an editor if the page had the same structure and settings.

### Post types, taxonomies and pages of listings

A theme with more than one kind of post names them in `postTypes` (instead of `postType`, which
stays the way for one), and their categories, tags or the like in `taxonomies`:

```js
postTypes: [
  { name: 'news', label: 'Neuigkeiten', singular: 'Neuigkeit', date: 'date', url: (post) => `neuigkeiten/${post.slug}.html`,
    fields: [fields.string('title', 'Titel'), fields.date('date', 'Datum'), fields.terms('kategorien', 'Kategorien')] },
  { name: 'events', label: 'Termine', singular: 'Termin', fields: [ … ] }, // no url: no page of its own
],
taxonomies: [{ name: 'kategorien', label: 'Kategorien', singular: 'Kategorie', url: (term) => `kategorie/${term.slug}.html` }],
renderTerm: (term, ctx) => ctx.html`<h1>${term.title}</h1>${term.posts.map((post) => … )}`,
```

- Each post type has its folder (`content/news/`, in another language `content/en/news/`), its
  entry in the sidebar and its own rule for languages: a language shows the default language's
  posts of a type until one of its own of that type is public. The first type is `posts` and
  `ctx.posts()`; `renderPost(post, ctx)` renders every type, `ctx.postType` says which. Names in
  `postTypes` and `taxonomies` are lower-case and differ from each other, from `pages`, `patterns`,
  `forms`, `settings` and the languages' codes (a theme's one `postType` keeps the name it has).
- A taxonomy's terms are entries in `content/<taxonomy>/<slug>.json` (`{ "title": "Konzerte",
  "description": "…" }`, translated like patterns), edited under "Weitere Inhalte" by editors and
  administrators. `fields.terms(taxonomy, label)` gives a post type the field where the post's
  terms are ticked; it stores their slugs (`"kategorien": ["konzerte"]`). Authors and contributors
  tick terms on their own posts but add no terms ([roles.js](gateway/roles.js)).
- With `renderTerm`, every term with public posts gets a listing page in each language that shows such posts at the taxonomy's
  `url(term)` (default `<taxonomy>/<slug>.html`, as clean address `kategorien/konzerte/`), with the
  term's public posts of every type in `term.posts` (and `ctx.term`). `ctx.terms(taxonomy)` lists a
  taxonomy's terms, `ctx.terms(taxonomy, post)` a post's, each with `url` to its listing page (when
  it has one) and `count`. Listing pages are in the sitemap, not in the search index.
- `ctx.paginate(items, { perPage: 10 })` in a page or a term's listing gives one page of `items`:
  `{ items, number, count, prev, next, pages: [{ number, url, current }] }`. The build writes the
  page once per page, the further ones at `<address>2/`, `<address>3/` (with `urls: 'html'`
  `<file>/2.html`); each names itself as canonical address, only the first is in the sitemap and
  the search index, and the editor's preview shows the first. Posts are not paginated.

### Menus

A theme declares its menu locations with `menus: { main: 'Main menu' }`. In the editor under
"Menüs", open an entry to add, move or remove its "Unterpunkte". Each location allows one level
of sub-items by default. To offer two levels below the main entries, declare
`menus: { main: { label: 'Main menu', depth: 2 } }`. Use `depth: 0` for a flat location.
`edit: 'editor'` in the same object lets editors change the location (see [Install](#install)).

In `content/settings/menus.json`, each entry has `label` and `url` and can have its own `items` array
in display order. `ctx.menu('main')` gives the theme the menu with its tree intact. The theme
renders the levels it uses. Entries without children can omit `items`, so existing flat menus
work as before. Page links in sub-items follow address changes just like the top-level links.

An item that leads to a page that is not published (a draft, under review, scheduled, past its end
date) is left out of `ctx.menu()` with its sub-items; the editor's preview shows it. An item that
leads to a page that is not there stays, and `werft check` reports it.

"+ Neue Seite" offers "In der Navigation zeigen" (ticked) to whoever may change a menu: the new
page, a draft, becomes an item of the first menu location the user may change, after the menu's
last link into the site (links to other websites stay at the end), with its address written as the
items before it write theirs (`kontakt.html`, `kontakt/`, `/kontakt/`), in the same undoable
change. Like every page link in a menu, it follows the page's address changes when written as
`kontakt.html`, and stays when the page is deleted.

```js
function menuList(items, ctx) {
  return ctx.html`<ul>${items.map((item) => ctx.html`<li>
    <a href="${item.url}">${item.label}</a>
    ${item.items?.length ? menuList(item.items, ctx) : ''}
  </li>`)}</ul>`;
}
// In renderPage:
const menu = ctx.menu('main');
const navigation = ctx.html`<nav aria-label="${menu.label}">${menuList(menu.items, ctx)}</nav>`;
```

### Announcement

A temporary notice near the top of the site (an event, holidays, a move) that editors switch on and
off themselves. The theme declares it in `settingsFields` and places it in its page frame:

```js
settingsFields: [fields.announcement({ edit: 'editor' })], // without `edit`: administrators only

// In renderPage (and renderPost), after the header; for the home page only:
// page.slug === 'index' && ctx.announcement()
html`<header>…</header>${ctx.announcement()}<main>${ctx.blocks(page.sections)}</main>`
```

In the editor it is the group "Ankündigung oben auf der Website" under "Website-Einstellungen"
(`label` renames it): the tick box "Ankündigung anzeigen" (off at first), title, a line for date,
time or place as it should read, a short text, an image or logo with its alternative text, and a
link. Every part is optional. Unticked, the content stays for the next time and the site shows
nothing. While it is on, its texts can also be edited on the page like any other. There are no
dates that switch it: it shows until someone unticks it.

- `ctx.announcement()` returns `null` while the announcement is off or has neither title, text nor
  image, so no element is left on the page, and a theme can write a wrapper of its own only when
  there is one: `${notice && html`<div class="wrap">${notice}</div>`}`.
- Options: `class` (added to `werft-announcement`) and `sizes` for the image (see
  [Images](#images); default `(min-width: 40em) 20em, 100vw`).
- `templates` lets editors choose how it looks, from what the theme offers:
  `fields.announcement({ templates: [{ id: 'banner', label: 'Schmales Band' }, { id: 'card', label: 'Karte mit Bild' }] })`
  adds the choice "Darstellung", stored as `announcement.template`. The chosen `id` is written on the
  element (`<aside class="werft-announcement" data-template="card">`), for the theme's CSS, and is
  `ctx.announcement().template`, for markup of its own around it. Without a choice, or with one the
  theme no longer has (which `werft check` reports), it is the first. Without `templates` there is
  neither the choice nor the attribute.
- Neutral markup for the theme to style: `<aside class="werft-announcement">`, named by its title,
  with `<img class="werft-announcement-image">` (inside a `<picture>` when it has copies) and
  `<div class="werft-announcement-body">` holding `<h2 class="werft-announcement-heading">`,
  `<p class="werft-announcement-date">`, `<div class="werft-announcement-text">` and
  `<p class="werft-announcement-link"><a>`. Parts without content are left out. Use it once per page.
- Stored in `content/settings/site.json` as `announcement: { enabled, template, heading, date_line, text,
  image: { src, alt }, link: { label, url, new_window } }`. Page links are written as in the menus
  (`kontakt.html`) and lead to that page from every page.
- In a site with several [languages](#languages), each language's settings translate the texts; until
  then the default language's show there. It shows only while it is on in the default language:
  switching it off there switches it off in all, also where a language's own settings have it on.
  While it is on, a language can be switched off on its own. A theme that builds its own markup from
  `ctx.settings.announcement` does so only when `ctx.announcement()` is not `null`.

A style to start from, image beside the text on a wide screen and above it on a phone:

```css
.werft-announcement { display: flex; flex-wrap: wrap; gap: 1rem 2rem; align-items: center; padding: 1.5rem 1rem; }
.werft-announcement-image { display: block; width: auto; max-width: min(100%, 20rem); height: auto; }
.werft-announcement-body { flex: 1 1 18rem; min-width: 0; overflow-wrap: anywhere; }
.werft-announcement-body > * { margin: 0 0 .5rem; }
```

### Addresses

The build and `werft check` reject entry slugs and addresses with dot path segments, as well
as entries that resolve to the same output file. Generated links percent-encode characters that
need it. `werft check` warns when a slug needs encoding and shows its encoded form.

A page's address is its slug as a folder: `content/pages/kontakt.json` is `kontakt/` (the file
`kontakt/index.html`), the home page `index` the site's root, the [not-found page](#not-found-page)
`404.html`. A page can sit below another: `"parent": "tagen"` in `content/pages/preise.json` makes
its address `tagen/preise/`, and a page below that one `tagen/preise/raeume/`. In the editor,
"Adresse ändern" sets it ("Unter der Seite"). The default language's page decides the parent for
every language, so a page has the same place in each (`en/tagen/preise/`). The home page and the
not-found page stay at the top. Slugs stay unique across the site, so a page keeps its slug when it
moves below another.

- Links in the content and menus name a page by its slug, `kontakt.html` (the editor suggests
  that form; `index.html` is the home page), wherever the page sits; the build, the editor's preview
  and [preview links](#preview-links) lead them to the page's address from the page they are on
  (`../kontakt/#karte`). They are read from the language's folder, on a post's page from the
  post's address as the theme gives it. A link to a page that does not exist stays as written, and so
  does an address without `.html` that leads to a page from where it is (`./`, `../kontakt/`).
- Posts: `postType.url(post)` stays as it is (`termine/${post.slug}.html`); a post at
  `termine/fest.html` is built to `termine/fest/` (a theme may also return `termine/fest/`).
- Redirects: every published page and post whose address is not its old one (`kontakt.html`)
  redirects from it with 301, in `_redirects` (Cloudflare Pages), `.htaccess` (PHP web space) and
  for `werft serve` and `werft dev`. A redirect in `redirects.json` to a page named as in the
  content (`/kontakt.html`) leads to its address, a redirect away from an old address `/alt/` also
  takes `/alt.html` along, and a redirect in `redirects.json` with the same source comes first. A
  redirect that would then lead to itself (`/kontakt/` to `/kontakt.html`, from werft 0.6) is left
  out, since it would hide the page. Cloudflare Pages reads at most 2,000 plain redirects and 100
  with `*` or a placeholder per site; `werft build` and `werft check` warn above that.
- The build stops when two entries would get the same address (a page `fest` below `termine` and
  the post `termine/fest.html`) or a page's folder is one the site needs (`admin`, `_werft`, a
  media directory, a language's code). Renaming a page in the editor keeps the pages below it there.
- `urls: 'html'` in `werft.config.js` keeps the addresses of werft 0.6 and earlier: `kontakt.html`,
  `tagen/preise.html` for a page below another, posts at `postType.url` as given, and redirects only
  for pages that moved below another.

Moving a site to clean addresses (werft 0.7): every page's address changes, and the old ones
redirect. Before the update, check that the theme builds every path with `ctx.url()`,
`ctx.asset()` or `ctx.img()` (a plain `assets/css/site.css` breaks on `kontakt/`), that links the
theme writes itself name pages as `kontakt.html` or through `ctx.url()`, and that the site setting
`url`, links from elsewhere and search engines can follow the redirects. `npm run update-sites` holds
such a site back (its public pages change, see [Moving the sites](#moving-the-sites-to-a-release)),
so each switch is looked at with `npm run dev` first; a site that is not ready sets `urls: 'html'`.

### Images

The editor scales an uploaded JPEG, PNG or WebP down before it is saved when its longer edge is
larger than `images.maxSize` in `werft.config.js` (default 2560 pixels, as in WordPress; `0` keeps
every upload as it is). It keeps the format and the proportions, so a PNG keeps its transparency,
applies the orientation the camera recorded and drops other metadata such as the location, and
tells the editor what it did. It never scales up, and keeps the original when scaling would not
make the file smaller or the browser cannot write the format. GIFs, animated PNGs and WebPs,
smaller images and other files are saved as they are, as are files added to the media directory
without the editor. In Chrome, a 6000 × 4000 JPEG of 24 MB became 2560 × 1707 and 1.8 MB in under
a second (measured 24 October 2026, Chromium 155, a photo-sized image of noise, the worst case for
its size).

`werft build` makes smaller copies of every JPEG, PNG and WebP image in the media directories, 480,
960 and 1600 pixels wide (only widths below the image's own) in its own format and as WebP, into
`_werft/img/` in the output; the repository keeps only the originals. `images` in `werft.config.js`
changes that: `widths: [400, 800, 1200]`, and `formats: ['webp', 'avif']` adds AVIF (about 40 %
smaller than WebP, slower to encode). GIFs and animated images keep their one size. Each width and
format is one more file per image in the output: Cloudflare Pages' free plan takes at most 20,000
files per deployment, so a site with thousands of images uses fewer widths or formats. The copies
are made with [sharp](https://sharp.pixelplumbing.com/), an optional dependency installed with
werft; where it cannot be installed, the build says so and the site uses the originals. The build
keeps the copies in `node_modules/.cache/werft-images`, by the image's content, encodes only new or
changed images and removes the copies no image needs any more: four 2560-pixel photos took 1.5 s in
the first build and 0.1 s in the next (measured 24 October 2026 on a 48-thread workstation, Node 22;
about one second of one core per photo). To keep the cache between GitHub Actions runs, add this
step after `npm ci` in the site's `deploy` job (and in `gate`, if it builds):

```yaml
- uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0
  with:
    path: node_modules/.cache/werft-images
    key: werft-images-${{ hashFiles('assets/img/**') }} # the site's mediaDirs
    restore-keys: werft-images-
```

Themes write images with `ctx.img(image, options)`; `image` is a picture field (`{ src, alt }`) or
a path. It writes `<img>` with `width` and `height` from the file, `alt` (from the field, or
`options.alt`, else empty), `loading="lazy"` and `decoding="async"`, and for an image with copies
`srcset` and `sizes` (`options.sizes`, default `100vw`) inside a `<picture>` with a `<source>` for
the WebP (and AVIF) copies, so the browser loads the smallest file that fills the space. Every
other option becomes an attribute (`class`, `style`, `loading: 'eager'` for the first image of a
page, `fetchpriority`; `width` and `height` replace the file's), and `false` leaves one out:

```js
ctx.img(section.image, { sizes: '(min-width: 60em) 50vw, 100vw', class: 'hero' })
// <picture><source type="image/webp" srcset="_werft/img/assets/img/foto.480.webp 480w, …" sizes="…">
//   <img src="assets/img/foto.jpg" alt="…" srcset="_werft/img/assets/img/foto.480.jpg 480w, …,
//   assets/img/foto.jpg 2560w" sizes="…" width="2560" height="1707" loading="lazy" decoding="async"
//   class="hero"></picture>
```

A picture field (`fields.picture()`) has a focal point, "Wichtiger Bildteil": the editor clicks
the part of the image that must stay visible when the theme crops it (or moves it with the arrow
keys). It is stored as `"focus": "30% 70%"`, and `ctx.img()` writes it as `object-position`, ahead
of the theme's own `style`, so `object-fit: cover` keeps that part in view. A theme that writes its
own markup uses `ctx.image(section.image).focus`, which is set only for a valid point (anything else
in the content could carry other CSS); `fields.picture(name, label, { focus: false })` leaves the
field out. Picking another image for the field removes the point.

`ctx.image(src)` (a path or a picture field) gives the same as data: `width`, `height`, `variants`
(`{ src, width, height, type }`), `srcset` and `sources` (`{ type, srcset }`), with addresses that
work from the page being rendered. The editor's preview shows the originals.

### Files

"Bilder und Dateien" accepts images, PDF, MP4, WebM, MP3, M4A and OGG. Upload several at once to
the first configured media directory or pick a file from any configured media directory in a
file field. Documents show their filename, format, size and where they are used. Administrators
and editors can replace a document with another of the same format. "Ersetzen" updates references
in the content they may change, and removes the old file on save once no content names it. They
can also delete an unused file directly. Authors can upload files and contributors can choose
existing files for their own posts. Uploads must start with the signature for their format. Long
filenames are shortened to fit 255 bytes, including any number added to distinguish duplicates. The
limit is 25 MiB for new files per save, measured after any image resizing. A site can set
`mediaMaxBytes` in `werft.config.js` to a lower per-file limit in bytes. The gateway rejects save
requests with a body over 36 MiB, including base64 and content overhead.

Themes declare a field such as `fields.file('download', 'Download', { accept: '.pdf' })`. The
optional `accept` string matches extensions, MIME types or groups such as `video/*`, separated by
commas. It limits both picking and uploading in that field. The field stores
`{ src, title, size, type }` with the site path, editable link text, size in bytes and MIME type.
With `poster: true`, a field for video or audio also lets the editor pick a preview image, saved
as a path in `poster`. The theme decides how to display it.

`ctx.file(section.download)` resolves `src` and any `poster` for the page being rendered. Current
size and MIME type come from the media index when available. The link title defaults to the file's
name. It returns `undefined` for an empty field and also accepts a plain media path.

```js
const file = ctx.file(section.download);
return file ? ctx.html`<a href="${file.src}" download>${file.title}</a>` : ctx.html``;
```

### Embeds

Maps, videos and booking widgets load third-party content only after the visitor consents
([embeds.js](lib/embeds.js)). Before the visitor clicks, the page contains only a neutral
placeholder and makes no request to the provider (no `<iframe>`, script, image, font or
preconnect).

Themes declare a field with `fields.embed(name, label, { providers })`, where `providers` is an
optional list of allowed provider IDs (omitted: all built-in and theme-defined providers). In the
editor, editors paste a link or embed code; werft checks the address against the allowed providers,
accepts only `https://`, and stores `{ provider, url }`, never arbitrary HTML. An invalid address
blocks saving until it is corrected or removed. `werft check`
validates stored embed values against the field's allowed providers and rules.

```js
fields.embed('map', 'Karte', { providers: ['openstreetmap', 'google-maps'] })
```

In a block or page template, `ctx.embed(value, options)` takes a stored `{ provider, url }` value,
renders the placeholder (or empty markup when unset or invalid) and loads `_werft/embed.js` once
the build includes at least one embed:

```js
ctx.embed(section.map, { title: 'Anfahrtskarte' })
```

- Options: `title` (accessible label for the placeholder region and the loaded `<iframe>`, default:
  the provider's name), `text` (notice text), `button` (default `Inhalt von <provider> laden`),
  `link` (fallback link text, default `Bei <provider> öffnen`), `remember` (`false` to omit the
  per-visit option, or custom label text), and `class` (added to `werft-embed`).
- Neutral markup for the theme to style: `<div class="werft-embed" role="region" aria-label="…">`
  with `<p class="werft-embed-text">`, optional `<label class="werft-embed-remember"><input type="checkbox">`,
  `<div class="werft-embed-actions">` holding `<button type="button" class="werft-embed-button">` and
  the plain fallback `<a class="werft-embed-link" href="…" rel="noopener noreferrer">`. After
  consent, the wrapper gains `werft-embed-loaded` and holds `<iframe class="werft-embed-frame">`
  together with the fallback link. Works with keyboard only, without JavaScript frameworks, on
  static hosting, and without JavaScript (via the plain link).
- If the visitor ticks the optional "für diesen Besuch immer laden" checkbox before clicking,
  `_werft/embed.js` stores the provider ID in `sessionStorage` (`werft-embed-consent`) so other
  embeds of that provider load automatically during the same browser tab visit.
- A site that sets a `Content-Security-Policy` in `werft.config.js` must allow each embed
  provider's frame host in `frame-src`.

#### Built-in providers

| Provider ID | Label | Notes |
|---|---|---|
| `openstreetmap` | OpenStreetMap | `export/embed.html` embed URLs and `#map=zoom/lat/lon` share links |
| `google-maps` | Google Maps | `/maps/embed?pb=…`, Embed API `/maps/embed/v1/…`, place and query links |
| `youtube` | YouTube | `youtube.com`, `youtu.be`, `youtube-nocookie.com`, shorts; embeds via `youtube-nocookie.com` |
| `vimeo` | Vimeo | `vimeo.com` and `player.vimeo.com` (including unlisted hashes); embeds with `dnt=1` |
| `calendly` | Calendly | `calendly.com/<user>` links and inline widget `data-url` snippets |
| `cal-com` | Cal.com | `cal.com`, `cal.eu`, `app.cal.com`, `app.cal.eu` |
| `doctolib` | Doctolib | `partners.doctolib.de`, `partners.doctolib.fr`, `partners.doctolib.it` embed addresses |
| `opentable` | OpenTable | `opentable.*` `/widget/reservation/loader` and `/widget/reservation/canvas` widgets (single and multi-restaurant) |

#### Adding providers in a theme

A theme adds or overrides providers in `theme.embeds` (keyed by provider ID):

```js
embeds: {
  booking: {
    label: 'Terminbuchung',
    match: /^https:\/\/booking\.example\.org\/([a-z0-9-]+)$/i, // RegExp or (url) => match
    embed: (url, match) => `https://booking.example.org/embed/${match[1]}`, // default: url.href
    link: (url) => url.href, // optional fallback link (default: url.href)
    allow: '',               // optional iframe allow attribute
  },
},
```

werft enforces `https://` without embedded credentials on both the input address and every `embed`
and `link` address returned by a provider.

### Sign-in

The gateway slows down password guessing ([throttle.js](gateway/throttle.js)). Each attempt counts
against the e-mail address entered and against the client's address. A successful sign-in clears
the e-mail address's count (or the device token's, see below) and does not count against the
client's address; that address keeps its failures.

- After 5 attempts for one e-mail address, or 20 from one client address (IPv6: its /64 network),
  the next attempt waits 1 minute, and each further failure doubles the wait up to 15 minutes. While
  it lasts, the gateway answers 429 "Zu viele Anmeldeversuche. Bitte in … Minuten noch einmal
  versuchen." without checking the password. An hour without attempts forgets them. A guesser gets
  about 100 tries a day per account.
- An e-mail address without an account counts the same and is hashed as often as the first user's
  password, so neither the replies nor their timing show which accounts exist.
- A browser that signed in keeps a device token for the account after a regular sign-out. Attempts
  with that token count against the device and the client's address. A password change or signing
  out everywhere ends the device's recognition.

The gateway accepts passwords up to 1024 UTF-8 bytes. Control requests, including sign-in and
bulk file reads, are limited to 64 KiB. Each bulk file read accepts up to 200 distinct paths.
The editor batches its file reads within these limits. Commit history omits commits that changed protected `.werft` files, including commits that also changed public files.

Where the counts live:

- `werft serve` and `werft dev`: in the server's memory, at most 10,000 counts. Beyond that a flood
  of new e-mails or addresses pushes out the oldest forgotten counts, then single attempts, then
  counts not in a wait, and a count in a wait only when all 10,000 are in one; a restart forgets
  them. Behind a reverse proxy all clients have the proxy's address and share the limit of
  20.
- Cloudflare Pages: in the memory of each Workers isolate. Cloudflare runs several and replaces
  them often, so a guesser gets more tries than above. With a KV namespace (create one in the
  Cloudflare dashboard, then add it to the Pages project's bindings as `WERFT_KV`) all isolates
  share the counts: a sign-in reads up to two keys, a failed one writes up to two, and a successful
  one after failures deletes the key of the e-mail address or device token. The Workers Free plan,
  which covers the whole Cloudflare account and so every site on it, has 100,000 reads, 1,000
  writes and 1,000 deletes a day, so after about 500 failed sign-ins in a day, on any of them, the
  gateway counts per isolate again until the quota resets at 00:00 UTC; KV also takes up to 60 seconds to show a write in
  other locations. A store that counts exactly (D1, a Durable Object) would need a database or a
  separate Worker per site; werft does not use one.

Not covered: guesses spread over many addresses still get the per-account limit for each account,
and a guessed or leaked password works on the first try. The limits do not replace a long password
(the gateway takes no shorter than 10 characters).

### Sessions

Signing in starts a session ([core.js](gateway/core.js)): an access token for 12 hours, which the
admin keeps only in the open page, and a refresh token for 30 days in an HttpOnly cookie
(`werft_refresh`, path `/api/werft/`, SameSite=Strict, Secure when the request came over HTTPS,
also through a reverse proxy that sends `X-Forwarded-Proto: https`), which scripts on the site
cannot read. A reload, or an access token that has expired, renews the session with the cookie.

- "Abmelden" ends the session on the server: its refresh token is refused from then on, and so is
  its access token (at once in the same process; on Cloudflare in other isolates within a minute).
- "Überall abmelden" in "Mein Konto" (everyone, for themselves) and on "Benutzer" (administrators,
  for anyone) ends every session of that person. Changing a user's password or role, or deleting
  the user, ends them too.
- Ended sessions are listed in `.werft/sessions.json` on the branch `werft-sessions`, which the
  gateway creates with the first sign-out: one small commit per sign-out, never on the site's
  branch, so nothing is rebuilt. Entries are dropped once their tokens have expired. Renewing a
  session reads the list (one GitHub request more while it is unchanged, about four after a
  change); other requests use a copy at most a minute old. A sign-out costs about 8 to 12 requests.
  If it cannot be recorded, the editor says so and stays open to try again.
- werft 0.5 kept both tokens in `localStorage`. The admin moves such a session to the cookie on its
  next renewal and deletes the stored tokens; a copy taken before then ends only with "Überall
  abmelden" or after its 30 days.

### Two-factor sign-in

Every account can switch on two-factor sign-in in "Mein Konto" ([totp.js](gateway/totp.js)):
the sign-in then asks for the password and then a six-digit code from an authenticator app on
the phone (TOTP, as Google Authenticator, Microsoft Authenticator or 2FAS make them).

- Setting it up: the editor shows a QR code (made in the browser, [qr.js](admin/qr.js)) and the
  key to type in, and a link that opens the app on the phone itself; a code from the app and the
  password switch it on. Then it shows ten recovery codes once, to copy, download or print: each
  replaces the app's code once, for when the phone is not at hand. New codes (the old ones end) and
  switching it off need the password; switching on or off ends the account's other sessions.
- Signing in: the password earns a single-use ticket for five minutes, the code the session (also after a
  [new password by e-mail](#forgotten-passwords), so the mailbox alone is not enough). Wrong codes count
  like wrong passwords ([Sign-in](#sign-in): 5, then a growing wait). On a recognized browser,
  they count against that account and device together. A code works once in each
  process; on Cloudflare another isolate could take the same code within its 30 to 90 seconds.
- In `.werft/users.json` the account's secret is encrypted with `WERFT_SECRET` (AES-GCM) and the
  recovery codes are kept as hashes keyed with it, so a copy of the repository does not make codes.
  After a change of `WERFT_SECRET` neither app codes nor recovery codes work: an administrator
  resets the accounts, and an administrator who has it too removes `totp` and `recovery` from
  their own entry in `.werft/users.json` by hand (a commit).
- An administrator resets it for someone who lost phone and codes ("Zwei-Faktor zurücksetzen" on
  "Benutzer"); that person then signs in with the password and sets it up again.
- `twoFactor: true` in `werft.config.js` requires it of administrators (a list such as
  `['administrator', 'editor']` of those roles). Until they have set it up, their sessions reach
  only "Mein Konto": right after signing in the editor shows the setup first, and they cannot
  switch it off.

### Forgotten passwords

Where the site sends [e-mail](#e-mail) (`/api/werft/status` reports `"mail": true`), the sign-in
form offers "Passwort vergessen?". The gateway then sends a link to the admin that sets a new
password and signs in:

- The answer is the same whether the address has an account or not ("Wenn es zu dieser Adresse ein
  Konto gibt, …"), and the e-mail goes out after it, so neither the text nor the timing shows which
  addresses exist. Requests count like [sign-ins](#sign-in): 3 per address entered and 20 per
  client address, then a wait; for the address entered it starts at 15 minutes, grows to an hour
  and is forgotten only after a day, so one address gets about 25 such e-mails a day (on Cloudflare without `WERFT_KV`, per
  isolate). That bounds what a stranger can make the site send, and the mail provider's quota.
- The link is signed with `WERFT_SECRET`, lasts an hour and is tied to the password, so it stops
  working once a password was set with it or in another way. Its token sits after `#`, so it does
  not reach server logs, and the admin removes it from the address once used. A new password ends
  the user's other sessions and clears failed sign-ins for the account.
- The link leads to the admin at the root of the host (`/admin/`, whatever the site's `base`). Its
  address never comes from the request's Host header: on Cloudflare Pages it is the host the
  request came to, `werft dev` uses its own listening address, and `werft serve` the host of the
  site setting `url`. Without one, no e-mail is sent and the log says so.
- Without an e-mail driver the form does not offer it; an administrator sets a new password on
  "Benutzer".

### Preview links

"Vorschau-Link" under a page or post in the editor shares the entry as saved, a draft too, with
people who have no account, for example a client who is to approve it. Whoever may change the
entry creates a link (valid 1, 7 or 30 days), copies it and revokes it there.

- The gateway renders the entry from the branch head with the site's theme, the same code as the
  build, at `/api/werft/preview/<token>`: a draft or scheduled entry as if published, a post
  without a page of its own on the page that lists posts, links in another language as the build
  sets them. Later saves show there too.
- The page carries `noindex` (meta tag and `X-Robots-Tag`), is not cached, sends no referrer (so
  the link does not reach the hosts of its images or fonts), and has `<base href>` set to the
  entry's folder on the site, so stylesheets, images and links work.
- It runs in a sandbox (`Content-Security-Policy: sandbox`, without `allow-same-origin`): it is
  served on the admin's host, and a script in a draft must not act there for whoever opens the
  link. In the sandbox the page has no origin, so the browser loads the site's own web fonts and
  `type="module"` scripts only with CORS. For fonts (`.woff2`, `.woff`, `.ttf`, `.otf`) `werft dev`
  and `werft serve` send `Access-Control-Allow-Origin: *`; Cloudflare Pages
  [sends it](https://developers.cloudflare.com/pages/configuration/serving-pages/#headers) with every
  static file, unless a `_headers` file removes it. A proxy in front has to keep it. The editor's
  thumbnails of sections and templates load their fonts the same way. Module scripts may be
  missing from a preview on a Node server.
- The token is signed, ends with its date, and is listed in `.werft/sessions.json` on the branch
  `werft-sessions` (see [Sessions](#sessions)) until it expires or is revoked. Every view reads
  the list, so a revoked link stops at once. Creating and revoking are one commit each there.
- A view reads the list and the content with a few GitHub requests (100 files per GraphQL request)
  and renders one page. Its CPU time on Cloudflare (the free plan allows 10 ms) is unknown: open a
  link and read the function's CPU time in the Pages project's metrics. Media keep their
  originals (no sizes or variants, as in the editor's preview).

### Not-found page

A page with the slug `404` (`content/pages/404.json`, per language in `content/<lang>/pages/`)
builds to `404.html` (`en/404.html`), stays out of `sitemap.xml` and is noindex. Every host answers
an address the site does not have with the nearest one and status 404:

- Cloudflare Pages finds `404.html` on its own.
- `werft dev` and `werft serve` answer with the nearest `404.html` above the address
  (`en/404.html` for `/en/…`, else `404.html`), else with "Not found".
- On PHP web space the build writes `ErrorDocument 404 /404.html` into `.htaccess` (and
  `en/.htaccess` for a language with its own page); the receiver accepts these lines. The root
  `.htaccess` then exists even without redirects and applies to the whole web space: a hand-made
  `.htaccess` already there stops the publish (see [PHP web space](#php-web-space-ionos-and-similar));
  move its lines elsewhere or remove it first.

The page is shown at the address that was asked for, so its relative links would start from there;
[`ctx.head()`](#install) writes `<base href>` for its folder, so the theme's `ctx.url()` addresses
and the links in the content work. Call it before the theme's stylesheets and scripts, since an
address before `<base>` still starts from the requested one. On this page an anchor alone (`#main`, a skip
link) leads to the home page of its folder, so the page is best kept without one. A theme that writes
its own head gives the page root-relative addresses instead.

### Scheduling

An entry with status "Veröffentlicht" and a future "Veröffentlichen am" (`publish_date`) is left out
of the build until it is due. An optional "Ausblenden am" (`unpublish_date`, also on patterns and
single sections) leaves the entry, pattern or section out again once that time has passed, and the
editor marks it "Abgelaufen". After its end date, a page or post drops out of the build and its
address answers with the 404 page (no redirect is added); links in the content that point to it
stay as they are and lead there, and menu items that point to it are left out (see [Menus](#menus)). Publishing or hiding changes no file, so something must rebuild the
site after the date passes. The gateway's `/api/werft/tick` does that when a publish or unpublish
date has passed since the last build, once per due change (again after 15 minutes if that build did
not happen), and does nothing otherwise. It needs a signed-in user or the tick key.

- `werft serve` calls it every 5 minutes.
- On Cloudflare Pages something must call it: every admin page load does. For an exact time, set
  `WERFT_TICK_KEY` (e.g. the output of `npx werft secret`) and let an external cron service or a
  Cloudflare Worker with a cron trigger request `https://<site>/api/werft/tick?key=<WERFT_TICK_KEY>`.
- On a site deployed by its `deploy` job (see [Cloudflare Pages](#cloudflare-pages-default)), set
  `WERFT_DEPLOY_WORKFLOW` to that workflow's file (`gate.yml`): the tick starts it on the
  production branch (`workflow_dispatch`, which the template above has), so a due entry goes live
  only after `gate` passed. This needs "Actions: Read and write" on the repository: the werft-cms
  app asks for it with a separate token (installations that have not accepted it yet keep saving
  as before), a token needs it besides "Contents". Until then, or when the workflow lacks the
  trigger, the tick answers 502 with the reason, and the editor shows it to administrators. If the
  started gate fails, the entry stays due; a Cloudflare isolate does not start the workflow again
  for the same commit, but another isolate may, at most every 15 minutes, until a commit passes.
- `WERFT_DEPLOY_HOOK` instead (a Cloudflare deploy hook) makes Cloudflare build and deploy
  production directly, which bypasses `gate`. With neither, a due entry goes live with the next
  deploy.

Dates are entered in the editor's time zone and stored in UTC. If the end date is at or before
the publish date, the entry never goes live. The editor and `werft check` warn about this.

`werft check` reports invalid date and datetime values, including scheduling dates, even when
the field has no date limits. A build treats an unreadable end date as having no scheduled
expiry and hides entries with an unreadable publish date.

The editor blocks saving changed content with an invalid date. If an optional date field looks
empty, pick a date and then clear it to remove the stored value.

### E-mail

The gateway sends e-mail through a driver ([mail.js](gateway/mail.js)) that the environment
names: `WERFT_MAIL` is the driver, `WERFT_MAIL_FROM` the sender address (Pages environment
variables, or the environment of `werft serve` and `werft dev`). Without `WERFT_MAIL`, `werft dev`
uses `log`; `werft serve` and Pages send nothing, and `/api/werft/status` reports `"mail": false`.

| `WERFT_MAIL` | Sends | Also set |
|---|---|---|
| `log` | nothing: prints each e-mail to the log, links for a new password too, so it is for development and trying out | |
| `cloudflare` | through [Cloudflare Email Service](https://developers.cloudflare.com/email-service/) (its REST API; Pages Functions cannot use the `send_email` binding) | `WERFT_MAIL_ACCOUNT` (the account ID), `WERFT_MAIL_KEY` (an API token with "Email Sending: Edit") |
| `brevo` | through [Brevo](https://www.brevo.com/)'s transactional API | `WERFT_MAIL_KEY` (an API key) |
| `resend` | through [Resend](https://resend.com/)'s API | `WERFT_MAIL_KEY` (an API key) |
| `smtp` | through an SMTP server; `werft serve` and `werft dev` only, not on Cloudflare | `WERFT_MAIL_HOST`, `WERFT_MAIL_PORT` (default 587), `WERFT_MAIL_USER` and `WERFT_MAIL_KEY` (the password) when the server wants a login |

A missing setting stops the gateway at start with a message naming it. Mark `WERFT_MAIL_KEY` as
a secret. What each provider costs (as of October 2026; check its pricing page):

- `cloudflare`: Email Sending is in beta. It is free only to the destination addresses verified in
  the Cloudflare account (enough for notifications to the site's owner); any other recipient, such
  as a visitor or a new password, needs the Workers Paid plan.
- `brevo` and `resend`: a free plan with a daily limit (Brevo 300 e-mails a day, Resend 100 a day
  and 3,000 a month), paid plans above it.
- `smtp`: whatever the mail server's provider charges. werft always encrypts: port 465 speaks TLS
  from the start, any other port must offer STARTTLS, and the server's certificate must be valid;
  it never sends the password unencrypted. Domains with umlauts go out in punycode; an address with
  umlauts before the @ cannot go over SMTP, so such a recipient fails the e-mail and such a
  reply-to is left out.

The sending domain (the one in `WERFT_MAIL_FROM`) has to prove it may send, or the e-mails land in
spam: an SPF and a DKIM record, which the provider names when the domain is added there, and a
DMARC record (`_dmarc.<domain>`, e.g. `v=DMARC1; p=none`). Cloudflare adds them itself when the
domain's DNS is at Cloudflare (Email Service → Email Sending → Onboard Domain); for Brevo and
Resend, add the domain in their dashboard and its records at the DNS host; for SMTP, the mail
server's provider names them.

See [Personal data](#personal-data) for what each mail driver sends and what the provider keeps.

Every driver gets the same checked message (one to 20 recipients, plain addresses, subject and
sender name on one line), so a value from a visitor cannot add a header. A driver for another
provider is a small file next to [mail.js](gateway/mail.js) and an entry in its `DRIVERS`. Tests use
`memoryMail()`, which keeps the e-mails it gets in `sent` and fails while `failure` is set; the
provider drivers are tested against fakes of their APIs ([fake-mail.js](test/fake-mail.js)).

### Form submissions

See [Personal data](#personal-data) for where submissions go on each host.

A form posts to the gateway at `/api/werft/forms/<form>`, where `<form>` is a file in
`content/forms/` ([submissions.js](gateway/submissions.js)) that takes submissions: `"receive": true`
in it ("Einsendungen annehmen" in the editor; the default language's form decides, a translation
only for a form the default language lacks). Any other form,
such as one that posts to `mailto:` or another service, answers 404, so nobody can fill the
submissions through it. werft 0.6 took submissions for every form: after updating, switch it on
for each form that posts to the gateway. By default the gateway commits each submission as
`.werft/submissions/<form>/<time>-<random>.json` to the branch `werft-submissions`, which it creates
with the first one; the site's own branch and history stay untouched. Administrators and editors
read them in the editor under "Einsendungen" (in the menu, and on a form, when a form takes submissions or
some are still kept; `#submissions` in the address opens it at any time), download them as
CSV and delete them. In the CSV, a cell that begins with a tab or line break, or whose
first non-whitespace character is `=`, `+`, `-` or `@`, gets a leading `'`, so a visitor's text never becomes a
spreadsheet formula. Submissions hold personal data: keep the
repository private.

JSON submissions keep strings, convert booleans to text, and keep only string elements in arrays.
Other JSON values count as empty. A translated form without fields uses the default form's field
definitions, including required fields.

Deleting is final: the gateway replaces `werft-submissions` with one new commit holding the
remaining submissions and no history, so no branch leads to a deleted submission any more. Copies
made before stay where they are: a clone that fetched the branch, and on GitHub the old commits,
which are unreachable but can still be fetched by their id until GitHub cleans them up (GitHub
Support removes them on request). werft 0.4.0 kept submissions on the site's branch; delete those
there (`git rm -r .werft/submissions`), they remain in that branch's history.

#### Rendering forms

Every theme that declares `formFields` or a `fields.relation(..., 'forms')` field gets werft's default form model in the editor: title, fields ("Feld hinzufügen": Text, E-Mail, Telefon, Auswahl, Ankreuzen, Nachricht, Einwilligung with a link to the privacy page), submit button text and optional redirect page, followed by the gateway settings below. A theme can extend or override fields through `formFields` as before, or opt out with `formFields: false`.

The theme keeps its own `<form>` and styles and uses `ctx.formFields(form)` and `ctx.formHidden(form)` ([forms.js](lib/forms.js)) for the controls and hidden gateway inputs:

```js
// In a theme block:
form: {
  label: 'Formular',
  fields: [fields.relation('form', 'Formular', 'forms')],
  render: (section, ctx) => {
    const form = ctx.form(section.form);
    if (!form) return ctx.html``;
    return ctx.html`<form method="post" action="/api/werft/forms/${form.slug}" aria-label="${form.title}">
      ${ctx.formFields(form)}
      ${ctx.formHidden(form)}
      <button type="submit">${form.button || 'Absenden'}</button>
    </form>`;
  },
},
```

Explicit field names in the default forms editor must not start with `_` or equal `cf-turnstile-response`.

- `ctx.formFields(form)` renders labelled, accessible controls (`.werft-field`, `.werft-field-label`, `.werft-field-input`, `.werft-field-hint`, `.werft-field-error`, `.werft-field-check`, `.werft-field-link`) with `required`, `autocomplete` for e-mail and phone, hints linked via `aria-describedby`, and unique IDs per page. Pass a single field or slice (`ctx.formFields(field)`) when a theme wants to lay out or render individual controls itself.
- The consent field (`type: 'consent'`) links its `privacy_label` (default "Datenschutzerklärung") inside the label to `privacy_url`, falling back to a published `datenschutz` or `privacy` page when left empty. `werft check` reports a consent field that has neither.
- When a site uses `ctx.formFields()`, the build adds `_werft/form.js`, which keeps native HTML constraint validation intact (so theme `submit` handlers never run with invalid fields) and shows inline German or English error messages (`.werft-field-invalid`, `aria-invalid="true"`) via a capturing `invalid` listener, moving focus to the first invalid control. Without JavaScript, native browser validation applies.
- `ctx.formHidden(form, options)` renders the `_gotcha` honeypot, `_lang` (`ctx.lang`), `_redirect` (from `options.redirect` or `form.redirect`, resolved to a root-relative path on the site) and, when `turnstileSiteKey` is set in `werft.config.js` (or `options.turnstileSiteKey`), the Cloudflare Turnstile widget and script.
- Themes can write their own form markup. Use the same names in the markup and the form definition for fields marked required in the editor.

```html
<form method="post" action="/api/werft/forms/newsletter">
  <label>E-Mail <input name="email" type="email" required></label>
  <input name="_gotcha" tabindex="-1" autocomplete="off" hidden>  <!-- bots fill it in -->
  <input name="_redirect" type="hidden" value="/danke.html">       <!-- optional -->
  <button>Abonnieren</button>
</form>
```

- The body is urlencoded, multipart (files are dropped) or a JSON object; repeated names become lists. At
  most 64 KiB per request, 50 fields and 20,000 characters; fields whose name starts with `_` are not stored.
- Each field declared with `"required": true` needs a non-blank value. Required consent
  checkboxes need a value that is not a clear no (`false`, `0`, `no`, `off`, `nein` or empty); any other value, such as a checkbox's own `on` or `Ja`, counts.
  The gateway uses the field names from `ctx.formFields()` and checks the page language's field
  list when present, otherwise the receiving form's field list. Missing values return 422 before
  storing or sending mail.
- A non-blank `_gotcha` value gets the normal reply and stores nothing. Blank values and JSON
  `false` leave the honeypot empty.
- A plain form post gets a short thank-you page with a link back, or a redirect to `_redirect` (a
  path such as `/danke.html`, without spaces or control characters) on the site the form was on.
  The page the form was on (its referer) counts only on the gateway's own host or the host of the
  site setting `url`; a post from anywhere else is sent to that path on the `url` (else on the
  gateway's host) and gets no link back, so the site's domain cannot redirect to another site.
  The Node gateway uses its listening address as its own origin. On PHP web space or behind a
  Node reverse proxy, set `url` to the public address. A request with `Accept: application/json` gets
  `{ "ok": true }` or `{ "message": … }` with the status.
- The thank-you page and the messages are in the language of the page the form was on: the field
  `_lang` if it names one of the site's [languages](#languages), else a folder of the page's address
  named after one (`en/kontakt.html`), else the default language; a site without `languages` takes
  `lang` from its settings. A form posted from another host (PHP web space) sends only that host as
  referer, so there the theme writes the language into the form:
  `<input name="_lang" type="hidden" value="${ctx.lang}">`. The text after sending is
  the form's `thanks` ("Text nach dem Absenden" in the editor) in that language, else werft's own
  (German and English), else the default language's `thanks`, else werft's German one, marked with
  its language. A translation whose `thanks` is still the original's (the editor copies the whole
  form) counts as having none.
- A submission is not a content change: `werft serve` does not rebuild for it, and on Cloudflare
  Pages the excluded preview branch (step 3 above) keeps it from starting a build (the free plan has
  500 a month). `werft dev` and `werft serve` commit to the local `werft-submissions` branch and
  leave the working tree alone.
- On PHP web space the form's `action` is the build host's gateway, e.g.
  `https://<project>.pages.dev/api/werft/forms/newsletter`.
- With [e-mail](#e-mail) set up, a submission can also be sent by e-mail (see below).

#### E-mail for a submission

In the editor, each form has "E-Mail bei neuer Einsendung" (the field `notify` of
`content/forms/<form>.json`):

```json
{ "title": "Anfrage", "notify": { "to": "team@example.org, chef@example.org", "confirm": true,
  "confirm_subject": "Ihre Anfrage", "confirm_text": "Danke, wir melden uns bis morgen." } }
```

- `to`: the addresses that get each submission ("Neue Einsendung: <title>", one line per field, in
  the [admin's language](#the-admins-language) of a recipient who is a user),
  separated by commas. The reply-to is the visitor's address: the field `email` (`e-mail`,
  `mail`), else the first field that holds an address.
- `confirm`: the visitor gets a confirmation to that address, with `confirm_subject` (default
  "Ihre Nachricht an <site name>") and `confirm_text` (default "Vielen Dank, Ihre Nachricht ist
  angekommen."). It holds nothing the visitor wrote, so nobody can send their own text to someone
  else through the site, and each address gets at most one a day, from any form of the site. The
  gateway finds the confirmations of the last day in the names of the submission files, which carry
  a short keyed hash of the address; deleting a submission resets this for its address. Rarely
  (about one in 65,000 submissions of that day) a visitor goes unconfirmed because another
  submission's file name looks the same. With confirmations on, use [Turnstile](#spam) so bots
  cannot send them to strangers.
- The submission is stored first. An e-mail that fails is written to the log and the visitor still
  gets the normal reply, so nothing is lost; it stays under "Einsendungen".
- The recipients and whether to confirm are read from the form in the default language; the editor
  shows them there only. They are part of the content: anyone who can read the repository, and the
  theme through `ctx.form()`, sees the addresses. The confirmation's subject and text come from the
  form in the page's language, with the same fallbacks as `thanks`.

#### E-mail only

Turn off "Einsendungen speichern" in the form or set `"store": false` in its JSON. Leave
`"receive": true`, configure an e-mail driver and set 1 to 20 distinct, valid `notify.to` addresses.
Deleting a form is refused if it would make a translation receive mail-only submissions without that setup.
The same form stays on the site. The team gets the submitted fields by e-mail. The gateway
writes no submission fields or submission file, and there is nothing new to read or export
under "Einsendungen". Previously stored submissions remain until deleted. The `log` driver is
allowed for this mode only under `werft dev`, where it prints the message for testing.

If the team message cannot be sent, the gateway returns 502 with a message in the visitor's
language. The plain HTML response keeps the entered text in fields for retry. With Turnstile,
return to the original form for a new security check. Themes posting with `Accept: application/json`
can show the error beside their existing fields and clear them only on success. Once the team
message is accepted, the visitor gets the usual thanks or redirect. An optional confirmation
can fail separately without asking the visitor to send the team message again.

For an optional confirmation, the gateway keeps only an empty file named
`.werft/confirmations/<UTC day>/<HMAC-SHA-256>` on `werft-submissions`. The HMAC uses the
gateway secret, the lowercase address and the UTC day. This reserves at most one confirmation
per address per UTC day across email-only forms and also counts when sending confirmations
for stored forms. Recent stored confirmations count toward the email-only limit too. The next
successful submission or scheduled tick after the UTC day ends removes expired markers and
rewrites the branch without the old history. Without confirmations there is no confirmation
record. Providers and mailboxes still receive e-mail as described under [Personal data](#personal-data).

#### Spam

- `_gotcha` above stops simple bots.
- Stored forms take at most 60 submissions in the last hour. Email-only forms allow 60
  delivery attempts per form per clock hour per running gateway instance through a temporary
  in-memory count. Above the limit the gateway returns status 429 ("Gerade kommen sehr viele
  Nachrichten an …"). This bounds what a flood costs in commits and GitHub requests, and it also
  turns away real visitors while a flood lasts.
- [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/) (free, also outside
  Cloudflare hosting) stops most bots without a puzzle: create a widget for the site's domain in the
  Cloudflare dashboard (Turnstile → Add widget), set `turnstileSiteKey` in `werft.config.js` so
  `ctx.formHidden(form)` renders the widget and script automatically, and put its secret key in
  `TURNSTILE_SECRET_KEY` (Pages environment variable, or the environment of `werft serve`). The
  gateway then takes only submissions Turnstile confirms, from every form of the site. Themes that
  write their own form markup include the widget and script themselves:

```html
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
<form method="post" action="/api/werft/forms/newsletter">
  …
  <div class="cf-turnstile" data-sitekey="<site key>"></div>
  <button>Abonnieren</button>
</form>
```

### Personal data

werft sets no cookies for public pages or form submissions. [Embeds](#embeds) load nothing from
third parties until the visitor consents; if the visitor ticks the optional per-visit checkbox,
`_werft/embed.js` keeps the consented provider IDs in `sessionStorage` (`werft-embed-consent`)
until the browser tab closes. The built-in editor loads its own assets and libraries from the
editor's host and uses the system font. A site's theme, preview content or hosting settings can add
external requests or cookies.

#### On every gateway

| Data | Where it goes | How long it is kept |
|---|---|---|
| Sign-in and account details | The gateway checks passwords and two-factor codes. The site's git branch stores names, e-mail addresses, roles, language, password hashes and, when enabled, encrypted two-factor secrets and hashed recovery codes in `.werft/users.json`. Editor saves record the editor's name and e-mail as commit author. | Accounts stay until removed. Past versions and authors remain in git history. |
| Active sessions | The browser's open editor holds the access token. The browser holds the refresh token in the `werft_refresh` cookie, scoped to `/api/werft/`. The tokens contain the account's e-mail address. | Access token valid for 12 hours, refresh token for 30 days. Renewal issues new tokens. |
| Sign-outs, preview links and alerts | `.werft/sessions.json` on `werft-sessions` holds ended session IDs, consumed two-factor tickets, e-mail addresses and times for sign-outs on all devices, and preview link records with the creator's address; `.werft/revisions/` holds changes kept for later with the name and e-mail address of who kept them; `.werft/alerts.json` on the same branch holds keys of reported publish failures. | The next write drops expired session and preview entries and keeps at most the 50 newest alert keys. All-device sign-outs count for 365 days and preview links last 1, 7 or 30 days unless revoked sooner. Changes kept for later stay until published or dropped. Past records remain in git history. |
| Editor browser data | Local storage holds the remembered e-mail addresses and device tokens, editor preferences and unsaved edits. | Device tokens are valid for 365 days. The browser can keep their records and preferences until its site data is cleared. Saving, discarding or signing out removes the corresponding unsaved edits. |
| Accepted form submissions with storage enabled | The gateway commits the form name, time and submitted fields to `.werft/submissions/` on `werft-submissions`. The saved file excludes the request's IP address and referrer. A file name can include a short keyed hash of the visitor's e-mail for confirmations. | Until deleted by an editor or administrator. Deleting rewrites the branch without its old history. Clones, CSV downloads, e-mails and old git objects can still hold copies. |
| Confirmations for email-only forms | Only the UTC day and a keyed hash of that day and the lowercase address, as an empty file on `werft-submissions`. | Until the first successful submission or cleanup tick after the UTC day ends. Unreachable Git objects and clones can still hold the marker. |

Sign-in limits use hashed keys based on e-mail, IP address (IPv6 by /64), device or session ID.
In memory, counts stop applying after an hour without attempts, or a day for password-reset
counts by e-mail. The process can keep expired entries in memory until they are replaced,
evicted or the process ends.

#### Cloudflare Pages

| Data | Where it goes | How long it is kept |
|---|---|---|
| Page and editor requests, including sign-ins and form posts | Cloudflare serves the site and runs the gateway. It receives the requests, including client IP addresses. | Cloudflare's [Pages Functions live logs](https://developers.cloudflare.com/pages/functions/debugging-and-logging/) are transient. Any separate request logging follows the site's settings and provider. |
| Git records above | The gateway sends files and commit metadata to the site's GitHub repository (or configured GitHub Enterprise Server) through the [GitHub API](https://docs.github.com/en/rest/git/commits). | The git lifetimes above apply. On GitHub, old commits can remain accessible by commit ID after a rewrite. See [Removing sensitive data](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository). |
| Failed sign-in and password-reset counts | Function memory and, with `WERFT_KV`, [Cloudflare Workers KV](https://developers.cloudflare.com/kv/api/write-key-value-pairs/) store the hashed keys, counts and times. | The gateway sets KV expiry to the wait for the next attempt plus one hour (one day for reset counts by e-mail). |
| Builds | In the setup above, GitHub Actions checks out the site branch, including its account file, and uploads the build to Pages. Cloudflare's [Git integration](https://developers.cloudflare.com/pages/configuration/git-integration/) reads the source for configured preview builds. | [GitHub workflow logs](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository) follow the repository's retention settings. [Pages deployments](https://developers.cloudflare.com/pages/platform/limits/#deployments) stay for 30 days, with the latest 100 and the current production deployment kept longer. |

#### Own server or local development

| Data | Where it goes | How long it is kept |
|---|---|---|
| Page, editor and gateway requests | `werft serve` or `werft dev` handles them on the Node host. With a reverse proxy, the proxy receives the requests first and its IP address is what Node uses for sign-in limits. | The Node adapter writes errors to its log. Log retention depends on the server and any proxy. Sign-in counts live in Node memory. |
| Git records above | The local checkout. The Node adapter makes local commits. A push sends the branches it includes to the configured git host. | The git lifetimes above apply. Each remote and checkout keeps its own copies. |

#### PHP web space

| Data | Where it goes | How long it is kept |
|---|---|---|
| Public page requests | The PHP web host receives them, including client IP addresses. | Access logs and their retention depend on the web host. |
| Published content | The build machine sends changed public files to the PHP receiver, which also keeps a list of their paths and hashes. | The published files stay until replaced or removed by a later publish. The host sets its own backup retention. |
| Editor and form requests, accounts, sessions and submissions | Editors use the admin on the build host. Forms handled by werft post straight to the build host's gateway, when there is one. | Follow the gateway host's table above. A build and publish from a local computer can also supply just the static site. |

#### Optional services

| Service | What it receives | How long it is kept |
|---|---|---|
| Cloudflare Turnstile | The theme embeds Cloudflare's widget, which loads in the visitor's browser and collects what [Cloudflare's Turnstile addendum](https://www.cloudflare.com/turnstile-privacy-policy/) describes. The gateway sends Cloudflare the widget token, its secret and, when present, the visitor's IP address from `CF-Connecting-IP` as `remoteip`. | The [token is valid for five minutes](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/), and werft does not save it. Cloudflare handles the widget data under its own policy. |
| Cloudflare Email Service | The message described below, via its API. | The [Activity log](https://developers.cloudflare.com/email-service/observability/logs/) shows delivery details. Message previews are [on by default for sending domains onboarded since 2026-07-02](https://developers.cloudflare.com/changelog/post/2026-07-17-email-message-preview/) and kept for about seven days; they can be turned off in the sending domain's settings. |
| Brevo | The message described below, via its transactional API. | Transactional logs and any saved previews follow the account's [retention settings](https://help.brevo.com/hc/en-us/articles/4415743225746-Configure-a-custom-retention-period-for-your-transactional-logs-and-email-previews). |
| Resend | The message described below, via its API. | Resend [stores e-mail and logs in the United States](https://resend.com/security/gdpr), for 30 days on Free, Pro and Scale, with flexible retention on Enterprise. |
| SMTP | The configured SMTP server receives the message below from `werft serve` or `werft dev`. | The SMTP provider and receiving mailboxes set their own retention. |
| `log` mail driver | Recipients, reply-to, subject and message text go to the gateway log, including password-reset links, which work for one hour. This is the default in `werft dev` when no driver is set. | As long as that log or a copy is kept. |

Every mail driver receives the sender address and optional name, recipient addresses, subject,
plain text and any reply-to address. A team notification includes what the visitor wrote and
uses their address as reply-to when available. A visitor confirmation sends the site's confirmation
text to the visitor's address. A password-reset e-mail includes a link valid for one hour. A
not-live alert goes to administrators and `WERFT_ALERT_TO` with the failure reason and a link to
the editor.
Messages delivered to mailboxes follow the receiving provider's and recipient's retention settings.

### Site search

With `search: true` in the theme, the build writes a search index per language and a small script,
and `ctx.search(options)` renders a search box in the page frame or a block. The visitor's browser
loads the index the first time the box is used and searches it itself: no other service, the same
on Cloudflare Pages, a Node server and PHP web space. Without the option `ctx.search()` throws.

```js
html`<header>${ctx.search({ label: 'Suche', placeholder: 'Suchbegriff', empty: 'Nichts gefunden.' })}</header>
  <main>${ctx.blocks(page.sections)}</main>`
```

- The index is `_werft/search/<ctx.lang>.json`: `{ lang, entries: [{ url, title, text }] }`, one
  entry per published page and post page of the language (a language that shows the default
  language's posts lists those), except those set to `noindex` in SEO.
  `url` is relative to the site's root (`''` for the home page, `en/` for the English one,
  `kontakt/` for a page), `title`
  is the entry's title (else its first `<h1>`), `text` the text of the page's `<main>` (else its
  `<body>`) without `<nav>`, `<search>`, scripts and styles. Put the content in `<main>`, so the
  menu, header and footer do not make every page match.
- The script `_werft/search.js` (3.0 KB, 1.2 KB gzipped, no dependencies) shows the box, which is
  hidden until then (without JavaScript there is no box that does nothing), and lists up to 10
  matches while the visitor types: every word must occur in the title or the text, case and accents
  are ignored (`fahre` finds "Fähre"), matches in the title come first, each with an excerpt.
- Markup to style: `<search class="werft-search"><form data-werft-search="…"><label><span>Suche</span>
  <input type="search" name="q"></label><ul aria-live="polite">` with one `<li><a>title</a><p>excerpt</p></li>`
  per result, or one `<li>` with the `empty` text. The texts default to German; a site in several
  languages passes them per `ctx.lang`.
- The index holds the text of every public page and is loaded whole, so it suits small sites; its
  size is that of the site's text.
- The editor's preview runs no theme scripts, so the box does not show there.

## Compatibility

Last verified on 18 October 2026 with werft 0.5.0 and `main`: the gate on Node 22 and 24 with PHP
8.3 (GitHub's `ubuntu-24.04` runner).

- Admin: a current Chrome, Edge, Brave, Firefox or Safari (import maps and ES modules).
- Build and `werft serve`: Node 22 or newer. Receiver: PHP 7.4 or newer.

### Known limits

- "Gelöschte Inhalte" reads the file list of every commit it searches, one gateway request each;
  on GitHub storage each costs a commit and a tree request (plus one per directory level of
  `WERFT_DIR`), so a search of 100 commits counts at least 200 requests against the rate limit (from the code, not measured).
  A page moved to a new address is not listed when its old address redirects or its content was
  unchanged by the move.

- On Cloudflare each call of `/api/werft/tick` reads the content from GitHub with a handful of API
  requests, which count against the token's or the app installation's rate limit; a cron every
  few minutes is fine.

## Development

The gate is `npm test` (Node's test runner; the publish test needs `php` and skips without it). It
also unpacks the package a site installs and checks that it loads, builds a site with its admin
and holds every file it imports, and it scans the tracked files for credentials.
GitHub Actions runs it on Node 22 and 24 for every push to `main` and every pull request, in the
job `gate` ([gate.yml](.github/workflows/gate.yml)).

A single file: `node --test test/gateway.test.js`; a single test:
`node --test --test-name-pattern "<test name>" test/*.test.js`. How to contribute:
[CONTRIBUTING.md](CONTRIBUTING.md).

### Releasing

Releases are made by [release-please](https://github.com/googleapis/release-please)
([release.yml](.github/workflows/release.yml)). It keeps a release pull request open, built from
the [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) on `main`: the next
version (while werft is 0.y.z, a breaking change raises y), set in `package.json`,
`package-lock.json` and this README, and the new entries in [CHANGELOG.md](CHANGELOG.md).
Maintainers merge it; that tags `vx.y.z`, creates a GitHub release with the same notes and
publishes the tag to npm (see [Publishing to npm](#publishing-to-npm)). The
[releases page](https://github.com/frontierdsgn/werft/releases) lists what changed in every
version, so whoever runs a werft site can read it before moving to a new tag.

The workflow signs in as a GitHub App (repository variable `RELEASE_APP_CLIENT_ID`, secret
`RELEASE_APP_PRIVATE_KEY`; the app needs "Contents", "Pull requests" and "Issues": read and write),
because a pull request opened with the workflow's own token gets no `gate` run. Without the
variable the workflow does nothing.

#### Publishing to npm

The job `npm` in [release.yml](.github/workflows/release.yml) publishes each release from its tag
to npm as `@phaseonebig/werft`, with npm trusted publishing: npm accepts the workflow's GitHub
OIDC token instead of an npm token, and the package carries a provenance statement that links it
to the workflow run. The job runs only after release-please created a release in that run, only in
`frontierdsgn/werft` (not on forks; pull requests do not start release.yml), and only while the
repository variable `NPM_PUBLISH` is `true`. If it fails, re-run the job from the workflow run; the
tag and the GitHub release stay.

Setup, once, by the owner:

1. On npmjs.com, create the organization `phaseonebig` (it owns the scope `@phaseonebig`).
2. npm offers trusted publishing only for an existing package: publish the first release named
   `@phaseonebig/werft` by hand, from a clean checkout of its tag, signed in with `npm login`:
   `git switch --detach vX.Y.Z && npm publish`. This one version has no provenance.
3. Shortly before merging the next release pull request: on npmjs.com, package
   `@phaseonebig/werft` → Settings → Trusted publishing → GitHub Actions: organization or user
   `frontierdsgn`, repository `werft`, workflow filename `release.yml`, environment `npm`, and
   under "Allowed actions" enable `npm publish` (the workflow publishes directly; new
   configurations allow only `npm stage publish`, and npm would refuse the job's publish). npm
   lets a new trusted publisher expire unless a publish through it succeeds within 2 days; if it
   expired, register it again. Under "Publishing access", choose "Require two-factor
   authentication and disallow tokens", and revoke any token made for step 2.
4. On GitHub, Settings → Environments → New environment `npm`, with deployment branches limited
   to `main` and `release/v*`.
5. Settings → Secrets and variables → Actions → Variables: `NPM_PUBLISH` = `true`.

#### A patch release while main holds breaking changes

A security fix ships as a patch release of the newest minor, without unrelated breaking changes
([SECURITY.md](SECURITY.md)). If `main` holds no breaking change since the newest tag, release it
from `main` as usual. Otherwise:

1. Create a release branch from the newest tag, for example from `v0.6.0`:
   `git push origin v0.6.0:refs/heads/release/v0.6`. Only from the newest tag: npm marks every
   version it publishes as `latest`. Protect `release/v*` like `main` (pull request, required
   `gate`). A tag from before npm publishing (`v0.6.0` and older) has a release.yml that runs on
   `main` only and the package name `werft`: first land on the branch a pull request titled
   `chore: publish release/v0.6 to npm` that takes `.github/workflows/release.yml` from `main` and
   main's package metadata (`name`, `repository` and `publishConfig` in `package.json`, the name in
   `package-lock.json`, `package-name` in `release-please-config.json`) and the resolve hook at the
   top of `test/visual-map.test.js`, without which the renamed package fails the gate. A `chore`
   commit leaves the next version a patch.
2. Land the fix on it with a pull request titled `fix: …` (a `feat` or a breaking change would
   raise the minor). The gate runs on pull requests to every branch.
3. release.yml opens a release pull request against the release branch; merging it tags the patch
   release (`v0.6.1`), creates its GitHub release and publishes it to npm, as from `main`.
4. Land the same fix on `main` with its own pull request, so the next minor holds it.
5. For a vulnerability, publish the repository security advisory with the affected package
   (ecosystem npm, package `@phaseonebig/werft`), the affected versions and the patched version,
   so that Dependabot alerts and `npm audit` report it. Then move the sites:
   `npm run update-sites -- v0.6.1`.

#### Moving the sites to a release

```sh
npm run update-sites              # the newest tag; or: npm run update-sites -- v1.2.3
npm run update-sites -- --dry-run # commits in temporary clones, pushes nothing
npm run update-sites -- --repo owner/name --accept-changes # accept changes for one site
```

By default the script considers every repository in the frontierdsgn organization whose root
`package.json` has the dependency `werft` as `github:frontierdsgn/werft#vX.Y.Z` or as
`npm:@phaseonebig/werft@X.Y.Z` (also with `^` or `~`); it keeps that form when it moves the site.
Use `--repo owner/name` to select one.
An update opens a pull request to the site's default branch with one commit touching
`package.json` and `package-lock.json` on the branch `build/werft-vX.Y.Z`, titled
`build(deps): bump werft from … to …`. Before committing, the script runs `werft smoke` and the
site's own gate (`npm run gate`, if defined) on the newly installed werft, and builds each site
with its old and its new werft. The target release must include `werft smoke`. A site whose smoke
check, gate or build fails is reported as failed with the last lines of the output, and nothing
is pushed. If the public pages differ (anything outside
`admin/` and `_werft/build.json`), the site is held back and the changed files are listed; check
them with `npm run dev` in the site, then rerun with `--repo owner/name --accept-changes`
to accept the changes for that site.

A breaking step (a different minor version while on 0.y.z, or a different major version) is held
back even if the public build would be identical. The script prints the breaking changes from the
releases being crossed, with a link to the release notes if it cannot find them. Use `--repo owner/name
--accept-changes` to prepare a pull request, add any required content or config changes to it, and
merge it manually once its gate passes. Other non-patch steps also require manual merge.

For a patch update, the script waits up to 30 minutes for the site's `gate` check on the pull
request's head commit. Once that check concluded `success`, it squash-merges the pull request
(`gh pr merge --squash --delete-branch --match-head-commit <sha>`) and prints the merge commit and
the `gate` run on the default branch (or the `gh run list` command that finds it once GitHub has
started it); a site set up as in [Cloudflare Pages](#cloudflare-pages-default) deploys the commit
once that run passed. If the check failed, never appeared or did not finish in time, the pull
request stays open and the site is reported as failed; a later run reuses it. The script exits
non-zero when a site failed or was held back. Branches other than the default branch, and sites
outside the organization, keep their version.

The script ([scripts/release.js](scripts/release.js)) needs git, npm and `gh`, signed in with
permission to push branches and to open and merge pull requests in the organization's
repositories. It works in temporary clones and leaves local checkouts alone.

## Contributing, support and security

- Pull requests are welcome, also from forks: [CONTRIBUTING.md](CONTRIBUTING.md). Every change must
  be useful to any werft site, not only to one; the rules are in [AGENTS.md](AGENTS.md).
- Bugs and feature requests: [issues](https://github.com/frontierdsgn/werft/issues/new/choose).
- Vulnerabilities: privately, as described in [SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE).
