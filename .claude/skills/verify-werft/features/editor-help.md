# Editor help

Use a fresh verification run so the fixture editor starts with the browser's language.
Run `node .claude/skills/verify-werft/journeys/editor-help.mjs "$RUN"`.

The journey signs in as the fixture editor, opens Help from the sidebar and checks the one-time
offer, both views and the guide without contact details. It adds fixture support details and a theme
entry, then checks the links, opens and closes Help with an unsaved edit, and changes the account
language to English. It restores the fixture config and theme. The language change is saved in the
fixture's git.
