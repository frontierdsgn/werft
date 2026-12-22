// What changed in an entry since it was last saved, in words: for the list of unsaved changes, its
// "Vorher / Nachher" view, and the marks on the page and in the panel. Entries are compared by
// content as on the Versionen page (diff.js): a `false` or an empty text stands for a field nobody
// set. List entries are followed when they move: an unchanged entry, or one that kept at least half
// of its fields, is found again wherever it is; the others are matched in order with the most
// similar entry of their kind.
import { sequenceDiff } from './diff.js';
import { t, fieldText } from './i18n.js';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const canon = (v) => JSON.stringify(v) ?? '';

// Whether two values hold the same content. The order of an object's fields says nothing: a field
// that was emptied and filled in again stands last.
export function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a).filter((k) => a[k] !== undefined);
  return keys.length === Object.keys(b).filter((k) => b[k] !== undefined).length && keys.every((k) => Object.hasOwn(b, k) && same(a[k], b[k]));
}
// The same content with each object's fields in the order they have in `saved`, new ones after them,
// so a saved file shows only what changed. List entries are found again where they moved.
export function orderedAs(saved, value) {
  if (Array.isArray(value) && Array.isArray(saved)) {
    const from = new Map(matchItems(saved, value).map(([i, j]) => [j, i]));
    return value.map((item, j) => (from.has(j) ? orderedAs(saved[from.get(j)], item) : item));
  }
  if (!isObject(value) || !isObject(saved)) return value;
  return Object.fromEntries([...new Set([...Object.keys(saved), ...Object.keys(value)])]
    .filter((key) => Object.hasOwn(value, key)).map((key) => [key, orderedAs(saved[key], value[key])]));
}
const getAt = (root, path) => path.reduce((value, key) => value?.[key], root);
const startsWith = (path, prefix) => prefix.length <= path.length && prefix.every((key, i) => path[i] === key);

const isEmpty = (v) => v == null || v === false || v === '' || (Array.isArray(v) && !v.length) || (isObject(v) && !Object.keys(v).length);
// A copy without empty fields (list entries keep their places).
function normal(value) {
  if (Array.isArray(value)) return value.map(normal);
  if (!isObject(value)) return value;
  const out = {};
  for (const [key, v] of Object.entries(value)) {
    const n = normal(v);
    if (!isEmpty(n)) out[key] = n;
  }
  return out;
}

