// The field rules of the theme (required, maxLength, …) on the server: the editor blocks a save that
// breaks them, and so does the gateway, since a tab opened before a theme change or another client
// would otherwise commit what stops the next deploy. Uses only the fields' declarations. An entry
// that broke a rule before may still be saved, so people can repair it bit by bit.
import { schemaForContent, validateFields, blocksSave } from '../lib/schema.js';

// The rules an entry breaks: "<kind> <place without list positions>" → { count, label }.
function broken(text, entry, embeds) {
  const found = new Map();
  validateFields(JSON.parse(text), entry.fields, (path, message, detail) => {
    if (!blocksSave(detail)) return;
    const key = `${detail.kind} ${path.filter((part) => typeof part !== 'number').join('.')}`;
    const known = found.get(key) ?? { count: 0, label: detail.field?.label ?? String(path.at(-1) ?? '') };
    known.count++;
    found.set(key, known);
  }, { partial: entry.partial, embeds });
  return found;
}

// render: { site, theme }, whose values `werft dev` replaces after a change of the theme.
export function contentRules(render) {
  let known = {};
  // null, or what is wrong: { json: true } or { field }. before(): the saved text, read only when needed.
  return async function problem(path, text, before) {
    if (!render?.theme?.blocks) return null;
    if (known.theme !== render.theme || known.site !== render.site) known = { theme: render.theme, site: render.site, resolve: schemaForContent(render) };
    const parse = (value) => { try { return JSON.parse(value); } catch { return undefined; } };
    const data = parse(text);
    const entry = known.resolve(path, data ?? {});
    if (!entry) return null;
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return { json: true };
    if (!entry.fields) return null;
    const now = broken(text, entry, render.theme.embeds);
    if (!now.size) return null;
    const saved = await before();
    const old = parse(saved);
    const earlier = old && typeof old === 'object' && !Array.isArray(old) ? broken(saved, known.resolve(path, old), render.theme.embeds) : new Map();
    const added = [...now].find(([key, { count }]) => count > (earlier.get(key)?.count ?? 0));
    return added ? { field: added[1].label } : null;
  };
}
