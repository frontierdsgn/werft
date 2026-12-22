# The phone layout

At 390 × 844 the first screen is the list (`navigation`; `#ve-main` hidden). A tap on an entry shows
its panel with the bottom bar `toolbar "Inhalt, Details, Vorschau und Speichern"` ("Inhalt" pressed,
"Details", "Vorschau", "Speichern (Strg+S)") at the bottom edge; "Vorschau" shows the page with the unsaved
change, a tapped section opens in "Inhalt", "Speichern" commits, "← Menü" in the top bar goes back
to the list. Below the title a line says the status and whether everything is saved. Each pane keeps
its scroll position while another one is shown. The panel's texts point to "Vorschau" below (`phone-texts.json`). No target on screen is below 44 px and nothing scrolls sideways.

Run `node journeys/phone-layout.mjs "$RUN"` (Chromium at 390 × 844 in the journey harness, without
touch emulation; `phone-editing` drives the frequent tasks with touch in Chromium and WebKit).

- **Proof.** `list.json`, `panel.json`, `preview.json` (small targets, sideways scroll),
  `bottom-bar.json`, `index.json` (the commit), a screenshot per step.
