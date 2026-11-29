// What the link dialog stores (link-dialog.js): plain functions without the browser, so the editor
// and the tests share them. Every value is one the build already resolves: a page as "kontakt.html",
// a post as its post type's url ("termine/fest.html"), a document as its site path
// ("assets/files/preise.pdf"), an anchor as "#anfrage", and tel:, mailto:, http(s): addresses.

// A phone number as a tel: link without spaces or separators ("+49 (0)30 123 45-6" →
// "tel:+4930123456"), 00 in front as +; null for anything that is not a phone number.
export function phoneLink(text) {
  const typed = String(text ?? '').trim().replace(/^tel:/i, '');
  if (!/^\+?[\d\s()./-]+$/.test(typed)) return null;
  const number = typed.replace(/^(\+\d+)\s*\(0\)/, '$1').replace(/[^\d+]/g, '').replace(/^00/, '+');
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
