// Media files the editor adds and deletes: what is on the site, what waits for the next save.
//   uploads  Map path → { base64, url, saved, attached }, the files added in this session
//   removed  Set of paths to delete with the next save
//   media    path → { size, type, … }, every file the editor knows
// Plain functions, so the editor and the tests share them.

// Whether the site has the file as of the last save: only such a file can be deleted there.
export const onSite = (path, { uploads, media }) => Object.hasOwn(media, path) && (uploads.get(path)?.saved ?? true);

// A media file of a finished save. What was sent decides, not what the file is now: it may have been
// added in this session and deleted since, or its deletion undone while the save was running.
export function mediaSaved({ operation, path }, { uploads, removed, media }) {
  const upload = uploads.get(path);
  if (operation !== 'delete') { if (upload) upload.saved = true; return; }
  removed.delete(path);
  // Its bytes are still here: undo can bring back an entry that shows it, and the file with it.
  if (upload) Object.assign(upload, { saved: false, attached: true }); else delete media[path];
}
