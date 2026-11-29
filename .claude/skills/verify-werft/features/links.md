# Links

Run `node journeys/links.mjs <run-dir>` against a fresh fixture. As the administrator, upload a PDF,
then in the text of Start link words with the keyboard alone in the link dialog ("Link" in the
text's bar): the page Kontakt (search, Enter), a phone number typed with spaces and `(0)`, an e-mail
address, `www.beispiel.de` after `javascript:alert(1)` was refused, and the PDF. In "Menüs", the
item Kontakt's old address `kontakt/` opens unchanged and stays so on Enter; then "Link auswählen …"
points it at the page. On the page Danke ("Auf der Seite"), link a word through the bar over the
text. Save, and check the commit stores `kontakt.html`, `tel:+49301234567`, `mailto:…`,
`https://www.beispiel.de` and `assets/img/<pdf>`, and that the rebuilt pages link to `kontakt/`
(`../kontakt/` from Danke), the phone, the e-mail address, the website and the PDF.
