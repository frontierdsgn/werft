// The sidebar behind "Menü" (a drawer beside the entry, the first screen on a phone): the
// collections with their entries, the website's tools, the search and the language switch. It is
// drawn from the editor's modules (modules.js), so a theme's post type or tool appears like a
// built-in one.
import { isPublic } from 'werft';
import { siteAddresses } from 'werft/content';
import { isImage } from 'werft/media';
import { icon } from './icons.js';
import { contextOf } from './modules.js';
import { effectiveStatus, statusLabel, statusClass } from './status.js';
import { textsOf, search } from './search.js';
import { t, locale, intlLocale } from './i18n.js';

const $ = (selector) => document.querySelector(selector);

// editor: what the sidebar uses of the editor (editor.js `app`, plus the content lookups below).
export function createSidebar(editor) {
  const { el, button, me, site, theme, languages, defaultLang, files, fileOf, slugsIn, titleOf, languageName, open } = editor;
  const box = $('#ve-search');
  let expanded = 'page';
  let query = '';
  let found = [];

  // extra: a status or a count beside the title; hint: what a tool is for, a tooltip and, where
  // nothing can point at it (touch), a line of its own.
  function item(source, label, { sub = '', extra = null, hint = '', symbol = null, changed = false } = {}) {
    const shown = editor.selection;
    const isCurrent = source === shown || (contextOf(shown) !== null && source === shown.split(':')[0]);
    const openButton = button('', null, () => open(source), 've-page');
    openButton.append(el('span', { className: 've-page-title' }, symbol && icon(symbol), el('span', {}, label), extra));
    if (sub || changed) openButton.append(el('small', {}, sub, changed ? el('b', { className: 've-edited' }, `${sub ? ' · ' : ''}${t('changed')}`) : null));
    if (hint) {
      openButton.title = hint;
      openButton.append(el('small', { className: 've-row-hint' }, hint));
    }
    if (isCurrent) openButton.setAttribute('aria-current', 'page');
    return el('li', { className: isCurrent ? 've-current' : '' }, openButton);
  }

  const group = (title, ...children) => el('section', { className: 've-group' }, el('h2', {}, title), ...children);
  const note = (...parts) => parts.filter(Boolean).join(' · ');
  const createButton = (label, create) => create && button(label, null, create, 've-tool ve-wide');
  // Only what is worth noticing: a status other than published.
  const tag = (data) => {
    const status = effectiveStatus(data);
    return status === 'published' ? null : el('span', { className: statusClass(status) }, statusLabel(status));
  };

  function draw() {
    const { modules, lang, isDefault } = editor;
    const changedFiles = new Set(editor.changedPaths());
    const entry = (source, label, sub, extra) => item(source, label, { sub, extra, changed: changedFiles.has(fileOf(source)) });
    const revised = (source) => editor.revisionOf(source) && t('revision.badge');

    const pageItems = () => {
      const order = (a, b) => (b.slug === 'index') - (a.slug === 'index') || String(a.data.title ?? a.slug).localeCompare(String(b.data.title ?? b.slug), locale());
      // The home page first, then the pages in a menu in the menu's order, then the others.
      const names = editor.navNames(lang);
      const menuRank = (slug) => names.get(slug)?.rank ?? Infinity;
      const pageOrder = (a, b) => (b.slug === 'index') - (a.slug === 'index') || (menuRank(a.slug) > menuRank(b.slug)) - (menuRank(a.slug) < menuRank(b.slug)) || order(a, b);
      const pages = slugsIn('pages').map((slug) => ({ slug, data: files.get(fileOf(`page:${slug}`)).data })).sort(pageOrder);
      // Pages below their parent page, in the same order there, indented.
      const listed = new Set(pages.map((p) => p.slug));
      const addresses = siteAddresses({ site, theme, content: editor.content(), preview: true });
      const parentsOf = (slug) => addresses.ancestors(slug).filter((s) => listed.has(s));
      const rank = new Map(pages.map((p, i) => [p.slug, i]));
      const place = (slug) => [...parentsOf(slug), slug].map((s) => rank.get(s));
      pages.sort((a, b) => {
        const [x, y] = [place(a.slug), place(b.slug)];
        const i = x.findIndex((n, j) => n !== y[j]);
        return i < 0 || i >= y.length ? x.length - y.length : x[i] - y[i];
      });
      // The languages a page is missing in, worth noticing.
      const missing = (slug) => {
        const without = languages.filter((l) => l !== lang && !slugsIn('pages', l).includes(slug)).map(languageName);
        return without.length ? t('page.missingIn', { languages: without.join(', ') }) : '';
      };
      const sections = [el('ul', {}, ...pages.map(({ slug, data }) => {
        // Named as the navigation names it, with the full title as a tooltip.
        const label = names.get(slug)?.label ?? data.title ?? slug;
        const row = entry(`page:${slug}`, label, note(slug === 'index' && t('page.home'), missing(slug), revised(`page:${slug}`)), tag(data));
        if (data.title && data.title !== label) row.firstChild.title = data.title;
        if (parentsOf(slug).length) row.style.paddingInlineStart = `${parentsOf(slug).length * 16}px`;
        return row;
      }))];
      // Pages of other languages this one lacks, offered as a copy to translate.
      const untranslated = [...new Set(languages.filter((l) => l !== lang).flatMap((l) => slugsIn('pages', l)))].filter((slug) => !slugsIn('pages').includes(slug))
        .map((slug) => ({ slug, data: { title: titleOf('pages', slug) } })).sort(order);
      if (untranslated.length) {
        sections.push(group(t('untranslated'), el('p', { className: 've-hint' }, t('untranslated.hint', { language: languageName(lang) })),
          el('ul', {}, ...untranslated.map(({ slug, data }) => {
            const row = entry(`page:${slug}`, data.title, slug === 'index' ? t('page.home') : '');
            if (modules.get('page').create) row.append(button(t('translate'), t('translate.title', { title: data.title, language: languageName(lang) }), () => editor.translate(slug), 've-tool'));
            return row;
          }))));
      }
      return sections;
    };

    const postItems = ({ post: type, id: kind, create, createLabel }) => {
      const date = type.date ?? 'publish_date';
      const posts = slugsIn(type.name).map((slug) => ({ slug, data: files.get(fileOf(`${kind}:${slug}`)).data }))
        .sort((a, b) => String(b.data[date] ?? '').localeCompare(String(a.data[date] ?? '')));
      const when = (data) => (data[date] ? new Date(data[date]).toLocaleDateString(intlLocale()) : '');
      // A language without posts of its own shows the default language's; its first own post ends that.
      const shared = !isDefault() && editor.languageOf(`${kind}:`) !== lang;
      // Own posts of the language that are not public yet: the site still shows the default ones.
      const waiting = !isDefault() && !shared && !posts.some(({ data }) => isPublic(data));
      // Starting own posts changes what the public site shows, so it is for roles that may publish.
      const mayPublish = (me.statuses ?? []).includes('published');
      const names = { label: type.label, language: languageName(lang), defaultLanguage: languageName(defaultLang) };
      return [
        shared && el('p', { className: 've-hint' }, t('posts.shared', names)),
        waiting && el('p', { className: 've-hint' }, t('posts.waiting', names)),
        createButton(shared ? t('posts.newShared', { kind: type.singular ?? t('post') }) : createLabel, create),
        shared && mayPublish && button(t('posts.startOwn', names), null, () => editor.newPost({ own: true, type: type.name }), 've-tool ve-wide'),
        el('ul', {}, ...posts.map(({ slug, data }) => entry(`${kind}:${slug}`, data.title ?? slug, note(when(data), revised(`${kind}:${slug}`)), tag(data)))),
      ];
    };

    const entries = (module) => {
      if (module.post) return postItems(module);
      const add = createButton(module.createLabel, module.create);
      if (module.id === 'page') return [add, ...pageItems()];
      return [module.hint && el('p', { className: 've-hint' }, module.hint), add,
        el('ul', {}, ...slugsIn(module.folder).map((slug) => {
          const source = `${module.id}:${slug}`;
          return entry(source, titleOf(module.folder, slug), note(editor.untranslated(source) && module.untranslated,
            module.id === 'pattern' && editor.isPatternExpired(slug) && t('status.expired')));
        }))];
    };

    const row = (module) => {
      const { id, label, folder, hint } = module;
      if (module.kind !== 'collection') {
        const count = module.count?.();
        return item(id, label, { sub: module.sub?.(), hint, symbol: module.icon,
          extra: count ? el('span', { className: 've-count', title: t('submissions.new', { count }) }, String(count)) : null });
      }
      const active = expanded === id;
      const toggle = button('', null, () => {
        expanded = active ? null : id;
        draw();
        document.getElementById(toggle.id).focus();
      }, 've-module');
      toggle.id = `ve-module-${id}`;
      toggle.setAttribute('aria-expanded', String(active));
      toggle.append(icon(module.icon), el('span', {}, label), el('small', {}, String(slugsIn(folder).length)));
      return el('li', { className: 've-collection' }, toggle, active && el('div', {}, ...entries(module)));
    };
    const section = (id, label) => {
      const rows = [...modules.values()].filter((m) => m.group === id && m.available && (m.offered?.() ?? true));
      return rows.length ? [group(label, el('ul', {}, ...rows.map(row)))] : [];
    };

    // While something is typed into the search, the sidebar lists what matches.
    if (query) {
      found = search(searchable(), query);
      $('#ve-pages').replaceChildren(group(t('search.results', { count: found.length }), found.length
        ? el('ul', { className: 've-results' }, ...found.map((r) => item(r.source, r.title, { sub: note(r.kindName, r.snippet) })))
        : el('p', { className: 've-hint' }, t('search.none'))));
    } else $('#ve-pages').replaceChildren(...section('content', t('side.label')), ...section('more', t('more')));
    // The website's tools keep their place below the list, however many entries it shows.
    $('#ve-side-tools').replaceChildren(...section('site', t('site')));
    // The account at the bottom, for every role.
    const account = item('account', modules.get('account').label, { sub: me.name || me.email, symbol: 'account' });
    $('#ve-side-foot').replaceChildren(el('ul', {}, account), button(t('signOut'), null, () => editor.signOut(), 've-link ve-signout'));
    drawLanguages();
  }

  // Titles and texts of what the user may edit, in the language being edited, and image names.
  function searchable() {
    const out = [];
    for (const module of editor.modules.values()) {
      if (module.kind !== 'collection' || !module.available) continue;
      for (const slug of slugsIn(module.folder)) {
        const source = `${module.id}:${slug}`;
        // A pattern or form not translated yet shows the default language's.
        const data = files.get(fileOf(source))?.data ?? files.get(fileOf(source, defaultLang))?.data;
        if (data) out.push({ source, title: data.title ?? slug, kindName: module.singular, texts: textsOf(data) });
      }
    }
    if (editor.modules.get('media').available) for (const path of editor.mediaFiles()) out.push({ source: 'media', title: path.split('/').pop(), kindName: isImage(path) ? t('image') : t('file'), texts: [] });
    return out;
  }
  function clearSearch() {
    box.value = query = '';
    found = [];
  }
  box.addEventListener('input', () => { query = box.value.trim(); draw(); });
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && box.value) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
      draw();
    }
    if (event.key === 'Enter' && found.length) { event.preventDefault(); open(found[0].source); }
  });

  // The language switch at the top, for a site in several languages.
  function drawLanguages() {
    const node = $('#ve-languages');
    node.hidden = languages.length < 2;
    node.querySelector('.ve-seg').replaceChildren(...languages.map((l) => {
      const b = el('button', { type: 'button' }, languageName(l));
      b.setAttribute('aria-pressed', String(l === editor.lang));
      b.addEventListener('click', () => editor.switchLanguage(l));
      return b;
    }));
  }

  return {
    draw, clearSearch,
    // The collection whose entries are listed.
    expand: (id) => { expanded = id; },
    focus: () => ($('#ve-side nav button[aria-current="page"]') ?? box).focus(),
    search: () => { box.focus(); box.select(); },
  };
}
