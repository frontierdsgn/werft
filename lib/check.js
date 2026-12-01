// `werft check`: what in a built site is broken or poor. It reads the build from `files`
// ([{ path, size, text }], `text` for HTML and CSS files, paths relative to the output directory),
// so it needs no file system and no network.
import { encodeAddress } from './content.js';
import { validateContent } from './schema.js';

// Each rule and how much it counts unless werft.config.js says otherwise (`check.rules`).
export const RULES = {
  schema: 'error', // content that does not fit the theme's fields and blocks
  'broken-link': 'error', // a link to a page or file that is not in the build
  'broken-anchor': 'error', // a link to #name that is not on its page
  'untranslated-link': 'error', // a language's page links to its version of a page it has not translated
  'missing-file': 'error', // an image, stylesheet, script or font that is not in the build
  'missing-alt': 'error', // <img> without an alt attribute
  'empty-alt': 'warning', // <img alt=""> that is not marked as decoration
  'heading-order': 'warning',
  'unlabelled-control': 'warning',
  'empty-link': 'warning',
  'vague-link-text': 'warning',
  'missing-lang': 'warning',
  'unnamed-button': 'warning',
  'large-file': 'warning', // a file above `check.maxFileSize`
  'structured-data': 'warning', // JSON-LD that is not JSON or lacks a property Google requires
};
const LEVELS = ['error', 'warning', 'off'];
export const MAX_FILE_SIZE = 1_000_000;

// werft.config.js: check: { rules: { 'empty-alt': 'error', … }, maxFileSize: bytes, ignore: [path prefixes in the output] }
function settings(site) {
  const given = site.check ?? {};
  if (typeof given !== 'object' || Array.isArray(given)) throw new Error(`werft.config.js: check must be an object, e.g. { rules: { 'empty-alt': 'error' } } (got ${JSON.stringify(given)}).`);
  const unknown = Object.keys(given).find((key) => !['rules', 'maxFileSize', 'ignore'].includes(key));
  if (unknown) throw new Error(`werft.config.js: check has the unknown key "${unknown}" (keys: rules, maxFileSize, ignore).`);
  const { rules, maxFileSize, ignore } = { rules: {}, maxFileSize: MAX_FILE_SIZE, ignore: [], ...Object.fromEntries(Object.entries(given).filter(([, v]) => v != null)) };
  if (typeof rules !== 'object' || Array.isArray(rules)) throw new Error(`werft.config.js: check.rules must be an object, e.g. { 'empty-alt': 'error' } (got ${JSON.stringify(rules)}).`);
  for (const [rule, level] of Object.entries(rules)) {
    if (!Object.hasOwn(RULES, rule)) throw new Error(`werft.config.js: check.rules names the unknown rule "${rule}" (rules: ${Object.keys(RULES).join(', ')}).`);
    if (!LEVELS.includes(level)) throw new Error(`werft.config.js: check.rules["${rule}"] must be ${LEVELS.map((l) => `'${l}'`).join(', ')} (got ${JSON.stringify(level)}).`);
  }
  if (!(Number.isFinite(maxFileSize) && maxFileSize > 0)) throw new Error(`werft.config.js: check.maxFileSize must be a number of bytes (got ${JSON.stringify(maxFileSize)}).`);
  if (!Array.isArray(ignore) || ignore.some((p) => typeof p !== 'string' || !p)) throw new Error(`werft.config.js: check.ignore must list paths in the output, e.g. ['alt/'] (got ${JSON.stringify(ignore)}).`);
  return { levels: { ...RULES, ...rules }, maxFileSize, ignore };
}

export function checkContent({ site, theme, sources, now = new Date() }) {
  const severity = settings(site).levels.schema;
  const findings = [];
  if (severity !== 'off') validateContent({ site, theme, sources, now, report(file, field, message, detail) {
    const location = field.map((part, i) => typeof part === 'number' ? `[${part}]`
      : /^[a-zA-Z_$][\w$-]*$/.test(part) ? `${i ? '.' : ''}${part}` : `[${JSON.stringify(part)}]`).join('');
    findings.push({ rule: 'schema', severity: detail?.severity === 'warning' ? 'warning' : severity, file, field: location, message, sources: [] });
  } });
  return findings;
}

