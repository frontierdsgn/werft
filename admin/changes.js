// What the editor says about saving, decided in one place and tested in Node: the state beside
// "Speichern" (saving, unsaved, publishing, online, stopped), the count on the button, and how many
// form submissions came in since someone last looked at them.

// The state shown beside "Speichern". saving: a save request is under way; dirty: there are unsaved
// changes; live: the last save of this tab ({ state, paths }); shown: the file of the entry on
// screen. A save's progress (publishing, online, stopped, waiting) is shown only beside an entry of
// that save: another entry's title would claim it.
export function saveState({ saving = false, dirty = false, live = null, shown = null }) {
  if (saving) return 'saving';
  if (dirty) return 'unsaved';
  if (live?.state && shown && live.paths?.includes(shown)) return live.state;
  return 'saved';
}

// The number "Speichern (n)" names: one per changed entry or file, at least 1 when anything changed.
export function changeCount(items, dirty) {
  return dirty ? Math.max(1, items.length) : 0;
}

// How many submissions are newer than the last look (an ISO time; none: all are new).
export function newSince(forms = [], seen = null) {
  const since = seen ? Date.parse(seen) : NaN;
  return forms.flatMap((form) => form.submissions ?? [])
    .filter((s) => Number.isNaN(since) || Date.parse(s.received_at) > since).length;
}

// Cuts a text typed on the page to a field's maximum length, counted as the field counts it
// (`length(value)`), one character from the end at a time so a long paste is cut once.
export function cutToLength(value, max, length) {
  if (typeof max !== 'number' || !Number.isFinite(max) || length(value) <= max) return value;
  const chars = [...value];
  let low = 0;
  let high = chars.length;
  // The longest beginning that still fits.
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (length(chars.slice(0, mid).join('')) <= max) low = mid; else high = mid - 1;
  }
  return chars.slice(0, low).join('');
}
