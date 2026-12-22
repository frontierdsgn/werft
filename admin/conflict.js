// Someone else saved an entry while it was changed here. Their version is fetched, and both are put
// together (merge.js) or theirs is taken. Nothing is saved by it: the result is unsaved changes to
// look over, and "Später" leaves everything as it is.
import { mergeEntry } from './merge.js';
import { t } from './i18n.js';

// What each entry becomes: { path, sha, theirs, merged, overlaps }. files: path → { saved, data } as
// the editor has them; current: [{ path, sha, data }] as saved now (data null: deleted). An entry one
// side deleted cannot be put together; this side's stands, as with any overlap.
export function mergePlan(current, files) {
  return current.map(({ path, sha, data: theirs }) => {
    const { saved, data: mine } = files.get(path);
    const { data: merged, overlaps } = mine !== null && theirs !== null
      ? mergeEntry(saved === null ? undefined : JSON.parse(saved), mine, theirs)
      : { data: mine, overlaps: mine === theirs ? [] : [[]] };
    return { path, sha, theirs, merged, overlaps };
  });
}

// editor: { files, readSaved(paths) → current, nameOf(path, data), placesOf(path, overlaps, data),
// confirmDialog, toast, take([{ path, sha, saved, data }]) }
export async function resolveConflicts(paths, editor) {
  let current;
  // What went wrong was said already, with the way through a reload.
  try { current = await editor.readSaved(paths); } catch { return; }
  const plan = mergePlan(current.filter(({ path }) => editor.files.has(path)), editor.files);
  if (!plan.length) return;
  const names = [...new Set(plan.map((p) => editor.nameOf(p.path, p.merged ?? p.theirs)))].join(', ');
  const places = plan.filter((p) => p.overlaps.length)
    .map((p) => [editor.nameOf(p.path, p.merged ?? p.theirs), editor.placesOf(p.path, p.overlaps, p.merged).join(', ')].filter(Boolean).join(': '));
  const answer = await editor.confirmDialog(t('conflict.title'), [
    t('conflict.text', { names }),
    places.length ? t('conflict.overlaps', { places: places.join('; ') }) : t('conflict.apart'),
    t('conflict.later'),
  ].join(' '), t('conflict.merge'), { other: t('conflict.theirs'), cancel: t('later') });
  if (!answer) return;
  editor.take(plan.map(({ path, sha, theirs, merged }) => ({ path, sha, saved: theirs, data: answer === 'other' ? theirs : merged })));
  editor.toast(answer === 'other' ? t('conflict.taken') : t('conflict.merged'), false, true);
}
