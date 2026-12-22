// What the editor says about saving, decided in one place and tested in Node: the state beside
// "Speichern" (saving, unsaved, publishing, online, stopped), the count on the button, and how many
// form submissions came in since someone last looked at them.

// Publishing and online status refer to the whole save, including deleted entries and files.
export function saveState({ saving = false, dirty = false, live = null }) {
  if (saving) return 'saving';
  if (dirty) return 'unsaved';
  return live?.state ?? 'saved';
}

// The number "Speichern (n)" names: one per changed entry or file, at least 1 when anything changed.
export function changeCount(items, dirty) {
  return dirty ? Math.max(1, items.length) : 0;
}

// What this browser last showed of the submissions, kept as text: when all of them were shown, and
// when a form's own were. Earlier versions kept only the time of the first.
export function readSeen(text) {
  try {
    const seen = JSON.parse(text);
    if (seen && typeof seen === 'object') return { all: seen.all ?? null, forms: { ...seen.forms } };
  } catch { /* a time by itself */ }
  return { all: Number.isNaN(Date.parse(text)) ? null : text, forms: {} };
}

// form: the slug of the form whose submissions are shown; none: all.
export const markSeen = (seen, form = null, now = new Date()) => (form
  ? { ...seen, forms: { ...seen.forms, [form]: now.toISOString() } }
  : { all: now.toISOString(), forms: {} });

// Whether "Einsendungen" has something to show, on the site or (slug) for one form: a form takes
// submissions, or some are kept from a form that no longer does. A form is what its first file says,
// the default language's before a translation (gateway/submissions.js).
// files: Map path → { data }; dirs: the languages' content folders, the default language's first;
// inbox: the gateway's answer (null: not read yet, false: it could not be read, so every form counts).
export function offersSubmissions({ files, dirs, inbox }, slug = null) {
  const forms = new Map();
  for (const dir of dirs) {
    for (const [path, f] of files) {
      if (!f.data || !path.startsWith(`${dir}/forms/`)) continue;
      const name = path.slice(dir.length + 7, -5);
      if (!forms.has(name)) forms.set(name, f.data.receive === true);
    }
  }
  const asked = (name) => slug === null || name === slug;
  return [...forms].some(([name, receives]) => asked(name) && (receives || inbox === false))
    || (inbox || []).some((form) => asked(form.slug) && form.submissions?.length > 0);
}

// How many submissions are newer than the last look at them (never looked: all are new).
export function newSubmissions(forms = [], seen = readSeen(null)) {
  return forms.reduce((count, form) => {
    const since = Math.max(...[seen.all, seen.forms[form.slug]].map((time) => Date.parse(time) || 0));
    return count + (form.submissions ?? []).filter((s) => Date.parse(s.received_at) > since).length;
  }, 0);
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
