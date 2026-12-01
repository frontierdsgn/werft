# Menu sub-items

On a fresh verification run, sign in as the administrator, open "Menüs" and expand "Start".
Under "Unterpunkte", add "Anfrage" and "Bestätigung", move "Bestätigung" above "Anfrage", then save.
Check that the save is one commit, that the two sub-items are stored in order under "Start" and
that "Kontakt" remains a top-level entry. Open the public homepage and follow "Anfrage".

Run `node .claude/skills/verify-werft/journeys/menu-sub-items.mjs <run-dir>`. Evidence includes
screenshots, ARIA snapshots, the git commit, the stored menu and the rebuilt page.
