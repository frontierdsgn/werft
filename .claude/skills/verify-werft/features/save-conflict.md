# Two people at once

A save goes through when someone else changed other entries since the editor was opened: the gateway
checks everything again on the new commit. When they changed the same entry, nothing is saved
(409, `conflicts` names the files) and the dialog "Jemand anderes hat auch gespeichert" names the
entries, and the places both changed. "Zusammenführen" keeps what only one side changed from both and
this side's version of those places; "Meine Änderungen verwerfen" takes theirs; "Später" changes
nothing. The result is an unsaved change, published by "Speichern". The gateway also refuses content
that breaks a field rule of the theme or is not JSON (422), unless the entry broke it before.

Run `node journeys/save-conflict.mjs "$RUN"`. "Später", the reload and the draft: `editor-save-errors`.

- **Proof.** The commits in the site's git after each step, `refused.json`, a screenshot per step.
