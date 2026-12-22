# What a save tells

Changes are counted in a pill in the top bar ("2 Änderungen", `aria-expanded`), which lists them
(`#ve-changes li`: `Seite „Start …“`, …) with "Alle Änderungen verwerfen …"; the button says
"Speichern (2)" (its name stays "Speichern (Strg+S)"). After "Speichern" the state beside it
(`#ve-top .ve-state`) goes "Wird gespeichert …" → "Alles gespeichert · Wird veröffentlicht …" →
"Alles gespeichert · Online seit HH:MM", only beside an entry of that save, and the message says
"Gespeichert und online seit HH:MM: <titles>." A save whose build fails shows a banner above the
page (`#ve-banner`, `role=alert`) that stays: what was not published, that the change stays saved,
"Die Website zeigt weiter den Stand von HH:MM.", "Noch einmal prüfen" (asks the host again, e.g.
after the cause is fixed; werft cannot start a build without a new commit) and "Ausblenden".

Two people at once: [save-conflict.md](./save-conflict.md). Changes nobody should see yet:
[keep-for-later.md](./keep-for-later.md).

Run `node journeys/save-sequence.mjs "$RUN"`. Like `save-status`, it commits 3000 small pages beside
the editor so the build takes long enough to be seen, and a page with a block the theme lacks so
the build fails; it removes both again (also when a step fails).

- **Proof.** `changes.json`, `states.json` (every state text in order, from a MutationObserver, and
  the message), `banner.txt`, `live-stopped.json` (`state: stopped`, the live commit unchanged),
  `git-log.txt`, a screenshot per step (the banner after 10 s).
