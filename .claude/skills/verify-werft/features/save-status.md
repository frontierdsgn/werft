# Whether a save is online

After "Speichern" the editor's top bar says whether that save is on the website: "Wird
veröffentlicht …" while the host builds it, "Online seit HH:MM" once the live build contains it,
"Nicht veröffentlicht" (with a message naming the reason) when its build failed. It asks the
gateway (`/api/werft/live?commit=<sha>`) after a save until the save is online or stopped, and once
when the tab comes back into view; never while the editor is merely open.

## Sub-features

- `status-publishing` the save's rebuild is under way: "Wird veröffentlicht …".
- `status-online` the live build (`_site/_werft/build.json` `commit`) contains the save: "Online seit …".
- `status-entry` only an entry of that save shows it; another entry's bar does not.
- `status-quiet` no status requests while the editor is open and nothing was saved.
- `status-focus` one request when the tab comes back into view.
- `status-stopped` the build fails: "Nicht veröffentlicht" and a banner (`#ve-banner`, `role=alert`)
  "Nicht veröffentlicht (<what was saved>): Die Website konnte nicht erstellt werden. Ihre Änderung
  bleibt gespeichert." The banner, "Noch einmal prüfen" and the whole save sequence:
  [save-sequence.md](./save-sequence.md).

## How to get to it (user POV)

- `/admin/`, sign in, open a page, change it, "Speichern"; the text appears after "Alles gespeichert".

## Driving it with journeys/lib.mjs

Run: `node journeys/save-status.mjs "$RUN"`.

- **Slow build.** The fixture builds in milliseconds, too fast to see "Wird veröffentlicht …": the
  journey commits 3000 small pages beside the editor first (after the editor has loaded them).
- **Failing build.** A page with a block type the theme lacks, committed beside the editor; the
  next save's rebuild fails. The status says `stopped`, `reason.kind` `build`, and the live commit
  stays the one before.
- **Locator.** The status is in `#ve-top .ve-state`, e.g. `getByText(/^Online seit \d{1,2}:\d{2}$/)`.
- **Proof.** Screenshots of the bar per state, `live-stopped.json` and `live-online.json` from the
  gateway, and the count of `/api/werft/live` requests while the editor stays open.

## Gotchas

- Headless Chromium never hides a tab (another tab in front or a minimised window does not change
  `document.hidden`): the journey overrides `document.hidden` and dispatches `visibilitychange`, and
  says so in `visibility-checks.txt`.
- The journey removes its pages again in a last commit, also when a step fails; an interrupted run
  can leave them, which makes the editor slow to load: remove `content/pages/bulk-*` and commit.
- Cloudflare Pages and the GitHub workflow states are covered by `test/live.test.js`, not here.
