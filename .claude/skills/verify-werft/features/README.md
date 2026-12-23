# werft verification map

This directory is the maintained source for verifying what werft's users do: editors in the admin,
visitors on the public site, and site owners on the command line. Read this index before driving,
then use the matching feature file as the recipe. [../SKILL.md](../SKILL.md) covers launch, doctor,
evidence and cleanup.

## Baseline preconditions

- A run from `scripts/werft-verify up` with `doctor` all `ok`, and `scripts/werft-verify browser
  <run>` done once for browser journeys.
- The fixture as `up` makes it: pages Start, Kontakt (form Anfrage), Danke, 404; forms `anfrage`
  (`receive: true`) and `newsletter` (no `receive`); menu Start/Kontakt; redirect `/alt.html` →
  `/kontakt/`; users `admin@verify.test` and `editor@verify.test`.
- Never drive an instance the run did not start.

## Driving conventions

- Admin in headless Chromium through `journeys/lib.mjs` (`j.step`, `j.signIn`), with ARIA roles and
  accessible names; the admin is German. One surface: the page (`#ve-frame`) beside the content
  panel (`main`); the sidebar is a drawer behind "Menü" in `toolbar "Editor"`, opened by
  `sidebar(page)` from `lib.mjs`; on a phone it is the first screen.
- Order on one run: `form-email-only` first (it expects no stored submission yet), then the others
  (`languages` among them),
  `dev-reload` (expects a Start heading beginning with "Willkommen" and leaves Start renamed) after
  every journey that opens `/^Start/`. `page-templates` serves the fixture under `/website/`, where
  media paths stored from `/` (documents) no longer resolve, and `phone-editing` changes the Start
  heading and gives the theme a `hero` block that `page-templates` replaces: run `phone-editing` and
  then `links` on a second run, and `page-templates` on a third.
- For the editor fixes, drive these journeys in sequence on each fixture:
  1. `form-email-only`, `edit-page`, `sidebar`, `inline-editing`, `sections`, `schedule-validation`,
     `embed-validation`, `form-field-names`, `missing-preview`, `languages`, `editor-controls`,
     `editor-accessible-labels`, `editor-keyboard`, `upload-name-length`, `upload-undo`,
     `editor-save-errors`, `roles`, `submissions-scope`, `theme-tool`, `save-conflict`,
     `keep-for-later`, `media-same-session`, `section-examples`, `preview-fonts`, `unchanged-text`,
     `submissions-offered`.
  2. `phone-layout`, `phone-editing`, `links`, `signout-draft`.
  3. `save-status`, `save-sequence`, `page-templates`.
- Public pages through the same browser, and over HTTP where a script is the user (a bot posting).
- CLI through `node <checkout>/bin/werft.js …` in the run's site, as a site's `npx werft …` would.
- Journeys may run again on the same run: they use fresh values (a timestamp) and restore what they
  change outside git history.

## Proof and skip reporting

- Per step a screenshot and an ARIA snapshot (`j.step` does both), plus the side effect: a commit in
  the site's git, a file on `werft-submissions`, the rebuilt public page, files in the web space.
- CLI proof: command, exit code, stdout and stderr (`j.record`).
- A journey that exits 3 could not run here: report it as not verified with its message.
- Do not report a feature as verified through another entry point than the one its file names.

## Features

- [Editor help](./editor-help.md): first sign-in, contact links, theme guidance and language.
  Journey `journeys/editor-help.mjs`.

- [Edit and save a page](./edit-page.md): admin form, live preview, save → commit → rebuilt page.
  Journey `journeys/edit-page.mjs`. A text emptied and typed again is no change:
  `journeys/unchanged-text.mjs`.
- [Page templates](./page-templates.md): create from a template, keep its fixed sections in both
  views and check the saved page. Journey `journeys/page-templates.mjs`.
- [Edit texts on the page](./inline-editing.md): a click edits in place with a bar of the field's name
  (plain: "Fertig" only; rich: Fett, Kursiv, Link …), the field's maximum length holds, a long word
  stays inside the page, an emptied label keeps its place and name; save → public page; discard all.
  Journey `journeys/inline-editing.mjs`.
- [Sections and visibility](./sections.md): add, move, duplicate, remove (asks, "Rückgängig", Strg Z /
  Strg Umschalt Z) from the page's tool bar and the panel's ⋯ menu; Entwurf / Zur Prüfung /
  Veröffentlicht with the ribbon and "Zeitplan"; save → commit → online. Journey `journeys/sections.mjs`.
- [Languages](./languages.md): switching to a language that lacks the open page offers
  "Übersetzen", also from the address; a translation saves into the language's own file. Journey
  `journeys/languages.mjs`. Examples in the language being edited: `journeys/section-examples.mjs`.
- [Preview links](./preview-links.md): a saved page for people without an account, sandboxed, in the
  site's font, as are the thumbnails of sections. Journey `journeys/preview-fonts.mjs`.
