# Changes for later

"Für später sichern" (beside "Speichern"; on a phone in the list of changes) is there while a
published page or post has unsaved changes. The changes go to `.werft/revisions/<path>` on the branch
`werft-sessions`: no commit to the site, no build. The entry shows its live version with the note
"Für später gesichert" (`region`), and the menu marks it, also for another person who may change it.
"Weiterbearbeiten" makes them unsaved changes together with what was published since, "Unterschiede"
shows both side by side, "Verwerfen …" asks first. "Speichern" publishes them and removes the note.

Run `node journeys/keep-for-later.mjs "$RUN"`.

- **Proof.** `HEAD` of the site unchanged after keeping, one commit with both changes after
  publishing, `GET /api/werft/revisions` empty at the end, a screenshot per step.
- Roles, a version that is never replaced unseen, and sign-outs in between: `test/revisions.test.js`.
