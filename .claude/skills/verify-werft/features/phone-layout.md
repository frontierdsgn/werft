# The phone layout

At 390 × 844 the first screen is the list (`navigation`; `#ve-main` hidden). A tap on an entry shows
its panel with the bottom bar `toolbar "Inhalt, Vorschau und Speichern"` ("Inhalt" pressed,
"Vorschau", "Speichern (Strg+S)") at the bottom edge; "Vorschau" shows the page with the unsaved
change, a tapped section opens in "Inhalt", "Speichern" commits, "Inhalte" in the top bar goes back
to the list. The panel's texts point to "Vorschau" below (`phone-texts.json`). No target on screen is below 44 px and nothing scrolls sideways.

Run `node journeys/phone-layout.mjs "$RUN"` (Chromium at 390 × 844 in the journey harness, without
touch emulation; `phone-editing` drives the frequent tasks with touch in Chromium and WebKit).

- **Proof.** `list.json`, `panel.json`, `preview.json` (small targets, sideways scroll),
  `bottom-bar.json`, `index.json` (the commit), a screenshot per step.
