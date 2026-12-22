# A theme's own tool

A theme adds tools to the editor with `tools` (README "Tools in the editor"), without a change to
werft. The journey puts the README's own example into the fixture's theme, with a second tool that
fails and is for administrators only.

Run `node journeys/theme-tool.mjs "$RUN"`.

- **In the menu** it lists every page without a description; taking one over is one unsaved change,
  with undo and redo, and one commit of that page. The keyboard stays in the tool.
- **From a page** ("Inhalt") it shows that page (`#tool.beschreibungen:page:index`), also after a
  reload, and leads back.
- **A mistake** in a tool shows a message in its place; the editor goes on. An editor neither sees
  the administrators' tool nor opens it by its address.
- **Proof.** The commit in the site's git, a screenshot per step.