const megabytes = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const codePoint = (n) => (n <= 0x10ffff ? String.fromCodePoint(n) : '�');
const decode = (value) => value.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (m, hex, dec, name) => (hex ? codePoint(parseInt(hex, 16)) : dec ? codePoint(Number(dec)) : NAMED[name.toLowerCase()] ?? m));

// Line and column (both from 1) of an offset in `text`.
function locator(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return (offset) => {
    let [lo, hi] = [0, starts.length - 1];
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
    return { line: lo + 1, column: offset - starts[lo] + 1 };
  };
}

// Comments, raw text elements, and opening and closing tags.
const MARKUP = /<!--[\s\S]*?-->|<(script|style|textarea)\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/\1\s*>|<([a-z][^\s/>]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|<\/([a-z][^\s/>]*)\s*>/gi;
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

const VOID = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));

function parseHTML(text) {
  const tags = [];
  const styles = [];
  const scripts = [];
  const stack = [];
  let end = 0;
  const addText = (until) => {
    if (stack.length && end < until) stack.at(-1).children.push(decode(text.slice(end, until)));
  };
  for (const m of text.matchAll(MARKUP)) {
    addText(m.index);
    end = m.index + m[0].length;
    if (m[6]) {
      const name = m[6].toLowerCase();
      const close = stack.findLastIndex((tag) => tag.name === name);
      if (close >= 0) {
        stack[close].end = end;
        stack.length = close;
      }
    }
    if (!m[1] && !m[4]) continue;
    const name = (m[1] ?? m[4]).toLowerCase();
    const source = m[2] ?? m[5];
    const start = m.index + 1 + name.length;
    const attributes = new Map();
    for (const a of source.matchAll(ATTRIBUTE)) {
      const key = a[1].toLowerCase();
      if (!attributes.has(key)) attributes.set(key, { value: decode(a[2] ?? a[3] ?? a[4] ?? ''), offset: start + a.index });
    }
    const parent = stack.at(-1);
    const svg = name === 'svg' || parent?.svg;
    const tag = { name, attributes, offset: m.index, opening: text.slice(m.index, start + source.length + 1), parent, children: [], svg };
    parent?.children.push(tag);
    tags.push(tag);
    if (!m[1] && !VOID.has(name) && !(svg && source.endsWith('/'))) stack.push(tag);
    if (name === 'textarea') tag.children.push(decode(m[3] ?? ''));
    if (name === 'style') styles.push({ css: m[3], offset: start + source.length + 1 });
    if (name === 'script' && attributes.get('type')?.value.trim().toLowerCase() === 'application/ld+json') scripts.push({ json: m[3], offset: m.index });
  }
  addText(text.length);
  return { tags, styles, scripts };
}

// url(…) and @import in CSS, with their offsets; comments are blanked first.
const CSS_REFERENCE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/gi;
const cssReferences = (css) => [...css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).matchAll(CSS_REFERENCE)]
  .map((m) => ({ value: m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5], offset: m.index }));

