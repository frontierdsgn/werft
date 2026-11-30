# Links

Run `node journeys/links.mjs <run-dir>` against a fresh fixture. As the administrator, upload a PDF,
then in the text of Start link words with the keyboard alone in the link dialog ("Link" in the
text's bar): the page Kontakt (search, Enter), a phone number typed with spaces and `(0)`, an e-mail
address, `www.beispiel.de` in a new window after `javascript:alert(1)` was refused, and the PDF.
In "Menüs", a `javascript:` address typed into the item Start is refused in the dialog, which then
sets a website in a new window; the item Kontakt's old address `kontakt/` stays on Escape and on
Enter, a page address typed over a website in a new window drops the new window, and "Link
auswählen …" points it at the page. On the page Start (a click on the text edits it in place), an edit keeps the
stored addresses and the link Kontakt reopens as the page; on Danke, link a word through the bar
over the text. Save, and check the commit stores `kontakt.html`, `tel:+49301234567`, `mailto:…`,
`<a href="https://www.beispiel.de" target="_blank" rel="noopener">`, `assets/img/<pdf>` and the
menu item's `new_window: true`, and that the rebuilt pages link to `kontakt/` (`../kontakt/` from
Danke), the phone, the e-mail address, the website in a new window and the PDF.
