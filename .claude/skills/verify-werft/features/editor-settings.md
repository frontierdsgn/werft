# Settings and menus for editors

A theme opens chosen site settings and menu locations to editors with `edit: 'editor'` and keeps
technical ones for administrators with `show: 'administrator'`. Editors see only what is opened to
them under "Website-Einstellungen" and "Menüs", and on the page; the gateway refuses every other
change of `settings/site.json` and `settings/menus.json` with the field's name.

## Driving it with journeys/lib.mjs

`journeys/editor-settings.mjs` changes the fixture's theme (committed in the run's site): a field
`phone` ("Telefon", opened), a field `tracking` ("Statistik-Code", administrators only), the main
menu opened, and a footer that shows the phone number. Then:

- **Administrator.** "Website-Einstellungen" shows "Name der Website" and "Statistik-Code"; the
  code is saved (commit by the administrator).
- **Editor.** "Website-Einstellungen" shows only "Telefon"; "Benutzer" is missing. The phone number
  and a menu entry are saved (commits by the editor, every other key unchanged in `site.json`).
  Settings and menus have no page of their own (the panel fills the width); on the page Start the
  phone number and the menu entries are editable in place (`[data-werft-field][contenteditable]`).
- **Public page.** Shows the new phone number and menu entry.
- **Refused.** As the editor, `j.api` saves of the tracking code and of `redirects.json` answer 403
  (`Nur Administratoren dürfen „Statistik-Code“ ändern.`); no commit.
- **Proof.** Screenshots per step, `site.json`, `menus.json`, `refusals.json`, `git-log.txt`.
