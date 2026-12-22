// A theme's own tool in the editor (`tools` of the theme, README "Tools in the editor"): its
// heading, a place to draw into, and the few things it may do. A tool never gets the session or the
// editor's files: it reads copies, and what it changes becomes an unsaved change of the user, with
// undo, the list of changes, "Speichern" and the gateway's checks as for any other edit.
import { head, card } from './form-view.js';
import { t, locale } from './i18n.js';

// What render(root, tool) gets as `tool`. entry: the source the tool was opened from, or null.
export function toolApi(app, entry, signal) {
  const modules = [...app.modules.values()].filter((m) => m.kind === 'collection');
  const moduleOf = (collection) => modules.find((m) => m.folder === collection && m.available);
  const read = (module, slug) => {
    const data = app.dataOf(`${module.id}:${slug}`);
    return data ? { collection: module.folder, slug, title: app.describe(`${module.id}:${slug}`).title, canEdit: app.canEditEntry(`${module.id}:${slug}`), data: structuredClone(data) } : null;
  };
  const sourceOf = ({ collection, slug } = {}) => {
    const module = moduleOf(collection);
    return module && app.slugsIn(collection).includes(slug) ? `${module.id}:${slug}` : null;
  };
  const from = entry && modules.find((m) => m.id === entry.split(':')[0]);
  return {
    signal, el: app.el, button: app.button, locale: locale(), language: app.lang ?? null,
    get entry() { return from ? read(from, entry.slice(from.id.length + 1)) : null; },
    entries(collection) {
      const module = moduleOf(collection);
      return module ? app.slugsIn(collection).map((slug) => read(module, slug)).filter(Boolean) : [];
    },
    // One undo step; false where the entry is gone or this user may not change it.
    update(target, edit) {
      const source = sourceOf(target);
      if (signal.aborted || !source || !app.canEditEntry(source)) return false;
      const data = structuredClone(app.dataOf(source));
      const next = edit(data) ?? data;
      app.change(() => app.replaceData(source, next));
      return true;
    },
    open(target) {
      const source = sourceOf(target);
      if (source) app.open(source);
      return !!source;
    },
    toast: (text, { error = false } = {}) => app.toast(String(text), error),
    confirm: (title, text, yes = t('continue')) => app.confirmDialog(title, text, yes),
  };
}

export const themeToolView = (tool) => (app, root, { entry } = {}) => {
  const module = app.modules.get(`tool.${tool.id}`);
  const place = app.el('div', { className: 've-theme-tool' });
  // Drawn again after each change: the keyboard stays on the control it was on.
  const controls = (node) => [...node?.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]') ?? []];
  const before = root.querySelector('.ve-theme-tool');
  const focused = before?.dataset.source === app.selection ? controls(before).indexOf(document.activeElement) : -1;
  place.dataset.source = app.selection;
  const page = app.el('div', { className: 've-form-page' }, head(t('site'), module.label, module.hint));
  root.replaceChildren(page);
  if (!module.available) { page.append(card(null, t('tool.notAllowed'))); return { reveal() {} }; }
  page.append(place);
  const leave = new AbortController();
  // A mistake in the theme's tool shows here and leaves the rest of the editor working.
  const failed = (error) => {
    console.error(`werft: tool "${tool.id}":`, error);
    if (!leave.signal.aborted) place.replaceChildren(app.el('p', { className: 've-error', role: 'alert' }, t('tool.failed', { label: module.label })));
  };
  try { Promise.resolve(tool.render(place, toolApi(app, entry, leave.signal))).catch(failed); } catch (error) { failed(error); }
  if (focused >= 0) controls(place)[Math.min(focused, controls(place).length - 1)]?.focus({ preventScroll: true });
  return { reveal() {}, dispose: () => leave.abort() };
};
