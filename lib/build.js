// Isomorphic site build: runs in Node (CLI, host builds) and in the browser (admin preview).
// `store` abstracts file access: { list(dir) → relative paths, readText(path), readBytes(path) }.
import { html, raw, escape, attr } from './html.js';
import { markdown, inline } from './markdown.js';
import { imageSize } from './image-size.js';
import { mediaType } from './media.js';
import { responsive, focusOf } from './images.js';
import { searchIndex, searchBox } from './search.js';
import { renderAnnouncement } from './announcement.js';
import { resolveEmbed, embedBox, EMBED_SCRIPT } from './embeds.js';
import { renderFormFields, renderFormHidden, resolveFormFieldNames, FORM_SCRIPT } from './forms.js';
import { WEEKDAYS } from './fields.js';
import { splatPattern } from './redirects.js';
import { loadContent, mediaPaths, localize, ownPosts, postsOf, termsOfPost, postTypesOf, taxonomiesOf, siteLanguages, siteAddresses, prefixOf, encodeAddress, relativePath, isPublic, isExpired, scheduleEvents, pageFile, sortPosts, postDate } from './content.js';

export async function indexMedia(store, dirs) {
  const index = {};
  for (const dir of dirs) {
    for (const rel of await store.list(dir)) {
      const type = mediaType(rel);
      if (!type) continue;
      const path = `${dir}/${rel}`;
      const image = type.startsWith('image/');
      try {
        const bytes = image || !store.size ? await store.readBytes(path) : null;
        const size = bytes ? bytes.byteLength : await store.size(path);
        index[path] = { type, size, ...(image && imageSize(bytes)) };
      } catch (error) {
        if (!['EISDIR', 'ENOENT'].includes(error.code)) throw error;
      }
    }
  }
  return index;
}

