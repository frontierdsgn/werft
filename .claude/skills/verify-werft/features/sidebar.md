# The sidebar

The sidebar is a map in a drawer: "Menü" in the top bar (`aria-expanded`) opens it over the page,
a choice opens the entry and closes it, Escape closes it, Strg K opens it with the search focused
(Enter opens the first match); the keyboard then goes on at the entry's heading in the panel. A
link on the page opens the page it leads to (Ctrl+click on a link that is also a text to edit; a
plain click edits it and the bar says "Strg+Klick öffnet die Seite"). It groups "Seiten" (a tree with each page's status), each post type,
"Website" (settings, menus, "Bilder und Dateien" with the number of files, "Einsendungen" with the
number of submissions this browser has not shown yet, users, a theme's tools with `group: 'site'`) and "Weitere Inhalte"; the account
("Mein Konto") and "Abmelden" are at the bottom (`#ve-side-foot`). Entries without a page
(settings, menus, images, submissions, users, the account) fill the panel's whole width
(`#ve-app[data-canvas=false]`, `#ve-stage` hidden).

The navigation landmark is named “Menü”. Its footer has “Abmelden”, which asks before
discarding a draft.

Run `node journeys/sidebar.mjs "$RUN"`. It posts one submission to the form Anfrage over HTTP first.

- **Proof.** `groups.json`, `counts.json` (files in `assets/img`, all submissions from
  `/api/werft/submissions`, the numbers shown), `search.json`, a screenshot per step. The link step also checks scrolling to an anchor on a
  `kontakt.html` preview while Kontakt stays open.
- **Gotcha.** The drawer slides for 0.2 s: wait for the navigation to be hidden, do not read it once.
