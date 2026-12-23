# Announcement near the top of the site

A theme declares `fields.announcement({ edit: 'editor' })` and places `ctx.announcement()` in its page
frame. An editor fills it in, ticks "Ankündigung anzeigen" to show it on the site and unticks it to
hide it; the content stays.

## Driving it with journeys/lib.mjs

`journeys/announcement.mjs` changes the fixture's theme (committed in the run's site): the field with five templates, the
notice above `<main>`, the README's style and an image `assets/img/hinweis.png`. As the editor:

- **Off at first.** "Website-Einstellungen" has the group "Ankündigung oben auf der Website" with the
  tick box unticked; the public page has no `.werft-announcement`.
- **On.** "Darstellung" starts with the first template; the fifth is chosen and named on the public page
  (`data-template`). Title, date, image with alternative text and link are filled in, the box ticked, saved
  (one commit by the editor). The public page shows the notice above `<main>`, without sideways
  scrolling at 390 and 1440 px; its link leads to Kontakt from Start and from Danke.
- **On the page.** In the editor's page Start the title is editable in place.
- **Off again.** Unticked and saved: the public page is the same HTML as before (but for the reload
  script of `werft dev`); `site.json` keeps the
  content with `enabled: false`. Ticked again, the notice is back without typing anything.
- **Proof.** Screenshots per step, `editor.png`, `mobile.png`, `desktop.png`, `site-on.json`, `site-off.json`,
  `git-log.txt`.