// A short content hash of each stylesheet and script in the theme's static directory, by its path
// on the site ("assets/css/site.css"), for ctx.asset(). Other files (fonts, images) are not read.
const HASHED = /\.(css|js|mjs)$/i;
export async function indexAssets(store, dir) {
  const index = {};
  if (!dir) return index;
  for (const rel of (await store.list(dir)).filter((p) => HASHED.test(p))) {
    let bytes;
    // A symbolic link to a folder is listed as a file, and a broken one cannot be read: neither
    // gets a hash.
    try { bytes = await store.readBytes(`${dir}/${rel}`); } catch (error) { if (['EISDIR', 'ENOENT'].includes(error.code)) continue; throw error; }
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    index[rel] = [...new Uint8Array(digest).slice(0, 5)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return index;
}

// An address with ?v=<hash> (&v= after a query), before an anchor; unchanged without a hash.
function versioned(address, hash) {
  if (!hash) return address;
  const at = address.indexOf('#');
  const [main, anchor] = at < 0 ? [address, ''] : [address.slice(0, at), address.slice(at)];
  return `${main}${main.includes('?') ? '&' : '?'}v=${hash}${anchor}`;
}

// An <img> for a media image with its size, srcset and lazy loading, inside a <picture> when it has
// variants in other formats. `image` is a path or a picture field ({ src, alt, focus }); its focal
// point becomes object-position, ahead of the theme's own style. The address and srcset come from
// the file; width and height too, unless the theme gives its own.
function imageTag(info, image, url, { alt, sizes = '100vw', loading = 'lazy', decoding = 'async', width = info?.width, height = info?.height, src: _src, srcset: _srcset, style, ...attributes } = {}) {
  if (!info) return raw('');
  const { srcset, sources = [] } = info;
  const focus = focusOf(image);
  attributes.style = [focus && `object-position:${focus}`, style].filter(Boolean).join(';') || style;
  const img = html`<img${attr('src', url(info.src))} alt="${alt ?? image?.alt ?? ''}"${attr('srcset', srcset)}${attr('sizes', srcset && sizes)}
    ${attr('width', width)}${attr('height', height)}${attr('loading', loading)}${attr('decoding', decoding)}
    ${Object.entries(attributes).map(([name, value]) => attr(name, value))}>`;
  if (!sources.length) return img;
  return html`<picture>${sources.map((s) => html`<source type="${s.type}" srcset="${s.srcset}"${attr('sizes', sizes)}>`)}${img}</picture>`;
}

// Collects the block types used by a list of sections, following patterns.
function blockTypes(sections, patterns, { now, preview } = {}, seen = new Set()) {
  for (const section of sections ?? []) {
    if (!preview && isExpired(section, now)) continue;
    if (section.type === 'pattern') {
      const pattern = patterns.find((p) => p.slug === section.pattern);
      if (pattern && (preview || !isExpired(pattern, now)) && !seen.has(`pattern:${pattern.slug}`)) {
        seen.add(`pattern:${pattern.slug}`);
        blockTypes(pattern.sections, patterns, { now, preview }, seen);
      }
    } else seen.add(section.type);
  }
  return seen;
}

// A site-root-relative path ("assets/css/site.css", "en/kontakt.html", "" for the home page) as
// seen from the file `from` ("en/index.html"): "../assets/css/site.css". Addresses with a scheme,
// starting with "/", "#" or "?", are returned as they are.
export function relativeURL(from, path) {
  const value = String(path ?? '');
  if (/^([a-z][a-z0-9+.-]*:|[/#?])/i.test(value)) return value;
  const cut = value.search(/[?#]/);
  const [file, rest] = cut < 0 ? [value, ''] : [value.slice(0, cut), value.slice(cut)];
  return relativePath(encodeAddress(from), file) + rest;
}

// The page shown for an address the site does not have: content/pages/404.json → 404.html.
export const NOT_FOUND = '404';

// A language without posts of its own shows the default language's; they are published once, in
// the default language, and its pages link there.
// `type`: a post type's name, `first` the theme's first (default: the first).
const sharesPosts = (content, languages, lang, now, type, first) => !!prefixOf(languages, lang) && !ownPosts(content, lang, now, type, first);

// How many pages ctx.paginate() gave an entry's listing, by the entry's ctx.
const pageCounts = new WeakMap();
const pageCount = (ctx) => pageCounts.get(ctx) ?? 1;

// `content` is the site's content (loadContent) or one language of it (localize); `lang` picks the
// language of the first.
export function createContext({ site, theme, content: given, media = {}, assets = {}, now = new Date(), preview = false, lang, renderUnknownBlock, onEmbed, onForm }) {
  const languages = siteLanguages(site);
  const content = localize(given, { site, lang, now });
  const code = content.lang ?? content.settings?.lang ?? 'de';
  const prefix = prefixOf(languages, code);
  const siteBase = site.base ? `${site.base.split('/').filter(Boolean).join('/')}/` : '';
  const every = content.source ?? content;
  const addresses = siteAddresses({ site, theme, content: every, preview, now });
  const sharedPosts = sharesPosts(every, languages, code, now);
  const mediaDirs = site.mediaDirs ?? [];
  const revive = mediaPaths(site);
  // Pre-resolve stable, collision-free field names once per form so whole-form and single-field
  // rendering (`ctx.formFields(form)` vs `ctx.formFields(form.fields[i])`) assign identical names.
  const knownFields = new WeakMap();
  for (const form of content.forms ?? []) {
    if (!Array.isArray(form?.fields)) continue;
    const slug = typeof form.slug === 'string' ? form.slug : '';
    for (const [field, name] of resolveFormFieldNames(form.fields)) knownFields.set(field, { name, slug });
  }
  // Default privacy page for consent checkboxes when the editor left Datenschutzseite empty.
  const defaultPrivacy = (() => {
    const slugs = code.toLowerCase().split('-')[0] === 'en' ? ['privacy', 'datenschutz'] : ['datenschutz', 'privacy'];
    const shownPages = (list) => (list ?? []).filter((p) => preview || isPublic(p, now));
    const mine = shownPages(content.pages);
    const fallback = shownPages(every.pages);
    for (const slug of slugs) if (mine.some((p) => p.slug === slug)) return `${slug}.html`;
    for (const slug of slugs) if (fallback.some((p) => p.slug === slug)) return `${slug}.html`;
    return null;
  })();
  // Resolves a form's redirect (a page name like "danke.html" or a root-relative path "/danke/")
  // to the root-relative path gateway/submissions.js expects in `_redirect`.
  const resolveRedirect = (value) => {
    if (value.startsWith('/')) return value;
    if (/^([a-z][a-z0-9+.-]*:|[#?])/i.test(value)) return null;
    const local = prefix ? addresses.target(`${prefix}${value}`) : value;
    let resolved = prefix && local !== `${prefix}${value}` ? local : addresses.target(value);
    while (resolved.startsWith('/')) resolved = resolved.slice(1);
    return `/${siteBase}${resolved}`;
  };
  // The editor's preview shows the originals: new uploads have no variants yet.
  const sizes = preview ? () => ({}) : responsive;
  // A media image by its path or its picture field, with its focal point if the field has one.
  const imageInfo = (value, url) => {
    const src = typeof value === 'object' ? value?.src : value;
    const focus = focusOf(value);
    if (!src) return undefined;
    const { size, type, ...image } = media[src] ?? {};
    return { src, ...image, ...sizes(src, image, url), ...(focus && { focus }) };
  };
  const fileInfo = (value, url) => {
    const file = typeof value === 'string' ? { src: value } : value;
    if (!file?.src) return undefined;
    const path = revive('src', file.src);
    const info = Object.hasOwn(media, path) ? media[path] : {};
    return {
      src: url(path), title: file.title || path.split('/').pop(),
      size: info.size ?? file.size, type: info.type ?? file.type ?? mediaType(path),
      ...(file.poster && { poster: url(revive('poster', file.poster)) }),
    };
  };
  const renderEmbed = (value, options, url) => {
    const resolved = resolveEmbed(value, theme.embeds);
    if (!resolved) return raw('');
    onEmbed?.();
    return embedBox(resolved, url, options);
  };
  const types = postTypesOf(theme);
  const first = types[0]?.name;
  const typeOf = (name) => types.find((t) => t.name === (name ?? first));
  // Each post's type, by the post (content made by hand has only `posts`, of the first type); a copy
  // of a post (made by the theme) by its slug, else of the first type.
  const postType = new Map();
  for (const c of [every, content]) for (const t of types) for (const p of postsOf(c, t.name, first)) postType.set(p, t.name);
  const typeOfPost = (post) => postType.get(post) ?? types.find((t) => postsOf(content, t.name, first).some((p) => p.slug === post?.slug))?.name ?? first;
  const sorted = new Map();
  const publicPosts = (type = first) => {
    if (!sorted.has(type)) sorted.set(type, sortPosts(postsOf(content, type, first).filter((p) => isPublic(p, now)), typeOf(type)?.date));
    return sorted.get(type);
  };
  const termsOn = (post, taxonomy, type = typeOfPost(post)) => termsOfPost(typeOf(type), post, taxonomy);
  // A term's public posts of every type, newest first per type, in the order of the types.
  const termPosts = (taxonomy, slug) => types.flatMap((t) => publicPosts(t.name).filter((p) => termsOn(p, taxonomy, t.name).includes(slug)));
  const termsOf = (taxonomy) => content.terms?.[taxonomy] ?? [];
  const baseFormIds = new Set();
  // A menu without the items (and their sub-items) that lead to a page the site does not publish
  // (yet): a draft, under review, scheduled, past its end date. The editor's preview shows them. A
  // link to a page that is not there stays, so `werft check` reports it. Menu items are read from
  // the language's folder.
  const shownMenuItems = (items) => items.filter((item) => typeof item?.url !== 'string' || addresses.pageOf(item.url, `${prefix}index.html`)?.shown !== false).map((item) => (Array.isArray(item?.items) ? { ...item, items: shownMenuItems(item.items) } : item));
  const base = {
    site, theme, content, now, preview,
    lang: code, languages,
    settings: content.settings,
    html, raw, escape, md: (s) => raw(markdown(s)), inline: (s) => raw(inline(s)),
    menu: (id) => {
      const menu = { label: '', items: [], ...content.menus[id] };
      return Array.isArray(menu.items) ? { ...menu, items: shownMenuItems(menu.items) } : menu;
    },
    form: (slug) => content.forms.find((f) => f.slug === slug),
    organization: () => organizationData(base),
    image: (value) => imageInfo(value, (path) => path),
    img: (image, options) => imageTag(base.image(image), image, (path) => path, options),
    file: (value) => fileInfo(value, (path) => path),
    embed: (value, options) => renderEmbed(value, options, (path) => path),
    formFields: (form) => {
      const out = renderFormFields(form, { lang: code, url: (path) => path, resolveLink: (path) => addresses.target(path), defaultPrivacy, knownFields, usedIds: baseFormIds });
      if (out.value) onForm?.();
      return out;
    },
    formHidden: (form, options) => renderFormHidden(form, options, { lang: code, resolveRedirect, turnstileSiteKey: site.turnstileSiteKey, preview }),
    exists: (path) => path in media,
    // type: a post type's name (default the first); taxonomy and term: only the posts with that term.
    posts: ({ type, slugs, limit, taxonomy, term } = {}) => {
      let list = publicPosts(type);
      if (slugs?.length) list = slugs.map((s) => list.find((p) => p.slug === s)).filter(Boolean);
      if (taxonomy) list = list.filter((p) => termsOn(p, taxonomy, type ?? first).includes(typeof term === 'object' ? term?.slug : term));
      return limit ? list.slice(0, limit) : list;
    },
    // type: the post's type, for a post the theme made itself (default: the one it is listed under).
    postUrl: (post, type = typeOfPost(post)) => {
      const path = typeOf(type)?.url?.(post);
      const url = path && encodeAddress(path);
      return url && sharesPosts(every, languages, code, now, type, first) ? relativeURL(`${prefix}index.html`, url) : url;
    },
  };
  // The entry's counterpart in each language, for a language switcher: same slug, published (or
  // shown in the editor's preview); else that language's home page.
  const shown = (entry) => entry && (preview || isPublic(entry, now));
  // The entry's counterpart in a language: { path (its site path), noindex }, null without one.
  const counterpart = (entry, kind, other, { type = first, taxonomy } = {}) => {
    const own = other === languages[0] ? every : every.languages?.[other] ?? {};
    if (kind === 'term') {
      const found = own.terms?.[taxonomy]?.find((e) => e.slug === entry.slug) ?? every.terms?.[taxonomy]?.find((e) => e.slug === entry.slug);
      return found && addresses.hasTerm(other, taxonomy, entry.slug) ? { path: addresses.term(found, other, taxonomy)?.url, noindex: false } : null;
    }
    const list = kind === 'post' ? (other === languages[0] ? postsOf(every, type, first) : ownPosts(every, other, now, type, first) ?? []) : own.pages ?? [];
    const found = list.find((e) => e.slug === entry.slug);
    const match = shown(found) ? found : null;
    const target = match && (kind === 'post' ? addresses.post(match, other, type)?.url : addresses.page(entry.slug, other).url);
    return typeof target === 'string' ? { path: target, noindex: !!match.seo?.noindex } : null;
  };
  const translations = (entry, kind, file, which) => languages.map((other) => {
    const path = counterpart(entry, kind, other, which)?.path;
    return { lang: other, url: relativeURL(file, path ?? prefixOf(languages, other)), current: other === code, exists: typeof path === 'string' };
  });
  // kind: 'page', 'post' or 'term' (a term of a taxonomy); a post is an entry of the content's posts
  // that is not a page. type: the post's type (default: the one it is listed under, else the first);
  // taxonomy: the term's; number: which page of a listing (ctx.paginate()).
  const forEntry = (entry, kind = postType.has(entry) && !content.pages.includes(entry) ? 'post' : 'page', { type = typeOfPost(entry), taxonomy, number = 1 } = {}) => {
    const place = kind === 'post' ? addresses.post(entry, code, type) : kind === 'term' ? addresses.term(entry, code, taxonomy) : addresses.page(entry.slug, code);
    const listing = kind !== 'post' && entry.slug !== NOT_FOUND;
    const own = listing && place ? addresses.paged(place, number) : place;
    const file = own?.file ?? `${prefix}index.html`;
    // Links in the content start from the language's folder, on a post's page from the post's
    // address as the theme gives it.
    const from = kind === 'post' && own ? own.key : `${prefix}index.html`;
    const which = { type, taxonomy };
    // Only the first page of a listing names its other languages (they name its first page too).
    const versions = () => (number > 1 ? [] : languages.map((other) => ({ lang: other, ...counterpart(entry, kind, other, which) })));
    const url = (path) => relativeURL(file, addresses.target(path));
    // Media named in Markdown are relative to the site's root, like every value in the content; on
    // a page in a folder they are made relative to the page.
    const relativeMedia = (out) => (file.includes('/') ? out.replace(/ (src|href)="([^"]*)"/g, (m, name, value) => (mediaDirs.some((d) => value.startsWith(`${d}/`)) ? ` ${name}="${url(value)}"` : m)) : out);
    const image = (value) => imageInfo(value, url);
    // A link in the site settings starts from the language's home page, whichever page shows it.
    const settingsLink = (value) => {
      const href = value.trim();
      if (/^([a-z][a-z0-9+.-]*:|[/\\#?])/i.test(href)) return href;
      if (mediaDirs.some((d) => href.startsWith(`${d}/`))) return url(href);
      const { pathname, search, hash } = new URL(addresses.link(href, `${prefix}index.html`), `https://werft.invalid/${prefix}`);
      const target = relativeURL(file, pathname.slice(1)) + search + hash;
      // "./javascript:…" is a path; without its "./" it would be a script.
      return /^[^/?#]*[:&]/.test(target) ? `./${target}` : target;
    };
    const formIds = new Set();
    let formScriptEmitted = false;
    let turnstileScriptEmitted = false;
    const resolveFormLink = (href) => {
      const linked = addresses.link(href, file, from);
      return linked !== href ? linked : url(href);
    };
    const ctx = {
      ...base,
      page: entry,
      url,
      // A theme stylesheet or script with its content hash, so browsers load it again once it changed.
      asset: (path) => versioned(url(path), assets[String(path ?? '').split(/[?#]/)[0]]),
      image,
      img: (value, options) => imageTag(image(value), value, url, options),
      file: (value) => fileInfo(value, url),
      embed: (value, options) => renderEmbed(value, options, url),
      formFields: (form) => {
        const out = renderFormFields(form, {
          lang: code, url, resolveLink: resolveFormLink, defaultPrivacy, knownFields, usedIds: formIds, includeScript: !formScriptEmitted,
        });
        if (out.value) {
          formScriptEmitted = true;
          onForm?.();
        }
        return out;
      },
      formHidden: (form, options) => {
        const out = renderFormHidden(form, options, {
          lang: code, resolveRedirect, turnstileSiteKey: site.turnstileSiteKey, preview, includeTurnstileScript: !turnstileScriptEmitted,
        });
        if (out.value.includes('challenges.cloudflare.com/turnstile')) turnstileScriptEmitted = true;
        return out;
      },
      announcement: (options) => {
        // Off in the default language is off in every language, whatever a language's own settings say.
        if (every.settings?.announcement?.enabled !== true) return null;
        const notice = renderAnnouncement(ctx.settings.announcement, ctx, options);
        if (!notice) return null;
        const out = raw(notice.out.value.replace(/ href="([^"]*)"/g, (m, href) => ` href="${settingsLink(href)}"`));
        return Object.assign(out, { template: notice.template });
      },
      translations: translations(entry, kind, file, which),
      head: (options) => headTags(ctx, entry, kind, options, versions(), sharedPosts, own?.url),
      ...(kind === 'post' && { postType: typeOf(type) }),
      ...(kind === 'term' && { term: { ...entry, taxonomy, posts: termPosts(taxonomy, entry.slug) } }),
      // The terms of a taxonomy (of `post`, if given), each with `url` to its listing page when the
      // site has one and `count`, its public posts.
      terms: (name, post) => {
        const wanted = post ? termsOn(post, name) : null;
        const list = wanted ? wanted.map((slug) => termsOf(name).find((t) => t.slug === slug)).filter(Boolean) : termsOf(name);
        return list.map((t) => {
          const count = termPosts(name, t.slug).length;
          const at = theme.renderTerm && count ? addresses.term(t, code, name) : null;
          return { ...t, taxonomy: name, count, url: at ? relativeURL(file, at.link) : undefined };
        });
      },
      // One page of `items` for a listing of `perPage` (default 10) per page: the build writes a
      // page or term listing once per page, the further ones at <address>2/, <address>3/, …
      // Returns { items, number, count, prev, next, pages: [{ number, url, current }] }.
      paginate: (items = [], { perPage = 10 } = {}) => {
        const per = Math.max(1, Math.floor(Number(perPage)) || 10);
        const count = listing && place ? Math.max(1, Math.ceil(items.length / per)) : 1;
        if (count > pageCount(ctx)) pageCounts.set(ctx, count);
        const at = (n) => (n >= 1 && n <= count ? relativeURL(file, addresses.paged(place, n).link) : undefined);
        const shownItems = count > 1 ? items.slice((number - 1) * per, number * per) : items;
        return { items: shownItems, number, count, prev: at(number - 1), next: at(number + 1), pages: Array.from({ length: count }, (_, i) => ({ number: i + 1, url: at(i + 1), current: i + 1 === number })) };
      },
      // The rendered page with the links the content writes ("kontakt.html") led to their pages
      // (by `using`, siteAddresses() of other content or without the preview's drafts).
      links: (text, using = addresses) => text.replace(/ href="([^"]*)"/g, (m, href) => ` href="${using.link(href, file, from)}"`),
      md: (s) => raw(relativeMedia(markdown(s))),
      inline: (s) => raw(relativeMedia(inline(s))),
      uses: (type) => blockTypes(entry.sections, content.patterns, { now, preview }).has(type),
      search: (options) => {
        if (!theme.search) throw new Error('ctx.search() needs `search: true` in the theme');
        return searchBox(url, code, options);
      },
      blocks: (sections) => raw((sections ?? []).map((section) => {
        if (!preview && isExpired(section, now)) return '';
        if (section.type === 'pattern') {
          const pattern = content.patterns.find((p) => p.slug === section.pattern);
          if (!pattern) {
            if (preview) return renderUnknownBlock?.(section).value ?? '';
            throw missingPattern(entry, section);
          }
          return preview || !isExpired(pattern, now) ? ctx.blocks(pattern.sections).value : '';
        }
        const block = Object.hasOwn(theme.blocks, section.type) && theme.blocks[section.type];
        if (!block) {
          if (renderUnknownBlock) return renderUnknownBlock(section).value;
          throw new Error(`Unknown block type "${section.type}" on ${entry.slug}`);
        }
        return block.render(section, ctx).value;
      }).join('')),
    };
    return ctx;
  };
  return { ...base, addresses, for: forEntry };
}

// An absolute address for a site path, from the default language's site setting `url` (the address
// of the home page, below the base path if there is one); undefined without a usable one. An
// address with a scheme stays as it is.
function absoluteURL(siteURL, path) {
  if (/^https?:\/\//i.test(path)) return path;
  if (!siteURL) return undefined;
  try { return new URL(path, String(siteURL).replace(/\/*$/, '/')).href; } catch { return undefined; }
}

const ICON_TYPES = { png: 'image/png', svg: 'image/svg+xml', ico: 'image/x-icon', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const iconType = (src) => ICON_TYPES[String(src).split(/[?#]/)[0].split('.').pop().toLowerCase()];

// The web manifest for the site setting `icon` (a media path), null without one. Its addresses are
// relative to the manifest, which lies at the site's root.
function webManifest(settings, media) {
  if (!settings.icon) return null;
  const size = media[settings.icon];
  const icon = { src: settings.icon, ...(size && { sizes: `${size.width}x${size.height}` }), ...(iconType(settings.icon) && { type: iconType(settings.icon) }) };
  return { ...(settings.title && { name: settings.title }), start_url: './', display: 'browser', icons: [icon] };
}
const MANIFEST = 'manifest.webmanifest';

// A language's feed of posts: its newest published posts that are not noindex, by publish date
// (else the post type's date), at most FEED_ITEMS.
const FEED_ITEMS = 20;
function feedPosts(ctx) {
  const timeOf = (post) => { const time = postDate(post); return Number.isNaN(time) ? postDate(post, postTypesOf(ctx.theme)[0]?.date) : time; };
  const order = (a, b) => (Number.isNaN(a.time) - Number.isNaN(b.time)) || (Number.isNaN(a.time) ? 0 : b.time - a.time);
  return ctx.posts().filter((post) => !post.seo?.noindex).map((post) => ({ post, time: timeOf(post) })).sort(order).slice(0, FEED_ITEMS);
}

// The site path of a language's feed, null without one: it needs the post type, the default
// language's site address (feeds hold absolute links), a site open to search engines and posts to
// list. A language that shows the default language's posts (`shared`) links that feed.
// `postType.feed: false` turns it off. The feed lists the theme's first post type.
function feedPath(ctx, shared) {
  const [postType] = postTypesOf(ctx.theme);
  const settings = (ctx.content.source ?? ctx.content).settings ?? {};
  if (!postType || postType.feed === false || !settings.url || settings.search_visibility === 'noindex' || !feedPosts(ctx).length) return null;
  return `${shared ? '' : prefixOf(ctx.languages, ctx.lang)}feed.xml`;
}

// The feed's title: `postType.feed.title` (text, or a function of the language), else the site's
// name and the post type's label.
function feedTitle(theme, settings, lang) {
  const [postType] = postTypesOf(theme);
  const title = postType.feed?.title;
  return (typeof title === 'function' ? title(lang) : title) ?? [settings.title, postType.label].filter(Boolean).join(': ');
}

// Text for XML: escaped, without the control characters XML does not allow.
const xml = (value) => escape(String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, ''));

// An RSS 2.0 feed of a language's posts (feedPosts). A post links to its page, or without one to
// the language's home page. `postType.feed.description(post, ctx)`, with the post's ctx as in
// renderPost, gives an item's text (default: the post's SEO description); readers show it as HTML,
// so it is escaped as text first.
function rssFeed(ctx, siteURL, path) {
  const { theme } = ctx;
  const prefix = prefixOf(ctx.languages, ctx.lang);
  const home = absoluteURL(siteURL, prefix);
  const describe = postTypesOf(theme)[0].feed?.description ?? ((post) => post.seo?.description);
  const item = ({ post, time }) => {
    const page = theme.renderPost && ctx.addresses.post(post, ctx.lang)?.url;
    const link = page ? absoluteURL(siteURL, page) : home;
    const description = describe(post, ctx.for(post, 'post'));
    return `<item><title>${xml(post.seo?.title || post.title || post.slug)}</title><link>${xml(link)}</link>`
      + `<guid isPermaLink="${page ? 'true' : 'false'}">${xml(page ? link : `${home}#${encodeURIComponent(post.slug)}`)}</guid>`
      + `${Number.isNaN(time) ? '' : `<pubDate>${new Date(time).toUTCString()}</pubDate>`}${description ? `<description>${xml(escape(description))}</description>` : ''}</item>`;
  };
  const title = xml(feedTitle(theme, ctx.settings, ctx.lang));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>${title}</title><link>${xml(home)}</link>`
    + `<description>${title}</description><language>${xml(ctx.lang)}</language><atom:link href="${xml(absoluteURL(siteURL, path))}" rel="self" type="application/rss+xml"/>`
    + `${feedPosts(ctx).map(item).join('')}</channel></rss>\n`;
}

// A time as editors write it ("9:00", "09.30") in schema.org's form ("09:00"); midnight at the
// end of a day ("24:00") is 23:59. Null for anything else.
function openingTime(value) {
  const match = /^([01]?\d|2[0-3])[:.]([0-5]\d)$/.exec(String(value ?? '').trim());
  if (match) return `${match[1].padStart(2, '0')}:${match[2]}`;
  return /^24[:.]00$/.test(String(value ?? '').trim()) ? '23:59' : null;
}

// A calendar date in ISO form ("2026-12-24"), verified as a real date; null for anything else.
function isoDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const [, y, m, d] = match.map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? match[0] : null;
}

// The weekday keys (Mo … So) from `from` to `to` (Mo to Fr, Fr to Mo across the weekend), or only `from`.
function weekdayKeys(from, to) {
  const order = Object.keys(WEEKDAYS);
  const start = order.indexOf(from);
  const end = to ? order.indexOf(to) : start;
  if (start < 0 || end < 0) return null;
  return Array.from({ length: ((end - start + 7) % 7) + 1 }, (_, i) => order[(start + i) % 7]);
}

// A profile address (http or https); null for anything else.
function profileURL(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!/^https?:\/\/\S+$/i.test(s)) return null;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname ? s : null;
  } catch { return null; }
}

// A geographic coordinate within ±max (accepting decimal comma); null otherwise.
function coordinate(value, max) {
  if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= max ? value : null;
  if (typeof value !== 'string') return null;
  const raw = value.trim().replace(',', '.');
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(raw)) return null;
  const num = Number(raw);
  return Number.isFinite(num) && Math.abs(num) <= max ? num : null;
}

// Normalized organization details from the settings field declared with fields.organization(),
// with past special hours (before ctx.now's UTC date) dropped; null without the field or while it
// holds no more than its defaults.
function organizationData(ctx) {
  const field = (ctx.theme.settingsFields ?? []).find((f) => f.structuredData);
  const data = field && ctx.settings[field.name];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
  const today = ctx.now.toISOString().slice(0, 10);
  const hours = (Array.isArray(data.hours) ? data.hours : []).flatMap((h) => {
    const days = h && typeof h === 'object' && weekdayKeys(h.from, h.to);
    const [opens, closes] = [openingTime(h?.opens), openingTime(h?.closes)];
    return days && opens && closes ? [{ from: h.from, ...(h.to && { to: h.to }), days, opens, closes }] : [];
  });
  const specialHours = (Array.isArray(data.special_hours) ? data.special_hours : []).flatMap((s) => {
    if (!s || typeof s !== 'object') return [];
    const from = isoDate(s.from);
    const rawTo = typeof s.to === 'string' ? s.to.trim() : s.to;
    const to = rawTo == null || rawTo === '' ? from : isoDate(rawTo);
    if (!from || !to || to < from || to < today) return [];
    const note = text(s.note);
    if (s.closed) return [{ from, to, closed: true, ...(note && { note }) }];
    const [opens, closes] = [openingTime(s.opens), openingTime(s.closes)];
    if (!opens || !closes) return [];
    if (opens === '00:00' && closes === '00:00') return [{ from, to, closed: true, ...(note && { note }) }];
    return [{ from, to, closed: false, opens, closes, ...(note && { note }) }];
  });
  const profiles = [...new Set((Array.isArray(data.profiles) ? data.profiles : []).map(profileURL).filter(Boolean))];
  const [lat, lon] = [coordinate(data.latitude, 90), coordinate(data.longitude, 180)];
  const geo = lat !== null && lon !== null ? { latitude: lat, longitude: lon } : undefined;
  const [street, city, description, serviceArea, priceRange] = [text(data.street), text(data.city), text(data.description), text(data.service_area), text(data.price_range)];
  if (![data.name, description, street, city, data.phone, data.email, serviceArea, priceRange].some(text) && !hours.length && !specialHours.length && !profiles.length && !geo) return null;
  const types = field.fields.find((f) => f.name === 'type')?.options?.map((o) => (typeof o === 'string' ? o : o.value)) ?? [];
  return {
    type: types.includes(data.type) ? data.type : types[0] ?? 'LocalBusiness',
    name: text(data.name) ?? ctx.settings.title,
    description,
    address: street || city ? { street, postalCode: text(data.postal_code), city, country: text(data.country) } : undefined,
    phone: text(data.phone),
    email: text(data.email),
    profiles,
    serviceArea,
    priceRange,
    geo,
    hours,
    specialHours,
  };
}

// The organization's schema.org node for JSON-LD (without @context, so other structured data can
// share one graph); null without fields.organization() or while it holds only defaults.
function organizationNode(ctx, siteURL) {
  const org = organizationData(ctx);
  if (!org) return null;
  const absolute = (path) => (path ? absoluteURL(siteURL, path) : undefined);
  return {
    '@type': org.type,
    // One thing in every language.
    '@id': absolute('./') && `${absolute('./')}#organization`,
    name: org.name,
    description: org.description,
    url: absolute(prefixOf(ctx.languages, ctx.lang) || './'),
    logo: absolute((ctx.content.source ?? ctx.content).settings?.icon),
    image: absolute(ctx.settings.share_image),
    telephone: org.phone,
    email: org.email,
    sameAs: org.profiles.length ? org.profiles : undefined,
    areaServed: org.serviceArea,
    priceRange: org.priceRange,
    address: org.address ? { '@type': 'PostalAddress', streetAddress: org.address.street, postalCode: org.address.postalCode, addressLocality: org.address.city, addressCountry: org.address.country } : undefined,
    geo: org.geo ? { '@type': 'GeoCoordinates', latitude: org.geo.latitude, longitude: org.geo.longitude } : undefined,
    openingHoursSpecification: org.hours.length ? org.hours.map((h) => ({ '@type': 'OpeningHoursSpecification', dayOfWeek: h.days.map((d) => WEEKDAYS[d]), opens: h.opens, closes: h.closes })) : undefined,
    specialOpeningHoursSpecification: org.specialHours.length ? org.specialHours.map((s) => ({
      '@type': 'OpeningHoursSpecification',
      validFrom: s.from,
      validThrough: s.to,
      opens: s.closed ? '00:00' : s.opens,
      closes: s.closed ? '00:00' : s.closes,
      description: s.note,
    })) : undefined,
  };
}

// A date as schema.org takes it (ISO 8601), from a stored date ("2026-11-14", older files
// "14.11.2026") or date and time ("2026-11-14T18:00:00.000Z"); undefined for anything else.
function schemaDate(value) {
  if (typeof value !== 'string') return undefined;
  const s = value.trim();
  const german = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
  if (german) return isoDate(`${german[3]}-${german[2].padStart(2, '0')}-${german[1].padStart(2, '0')}`) ?? undefined;
  const time = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  return isoDate(s) ?? (time && isoDate(time[1]) && !Number.isNaN(Date.parse(s)) ? s : undefined);
}

const ARTICLES = ['Article', 'BlogPosting', 'NewsArticle'];

// A post's schema.org node from `postType.structuredData`: a type name ('BlogPosting', 'Event',
// 'Service', …), or { type, map(post, ctx) } whose result is laid over werft's defaults (a key set
// to undefined removes one). The defaults take only what the post holds: its title, address,
// description and image as ctx.head() writes them, and its dates. null without the option.
function postNode(ctx, post, { url, description, image }, org) {
  const declared = ctx.postType?.structuredData;
  if (!declared) return null;
  const { type, map } = typeof declared === 'string' ? { type: declared } : declared;
  if (typeof type !== 'string' || !type) throw new Error(`theme: postType.structuredData of "${ctx.postType.name}" needs a schema.org type, e.g. 'Event' or { type: 'Event', map }.`);
  const name = typeof post.title === 'string' && post.title.trim() ? post.title.trim() : undefined;
  const field = ctx.postType.date ?? 'publish_date';
  const publisher = org?.['@id'] ? { '@id': org['@id'] } : undefined;
  const node = { '@type': type, ...(ARTICLES.includes(type) ? { headline: name } : { name }), url, description: description || undefined, image };
  if (ARTICLES.includes(type)) Object.assign(node, { datePublished: schemaDate(post.publish_date) ?? schemaDate(post[field]), publisher });
  // An event's date is the post type's date field, never the date it was published.
  if (type === 'Event' && field !== 'publish_date') node.startDate = schemaDate(post[field]);
  if (type === 'Service') node.provider = publisher;
  return { ...node, ...(typeof map === 'function' ? map(post, ctx) : {}) };
}

// The nodes the blocks of `sections` contribute with `block.structuredData(section, ctx)` (a node,
// a list of nodes or nothing), from the sections and patterns ctx.blocks() shows.
function blockNodes(ctx, sections) {
  return (Array.isArray(sections) ? sections : []).flatMap((section) => {
    if (!section || (!ctx.preview && isExpired(section, ctx.now))) return [];
    if (section.type === 'pattern') {
      const pattern = ctx.content.patterns.find((p) => p.slug === section.pattern);
      return pattern && (ctx.preview || !isExpired(pattern, ctx.now)) ? blockNodes(ctx, pattern.sections) : [];
    }
    const block = Object.hasOwn(ctx.theme.blocks, section.type) && ctx.theme.blocks[section.type];
    const nodes = block?.structuredData?.(section, ctx);
    return nodes == null ? [] : [nodes].flat();
  });
}

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// The entry's JSON-LD: the organization from the settings field declared with fields.organization()
// (on each language's home page, and on every page with other structured data), the post's node
// (postNode) and the blocks' (blockNodes), in one graph; several FAQPage nodes become one, as
// Google reads one per page. null without any.
function structuredData(ctx, entry, kind, siteURL, head) {
  const org = organizationNode(ctx, siteURL);
  let nodes = [...(kind === 'post' ? [postNode(ctx, entry, head, org)] : []), ...blockNodes(ctx, entry.sections)]
    .filter(record).map(({ '@context': context, ...node }) => node);
  const faqs = nodes.filter((n) => n['@type'] === 'FAQPage');
  if (faqs.length > 1) {
    const one = { ...faqs[0], mainEntity: faqs.flatMap((f) => [f.mainEntity ?? []].flat()) };
    nodes = nodes.filter((n) => !faqs.includes(n) || n === faqs[0]).map((n) => (n === faqs[0] ? one : n));
  }
  const graph = [...(org && (nodes.length || (kind === 'page' && entry.slug === 'index')) ? [org] : []), ...nodes];
  if (!graph.length) return null;
  const data = graph.length === 1 ? { '@context': 'https://schema.org', ...graph[0] } : { '@context': 'https://schema.org', '@graph': graph };
  // Values set to null left out; "<" escaped, so no text ends the script element.
  const json = JSON.stringify(data, (key, value) => (value === null ? undefined : value));
  return raw(`<script type="application/ld+json">${json.replace(/</g, '\\u003c')}</script>`);
}

// The tags for an entry's <head>: title, description, robots, canonical address, link preview (Open
// Graph, Twitter card), the entry's other languages, the feed and the icon. `versions` holds the
// entry in each language ({ lang, path, noindex }, without path where it has none); `options`
// ({ title, description, image, type }) replace what the entry and the site settings give;
// `sharedPosts`: the language shows the default language's posts.
function headTags(ctx, entry, kind, options = {}, versions = [], sharedPosts = false, address = '') {
  const { settings } = ctx;
  const seo = entry.seo ?? {};
  const siteURL = (ctx.content.source ?? ctx.content).settings?.url;
  const own = options.title || seo.title || entry.title;
  const name = own || settings.title;
  const title = own ? [own, settings.title_suffix].filter(Boolean).join(' ') : name;
  const description = options.description ?? seo.description;
  // A media path or address, or a picture field's value ({ src, alt }); an empty one falls through.
  const srcOf = (value) => (value && typeof value === 'object' ? value.src : value);
  const picked = [options.image, seo.image, settings.share_image].find(srcOf);
  const src = srcOf(picked);
  const image = src && absoluteURL(siteURL, src);
  // The entry's own image (without the site's share image), for its structured data.
  const entryImage = [options.image, seo.image, entry.image].map(srcOf).find((value) => typeof value === 'string' && value);
  const size = ctx.image(src) ?? {};
  // The not-found page is shown at any address, so its relative links start from its own folder;
  // it is noindex and names no address of its own.
  const notFound = kind === 'page' && entry.slug === NOT_FOUND;
  const folder = `/${ctx.site.base ? `${ctx.site.base.replace(/^\/+|\/+$/g, '')}/` : ''}${prefixOf(ctx.languages, ctx.lang)}`;
  const canonical = notFound ? undefined : absoluteURL(siteURL, versions.find((v) => v.lang === ctx.lang)?.path ?? address ?? '');
  // Like the sitemap: the indexed versions, once there are two.
  const indexed = notFound ? [] : versions.filter((v) => typeof v.path === 'string' && !v.noindex);
  const alternates = siteURL && indexed.length > 1 ? [...indexed, ...(indexed[0] === versions[0] ? [{ ...versions[0], lang: 'x-default' }] : [])] : [];
  const feed = feedPath(ctx, sharedPosts);
  const meta = (key, value, attribute = 'property') => (value == null || value === '' ? '' : html`<meta ${raw(attribute)}="${key}" content="${value}">`);
  return html`${notFound ? html`<base href="${folder}">` : ''}<title>${title}</title>${meta('description', description, 'name')}
    ${seo.noindex || notFound || settings.search_visibility === 'noindex' ? html`<meta name="robots" content="noindex">` : ''}
    ${canonical ? html`<link rel="canonical" href="${canonical}">` : ''}
    ${meta('og:type', options.type ?? (kind === 'post' ? 'article' : 'website'))}${meta('og:site_name', settings.title)}
    ${meta('og:title', name)}${meta('og:description', description)}${meta('og:url', canonical)}
    ${meta('og:image', image)}${image ? [meta('og:image:width', size.width), meta('og:image:height', size.height), meta('og:image:alt', picked?.alt)] : ''}
    ${meta('twitter:card', image ? 'summary_large_image' : 'summary', 'name')}
    ${alternates.map((v) => html`<link rel="alternate" hreflang="${v.lang}" href="${absoluteURL(siteURL, v.path)}">`)}
    ${feed ? html`<link rel="alternate" type="application/rss+xml" title="${sharedPosts ? feedTitle(ctx.theme, ctx.content.source?.settings ?? settings, ctx.languages[0]) : feedTitle(ctx.theme, settings, ctx.lang)}" href="${ctx.url(feed)}">` : ''}
    ${icons(ctx)}${structuredData(ctx, entry, kind, siteURL, { url: canonical, description, image: entryImage && absoluteURL(siteURL, entryImage) })}`;
}

// The site setting `icon` for browser tabs, home screens and the web manifest.
function icons(ctx) {
  const icon = (ctx.content.source ?? ctx.content).settings?.icon;
  if (!icon) return '';
  const size = ctx.image(icon);
  // Apple devices take a PNG or JPEG for the home screen.
  const touch = /^image\/(png|jpeg)$/.test(iconType(icon));
  return html`<link rel="icon" href="${ctx.url(icon)}"${attr('type', iconType(icon))}${attr('sizes', size?.width && `${size.width}x${size.height}`)}>
    ${touch ? html`<link rel="apple-touch-icon" href="${ctx.url(icon)}">` : ''}<link rel="manifest" href="${ctx.url(MANIFEST)}">`;
}

const redirectsFile = (list) => list.map((r) => `${r.from} ${r.to} ${r.status ?? 301}`).join('\n') + (list.length ? '\n' : '');
// Apache knows no splats: a rule with * becomes a RedirectMatch whose group takes the place of :splat.
const htaccessLine = ({ from, to, status = 301 }) => {
  const splat = from.includes('*');
  if (!splat && !/%[0-9a-f]{2}/i.test(from)) return `Redirect ${status} ${from} ${to}`;
  // Apache matches the decoded path. Hex escapes match its bytes without introducing
  // whitespace or regex metacharacters into the directive.
  const source = splatPattern(from).replace(/%([0-9a-f]{2})/gi, (_, byte) => `\\x${byte}`);
  return `RedirectMatch ${status} ${source} ${splat ? to.replace(':splat', '$1') : to}`;
};
const htaccess = (lines) => lines.join('\n') + (lines.length ? '\n' : '');

// werft.config.js `https: true` and `headers: { name: value }`: response headers for every file,
// as `_headers` (Cloudflare Pages) and in the root `.htaccess` (Apache), and on Apache a redirect
// from http:// to https://. Only security headers, with values from a small set of characters:
// the PHP receiver accepts exactly these lines, nothing that could make Apache run code.
export const SECURITY_HEADERS = ['Strict-Transport-Security', 'X-Content-Type-Options', 'Referrer-Policy', 'X-Frame-Options', 'Permissions-Policy',
  'Content-Security-Policy', 'Content-Security-Policy-Report-Only', 'Cross-Origin-Opener-Policy', 'Cross-Origin-Resource-Policy', 'Cross-Origin-Embedder-Policy',
  'X-Permitted-Cross-Domain-Policies'];
const HEADER_VALUE = /^(?!expr=)[A-Za-z0-9 =;,:'/._()*+-]{1,1024}$/;
const HSTS = 'max-age=31536000';
function responseHeaders(site) {
  const given = site.headers ?? {};
  if (site.https !== undefined && typeof site.https !== 'boolean') throw new Error('werft: `https` in werft.config.js is true or false.');
  if (typeof given !== 'object' || Array.isArray(given)) throw new Error('werft: `headers` in werft.config.js is an object of header names and values.');
  const headers = new Map(site.https ? [['Strict-Transport-Security', HSTS]] : []);
  for (const [name, value] of Object.entries(given)) {
    const known = SECURITY_HEADERS.find((h) => h.toLowerCase() === name.toLowerCase());
    if (!known) throw new Error(`werft: the header "${name}" in werft.config.js is not one werft writes (${SECURITY_HEADERS.join(', ')}).`);
    if (typeof value !== 'string' || !HEADER_VALUE.test(value.trim())) throw new Error(`werft: the value of "${known}" in werft.config.js may hold only letters, digits, spaces and = ; , : ' / . _ ( ) * + -.`);
    headers.set(known, value.trim());
  }
  return [...headers];
}
const apacheSecurity = (https, headers) => [
  ...(https ? ['<IfModule mod_rewrite.c>', 'RewriteEngine On', 'RewriteCond %{HTTPS} !=on', 'RewriteRule ^ https://%{HTTP_HOST}%{REQUEST_URI} [R=301,L]', '</IfModule>'] : []),
  ...(headers.length ? ['<IfModule mod_headers.c>', ...headers.map(([name, value]) => `Header always set ${name} "${value}"`), '</IfModule>'] : []),
];

// urls: [{ loc, alternates?: [{ lang, loc }] }]; alternates only for a site in several languages.
function sitemap(baseURL, urls, languages) {
  const href = (u) => escape(new URL(u, baseURL).href);
  const items = urls.map((u) => `<url><loc>${href(u.loc)}</loc>${(u.alternates ?? []).map((a) => `<xhtml:link rel="alternate" hreflang="${escape(a.lang)}" href="${href(a.loc)}"/>`).join('')}</url>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${languages.length ? ' xmlns:xhtml="http://www.w3.org/1999/xhtml"' : ''}>${items}</urlset>\n`;
}

// The site's redirects (redirects.json) and the ones the build adds (`moved`: from each published
// entry's old .html address to its clean one). With clean addresses, a redirect away from an old
// clean address ("/alt/", a page renamed since) also takes that address's .html form. A redirect to a
// page named as in the content ("/kontakt.html") leads to the page's address; one that then leads to
// itself (werft 0.6's "/kontakt/" to "/kontakt.html") is left out, since it would hide the page. The
// site's own come first and keep their source.
function siteRedirects(own, moved, addresses, base) {
  const root = `/${base}`;
  // Preserve authored escapes, wildcard sources and placeholder destinations.
  const pathURL = (path) => typeof path !== 'string' ? path : path.replace(/%(?![\da-f]{2})|[^!-~]/giu, encodeURIComponent);
  const retarget = (to) => (typeof to === 'string' && to.startsWith(root) ? root + addresses.target(to.slice(root.length)) : to);
  const list = own.map((r) => ({ ...r, from: pathURL(r.from), to: pathURL(retarget(r.to)) })).filter((r) => r.from !== r.to);
  const aliases = addresses.style === 'clean'
    ? list.filter((r) => typeof r.from === 'string' && r.from.startsWith(root) && /[^/]\/$/.test(r.from) && !/[*:]/.test(r.from)).map((r) => ({ from: `${r.from.slice(0, -1)}.html`, to: r.to, status: r.status ?? 301 }))
    : [];
  const taken = new Set(list.map((r) => r.from));
  for (const r of [...moved, ...aliases]) if (!taken.has(r.from) && r.from !== r.to) { taken.add(r.from); list.push(r); }
  return list;
}

// Cloudflare Pages reads at most 2,000 redirects without and 100 with a placeholder or *; it drops
// the rest.
const CLOUDFLARE_REDIRECTS = { static: 2000, dynamic: 100 };
function redirectWarnings(redirects) {
  const dynamic = redirects.filter((r) => /[*:]/.test(String(r.from))).length;
  const counts = { static: redirects.length - dynamic, dynamic };
  return Object.entries(CLOUDFLARE_REDIRECTS).filter(([kind, most]) => counts[kind] > most)
    .map(([kind, most]) => `${counts[kind]} ${kind === 'static' ? 'plain' : 'pattern'} redirects: Cloudflare Pages reads only the first ${most.toLocaleString('en')} of them.`);
}

const invalidAddress = (address) => address.includes('\\') || address.split('/').some((part) => part === '.' || part === '..');
const contentError = (message) => Object.assign(new Error(`werft: ${message}`), { code: 'WERFT_BUILD_CONTENT' });

const missingPattern = (entry, section) => contentError(
  `unresolved pattern reference ${JSON.stringify(section.pattern ?? '')} in "${entry.slug}".`,
);

// Returns { files: [{ path, text }], copies: [dir], schedule, content, redirects, warnings } without
// touching the file system. `commit`: the git commit the content was read from, for _werft/build.json.
export async function build({ site, theme, store, now = new Date(), media, renderUnknownBlock, commit }) {
  const base = site.base ? `${site.base.replace(/\/+$/, '')}/` : '';
  const content = await loadContent({ site, theme, store });
  const languages = siteLanguages(site);
  const mediaDirs = site.mediaDirs ?? [];
  media ??= await indexMedia(store, mediaDirs);
  const assets = await indexAssets(store, theme.staticDir);
  const files = [];
  const urls = [];
  const search = searchIndex(theme, base);
  let hasEmbeds = false;
  let hasForms = false;
  const warnings = new Set();
  const notFound = []; // the folders with a not-found page
  const moved = []; // redirects from the old .html addresses of published entries
  // An entry's file, unless another entry has it or it lies in a folder the site needs for
  // something else (another language, werft's files, the admin).
  const written = new Map();
  const reserved = new Set(['_werft', ...languages.slice(1), ...mediaDirs.map((d) => d.split('/')[0]), ...(base || site.admin === false ? [] : [site.admin ?? 'admin'])]);
  const write = (path, text, what, top) => {
    const address = base + path;
    if (invalidAddress(address)) throw contentError(`invalid address "${address}" for ${what}; use a path without dot segments or backslashes.`);
    const normalized = address.split('/').filter(Boolean).join('/');
    if (written.has(normalized)) throw contentError(`${written.get(normalized)} and ${what} would both be written to ${address}; give one of them another address.`);
    if (top && path.includes('/') && reserved.has(path.split('/')[0])) throw new Error(`werft: ${what} would be written to ${base}${path}, a folder the site needs for something else; give it another address.`);
    written.set(normalized, what);
    files.push({ path: base + path, text });
  };
  // Each language in turn, the default first; a site without languages is built once.
  for (const lang of languages.length ? languages : [undefined]) {
    const local = localize(content, { site, lang, now });
    for (const entry of [...local.pages, ...Object.values(local.types ?? {}).flat(), ...Object.values(local.terms ?? {}).flat()]) {
      if (encodeAddress(entry.slug) !== entry.slug) warnings.add(`slug "${entry.slug}" needs URL encoding; its clean form is "${encodeAddress(entry.slug)}".`);
      if (invalidAddress(entry.slug)) throw contentError(`invalid slug "${entry.slug}"; use a name without dot segments or backslashes.`);
    }
    const patterns = new Set(local.patterns.map(({ slug }) => slug));
    for (const entry of [...local.pages.filter((page) => isPublic(page, now)),
      ...Object.values(local.types ?? {}).flat().filter((post) => isPublic(post, now)),
      ...local.patterns.filter((pattern) => !isExpired(pattern, now))]) {
      for (const section of entry.sections ?? []) {
        if (section.type === 'pattern' && !isExpired(section, now) && !patterns.has(section.pattern)) {
          throw missingPattern(entry, section);
        }
      }
    }
    const prefix = base + prefixOf(languages, lang);
    const ctx = createContext({ site, theme, content: local, media, assets, now, renderUnknownBlock, onEmbed: () => { hasEmbeds = true; }, onForm: () => { hasForms = true; } });
    const { addresses } = ctx;
    const top = !prefixOf(languages, lang);
    // A listing that ctx.paginate() spread over several pages is written once per page.
    const render = (entry, kind, place, which, draw, what) => {
      // renderTerm gets the term with its posts (ctx.term).
      const shown = (c) => (kind === 'term' ? c.term : entry);
      const first = ctx.for(entry, kind, which);
      write(place.file, first.links(draw(shown(first), first).value), what, top);
      for (let number = 2; number <= pageCount(first); number++) {
        const next = ctx.for(entry, kind, { ...which, number });
        write(addresses.paged(place, number).file, next.links(draw(shown(next), next).value), `${what} (page ${number})`, top);
      }
      return files.find((f) => f.path === base + place.file);
    };
    for (const page of local.pages.filter((p) => isPublic(p, now))) {
      const at = addresses.page(page.slug, lang);
      if (page.slug === NOT_FOUND) notFound.push(prefix);
      const file = render(page, 'page', at, {}, theme.renderPage, `the page "${page.slug}"`);
      if (page.slug === NOT_FOUND) continue;
      const old = prefixOf(languages, lang) + pageFile(page.slug);
      if (page.slug !== 'index' && at.file !== old) moved.push({ from: `/${base}${encodeAddress(old)}`, to: `/${base}${at.url}`, status: 301 });
      search.add(ctx.lang, page, file);
      if (!page.seo?.noindex) urls.push({ loc: base + at.url, key: `page:${page.slug}`, lang });
    }
    const shared = sharesPosts(content, languages, lang, now);
    const feed = !shared && feedPath(ctx, false);
    if (feed) files.push({ path: base + feed, text: rssFeed(ctx, content.settings.url, feed) });
    for (const type of postTypesOf(theme)) {
      // A language without posts of this type of its own shows the default language's.
      if (sharesPosts(content, languages, lang, now, type.name, postTypesOf(theme)[0].name)) { search.sharePosts(ctx.lang, languages[0], type.name); continue; }
      if (!type.url || !theme.renderPost) continue;
      for (const post of postsOf(local, type.name, postTypesOf(theme)[0].name).filter((p) => isPublic(p, now))) {
        const at = addresses.post(post, lang, type.name);
        if (!at) continue;
        const entry = ctx.for(post, 'post', { type: type.name });
        write(at.file, entry.links(theme.renderPost(post, entry).value), `the ${type.singular ?? 'post'} "${post.slug}"`, top);
        if (at.file !== at.key && at.key.endsWith('.html')) moved.push({ from: `/${base}${encodeAddress(at.key)}`, to: `/${base}${at.url}`, status: 301 });
        search.add(ctx.lang, post, files.at(-1), 'post', type.name);
        urls.push({ loc: base + at.url, key: `post:${type.name}:${post.slug}`, lang });
      }
    }
    // A listing page per term that has public posts, with the theme's renderTerm.
    for (const taxonomy of theme.renderTerm ? taxonomiesOf(theme) : []) {
      for (const term of local.terms?.[taxonomy.name] ?? []) {
        const at = addresses.term(term, lang, taxonomy.name);
        if (!addresses.hasTerm(lang, taxonomy.name, term.slug)) continue;
        render(term, 'term', at, { taxonomy: taxonomy.name }, theme.renderTerm, `the ${taxonomy.singular ?? 'term'} "${term.slug}"`);
        urls.push({ loc: base + at.url, key: `term:${taxonomy.name}:${term.slug}`, lang });
      }
    }
  }
  // Pages in several languages name each other in the sitemap.
  if (languages.length) {
    for (const u of urls) {
      const versions = urls.filter((v) => v.key === u.key);
      if (versions.length > 1) u.alternates = versions.map((v) => ({ lang: v.lang, loc: v.loc }));
    }
  }
  const indexable = content.settings.search_visibility !== 'noindex';
  const baseURL = content.settings.url;
  // robots.txt and sitemap.xml only work at the root of a host; a site below a base path leaves
  // them to the host.
  if (!base) files.push({ path: 'robots.txt', text: indexable ? `User-agent: *\nAllow: /\n${baseURL ? `Sitemap: ${new URL('sitemap.xml', baseURL).href}\n` : ''}` : 'User-agent: *\nDisallow: /\n' });
  if (!base && indexable && baseURL) files.push({ path: 'sitemap.xml', text: sitemap(baseURL, urls, languages) });
  const redirects = siteRedirects(content.redirects, moved, siteAddresses({ site, theme, content, now }), base);
  if (redirects.length) files.push({ path: '_redirects', text: redirectsFile(redirects) });
  // Apache: the redirects at the root, each not-found page for its folder (Cloudflare Pages and
  // werft serve find the nearest 404.html themselves).
  const errorDocuments = Object.fromEntries(notFound.map((folder) => [`${folder.replace(/^\/+/, '')}.htaccess`, [`ErrorDocument 404 /${folder.replace(/^\/+/, '')}404.html`]]));
  const headers = responseHeaders(site);
  // The editor (on Cloudflare Pages, beside the site) loads with an inline import map, which the
  // site's Content-Security-Policy would block: it is detached there.
  const policies = headers.filter(([name]) => name.startsWith('Content-Security-Policy'));
  const admin = site.admin !== false && policies.length ? `/${site.admin ?? 'admin'}/*\n${policies.map(([name]) => `  ! ${name}\n`).join('')}` : '';
  if (headers.length) files.push({ path: '_headers', text: `/*\n${headers.map(([name, value]) => `  ${name}: ${value}\n`).join('')}${admin}` });
  const root = [...apacheSecurity(!!site.https, headers), ...redirects.map(htaccessLine)];
  const apache = { ...(root.length && { '.htaccess': root }) };
  for (const [path, lines] of Object.entries(errorDocuments)) apache[path] = [...(apache[path] ?? []), ...lines];
  for (const [path, lines] of Object.entries(apache)) files.push({ path, text: htaccess(lines) });
  const events = scheduleEvents(content);
  const soonest = (kind) => {
    const times = events.filter((e) => e.kind === kind && e.at > now.getTime()).map((e) => e.at);
    return times.length ? new Date(Math.min(...times)).toISOString() : null;
  };
  const nextUnpublish = soonest('unpublish');
  const schedule = { built_at: now.toISOString(), next_publish: soonest('publish'), ...(nextUnpublish && { next_unpublish: nextUnpublish }) };
  const manifest = webManifest(content.settings, media);
  if (manifest) files.push({ path: base + MANIFEST, text: `${JSON.stringify(manifest, null, 2)}\n` });
  files.push({ path: `${base}_werft/build.json`, text: JSON.stringify({ ...schedule, redirects, ...(commit && { commit }) }) });
  files.push({ path: `${base}_werft/media.json`, text: JSON.stringify(media) });
  files.push(...search.files());
  if (hasEmbeds) files.push({ path: `${base}_werft/embed.js`, text: EMBED_SCRIPT });
  if (hasForms) files.push({ path: `${base}_werft/form.js`, text: FORM_SCRIPT });
  // Directories copied unchanged into the site: the theme's static files (their contents) and the
  // media directories (as they are).
  const copies = [
    ...(theme.staticDir ? [{ from: theme.staticDir, to: base.replace(/\/$/, '') }] : []),
    ...mediaDirs.map((dir) => ({ from: dir, to: base + dir })),
  ];
  return { files, copies, schedule, content, redirects, warnings: [...warnings, ...redirectWarnings(redirects)] };
}
