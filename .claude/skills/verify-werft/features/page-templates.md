# Page templates

Run `node .claude/skills/verify-werft/journeys/page-templates.mjs <run-dir>` on the disposable site.
The journey adds an article template with a fixed header and closing section to the theme, and serves the site under a subpath.

- In “Neue Seite”, check the template description and the rendered thumbnail with the theme stylesheet. Choose “Artikel”.
- In the panel, edit the fixed header's text. Check that the header has no ⋯ menu (move, duplicate,
  remove), that in its neighbour's menu “Nach oben” is disabled, and that the picker offers only “Text”. Insert a section before the fixed closing section.
- Save and reload. On the page, click the header (Escape ends its text) and check its name chip, its tools
  (only “Abschnitt bearbeiten”, one “+ Abschnitt”) and the section picker. Insert a text section between the fixed sections and publish (`radio "Veröffentlicht"`). Check the stored template, section order
  and edited header in git and the header on the published page.
- Run `werft check` on the saved page, then move its header below the closing section and add a disallowed section in the file.
  Check for both errors and a passing check after restoring the file.
