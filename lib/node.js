// Node helpers: file-system store, site loading and writing a build to disk.
import { renameSync, rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build, indexMedia } from './build.js';
import { makeVariants } from './variants.js';

const PACKAGE = path.resolve(fileURLToPath(import.meta.url), '../..');
const require = createRequire(import.meta.url);

export function fsStore(root) {
  async function walk(dir, prefix = '') {
    let entries;
    try { entries = await fs.readdir(path.join(root, dir, prefix), { withFileTypes: true }); } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const out = [];
    for (const e of entries) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) out.push(...(await walk(dir, rel)));
      else out.push(rel);
    }
    return out.sort();
  }
  return {
    list: (dir) => walk(dir),
    readText: (p) => fs.readFile(path.join(root, p), 'utf8'),
    readBytes: async (p) => new Uint8Array(await fs.readFile(path.join(root, p))),
    size: async (p) => {
      const stat = await fs.stat(path.join(root, p));
      if (!stat.isFile()) throw Object.assign(new Error(`Not a file: ${p}`), { code: 'EISDIR' });
      return stat.size;
    },
  };
}

// Loads <dir>/werft.config.js and the theme it names.
export async function loadSite(dir, { importModule = (url) => import(url) } = {}) {
  const root = path.resolve(dir);
  const site = (await importModule(pathToFileURL(path.join(root, 'werft.config.js')))).default;
  const theme = (await importModule(pathToFileURL(path.join(root, site.theme)))).default;
  return { root, site, theme };
}

// Copies a directory of the site with what its links lead to. A directory that is not there is
// left out; a broken link inside it is skipped and named, so the rest still arrives. A link that
// loops (one to a folder above it) still fails the build, so nothing above the folder goes out.
async function copyDir(root, from, to, warn, copy) {
  try { await fs.lstat(from); } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  await copy(from, to, {
    recursive: true,
    dereference: true,
    filter: async (src) => {
      try { await fs.stat(src); return true; } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        warn(path.relative(root, src));
        return false;
      }
    },
  });
}

// The admin: werft's editor, the browser half of werft and the site's configuration and theme
// (the editor renders pages with them), at <output>/<site.admin ?? 'admin'>/.
async function copyAdmin(root, site, theme, outputPath, copy) {
  const admin = await outputPath(site.admin ?? 'admin');
  await copy(path.join(PACKAGE, 'admin'), admin, { recursive: true });
  await copy(path.join(PACKAGE, 'lib'), path.join(admin, 'werft'), { recursive: true, filter: (src) => !['node.js', 'publish.js', 'variants.js'].includes(path.basename(src)) });
  await copy(require.resolve('marked'), path.join(admin, 'vendor/marked.esm.js'));
  await copy(path.join(root, 'werft.config.js'), path.join(admin, 'site/werft.config.js'));
  const themeDir = path.dirname(path.resolve(root, site.theme));
  const staticDir = theme.staticDir ? path.resolve(root, theme.staticDir) : null;
  await copy(themeDir, path.join(admin, 'site', path.relative(root, themeDir)), { recursive: true, filter: (src) => !staticDir || !src.startsWith(staticDir) });
}

