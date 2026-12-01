# Edit texts on the page

"Desktop" draws the page 1200 px wide and scales it to the room beside the panel (`frame.json`). A
click on a text on the page selects its section (outlined, open and marked in the panel) and edits
the text in place. A bar above it names the field: a plain field (heading, title, button label) gets
only its name, its remaining characters and "Fertig"; a rich text adds the format bar (Fett, Kursiv,
Link, …). The field's maximum length holds on the page as in the panel: typing beyond it is cut,
the caret stays at the end, the message says "Höchstens 80 Zeichen." and the panel's counter says
"noch 0 Zeichen". A word of 200 characters wraps: the frame does not scroll sideways and the outline
stays on the text. An emptied text keeps its place and its look and shows the field's name
("Text der Schaltfläche"), while it is edited and after "Fertig". Texts the theme leaves out when
empty are not marked and stay editable in the panel.

Run `node journeys/inline-editing.mjs "$RUN"`. The journey gives the fixture's text heading
`maxLength: 80` (committed once, as `phone-editing` does), saves a heading typed on Start (one
commit, the public page shows it), and discards the rest with "Alle Änderungen verwerfen …" (no
commit).

- **Handles.** The text in the frame: `frameLocator('#ve-frame').getByRole('heading', …)` with
  `isContentEditable`; inside `#ve-frame`'s shadow overlay `#ve-overlay`: the bar `.ve-field-bar`
  (`.ve-field-label`, its buttons) and the section outline `.ve-section`; in the panel
  `details[data-path='["sections",0]'].ve-selected`;
  the panel's counter `[data-field-path='["sections",0,"heading"]'] .ve-field-count`; the placeholder
  `getComputedStyle(el, '::before').content`.
- **Proof.** `plain-bar.json`, `limit.json`, `index.json`, `public-index.html`, `rich-bar.json`,
  `long-word.json` (frame `scrollWidth`/`clientWidth`, text and outline edges), `empty-label.json`,
  `empty-label-after.json`, `changes.json`, a screenshot per step.
- **Gotcha.** "+ Abschnitt" sits in the middle of the selected section's lower edge: click a text
  near its start.