- [The sidebar](./sidebar.md): a drawer behind "Menü" (groups, number of files and new submissions,
  account at the bottom), closes after a choice and on Escape, Strg K searches; sheets without a page.
  Journey `journeys/sidebar.mjs`.
- [Edit the site on a phone](./phone-editing.md): 390 × 844 touch layout (full-screen list, the entry's
  panel with Inhalt / Details / Vorschau / Speichern below, >= 44 px touch targets, camera capture, five
  frequent tasks within two taps) and 1440 × 900 desktop regression check. Journey
  `journeys/phone-editing.mjs`; the layout alone: [phone-layout.md](./phone-layout.md), journey
  `journeys/phone-layout.mjs`.
- [Menu sub-items](./menu-sub-items.md): add and reorder sub-items, save → commit → rebuilt navigation.
  Journey `journeys/menu-sub-items.mjs`.
- [Documents](./documents.md): upload, link, replace and delete a PDF. Journey `journeys/documents.mjs`.
  The same without a reload in between, and undo past the save: `journeys/media-same-session.mjs`.
- [Links](./links.md): the link dialog in rich text, menu items and on the page, by keyboard; what it
  stores and where the built pages lead. Journey `journeys/links.mjs`.
- [Form submissions](./form-submission.md): visitor form, redirect, `werft-submissions`, "Einsendungen",
  CSV, opt-in per form. Journey `journeys/form-submission.mjs`.
  One form's own submissions: `journeys/submissions-scope.mjs`. When "Einsendungen" is offered:
  `journeys/submissions-offered.mjs`.
- [Email-only forms](./form-email-only.md). Journey `journeys/form-email-only.mjs`.
- [What a save tells](./save-sequence.md): the change pill and "Speichern (2)", "Wird gespeichert …" →
  "Wird veröffentlicht …" → "Online seit", the message naming the entries; a failed publish as a
  banner that stays, "Noch einmal prüfen". Journey `journeys/save-sequence.mjs`.
- [Two people at once](./save-conflict.md): other entries go through, the same one is put together or
  taken after asking; the gateway refuses content the theme does not allow. Journey
  `journeys/save-conflict.mjs`.
- [Changes for later](./keep-for-later.md): changes to a live page kept without visitors seeing them,
  gone on with by someone else, published or dropped. Journey `journeys/keep-for-later.mjs`.
- [A theme's own tool](./theme-tool.md): the README's example in the menu and on a page, undo, one
  commit, a failing tool, roles. Journey `journeys/theme-tool.mjs`.
- [Whether a save is online](./save-status.md): after a save "Wird veröffentlicht …", "Online seit
  …", "Nicht veröffentlicht" when the build fails; no requests while merely open. Journey
  `journeys/save-status.mjs`.
- [Check a site](./cli-check.md): `werft check` passes, reports a broken link with its source, leaves
  the output alone. Journey `journeys/cli-check.mjs`.
- [Reload a site during development](./dev-reload.md): source edits refresh the site and editor,
  and a broken theme can be fixed without restarting. Journey `journeys/dev-reload.mjs`.
- [Publish to PHP web space](./publish-php.md): `werft publish` to `werft-publish.php`, incremental,
  foreign files kept, code refused. Journey `journeys/publish-php.mjs` (needs PHP).
- [Settings and menus for editors](./editor-settings.md): a theme opens the phone number and a
  menu to editors and keeps a code for administrators; the gateway refuses the rest. Journey
  `journeys/editor-settings.mjs`.
- [Announcement](./announcement.md): a notice near the top of the site that an editor switches on and
  off; off, the public page is as before and the content stays. Journey `journeys/announcement.mjs`.
- [Users and roles](./users-roles.md): sign-in per role, own posts, read-only entries and media
  permissions. Journey `journeys/roles.mjs` covers authors and contributors.


## Editor fixes

- `editor-save-errors`, `save-status`, `save-sequence`: save with `Speichern (Strg+S)`. Check
  German messages in `status`, the state in `#ve-top .ve-state`, and the restored draft after a
  conflict and reload.
- `upload-name-length`, `upload-undo`, `editor-accessible-labels`: open `Bilder und Dateien` in
  the `Menü` navigation. Check the file names in Git and the upload message in `status`.
  For a photo attached to a section, use the labelled image group and the ⋯ menu to reorder.
- `schedule-validation`, `embed-validation`, `form-field-names`: find dates under `Zeitplan`,
  start with the video section closed, and open the form from `Weitere Inhalte` in the drawer.
  Check the field feedback and whether saving moves focus to the invalid field.
- `missing-preview`, `signout-draft`: use the language buttons, `+ Neue Seite` and `Abmelden`
  in the drawer. Undo and redo from the floating toolbar. Check the empty preview and the
  draft on cancel, then confirm sign-out.
- `editor-controls`, `editor-keyboard`: check the ⋯ menu in the panel and the selected section's
  toolbar on the page. Check focus after move or remove, undo after adding or typing, and the
  panels opened by Enter and Space on a section or image in the preview.
