# Edit the site on a phone

On viewports up to 700 px wide (verified at 390 × 844 with touch emulation), the editor opens on
the full-screen sidebar list, then shows the entry's panel with a bottom bar (`toolbar "Inhalt,
Details, Vorschau und Speichern"`: "Inhalt", "Details", "Vorschau", "Speichern (Strg+S)"), keeps the five frequent tasks
within two taps from the start, enforces touch targets of at least 44 px, keeps `scrollWidth <=
innerWidth` on every screen, shows the page behind "Vorschau" (a tapped section opens in "Inhalt";
saving an invalid field from there switches back and reveals it), and offers camera upload
(`capture="environment"`) for image fields. "← Menü" in the top bar goes back to the list.

Desktop at 1440 × 900: the sidebar is a 305 px drawer (304 px and its border) behind "Menü" that closes after a choice,
the page stands beside the panel, a click on a section shows its tool bar, and there are no
phone-only controls.

The layout alone, in the journey harness: [phone-layout.md](./phone-layout.md).

Journey: `journeys/phone-editing.mjs`.
