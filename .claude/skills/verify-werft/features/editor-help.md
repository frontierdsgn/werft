# Editor help

Use a fresh verification run so the fixture editor starts with the browser's language.
Run `node .claude/skills/verify-werft/journeys/editor-help.mjs "$RUN"`.

The journey signs in as the fixture editor and checks the first-visit card in the panel (`region
"So bearbeiten Sie Ihre Website"`, three steps), opens "Hilfe" from the top bar (a drawer, `dialog
"Hilfe"`, beside the panel, which stays usable; closed, "Hilfe" has the focus again) and the guide without contact details; "Verstanden"
is remembered after a reload. It adds fixture support details and a theme entry, then checks the
links, opens and closes Help with an unsaved edit, and changes the account language to English. It
restores the fixture config and theme and sets the editor's language back to the browser's; the
language changes are commits in the fixture's git, which werft dev builds (and then reloads the
editor).