// The commit a build is made from: the checkout's HEAD, else the one GitHub Actions names, else
// none. Read before the files, so a save made during the build counts as not built yet.
const commitOf = (root) => new Promise((resolve) => {
  execFile('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: root }, (error, stdout) => resolve((!error && stdout.trim()) || process.env.GITHUB_SHA || null));
});

const contains = (dir, root) => {
  const relative = path.relative(dir, root);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
};

const stagingMarker = '.werft-build-next';
const unsafeOutput = (message) => Object.assign(new Error(`werft: ${message}`), { code: 'WERFT_UNSAFE_OUTPUT' });

async function containsBuild(folder, base) {
  for (const prefix of new Set([base ?? '', ''])) {
    const marker = path.join(folder, prefix, '_werft/build.json');
    if (contains(folder, marker) && await isFile(marker) && contains(folder, await fs.realpath(marker))) return true;
  }
  return false;
}

async function isFile(file) {
  return (await fs.lstat(file).catch((error) => {
    if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
  }))?.isFile() ?? false;
}

export async function resolveBuildOutput(root, site, out, { publishing = false } = {}) {
  const finalDir = path.resolve(root, out ?? site.output ?? '_site');
  const nextDir = `${finalDir}.next`;
  const oldDir = `${finalDir}.old`;
  const realRoot = await fs.realpath(root);
  for (const folder of publishing ? [finalDir] : [finalDir, nextDir, oldDir]) {
    const realFolder = await fs.realpath(folder).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if ([folder, realFolder].some((dir) => dir && (contains(dir, root) || contains(dir, realRoot)))) {
      throw unsafeOutput(`the output path "${folder}" contains the site folder "${root}". Choose another output folder, e.g. _site.`);
    }
    if (realFolder && await containsBuild(realFolder, site.base)) continue;
    if (publishing) throw unsafeOutput(`"${folder}" does not contain a werft build. Run werft build before publishing.`);
    if (realFolder) {
      const stat = await fs.stat(realFolder);
      if (stat.isDirectory() && (
        (folder === nextDir && await isFile(path.join(realFolder, stagingMarker))) ||
        (await fs.readdir(realFolder)).length === 0
      )) continue;
      throw unsafeOutput(`"${folder}" is not an empty folder or a werft build. Choose another output folder, e.g. _site.`);
    }
  }
  return { finalDir, nextDir, oldDir };
}

// Builds the site into its output directory, replacing what was there only once the new build is
// complete, so a server keeps serving the old one meanwhile.
export async function buildToDisk(dir, { now = new Date(), out, log, renderUnknownBlock, importModule } = {}) {
  const { root, site, theme } = await loadSite(dir, { importModule });
  const { finalDir, nextDir: outDir, oldDir } = await resolveBuildOutput(root, site, out);
  const commit = await commitOf(root);
  const store = fsStore(root);
  // Smaller copies of the media images, for srcset (variants.js).
  const media = await indexMedia(store, site.mediaDirs ?? []);
  const variants = await makeVariants({ root, site, media, ...(log && { log }) });
  const result = await build({ site, theme, store, now, media, renderUnknownBlock, commit });
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });
  const realOut = await fs.realpath(outDir);
  const outputPath = async (relative) => {
    const target = path.resolve(outDir, relative.replace(/^\/+/, ''));
    if (!contains(outDir, target)) throw unsafeOutput(`"${relative}" points outside the output folder.`);
    for (let parent = target; parent !== outDir; parent = path.dirname(parent)) {
      const resolved = await fs.realpath(parent).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (resolved ? !contains(realOut, resolved) : (await fs.lstat(parent).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      }))?.isSymbolicLink()) throw unsafeOutput(`"${relative}" points outside the output folder.`);
    }
    return target;
  };
  const copy = (from, to, options = {}) => fs.cp(from, to, {
    ...options,
    filter: async (source, target) => {
      if (options.filter && !(await options.filter(source, target))) return false;
      await outputPath(path.relative(outDir, target));
      return true;
    },
  });
  await fs.writeFile(await outputPath(stagingMarker), '');
  for (const { from, paths } of site.passthrough ?? []) {
    for (const p of paths) await copy(path.resolve(root, from, p), await outputPath(p), { recursive: true });
  }
  const brokenLinks = [];
  for (const { from, to } of result.copies) {
    await copyDir(root, path.join(root, from), await outputPath(to), (link) => {
      brokenLinks.push(link);
      (log ?? console.warn)(`werft: ${link} is a broken link and was not copied`);
    }, copy);
  }
  const base = site.base ? `${site.base.replace(/\/+$/, '')}/` : '';
  for (const { from, to } of variants) {
    const target = await outputPath(base + to);
    await fs.mkdir(path.dirname(target), { recursive: true });
    // Another build of the same site may have pruned it from the cache meanwhile.
    await fs.copyFile(from, target).catch((error) => (log ?? console.warn)(`werft: ${to} is missing in this build (${error.message})`));
  }
  for (const file of result.files) {
    const target = await outputPath(file.path);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, file.text);
  }
  if (site.admin !== false) await copyAdmin(root, site, theme, outputPath, copy);
  await fs.rm(oldDir, { recursive: true, force: true });
  // Without a pause: between the two renames a server in this process finds no file (adapters/node.js).
  try { renameSync(finalDir, oldDir); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  rmSync(path.join(outDir, stagingMarker), { force: true });
  renameSync(outDir, finalDir);
  await fs.rm(oldDir, { recursive: true, force: true });
  return { ...result, brokenLinks, outDir: finalDir, root, site, theme };
}
