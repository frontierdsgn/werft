// "Für später sichern": changes to a live page or post, kept on the server without visitors seeing
// them (gateway/revisions.js), until someone goes on with them. The entry then shows its live version
// with a note about them; "Weiterbearbeiten" makes them unsaved changes again, and "Speichern"
// publishes those like any other.
import { mergeEntry } from './merge.js';
import { effectiveStatus } from './status.js';
import { same } from './unsaved.js';
import { t, intlLocale } from './i18n.js';

const canon = (data) => JSON.stringify(data);

// editor: { api, el, button, files, fileOf, changedPaths, canEdit(source), mayReplace(source, data), confirmDialog, toast, change,
// placesOf, uploadsIn(path), saveUploads(uploads), backToSaved(path), conflict(paths), compare(source, data),
// drawBar, redraw, loaded }
export function createRevisions(editor) {
  const { api, el, button, files, fileOf } = editor;
  const kept = new Map(); // path → { id, by, name, saved_at, before, data }
  // Whose content is in the unsaved changes: path → id. Without changes left (undone, discarded) the
  // entry is not being gone on with any more.
  const continued = new Map();
  let available = false;
  let busy = false;

  // One that says what is live already (published, with nothing left to clear it) is not worth showing.
  const at = (path) => { const r = kept.get(path); const live = files.get(path)?.saved; return r && !(live && same(r.data, JSON.parse(live))) ? r : null; };
  const goingOn = (path) => {
    if (continued.has(path) && !editor.changedPaths().includes(path)) continued.delete(path);
    return continued.has(path) && continued.get(path) === kept.get(path)?.id;
  };
  const about = (r) => ({ name: r.name ?? r.by, when: new Date(r.saved_at).toLocaleString(intlLocale(), { dateStyle: 'long', timeStyle: 'short' }) });

  async function load() {
    let list;
    try { ({ revisions: list } = await api('/revisions')); } catch { return; } // offered again after a reload
    available = true;
    kept.clear();
    for (const r of list) kept.set(r.path, r);
    editor.loaded();
  }
  const post = (body) => api('/revisions', { method: 'POST', body });

  // Only what visitors see now can be changed behind their back; a draft is saved as it is.
  function canKeep(source) {
    if (!available || busy || !(source.startsWith('page:') || source.startsWith('post.')) || !editor.canEdit(source)) return false;
    const path = fileOf(source);
    const f = files.get(path);
    return !!f?.saved && f.data !== null && editor.changedPaths().includes(path) && effectiveStatus(JSON.parse(f.saved)) === 'published';
  }

  async function keep(source) {
    if (!canKeep(source)) return;
    const path = fileOf(source);
    const other = kept.get(path);
    if (at(path) && !goingOn(path) && !(await editor.confirmDialog(t('revision.replaceTitle'), t('revision.replaceText', about(other)), t('replace')))) return;
    const uploads = editor.uploadsIn(path);
    if (uploads.length && !(await editor.confirmDialog(t('revision.uploadsTitle'), t('revision.uploadsText'), t('continue')))) return;
    const f = files.get(path);
    const sent = canon(f.data);
    busy = true;
    editor.drawBar();
    editor.toast(t('saving'));
    try {
      if (uploads.length) await editor.saveUploads(uploads);
      const { revision } = await post({ path, sha: f.sha, data: JSON.parse(sent), id: other?.id ?? null });
      kept.set(path, revision);
      // What was changed while it was sent stays an unsaved change that goes on from it.
      if (canon(f.data) === sent) { continued.delete(path); editor.backToSaved(path); } else continued.set(path, revision.id);
      editor.toast(t('revision.kept'), false, true);
    } catch (error) {
      editor.toast(error.network ? t('save.network') : error.message, true);
      if (error.conflicts?.length) editor.conflict(error.conflicts);
    } finally {
      busy = false;
      editor.redraw();
    }
  }

  async function goOn(source) {
    const path = fileOf(source);
    const r = at(path);
    if (!r) return;
    if (editor.changedPaths().includes(path) && !(await editor.confirmDialog(t('revision.overTitle'), t('revision.overText'), t('replace')))) return;
    // What was published since they were kept stays, except where these changes say otherwise.
    const { data, overlaps } = r.before ? mergeEntry(r.before, structuredClone(r.data), JSON.parse(files.get(path).saved)) : { data: structuredClone(r.data), overlaps: [] };
    if (!editor.mayReplace(source, data)) { editor.toast(t('page.otherFrame'), true); return; }
    continued.set(path, r.id);
    editor.change(() => { files.get(path).data = data; });
    editor.toast(overlaps.length ? t('revision.overlaps', { places: editor.placesOf(path, overlaps, data).join(', ') }) : t('revision.continued'), false, true);
  }

  async function discard(source) {
    const path = fileOf(source);
    const r = kept.get(path);
    if (!r || !(await editor.confirmDialog(t('revision.discardTitle'), t('revision.discardText', about(r)), t('discard')))) return;
    try {
      await post({ path, id: r.id, discard: true });
      kept.delete(path);
      editor.toast(t('changes.discarded'));
    } catch (error) { editor.toast(error.network ? t('save.network') : error.message, true); }
    editor.redraw();
  }

  // After a save: what was gone on with is published now, and a deleted entry has no use for it. A
  // failure costs nothing: what equals the live entry is not shown (at).
  function published(paths) {
    for (const path of paths) {
      const r = kept.get(path);
      if (!r || (continued.get(path) !== r.id && files.get(path)?.data)) continue;
      continued.delete(path);
      kept.delete(path);
      post({ path, id: r.id, discard: true }).catch(() => {});
    }
  }

  // The note above an entry with changes kept for later; null for none, or while they are edited.
  function card(source) {
    const path = fileOf(source);
    const r = at(path);
    if (!r || goingOn(path) || !editor.canEdit(source)) return null;
    return el('section', { className: 've-card ve-revision', ariaLabel: t('revision.badge') },
      el('h2', {}, t('revision.badge')),
      el('p', {}, t('revision.about', about(r))),
      el('div', { className: 've-actions-row' },
        button(t('revision.continue'), null, () => goOn(source), 've-primary'),
        button(t('revision.compare'), null, () => editor.compare(source, r.data), 've-tool'),
        button(t('revision.discard'), null, () => discard(source), 've-link')));
  }

  return {
    load, canKeep, keep, card, published,
    get keeping() { return busy; },
    of: (source, lang) => at(fileOf(source, lang)),
    // Kept with the unsaved changes in this browser, so they are still gone on with after a reload.
    continued: () => [...continued],
    resume: (entries = []) => { for (const [path, id] of entries) continued.set(path, id); },
  };
}
