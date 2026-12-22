// Two people changed the same entry: their changes put together, starting from the version both
// began with. Plain functions, so the editor and the tests share them.
import { entryChanges, same } from './unsaved.js';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// Whether a list kept its entries and their order: only then an entry's place says which it is.
const samePlaces = (before, after) => before.length === after.length && entryChanges({ list: before }, { list: after }).every((c) => c.kind === 'changed');

// → { data, overlaps }: a value only one side changed is that side's; where both changed the same
// value differently, or the entries of a list moved, `mine` stands and its path is in `overlaps`.
export function mergeEntry(base, mine, theirs, path = []) {
  if (same(mine, theirs) || same(theirs, base)) return { data: mine, overlaps: [] };
  if (same(mine, base)) return { data: theirs, overlaps: [] };
  const parts = [base, mine, theirs];
  const lists = parts.every(Array.isArray) && samePlaces(base, mine) && samePlaces(base, theirs);
  if (!lists && !parts.every(isObject)) return { data: mine, overlaps: [path] };
  const data = lists ? [] : {};
  const overlaps = [];
  for (const key of lists ? base.keys() : new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
    const merged = mergeEntry(base[key], mine[key], theirs[key], [...path, key]);
    if (merged.data !== undefined) data[key] = merged.data;
    overlaps.push(...merged.overlaps);
  }
  return { data, overlaps };
}
