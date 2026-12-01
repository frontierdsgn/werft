// What the link dialog stores (link-dialog.js), so the editor and the tests share it. Every value
// is one the build already resolves: a page or post as a link in the content names it (see
// entryTargets), a document as its site path ("assets/files/preise.pdf", which Markdown and the
// theme's ctx.url() lead to from every page), an anchor as "#anfrage", and tel:, mailto:, http(s):.
import { relativePath } from 'werft/content';

// A phone number as a tel: link without spaces or separators ("+49 (0)30 123 45-6" →
// "tel:+4930123456"), 00 in front as +; null for anything that is not a phone number.
export function phoneLink(text) {
  const typed = String(text ?? '').trim().replace(/^tel:\s*/i, '').replace(/^00\s*/, '+');
  if (!/^\+?[\d\s()./-]+$/.test(typed)) return null;
  const number = typed.replace(/^(\+\d+)\s*\(0\)/, '$1').replace(/[^\d+]/g, '');
  return /^\+?\d{3,20}$/.test(number) ? `tel:${number}` : null;
}

// An e-mail address as a mailto: link; null for anything that is not one address (also one with
// ?subject= or other parts a mailto: link could carry).
export function emailLink(text) {
  const address = String(text ?? '').trim().replace(/^mailto:/i, '');
  return /^[^\s@<>()[\]",;:\\?#%/]+@(?:[^\s@<>()[\]",;:\\?#%/&=.]+\.)+[^\s@<>()[\]",;:\\?#%/&=.]{2,}$/.test(address) ? `mailto:${address}` : null;
}

// The address of another website: http(s) as typed, "www.beispiel.de" or "beispiel.de/seite" with
// https:// in front. Other schemes (javascript:, data:, file:, …) and anything that is not an
// address on the web are refused (null).
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?!(?:html?|php|pdf)(?:$|[/?#:]))[a-z]{2,63}(?=$|[/?#:])/i;
export function webLink(text) {
  let address = String(text ?? '').trim();
  if (address.startsWith('//')) address = `https:${address}`;
  else if (!/^[a-z][a-z0-9+.-]*:/i.test(address) && HOST.test(address)) address = `https://${address}`;
  if (!/^https?:\/\//i.test(address) || /\s/.test(address)) return null;
  try { return new URL(address).hostname ? address : null; } catch { return null; }
}

// The field beside a link's address that keeps "In neuem Fenster öffnen" (true, or left out).
export const NEW_WINDOW = 'new_window';

// Whether an address leads to another website, the only kind that may open in a new window.
export const isWebLink = (href) => /^https?:\/\//i.test(String(href ?? '').trim());

// What the dialog stores for an address typed as `kind` ('phone', 'email', 'web'); null when it is
// not one. Every typed address is checked, also one that was there before.
export const linkValue = (kind, text) => ({ phone: phoneLink, email: emailLink, web: webLink })[kind]?.(text) ?? null;

// The pages and posts a link from the edited entry can lead to, in its language, as the build reads
// links in the content: from `from` (the language's folder, `${prefix}index.html`, or on a post's
// page the post's address in the theme's form), so a page is "kontakt.html" ("../kontakt.html" from
// "termine/fest.html") and a post its post type's url ("termine/fest.html"); a post's address in
// folder form ("angebote/kurs/") only from the file the entry is built to (`file`, null for what
// shows on several pages). Only post types the theme gives pages (renderPost). pages: [{ slug,
// title }] of the language; posts: { [type]: [post] } it shows; prefix: the language's folder
// ('' or 'en/'); postPrefix: { [type]: the folder of its posts } ('' where the language shows the
// default language's).
export function entryTargets(theme, { pages = [], posts = {} }, { prefix = '', postPrefix = {}, from = `${prefix}index.html`, file = null, page = 'Seite' } = {}) {
  const to = (key) => (key.endsWith('.html') ? relativePath(from, key) : file ? relativePath(file, key) : null);
  const pageTargets = pages.filter((p) => p.slug !== '404').map((p) => ({ kind: 'page', value: to(`${prefix}${p.slug}.html`), label: p.title ?? p.slug, note: page }));
  const types = theme.renderPost ? [theme.postTypes ?? [], theme.postType ?? []].flat().filter((type) => type.url) : [];
  const postTargets = types.flatMap((type) => (posts[type.name] ?? []).map((post) => {
    const url = type.url(post);
    const value = url && to(`${postPrefix[type.name] ?? prefix}${url}`);
    return value ? { kind: 'page', value, label: post.title ?? post.slug, note: type.singular ?? type.label } : null;
  }).filter(Boolean));
  return [...pageTargets, ...postTargets].sort((a, b) => a.label.localeCompare(b.label));
}

// Which kind of link `href` is, to show it in the dialog: the kind of the target it names
// ({ kind, value } of `targets`: 'page', 'document', 'anchor'), else 'phone', 'email', 'anchor' or
// 'web' (another website, or an address the dialog cannot name, kept as it is). A new link starts
// with a page.
export function linkKind(href, targets = []) {
  const value = String(href ?? '').trim();
  if (!value) return 'page';
  const target = targets.find((t) => t.value === value);
  if (target) return target.kind;
  if (/^tel:/i.test(value)) return 'phone';
  if (/^mailto:/i.test(value)) return 'email';
  if (value.startsWith('#')) return 'anchor';
  return 'web';
}

// The targets whose label or value has every word of `query`, ignoring case and accents.
const plain = (text) => String(text ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
export function matchTargets(targets, query) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  return targets.filter((t) => words.every((word) => plain(`${t.label} ${t.value}`).includes(word)));
}