// The site path an address in the file `from` leads to: { path, dir, fragment }, { error }, or null
// for an address on another host (or with a scheme, or empty).
function resolve(from, address) {
  const value = address.trim();
  if (!value || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')) return null;
  const hash = value.indexOf('#');
  const fragment = hash < 0 ? '' : value.slice(hash + 1);
  const name = (hash < 0 ? value : value.slice(0, hash)).split('?')[0];
  if (!name) return { path: from, dir: false, fragment };
  const parts = name.startsWith('/') ? [] : from.split('/').slice(0, -1);
  const segments = name.split('/');
  for (const segment of segments) {
    let part;
    try { part = decodeURIComponent(segment); } catch { return { error: 'is not a valid address' }; }
    if (part === '..') {
      if (!parts.length) return { error: 'leads above the root of the site' };
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return { path: parts.join('/'), dir: ['', '.', '..'].includes(segments.at(-1)), fragment };
}

// Tags and attributes that name a page (a link) or a file the page loads.
const LINKS = { a: ['href'], area: ['href'], iframe: ['src'] };
const FILES = { img: ['src', 'srcset'], source: ['src', 'srcset'], script: ['src'], video: ['src', 'poster'], audio: ['src'], track: ['src'], embed: ['src'], object: ['data'], input: ['src'] };
const PAGE_RELATIONS = /\b(alternate|canonical|prev|next|author|help|license|search)\b/i;
// The addresses of a srcset, read as the HTML standard does: an address runs to the next white
// space (commas at its end close the candidate), its descriptors to the next comma.
function srcset(value) {
  const urls = [];
  let i = 0;
  while (i < value.length) {
    while (i < value.length && /[\s,]/.test(value[i])) i++;
    const start = i;
    while (i < value.length && !/\s/.test(value[i])) i++;
    const url = value.slice(start, i);
    if (!url.endsWith(',')) {
      for (let depth = 0; i < value.length && (value[i] !== ',' || depth); i++) depth = Math.max(0, depth + (value[i] === '(' ? 1 : value[i] === ')' ? -1 : 0));
    }
    if (url.replace(/,+$/, '')) urls.push(url.replace(/,+$/, ''));
  }
  return urls;
}
const GATEWAY = /(^|\/)api\/werft(\/|$)/;

// Redirect sources ("/alt/*", "/blog/:slug") as patterns for a path below the host's root.
const redirectPattern = (from, flags = 'i') => new RegExp(`^${from.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/:[a-z]\w*/gi, '[^/]+')}$`, flags);

// Where in the site's sources (content files, theme) an address is written, as "path:line".
function sourcesOf(sources, value, path) {
  const needles = [...new Set([value, value.replace(/^(\.\.?\/)+/, ''), path])].filter((n) => n && n.length > 2);
  const found = [];
  for (const source of sources) {
    for (const needle of needles) {
      const at = source.text.indexOf(needle);
      if (at < 0) continue;
      found.push(`${source.path}:${source.text.slice(0, at).split('\n').length}`);
      break;
    }
    if (found.length === 3) break;
  }
  return found;
}

const attr = (tag, key) => tag.attributes.get(key)?.value.trim() ?? '';
const HIDDEN = new Set(['script', 'style', 'template']);
const hidden = (tag) => HIDDEN.has(tag.name) || tag.attributes.has('hidden') || attr(tag, 'aria-hidden').toLowerCase() === 'true';
const CONTROL = new Set(['input', 'select', 'textarea']);
const BUTTON = new Set(['button', 'submit', 'reset', 'image']);
const inputType = (tag) => attr(tag, 'type').toLowerCase();
const vagueLinks = new Map([
  ['de', new Set(['hier', 'hier klicken', 'mehr', 'weiterlesen'])],
  ['en', new Set(['here', 'click here', 'more', 'read more'])],
]);

function elementText(tag, descendantName) {
  const parts = [];
  const pending = [tag];
  while (pending.length) {
    const node = pending.pop();
    if (typeof node === 'string') parts.push(node);
    else if (node === tag || (!hidden(node) && !CONTROL.has(node.name))) {
      const name = node !== tag && descendantName?.(node);
      if (name) parts.push(' ', name, ' ');
      else if (node.name === 'img') parts.push(attr(node, 'alt'));
      else if (node.name === 'br') parts.push(' ');
      else if (node.name === 'svg') {
        const title = node.children.find((child) => child.name === 'title');
        if (title) pending.push(title);
      } else {
        for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]);
      }
    }
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

function checkAccessibility(page, fallbackLang, report) {
  const html = page.tags.find((tag) => tag.name === 'html');
  const lang = (html && attr(html, 'lang')) || '';
  const location = (rule, tag, message, source, markup = tag?.opening) =>
    report(rule, page.path, page.at(tag?.offset ?? 0), message, source || markup, markup);
  const elementMarkup = (tag) => tag.end ? page.text.slice(tag.offset, tag.end) : '';
  if (!lang) location('missing-lang', html, 'set the page language with lang on <html>');

  const byId = new Map();
  const labels = new Map();
  for (const tag of page.tags) {
    const id = attr(tag, 'id');
    if (id && !byId.has(id)) byId.set(id, tag);
    if (tag.name === 'label') {
      const target = attr(tag, 'for');
      if (target && elementText(tag)) labels.set(target, tag);
    }
    tag.hidden = hidden(tag) || tag.parent?.hidden;
    tag.lang = attr(tag, 'lang') || tag.parent?.lang || lang || fallbackLang;
  }
  const ariaName = (tag) => attr(tag, 'aria-labelledby').split(/\s+/).filter(Boolean).map((id) => {
    const label = byId.get(id);
    return label && (attr(label, 'aria-label') || elementText(label));
  }).join(' ').trim() || attr(tag, 'aria-label');

  function hasLabel(tag) {
    if (byId.get(attr(tag, 'id')) === tag && labels.has(attr(tag, 'id'))) return true;
    for (let parent = tag.parent; parent; parent = parent.parent) {
      if (parent.name === 'label') return !parent.attributes.has('for') && Boolean(elementText(parent));
    }
    return false;
  }

  let level = 0;
  let h1 = false;
  for (const tag of page.tags) {
    if (tag.hidden) continue;
    const { name } = tag;
    if (/^h[1-6]$/.test(name)) {
      const next = Number(name[1]);
      const heading = elementText(tag);
      const source = heading && `${'#'.repeat(next)} ${heading}`;
      if (next === 1 && h1) location('heading-order', tag, 'use only one <h1> per page', source, elementMarkup(tag));
      if (next > Math.max(level, 1) + 1) {
        const previous = level ? `after <h${level}>` : 'at the start of the page';
        location('heading-order', tag, `heading <h${next}> skips a level ${previous}`, source, elementMarkup(tag));
      }
      h1 ||= next === 1;
      level = next;
    }
    if (name === 'a' && tag.attributes.has('href')) {
      const label = ariaName(tag) || elementText(tag, ariaName) || attr(tag, 'title');
      const language = tag.lang.toLowerCase().split('-')[0];
      const normalized = label.toLowerCase().replace(/[.!?…]$/, '').trim();
      if (!label) location('empty-link', tag, 'give the link text that describes where it leads', `[](${attr(tag, 'href')})`, elementMarkup(tag));
      else if (vagueLinks.get(language)?.has(normalized)) location('vague-link-text', tag, `replace "${label}" with text that describes where the link leads`, `[${label}]`, elementMarkup(tag));
    }
    if (name === 'input' && inputType(tag) === 'hidden') continue;
    if (name === 'button' || (name === 'input' && BUTTON.has(inputType(tag)))) {
      const label = name === 'button' ? elementText(tag, ariaName)
        : inputType(tag) === 'image' ? attr(tag, 'alt') : attr(tag, 'value');
      const defaultName = name === 'input' && ['submit', 'reset'].includes(inputType(tag)) && !tag.attributes.has('value');
      if (!(label || defaultName || ariaName(tag) || hasLabel(tag) || attr(tag, 'title'))) location('unnamed-button', tag, 'give the button a name that describes what it does');
    } else if (CONTROL.has(name) && !(ariaName(tag) || hasLabel(tag) || attr(tag, 'title'))) {
      location('unlabelled-control', tag, `give the <${name}> a label that describes what to enter or choose`);
    }
  }
  if (!h1) location('heading-order', html, 'give the page one main heading (<h1>)');
}

// What a JSON-LD script lacks of the properties Google requires for the types werft documents
// (schema.org itself requires none): an Event's name, startDate and location (a Place with an
// address or a VirtualLocation with a url), an FAQPage's questions with their name and answer.
const isType = (node, type) => [node?.['@type']].flat().includes(type);
const filled = (value) => (typeof value === 'string' ? !!value.trim() : value != null && (!Array.isArray(value) || value.length > 0));
function structuredDataProblems(json) {
  let data;
  try { data = JSON.parse(json); } catch { return ['the JSON-LD is not valid JSON']; }
  const problems = [];
  const label = (node, type) => (filled(node.name) && typeof node.name === 'string' ? `the ${type} "${node.name.trim()}"` : `an ${type}`);
  for (const node of [data].flat().flatMap((d) => (Array.isArray(d?.['@graph']) ? d['@graph'] : [d]))) {
    if (!node || typeof node !== 'object') continue;
    if (isType(node, 'Event')) {
      const missing = ['name', 'startDate', 'location'].filter((key) => !filled(node[key]));
      if (missing.length) problems.push(`${label(node, 'Event')} has no ${missing.join(', ')}, which Google requires`);
      const places = [node.location].flat().filter(Boolean);
      if (places.some((p) => !filled(isType(p, 'VirtualLocation') ? p.url : p.address))) {
        problems.push(`${label(node, 'Event')} needs as location a Place with an address or a VirtualLocation with a url`);
      }
    }
    if (isType(node, 'FAQPage')) {
      const questions = [node.mainEntity].flat().filter(Boolean);
      if (!questions.length) problems.push('an FAQPage has no questions (mainEntity), which Google requires');
      questions.forEach((q, i) => {
        if (!filled(q?.name) || !filled(q?.acceptedAnswer?.text)) problems.push(`question ${i + 1} of an FAQPage needs a name and an acceptedAnswer with text, which Google requires`);
      });
    }
  }
  return problems;
}

// files: the build; site: werft.config.js; redirects: the site's redirects; sources: [{ path, text }]
// of the site's content and theme, named in a finding when its address is written there.
// Returns { findings: [{ rule, severity, file, line, column, message, sources }], pages }.
export function check({ files, site = {}, redirects = [], sources = [] }) {
  const { levels, maxFileSize, ignore } = settings(site);
  const base = site.base ? `${site.base.replace(/^\/+|\/+$/g, '')}/` : '';
  const languages = site.languages ?? [];
  const skipped = [...(site.admin === false ? [] : [`${site.admin ?? 'admin'}/`]), `${base}_werft/`, ...ignore];
  const checked = (path) => !skipped.map((p) => p.replace(/\/+$/, '')).some((p) => path === p || path.startsWith(`${p}/`));
  const have = new Set(files.map((f) => f.path));
  const patterns = redirects.filter((r) => typeof r?.from === 'string').map((r) => redirectPattern(r.from));
  const redirected = (path) => patterns.some((pattern) => pattern.test(`/${encodeAddress(path)}`));
  const lookup = ({ path, dir }) => {
    if (!dir && have.has(path)) return path;
    const index = path ? `${path}/index.html` : 'index.html';
    return have.has(index) ? index : null;
  };
  // The page an address leads to, also through a redirect (with clean addresses, a page's old
  // address "impressum.html" redirects to "impressum/").
  const landing = (target) => {
    const found = lookup(target);
    if (found) return found;
    const to = redirects.find((r) => r?.from === `/${target.path}`)?.to;
    const next = typeof to === 'string' && to.startsWith('/') && !to.startsWith('//') ? resolve('', to) : null;
    return next && !next.error ? lookup(next) : null;
  };

  const findings = [];
  const report = (rule, file, at, message, address, path) => {
    const severity = levels[rule];
    if (severity === 'off') return;
    findings.push({ rule, severity, file, ...(at ?? { line: null, column: null }), message, sources: address ? sourcesOf(sources, address, path) : [] });
  };

  const pages = files.filter((f) => /\.html?$/i.test(f.path) && typeof f.text === 'string' && checked(f.path))
    .map((f) => ({ ...f, ...parseHTML(f.text), at: locator(f.text) }));
  const ids = new Map(pages.map((p) => [p.path, new Set(p.tags.flatMap((t) => [t.attributes.get('id')?.value, t.name === 'a' ? t.attributes.get('name')?.value : undefined]).filter(Boolean))]));

  // The language a file belongs to when that is not the default one.
  const languageOf = (path) => languages.slice(1).find((lang) => path.startsWith(`${base}${lang}/`));

  function reference(file, at, address, kind) {
    const target = resolve(file, address);
    if (!target) return;
    const rule = kind === 'link' ? 'broken-link' : 'missing-file';
    if (target.error) return report(rule, file, at, `"${address}" ${target.error}`, address);
    if (GATEWAY.test(target.path)) return;
    const found = lookup(target);
    if (!found) {
      if (kind === 'link' && redirected(target.path + (target.dir && target.path ? '/' : ''))) return;
      const lang = languageOf(file);
      const original = lang && target.path.startsWith(`${base}${lang}/`) ? base + target.path.slice(`${base}${lang}/`.length) : null;
      if (kind === 'link' && original !== null && landing({ ...target, path: original })) {
        // The build leads relative href="…" links to a page at the top of the language (<lang>/<slug>.html)
        // to the default language's; for any other address, link the default language's directly.
        const inner = original.slice(base.length);
        // An address that is relative already was not rewritten (single quotes, not an href).
        const rewritten = address.trim().startsWith('/') && !target.dir && !inner.includes('/') && (!inner || inner.endsWith('.html'));
        const suggestion = rewritten
          ? `Write the link relative to the page ("${'../'.repeat(file.slice(`${base}${lang}/`.length).split('/').length - 1) + inner || './'}") so the build leads there`
          : `Link "/${original}${target.dir && original ? '/' : ''}" instead`;
        return report('untranslated-link', file, at, `"${address}" leads to ${target.path || '/'}, a page "${lang}" does not have; the "${languages[0]}" page is ${landing({ ...target, path: original })}. ${suggestion}, or translate the page.`, address, target.path);
      }
      const hint = !target.dir && lookup({ path: `${target.path}.html` }) ? `; ${target.path}.html exists, but only some hosts serve it without ".html"` : '';
      return report(rule, file, at, `"${address}": there is no ${target.path || '/'} in the build${hint}`, address, target.path);
    }
    // A text directive (#name:~:text=…) is not part of the id.
    const name = target.fragment.split(':~:')[0];
    if (kind !== 'link' || !name || name === 'top' || !ids.has(found)) return;
    let fragment;
    try { fragment = decodeURIComponent(name); } catch { fragment = name; }
    if (!ids.get(found).has(fragment)) report('broken-anchor', file, at, `"${address}": ${found} has no element with id "${fragment}"`, address);
  }

  for (const page of pages) {
    checkAccessibility(page, languageOf(page.path) ?? languages[0] ?? 'de', report);
    for (const { name, attributes, offset } of page.tags) {
      const at = (attribute) => page.at(attributes.get(attribute)?.offset ?? offset);
      for (const attribute of LINKS[name] ?? []) if (attributes.has(attribute)) reference(page.path, at(attribute), attributes.get(attribute).value, 'link');
      for (const attribute of FILES[name] ?? []) {
        if (!attributes.has(attribute) || (name === 'input' && attributes.get('type')?.value.toLowerCase() !== 'image')) continue;
        const value = attributes.get(attribute).value;
        for (const address of attribute === 'srcset' ? srcset(value) : [value]) reference(page.path, at(attribute), address, 'file');
      }
      if (name === 'link' && attributes.has('href')) reference(page.path, at('href'), attributes.get('href').value, PAGE_RELATIONS.test(attributes.get('rel')?.value ?? '') ? 'link' : 'file');
      if (attributes.has('style')) {
        for (const { value } of cssReferences(attributes.get('style').value)) reference(page.path, at('style'), value, 'file');
      }
      if (name === 'img') {
        const src = attributes.get('src')?.value || attributes.get('srcset')?.value || '';
        const alt = attributes.get('alt');
        // An image without a source is filled in by a script (a lightbox); its alt text comes with it.
        const decoration = !src || ['presentation', 'none'].includes(attributes.get('role')?.value) || attributes.get('aria-hidden')?.value === 'true';
        if (!alt) report('missing-alt', page.path, page.at(offset), `the image "${src}" has no alt attribute; give it alt="" if it is decoration`, src);
        else if (!alt.value.trim() && !decoration) report('empty-alt', page.path, page.at(offset), `the image "${src}" has no alt text: fill in "Alternativtext" in the editor, or mark it as decoration with role="presentation"`, src);
      }
    }
    for (const { css, offset } of page.styles) {
      for (const ref of cssReferences(css)) reference(page.path, page.at(offset + ref.offset), ref.value, 'file');
    }
    for (const { json, offset } of page.scripts) {
      for (const problem of structuredDataProblems(json)) report('structured-data', page.path, page.at(offset), problem);
    }
  }

  for (const file of files.filter((f) => /\.css$/i.test(f.path) && typeof f.text === 'string' && checked(f.path))) {
    const at = locator(file.text);
    for (const ref of cssReferences(file.text)) if (!ref.value.startsWith('#')) reference(file.path, at(ref.offset), ref.value, 'file');
  }

  const exact = new Map();
  const dynamic = [];
  redirects.forEach((r, i) => {
    if (typeof r?.from !== 'string') return;
    if (/\*|:[a-z]\w*/i.test(r.from)) dynamic.push({ i, pattern: redirectPattern(r.from, '') });
    else if (!exact.has(r.from)) exact.set(r.from, i);
  });
  const redirectAt = (address) => {
    const index = exact.get(address) ?? Infinity;
    for (const { i, pattern } of dynamic) {
      if (i >= index) break;
      if (pattern.test(address)) return i;
    }
    return index;
  };
  const nextRedirect = (target) => {
    const path = '/' + encodeAddress(target.path);
    if (!target.dir || !target.path) return redirectAt(path);
    const index = redirectAt(path + '/');
    return index === Infinity && !lookup(target) ? redirectAt(path) : index;
  };
  const isRedirect = (r) => (r.status ?? 301) >= 300 && (r.status ?? 301) < 400;
  const results = new Map();
  // Cache the terminal result for every visited rule, including rules that lead into a loop.
  function redirectResult(start) {
    if (results.has(start)) return results.get(start);
    const seen = new Set();
    let i = start;
    let result;
    while (true) {
      if (results.has(i)) {
        result = results.get(i);
        break;
      }
      if (seen.has(i)) {
        result = { loop: redirects[i].from };
        break;
      }
      seen.add(i);
      const r = redirects[i];
      const to = r?.to;
      if (typeof to !== 'string' || !to.startsWith('/') || to.startsWith('//') || /:[a-z]\w*/i.test(to)) break;
      const target = resolve('', to);
      if (target.error || GATEWAY.test(target.path)) break;
      const next = isRedirect(r) ? nextRedirect(target) : Infinity;
      if (next === Infinity) {
        if (!lookup(target)) result = { to, path: target.path };
        break;
      }
      if (!isRedirect(redirects[next])) break;
      i = next;
    }
    for (const index of seen) results.set(index, result);
    return result;
  }

  // `_redirects` has one line per redirect.
  redirects.forEach((r, i) => {
    const result = redirectResult(i);
    if (!result) return;
    const at = { line: i + 1, column: 1 };
    if (result.loop) {
      report('broken-link', '_redirects', at, `the redirect from ${r.from} leads in a loop at ${result.loop}`, r.to, resolve('', r.to).path);
    } else {
      report('broken-link', '_redirects', at, `the redirect from ${r.from} leads to ${result.to}, which is not in the build`, result.to, result.path);
    }
  });

  for (const file of files) {
    if (checked(file.path) && file.size > maxFileSize) report('large-file', file.path, null, `${megabytes(file.size)}, more than ${megabytes(maxFileSize)} (check.maxFileSize); make it smaller or set check.maxFileSize`, file.path.slice(base.length));
  }

  const order = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0));
  return { findings: findings.sort(order), pages: pages.length };
}
