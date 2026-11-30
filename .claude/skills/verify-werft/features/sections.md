# Sections and visibility

A new page ("+ Neue Seite" in the sidebar) is a draft: "Entwurf" is chosen, a ribbon above the page
says "Entwurf: nur hier im Editor zu sehen, nicht auf der Website.", and the empty page offers
"+ Abschnitt hinzufügen". Sections are added from there and with "+ Abschnitt" on both edges of the
selected section (`title` "Hier einen Abschnitt einfügen"); a heading typed in the panel shows on the
page at once. The selected section's tool bar (`.ve-section-bar`) has "Abschnitt bearbeiten", "Nach
oben", "Nach unten", "Duplizieren", "Entfernen" (words as tooltips and names); each section in the
panel has a ⋯ menu (`button "Abschnitt verschieben, duplizieren oder entfernen: …"`, `menu` with
`menuitem`s; the first enabled item takes focus, the arrows, Home and End move it, and Escape closes
the menu). After a move the ⋯ button on the moved section takes focus. After removing a section,
the next section’s ⋯ button takes focus, or the previous section’s if the last one was removed.
Every removal asks ("Abschnitt entfernen?" on the page, "Entfernen?" in the panel); the
message offers "Rückgängig"; Strg Z and Strg Umschalt Z undo and redo. Visibility is
`radiogroup "Sichtbarkeit"` (Entwurf / Zur Prüfung / Veröffentlicht) with one sentence under it
(`.ve-status-help`); the ribbon follows; the dates fold under "Zeitplan" (`details.ve-schedule`).

Run `node journeys/sections.mjs "$RUN"`. With page templates in the theme (after `page-templates`),
it chooses "Leere Seite".

- **Proof.** `order-added.json`, `toolbar.json`, `panel-menu.json`, `visibility.json`, `page.json`
  (the commit: status `published`, the sections in their order), `public-page.html`, a screenshot
  per step.
- **Gotcha.** A click on a section's heading also edits it in place, which hides the section's tools
  until Escape or "Fertig".

`editor-keyboard.mjs` also verifies Ctrl+Z at the first focused field after adding a section and
opens a section and an image from the iframe using Tab, Enter or Space.
