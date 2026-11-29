# Reload a site during development

Run `node .claude/skills/verify-werft/journeys/dev-reload.mjs <run>` after `werft-verify browser <run>`.

- Open the public home page. Change the text block to import its heading from another module,
  then edit that module. The new heading appears in the open tab after each save.
- Edit the stylesheet and the home page JSON. Check the computed background color and page title.
- Break the imported module. The browser shows the error above the last good page and the server
  log records it. Fix the module and check that the error disappears and the new heading appears.
- Sign in to the editor and keep the preview open. Edit the theme module again and check the new
  heading inside the preview.
- With an unsaved title edit, change the module again. Check that the editor keeps the edit and
  refreshes the preview after saving the title.
