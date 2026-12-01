// The site's menus and its pages: what the navigation calls a page, and where a new page goes in a
// menu. Plain functions without the browser, so the editor and the tests share them.

// The items of every menu, in the order of the file and of each menu (an item before its
// sub-items).
function* itemsOf(menus) {
  const walk = function* (items) {
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || typeof item !== 'object') continue;
      yield item;
      yield* walk(item.items);
    }
  };
  for (const menu of Object.values(menus ?? {})) yield* walk(menu?.items);
}

// The pages the menus lead to: slug → { label, rank }, the label of the first item (by file order)
// that leads to the page, and that item's place among all items (rank). pageOf(url): the slug of
// the page an item's address leads to, or null.
export function menuNames(menus, pageOf) {
  const names = new Map();
  let rank = 0;
  for (const item of itemsOf(menus)) {
    const label = typeof item.label === 'string' ? item.label.trim() : '';
    const slug = typeof item.url === 'string' && label ? pageOf(item.url) : null;
    if (slug && !names.has(slug)) names.set(slug, { label, rank });
    rank++;
  }
  return names;
}

// Whether a menu item's address leads into the site (a page, a post, a file, an anchor) rather
// than to another website, an e-mail address or a phone number.
export const isSiteLink = (url) => {
  const value = String(url ?? '').trim();
  return !!value && !/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(value);
};

// Where a new item goes among `items`: after the last one that leads into the site, so links to
// other websites at the end stay there.
export function insertAt(items = []) {
  let at = 0;
  items.forEach((item, i) => { if (isSiteLink(item?.url)) at = i + 1; });
  return at;
}

// The address of a page written as `example` writes another page's. from, to: how the two pages
// are named from the language's folder, { name: "kontakt.html" (as the content names a page),
// address: "kontakt/", file: "kontakt/index.html" }. "kontakt.html" becomes "neu.html", "kontakt/"
// "neu/", "/kontakt/" "/neu/", "./kontakt.html" "./neu.html"; anything else the content's name.
// The address and the file come first: a page's address can end in its name ("tagen/preise.html"
// with werft 0.6's addresses).
export function sameForm(example, from, to) {
  const path = String(example ?? '').trim().split(/[?#]/)[0];
  for (const kind of ['address', 'file', 'name']) {
    const tail = from?.[kind];
    if (!tail || !path.endsWith(tail)) continue;
    const head = path.slice(0, -tail.length);
    if (!head || head.endsWith('/')) return head + to[kind];
  }
  return to.name;
}

// A new page as an item of a menu: { at, item }. at: where it goes (insertAt); item: the label and
// the address in the form of the last item before it that leads to a page other than the home
// page, if that address leads to the new page, else as the content names a page. pageOf(url): the
// slug of the page an address leads to, or null, already knowing the new page; formsOf(slug): how
// a page is named (see sameForm).
export function menuEntry(items, { slug, label, pageOf, formsOf }) {
  const list = Array.isArray(items) ? items : [];
  const at = insertAt(list);
  const pageAt = (item) => (typeof item?.url === 'string' ? pageOf(item.url) : null);
  const example = list.slice(0, at).findLast((item) => { const page = pageAt(item); return page && page !== 'index'; });
  const like = example && sameForm(example.url, formsOf(pageAt(example)), formsOf(slug));
  const url = like && pageOf(like) === slug ? like : formsOf(slug).name;
  return { at, item: { label, url } };
}
