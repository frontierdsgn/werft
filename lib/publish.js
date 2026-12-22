// Sends a built site to the PHP receiver (adapters/php/werft-publish.php) on web space without
// Node, such as IONOS: only changed files go over the wire, and files removed from the build are
// deleted there. The receiver installs the files in order once they have all arrived. Requests are signed with
// the shared WERFT_PUBLISH_SECRET.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, createHmac } from 'node:crypto';

async function* walk(dir, rel = '') {
  for (const entry of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) yield* walk(dir, p);
    else if (entry.isFile()) yield p;
  }
}

// Answers that say nothing about the request itself: the connection, or the host in between.
const passing = (error) => error.network || [502, 503, 504].includes(error.status);

// options: { outDir, url, secret, exclude: path prefixes not to publish, batchBytes, fetch, log,
// wait: ms before a request is tried again }
export async function publish({ outDir, url, secret, exclude = [], batchBytes = 2 * 1024 * 1024, fetch: request = globalThis.fetch, log = () => {}, wait = 2000 }) {
  if (!url || !secret) throw new Error('Set WERFT_PUBLISH_URL and WERFT_PUBLISH_SECRET.');
  const once = async (body) => {
    const text = JSON.stringify(body);
    const t = String(Math.floor(Date.now() / 1000));
    const response = await request(url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', 'x-werft-signature': `t=${t},s=${createHmac('sha256', secret).update(`${t}\n${text}`).digest('hex')}` }, body: text })
      .catch((cause) => { throw Object.assign(new Error(`Publish ${body.action}: ${cause.message}`, { cause }), { network: true }); });
    // A redirect would turn the POST into a GET: say where to, such as https:// once the site's
    // .htaccess sends http:// there (werft.config.js `https`).
    if (response.status >= 300 && response.status < 400) throw new Error(`Publish ${body.action}: ${url} redirects to ${response.headers.get('location') ?? 'another address'}; set WERFT_PUBLISH_URL to that address.`);
    const data = await response.json().catch(() => null);
    if (!response.ok) throw Object.assign(new Error(`Publish ${body.action}: ${response.status} ${data?.message ?? ''}`.trim()), { status: response.status, reason: data?.message });
    if (!data) throw new Error(`Publish ${body.action}: ${url} did not answer like werft-publish.php.`);
    return data;
  };
  // Every request can be repeated: the same files again, or the same final state.
  const send = async (body) => {
    for (let attempt = 1; ; attempt++) {
      try { return await once(body); } catch (error) {
        if (!passing(error) || attempt === 3) throw error;
        await new Promise((resolve) => setTimeout(resolve, wait * attempt));
      }
    }
  };
  const upload = async (paths, body) => {
    let batch = [];
    let size = 0;
    const flush = async () => { if (batch.length) await send({ ...body, files: batch }); batch = []; size = 0; };
    for (const p of paths) {
      const data = await fs.readFile(path.join(outDir, p));
      if (size && size + data.length > batchBytes) await flush();
      batch.push({ path: p, content: data.toString('base64') });
      size += data.length;
    }
    await flush();
  };

  const local = {};
  for await (const p of walk(outDir)) {
    if (exclude.some((prefix) => p === prefix || p.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`))) continue;
    local[p] = createHash('sha256').update(await fs.readFile(path.join(outDir, p))).digest('hex');
  }
  const difference = (remote) => ({ changed: Object.keys(local).filter((p) => remote[p] !== local[p]), removed: Object.keys(remote).filter((p) => !(p in local)) });
  const finish = ({ changed, removed }) => {
    log(`Published ${changed.length} changed and removed ${removed.length} of ${Object.keys(local).length} files to ${url}`);
    return { changed, removed };
  };

  let begun;
  try { begun = await send({ action: 'begin' }); } catch (error) {
    if (error.status !== 400 || error.reason !== 'Unknown action') throw error;
    log('The werft-publish.php in the web space is an older one. Copy the current version there to finish all uploads before replacing live files.');
    const { files = {} } = await send({ action: 'manifest' });
    const result = difference(files);
    await upload(result.changed, { action: 'put' });
    if (result.removed.length) await send({ action: 'delete', paths: result.removed });
    await send({ action: 'done', files: local });
    return finish(result);
  }
  const result = difference(begun.files ?? {});
  const there = new Set(begun.staged);
  // Each content once, and not what an interrupted publish has left there.
  const toStage = (paths) => paths.filter((p) => !there.has(local[p]) && there.add(local[p]));
  await upload(toStage(result.changed), { action: 'stage', publish: begun.publish });
  const commit = { action: 'commit', publish: begun.publish, files: local };
  let { missing } = await send(commit);
  if (missing?.length) {
    // Files the web space has lost since the last publish.
    result.changed = [...new Set([...result.changed, ...missing])];
    there.clear();
    await upload(toStage(missing), { action: 'stage', publish: begun.publish });
    ({ missing } = await send(commit));
    if (missing?.length) throw new Error(`Publish commit: ${missing.length} files did not arrive, such as ${missing[0]}`);
  }
  return finish(result);
}
