// The unsaved changes shown to the editor (the words come from unsaved.js): the list under "2
// Änderungen" with each entry and its changed places as links, "Vorher / Nachher" side by side, and
// the marks on changed fields and list entries in the panel.
import { t } from './i18n.js';
import { valueText, valueLines, wordDiff } from './unsaved.js';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
};
// A button whose words are its name; `title` only as a tooltip.
const button = (text, title, onClick, className) => {
  const b = el('button', { type: 'button', className, title: title ?? '' }, text);
  b.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); onClick(); });
  return b;
};

// entries: [{ text, canOpen, changes: [{ text, … }] | null }]; show(entry, change?) opens the entry
// (at the change), compare(entry) shows "Vorher / Nachher".
export function changeList(entries, { show, compare, limit = 6 }) {
  return el('ul', { className: 've-change-list' }, ...entries.map((entry) => {
    const changes = entry.changes ?? [];
    const name = entry.canOpen ? button(entry.text, t('changes.openTitle'), () => show(entry), 've-link ve-change-entry') : el('span', { className: 've-change-entry' }, entry.text);
    const head = el('div', { className: 've-change-head' }, name);
    if (changes.length) {
      const b = button(t('changes.compare'), null, () => compare(entry), 've-tool ve-compare-btn');
      b.setAttribute('aria-label', t('changes.compareFor', { title: entry.text }));
      head.append(b);
    }
    const row = el('li', {}, head);
    if (changes.length) {
      const list = el('ul', { className: 've-change-fields' },
        ...changes.slice(0, limit).map((c) => el('li', {}, entry.canOpen ? button(c.text, t('changes.jumpTitle'), () => show(entry, c), 've-link') : c.text)),
        changes.length > limit ? el('li', {}, button(t('changes.more', { count: changes.length - limit }), null, () => compare(entry), 've-link ve-change-more')) : null);
      list.setAttribute('aria-label', t('changes.fields'));
      row.append(list);
    }
    return row;
  }));
}

// One side of a text (wordDiff) with its removed or new words marked, in words for screen readers.
function words(runs, removed) {
  if (!runs.some(([, text]) => text.trim())) return el('p', { className: 've-compare-text ve-hint' }, t('changes.empty'));
  return el('p', { className: 've-compare-text' }, ...runs.flatMap(([changed, text]) => {
    if (!changed) return [text];
    const space = text.slice(text.trimEnd().length);
    return [el(removed ? 'del' : 'ins', {}, el('span', { className: 've-sr' }, `${removed ? t('changes.removedWords') : t('changes.addedWords')} `), text.trimEnd()), space];
  }));
}
// A value as the panel shows it: an image with its file name, several fields as lines.
function value(v, field, mediaURL) {
  if (v === undefined || v === null || v === '') return el('p', { className: 've-hint' }, t('changes.empty'));
  if ((field?.widget === 'image' || field?.widget === 'file') && typeof v === 'string') {
    return el('div', { className: 've-compare-media' },
      field.widget === 'image' ? el('img', { src: mediaURL(v), alt: '', loading: 'lazy' }) : null, el('span', {}, v.split('/').pop()));
  }
  if (typeof v === 'object') {
    const lines = valueLines(v, field);
    return lines.length ? el('ul', { className: 've-compare-lines' }, ...lines.map((l) => el('li', {}, el('span', { className: 've-hint' }, `${l.label}: `), l.text)))
      : el('p', { className: 've-hint' }, t('changes.empty'));
  }
  return el('p', { className: 've-compare-text' }, valueText(v, field));
}
const plainText = (v, field) => (typeof v === 'string' || v === undefined) && !field?.options && !['image', 'file', 'boolean'].includes(field?.widget);

function sides(change, mediaURL) {
  const { kind, field } = change;
  const absent = () => el('p', { className: 've-hint' }, t('changes.absent'));
  if (kind === 'moved') return [el('p', {}, t('changes.position', { number: change.from.at(-1) + 1 })), el('p', {}, t('changes.position', { number: change.path.at(-1) + 1 }))];
  if (kind === 'added') return [absent(), value(change.after, field, mediaURL)];
  if (kind === 'removed') return [value(change.before, field, mediaURL), absent()];
  if (plainText(change.before, field) && plainText(change.after, field)) {
    const { before, after } = wordDiff(change.before, change.after);
    return [words(before, true), words(after, false)];
  }
  return [value(change.before, field, mediaURL), value(change.after, field, mediaURL)];
}

// "Vorher / Nachher" of an entry in `dialog`; a change's name leads to its place (show).
export function showCompare(dialog, entry, { show, mediaURL, onClose, lead = t('changes.compareLead') }) {
  const close = button(t('close'), null, () => dialog.close(), 've-tool');
  // Closed by choosing a change, the focus goes to that change's place.
  let chosen = false;
  const rows = entry.changes.map((change) => {
    const [before, after] = sides(change, mediaURL);
    const name = entry.canOpen ? button(change.text, t('changes.jumpTitle'), () => { chosen = true; dialog.close(); show(entry, change); }, 've-link') : change.text;
    return el('section', { className: 've-compare-item' }, el('h3', {}, name),
      el('div', { className: 've-compare-cols' },
        el('div', {}, el('h4', {}, t('changes.before')), before),
        el('div', {}, el('h4', {}, t('changes.after')), after)));
  });
  dialog.replaceChildren(el('header', {}, el('h2', { id: 've-compare-title' }, t('changes.compare')), close),
    el('p', { className: 've-hint' }, el('strong', {}, entry.text), el('br'), lead),
    el('div', { className: 've-compare-list' }, ...rows));
  dialog.addEventListener('close', () => { if (!chosen) onClose?.(); }, { once: true });
  dialog.showModal();
  close.focus();
}

// Marks what changed in the panel (marks: formMarks(), or null for nothing): a bar beside changed
// fields, "geändert" on list entries that hold a change.
export function markForm(root, marks) {
  for (const node of root.querySelectorAll('[data-field-path]')) node.classList.toggle('ve-changed', !!marks?.fields.has(node.dataset.fieldPath));
  for (const item of root.querySelectorAll('details[data-path]')) {
    const on = !!marks?.items.has(item.dataset.path);
    item.classList.toggle('ve-changed', on);
    const summary = item.querySelector(':scope > summary');
    const badge = summary?.querySelector(':scope > .ve-changed-badge');
    if (!on) badge?.remove();
    else if (summary && !badge) {
      const mark = el('span', { className: 've-badge ve-changed-badge' }, t('changed'));
      const title = summary.querySelector(':scope > .ve-list-title');
      if (title) title.after(mark); else summary.append(mark);
    }
  }
}
