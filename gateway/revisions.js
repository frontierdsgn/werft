// "Für später sichern": changes to a page or post that visitors should not see yet, kept beside the
// live entry until someone goes on with them. Each is one file on the branch werft-sessions
// (.werft/revisions/<path of the entry>), away from the site's content, so no build and no export
// ever contains it; publishing is an ordinary save of the entry. It holds the entry as edited
// (`data`) and as it was live then (`before`), so a later version can be put together with it.
//
//   GET  /api/werft/revisions                          the ones the user may go on with
//   POST /api/werft/revisions { path, sha, data, id }  keep; sha: the live entry the changes started
//                                                      from, id: the kept version they replace
//   POST /api/werft/revisions { path, id, discard }    discard
import { previewTarget } from './preview.js';
import { validPath } from './paths.js';

const DIR = '.werft/revisions/';
export const MAX_REVISION_BYTES = 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const parse = (bytes) => { try { return JSON.parse(decoder.decode(bytes)); } catch { return null; } };
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// branch: where they are kept; content: the branch of the site. mayChange(user, path, data): null, or why
// the user may not change the live entry (to `data`) (the same check as for a preview link).
export function revisions({ storage, branch, content, site, now, mayChange }) {
  const refuse = (status, key, values) => { throw Object.assign(new Error(key), { refused: { status, key, values } }); };

  async function kept() {
    const sha = await storage.head(branch).then((h) => h.sha, (e) => { if (e.status === 404) return null; throw e; });
    const files = sha ? (await storage.tree(sha)).filter((f) => f.path.startsWith(DIR)) : [];
    return { sha, files };
  }

  async function read({ sha, files }) {
    if (!files.length) return [];
    const paths = files.map((f) => f.path);
    const texts = storage.readMany ? await storage.readMany(sha, paths) : await Promise.all(paths.map((p) => storage.read(sha, p)));
    return files.map((f, i) => ({ ...parse(texts[i]), path: f.path.slice(DIR.length), id: f.sha })).filter((r) => isObject(r.data));
  }

  // Authors see their own; whose post an entry is costs a request each, and theirs passed that check
  // when they were kept. Entries that are gone keep nothing worth showing.
  async function list(user) {
    if (!['administrator', 'editor', 'author'].includes(user.role)) return [];
    const [all, tree] = await Promise.all([kept().then(read), storage.head(content).then(({ sha }) => storage.tree(sha))]);
    const live = new Set(tree.map((f) => f.path));
    return all.filter((r) => live.has(r.path) && (user.role !== 'author' || r.by?.toLowerCase() === user.email.toLowerCase()));
  }

  // One file is written on the newest state of the branch, again when a sign-out or another entry's
  // version came first; another version of the same entry is never replaced unseen.
  async function write(user, path, id, message, make) {
    for (let attempt = 1; ; attempt++) {
      const { sha, files } = await kept();
      const present = files.find((f) => f.path === DIR + path)?.sha ?? null;
      if (present !== (id ?? null)) refuse(409, 'revision.changed');
      const data = await make?.() ?? null;
      if (!data && !present) return null;
      try {
        const result = await storage.commit({
          branch, parent: sha, message, author: { name: user.name ?? user.email, email: user.email },
          changes: [{ path: DIR + path, data: data && encoder.encode(`${JSON.stringify(data, null, 2)}\n`) }],
        });
        return data && { ...data, path, id: result.blobs[DIR + path] };
      } catch (e) {
        if (e.status !== 409 || attempt === 3) throw e;
      }
    }
  }

  // → the answer's data; throws { refused: { status, key, values } } or { conflicts: [path] }.
  async function change(user, body) {
    const { path, id = null, data } = body;
    if (!validPath(path) || !previewTarget(path, site)) refuse(422, 'revision.onlyEntries');
    if (id !== null && typeof id !== 'string') refuse(422, 'unknownAction');
    const reason = await mayChange(user, path, body.discard === true ? undefined : data);
    if (reason) refuse(403, reason);
    if (body.discard === true) {
      await write(user, path, id, `Zurückgestellte Änderungen verworfen: ${path}`);
      return { ok: true };
    }
    if (!isObject(data)) refuse(422, 'save.invalidJson', { path });
    const revision = await write(user, path, id, `Änderungen zurückgestellt: ${path}`, async () => {
      const { sha } = await storage.head(content);
      const live = (await storage.tree(sha)).find((f) => f.path === path);
      if (!live || live.sha !== body.sha) throw Object.assign(new Error('The entry has changed.'), { conflicts: [path] });
      return { by: user.email, name: user.name ?? user.email, saved_at: new Date(now()).toISOString(), before: parse(await storage.read(sha, path)), data };
    });
    return { revision };
  }

  return { list, change };
}
