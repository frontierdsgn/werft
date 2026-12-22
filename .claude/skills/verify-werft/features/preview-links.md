# Preview links

"Details" → "Vorschau-Link" → "Vorschau-Links anzeigen" → "Link erstellen" gives an address
(`/api/werft/preview/<token>`) that shows the saved entry to people without an account. The page runs
in a sandbox without the site's origin: no storage, no reading of the site or the gateway. Its web
fonts load all the same (`Access-Control-Allow-Origin: *` on font files alone), as in the thumbnails of
"+ Abschnitt hinzufügen", which have a sandbox of their own.

Run `node journeys/preview-fonts.mjs "$RUN"`. It gives the fixture's stylesheet a web font and takes it
away again at the end.

- **Proof.** `preview.json` (policy, origin, storage, fonts and what the page could read),
  `preview-link.png`.