// How alike two list entries are, from 0 to 1: the share of equal fields (a field holding fields
// counts as alike as those), or of shared words.
function likeness(a, b, nested = false) {
  if (isObject(a) && isObject(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
    const alike = (k) => (canon(a[k]) === canon(b[k]) ? 1 : isObject(a[k]) && isObject(b[k]) ? likeness(a[k], b[k], true) : 0);
    return keys.length ? keys.reduce((sum, k) => sum + alike(k), 0) / keys.length : 1;
  }
  if (nested) return 0;
  if (typeof a === 'string' && typeof b === 'string') {
    const x = new Set(a.toLowerCase().split(/\s+/).filter(Boolean)), y = new Set(b.toLowerCase().split(/\s+/).filter(Boolean));
    const union = new Set([...x, ...y]).size;
    return union ? [...x].filter((w) => y.has(w)).length / union : 1;
  }
  return 0;
}
// Entries of different kinds (a section of another type) are never the same entry.
const sameKind = (a, b) => (isObject(a) && isObject(b) ? a.type === b.type : Array.isArray(a) === Array.isArray(b) && typeof a === typeof b);

// Pairs [i, j] of the entries of list a found again in list b.
function matchItems(a, b) {
  const ca = a.map(canon), cb = b.map(canon);
  const usedA = new Set(), usedB = new Set(), pairs = [];
  const pair = (i, j) => { usedA.add(i); usedB.add(j); pairs.push([i, j]); };
  // Unchanged entries: in their place first, then wherever they went.
  for (let j = 0; j < b.length; j++) if (j < a.length && ca[j] === cb[j]) pair(j, j);
  for (let j = 0; j < b.length; j++) {
    if (usedB.has(j)) continue;
    const i = ca.findIndex((c, k) => !usedA.has(k) && c === cb[j]);
    if (i >= 0) pair(i, j);
  }
  // Changed entries still mostly the same (half their fields or words): wherever they went.
  const alike = [];
  for (let i = 0; i < a.length; i++) {
    if (usedA.has(i)) continue;
    for (let j = 0; j < b.length; j++) {
      const like = !usedB.has(j) && sameKind(a[i], b[j]) ? likeness(a[i], b[j]) : 0;
      if (like >= 0.5) alike.push([like, Math.abs(i - j), i, j]);
    }
  }
  alike.sort((p, q) => q[0] - p[0] || p[1] - q[1]);
  for (const [, , i, j] of alike) if (!usedA.has(i) && !usedB.has(j)) pair(i, j);
  // The others: aligned in order, the most alike of the same kind together.
  const ra = a.map((_, i) => i).filter((i) => !usedA.has(i)), rb = b.map((_, j) => j).filter((j) => !usedB.has(j));
  const m = ra.length, n = rb.length;
  const score = Array.from({ length: m + 1 }, () => new Float64Array(n + 1));
  const gain = (x, y) => (sameKind(a[ra[x]], b[rb[y]]) ? 0.01 + likeness(a[ra[x]], b[rb[y]]) : -1);
  for (let x = m - 1; x >= 0; x--) {
    for (let y = n - 1; y >= 0; y--) score[x][y] = Math.max(score[x + 1][y], score[x][y + 1], gain(x, y) + score[x + 1][y + 1]);
  }
  for (let x = 0, y = 0; x < m && y < n;) {
    const g = gain(x, y);
    if (g > 0 && score[x][y] === g + score[x + 1][y + 1]) { pair(ra[x], rb[y]); x++; y++; }
    else if (score[x][y] === score[x + 1][y]) x++;
    else y++;
  }
  return pairs;
}

// The pairs that keep their order (the longest run of increasing places in a); the others moved.
function inOrder(pairs) {
  const sorted = [...pairs].sort((p, q) => p[1] - q[1]);
  const length = sorted.map(() => 1), previous = sorted.map(() => -1);
  for (let k = 0; k < sorted.length; k++) {
    for (let l = 0; l < k; l++) if (sorted[l][0] < sorted[k][0] && length[l] + 1 > length[k]) { length[k] = length[l] + 1; previous[k] = l; }
  }
  const kept = new Set();
  let k = length.indexOf(Math.max(0, ...length));
  for (; k >= 0; k = previous[k]) kept.add(sorted[k]);
  return { sorted, kept };
}

function compare(a, b, path, from, out) {
  if (canon(a) === canon(b)) return;
  if ((isObject(a) || a === undefined) && (isObject(b) || b === undefined)) {
    for (const key of new Set([...Object.keys(b ?? {}), ...Object.keys(a ?? {})])) compare(a?.[key], b?.[key], [...path, key], [...from, key], out);
  } else if ((Array.isArray(a) || a === undefined) && (Array.isArray(b) || b === undefined)) {
    compareLists(a ?? [], b ?? [], path, from, out);
  } else out.push({ kind: 'changed', path, from, before: a, after: b });
}

function compareLists(a, b, path, from, out) {
  const { sorted, kept } = inOrder(matchItems(a, b));
  const found = new Set(sorted.map(([i]) => i));
  const events = [];
  // A removed entry is named where it was: after the entries that stood before it.
  for (let i = 0; i < a.length; i++) {
    if (found.has(i)) continue;
    const before = sorted.filter(([k]) => k < i).map(([, j]) => j);
    events.push([(before.length ? Math.max(...before) : -1) + 0.5, [{ kind: 'removed', path: [...path, i], from: [...from, i], before: a[i] }]]);
  }
  const added = new Set(b.keys());
  for (const pair of sorted) {
    const [i, j] = pair;
    added.delete(j);
    const inner = [];
    if (!kept.has(pair)) inner.push({ kind: 'moved', path: [...path, j], from: [...from, i] });
    compare(a[i], b[j], [...path, j], [...from, i], inner);
    events.push([j, inner]);
  }
  for (const j of added) events.push([j, [{ kind: 'added', path: [...path, j], from: null, after: b[j] }]]);
  for (const [, changes] of events.sort((p, q) => p[0] - q[0])) out.push(...changes);
}

// The changes from `before` (the saved entry) to `after` (as edited), in the order of the entry:
// { kind: 'changed' | 'added' | 'removed' | 'moved', path, from, before, after }. `path` is where
// the change is in `after` (a removed list entry: the list's path in `after` and its old place),
// `from` where it was in `before`.
export function entryChanges(before, after) {
  const out = [];
  compare(normal(before ?? {}), normal(after ?? {}), [], [], out);
  return out;
}

// The schema field at `path` of an entry with the top-level `fields`, `root` being the entry (a
// section's fields depend on its type).
function* walk(fields, path, root) {
  let node = { widget: 'object', fields: fields ?? [] };
  for (let i = 0; i < path.length; i++) {
    const key = path[i];
    const parent = node;
    if (typeof key === 'number') {
      if (node?.widget !== 'list') node = null;
      else if (node.types) {
        const type = node.types.find((ty) => ty.name === getAt(root, path.slice(0, i + 1))?.[node.typeKey ?? 'type']);
        node = type && { widget: 'object', fields: type.fields, label: type.label };
      } else node = node.field ?? { widget: 'object', fields: node.fields, label: node.label };
    } else node = node.fields?.find((f) => f.name === key) ?? null;
    yield [key, node, parent, i];
  }
}
export function fieldAt(fields, path, root) {
  let node = { widget: 'object', fields: fields ?? [] };
  for (const [, next] of walk(fields, path, root)) node = next;
  return node ?? null;
}

// How a place in an entry is named: field labels and numbered list entries, e.g.
// ["Abschnitte", "2. Text mit Bild", "Überschrift"]. null for a field the editor does not show.
export function placeName(fields, path, root) {
  const names = [];
  for (const [key, node, parent, i] of walk(fields, path, root)) {
    if (node?.widget === 'hidden') return null;
    if (typeof key !== 'number') names.push(fieldText(node?.label) ?? String(key));
    else if (parent?.types) {
      // A section of a type the theme no longer has is named by its type.
      const type = fieldText(node?.label) ?? getAt(root, path.slice(0, i + 1))?.[parent.typeKey ?? 'type'] ?? t('section');
      names.push(t('changes.typedItem', { number: key + 1, type }));
    } else names.push(t('changes.item', { number: key + 1 }));
  }
  return names;
}

// The changes of an entry in words, without those of fields the editor does not show:
// { ...change, place: ["Abschnitte", "2. Text", "Überschrift"], text, field }.
// fields(root): the entry's top-level fields (a page's depend on its template).
export function describeChanges(changes, { fields, before, after }) {
  const out = [];
  for (const change of changes) {
    const removed = change.kind === 'removed';
    const root = removed ? before : after;
    const at = removed ? change.from : change.path;
    const place = placeName(fields(root), at, root);
    if (!place) continue;
    const what = place.join(' › ');
    const text = change.kind === 'added' ? t('changes.added', { what })
      : removed ? t('changes.removed', { what })
        : change.kind === 'moved' ? t('changes.moved', { what, from: change.from.at(-1) + 1 })
          : what;
    out.push({ ...change, place, text, field: fieldAt(fields(root), at, root) });
  }
  return out;
}

// A value in words, as the editor shows it: "Ja", "(leer)", an option's label, a list joined.
export function valueText(value, field) {
  if (field?.widget === 'boolean' || typeof value === 'boolean') return value ? t('changes.yes') : t('changes.no');
  if (isEmpty(value)) return t('changes.empty');
  const option = (field?.options ?? []).find((o) => (typeof o === 'object' ? o.value : o) === value);
  if (option !== undefined) return fieldText(typeof option === 'object' ? option.label : option) ?? String(value);
  if (Array.isArray(value) && value.every((v) => !isObject(v) && !Array.isArray(v))) return value.join(', ');
  if (isObject(value) || Array.isArray(value)) return valueLines(value, field).map((l) => `${l.label}: ${l.text}`).join('\n');
  return String(value);
}

// An entry, section or list entry as lines { label, text, field } of its filled fields, e.g. a
// removed section for "Vorher / Nachher".
export function valueLines(value, field, prefix = []) {
  const lines = [];
  const add = (v, f, names) => {
    if (f?.widget === 'hidden' || isEmpty(normal(v))) return;
    if (Array.isArray(v) && v.some((x) => isObject(x) || Array.isArray(x))) {
      v.forEach((item, i) => {
        const type = f?.types?.find((ty) => ty.name === item?.[f.typeKey ?? 'type']);
        const name = f?.types ? t('changes.typedItem', { number: i + 1, type: fieldText(type?.label) ?? t('section') }) : t('changes.item', { number: i + 1 });
        add(item, type ? { widget: 'object', fields: type.fields } : (f?.field ?? { widget: 'object', fields: f?.fields }), [...names, name]);
      });
    } else if (isObject(v)) {
      const known = (f?.fields ?? []).filter((x) => x.name in v);
      const rest = Object.keys(v).filter((k) => k !== 'type' && !known.some((x) => x.name === k));
      for (const sub of known) add(v[sub.name], sub, [...names, fieldText(sub.label) ?? sub.name]);
      for (const k of rest) add(v[k], null, [...names, k]);
    } else lines.push({ label: names.join(' › '), text: valueText(v, f), field: f });
  };
  add(value, field, prefix);
  return lines;
}

// Word by word differences between two texts, as each side shows them: { before, after }, each a
// list of [changed, text] runs. Words are compared without the spaces after them. Very long texts
// are shown as replaced as a whole.
export function wordDiff(a, b) {
  const split = (text) => String(text ?? '').match(/^\s+|\S+\s*/g) ?? [];
  const x = split(a), y = split(b);
  const runs = x.length * y.length > 250000 ? [...x.map(() => ['-']), ...y.map(() => ['+'])]
    : sequenceDiff(x.map((w) => w.trim()), y.map((w) => w.trim()));
  const before = [], after = [];
  const add = (side, changed, text) => {
    const last = side.at(-1);
    if (last?.[0] === changed) last[1] += text; else side.push([changed, text]);
  };
  let i = 0, j = 0;
  for (const [kind] of runs) {
    if (kind !== '+') add(before, kind === '-', x[i++]);
    if (kind !== '-') add(after, kind === '+', y[j++]);
  }
  return { before, after };
}

// Where a change shows: a removed entry at its list, the others where they are.
const markPath = (change) => (change.kind === 'removed' ? change.path.slice(0, -1) : change.path);

// Which of the `targets` ({ path }: texts, images, list entries, sections of one entry on the page)
// to mark for the `changes` of that entry: what lies within a changed place (the outermost of it),
// else the innermost target around it.
export function markedTargets(targets, changes) {
  const marked = new Set();
  for (const change of changes) {
    const at = markPath(change);
    const inside = change.kind === 'removed' ? [] : targets.map((target, i) => [target, i]).filter(([target]) => startsWith(target.path, at));
    if (inside.length) {
      for (const [target, i] of inside) {
        if (!inside.some(([other]) => other.path.length < target.path.length && startsWith(target.path, other.path))) marked.add(i);
      }
      continue;
    }
    let best = -1;
    targets.forEach((target, i) => {
      if (startsWith(at, target.path) && (best < 0 || target.path.length > targets[best].path.length)) best = i;
    });
    if (best >= 0) marked.add(best);
  }
  return marked;
}

// What the panel marks for the changes of its entry: the changed fields (and lists with a removed
// entry), and the list entries that are new, moved or hold a change, as JSON paths.
export function formMarks(changes) {
  const fields = new Set(), items = new Set();
  for (const change of changes) {
    const at = markPath(change);
    if (change.kind === 'changed' || change.kind === 'removed') fields.add(JSON.stringify(at));
    at.forEach((key, i) => { if (typeof key === 'number') items.add(JSON.stringify(at.slice(0, i + 1))); });
  }
  return { fields, items };
}
