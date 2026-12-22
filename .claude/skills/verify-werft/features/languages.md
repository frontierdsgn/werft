# Languages

On a site in two languages, "Sprache" in the sidebar (`group "Sprache"`, beside the navigation)
switches the language being edited. Switching on a page the other language lacks keeps that page
open with the offer to translate it ("Übersetzen" in the panel, no fields to edit) and the address
`#page:kontakt/en`; opening that address directly shows the same offer. "Übersetzen" copies the page
as a draft into the language; a save writes `content/en/pages/<slug>.json` and leaves the default
language's file unchanged.

Run `node journeys/languages.mjs "$RUN"`. It adds `languages: ['de', 'en']` to the fixture's config
(a commit) and removes it and the saved translation again at the end (another commit).

- **Proof.** `switched.json` (the top bar, the address, no title field), `saved.json` (the English
  file and the commit's files), a screenshot per step.

`node journeys/section-examples.mjs "$RUN"` adds an English home page too: "+ Abschnitt hinzufügen"
offers the sections of the language being edited ("mit Beispielinhalt"), and names the language where
only another one has the kind of section ("mit Beispielinhalt (Englisch)"). Nothing is saved.
