# Documents

Run `node journeys/documents.mjs <run-dir>` against a fresh fixture. As an editor, upload PDFs in
“Bilder und Dateien”, check the format and byte size, and select one in the “Download” section on
“Danke”. Save and check the page and PDF in the same git commit. Search for the document, check
its use and that it cannot be deleted, replace it and remove a separate unused PDF. Check the
saved paths, updated file metadata and download link on the rebuilt page.

## In one session

`node journeys/media-same-session.mjs "$RUN"` never reloads the editor between an upload and what
follows it: upload, save, delete, save, change another page, save; the same with "Ersetzen …"; then
"Rückgängig" past those saves, which brings the page and its file back together, also for a file from
an earlier session. Every save must answer 201 and leave nothing to save.

- **Proof.** `saves.json` (status and files of every save), the files in git, the public pages.
