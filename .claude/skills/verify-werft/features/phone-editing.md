# Edit the site on a phone

On viewports up to 700 px wide (verified at 390 × 844 with touch emulation), the editor opens on
the full-screen sidebar list in form view, keeps the five frequent tasks within two taps from the
start, enforces touch targets of at least 44 px, keeps `scrollWidth <= innerWidth` on every screen,
puts the live preview behind the "Vorschau" button, offers camera upload (`capture="environment"`)
for image fields, and tells users in plain German that "Auf der Seite" is desktop-only.

Desktop at 1440 × 900 keeps the 248 px sidebar, side-by-side form and preview, and working "Auf der
Seite" view without phone-only controls.

Journey: `journeys/phone-editing.mjs`.
