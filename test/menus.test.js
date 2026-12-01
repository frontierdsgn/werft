// The menus and the pages: which page a menu item leads to (in every form an address can take),
// what the navigation calls a page, where a new page goes in a menu, and menu items that lead to
// pages that are not published, which the build leaves out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../lib/index.js';
import { siteAddresses, pageFile } from '../lib/content.js';
import { menuNames, isSiteLink, insertAt, sameForm, menuEntry } from '../admin/menus.js';

const published = (slug, more = {}) => ({ slug, title: `Titel von ${slug}`, status: 'published', sections: [], ...more });
const site = (pages, more = {}) => ({ pages, posts: [], patterns: [], forms: [], settings: {}, menus: {}, redirects: [], ...more });

test('pageOf finds the page a link leads to in every form', () => {
  const content = site([published('index'), published('salon'), published('tagen'), published('preise', { parent: 'tagen' })]);
  const addresses = siteAddresses({ content });
  const slug = (href, from) => addresses.pageOf(href, from)?.slug ?? null;
  for (const href of ['salon.html', 'salon/', '/salon/', './salon.html', 'salon.html#anfrage', 'salon/?von=menu', '/salon.html', 'salon/index.html']) {
    assert.equal(slug(href), 'salon', href);
  }
  for (const href of ['index.html', './', '/', '']) assert.equal(slug(href), href ? 'index' : null, href);
  // A page below another: named as the content does, by its address, not by its slug as a folder.
  assert.equal(slug('preise.html'), 'preise');
  assert.equal(slug('tagen/preise/'), 'preise');
  assert.equal(slug('preise/'), null);
  for (const href of ['https://salon.example/salon/', '//salon.example/salon/', 'mailto:a@b.de', 'tel:+4930', '#anfrage', 'fehlt.html', '../salon.html']) {
    assert.equal(slug(href), null, href);
  }
  // werft 0.6's addresses and a site in a folder.
  assert.equal(siteAddresses({ site: { urls: 'html' }, content }).pageOf('tagen/preise.html')?.slug, 'preise');
  const below = siteAddresses({ site: { base: '/salon-site/' }, content });
  assert.equal(below.pageOf('/salon-site/salon/')?.slug, 'salon');
  assert.equal(below.pageOf('/salon-site/')?.slug, 'index');
  assert.equal(below.pageOf('/salon/'), null);
});

test('pageOf reads links of another language from its folder and follows its fallback', () => {
  const content = site([published('index'), published('salon'), published('impressum'), published('neu', { status: 'draft' })], {
    languages: { en: site([published('index'), published('salon'), published('impressum', { status: 'draft' })]) },
  });
  const addresses = siteAddresses({ site: { languages: ['de', 'en'] }, content });
  const from = 'en/index.html';
  assert.deepEqual(addresses.pageOf('salon.html', from), { slug: 'salon', lang: 'en', shown: true });
  assert.deepEqual(addresses.pageOf('/en/salon/', from), { slug: 'salon', lang: 'en', shown: true });
  assert.deepEqual(addresses.pageOf('./', from), { slug: 'index', lang: 'en', shown: true });
  // The English draft: a link named as the content does leads to the German page, its address does not.
  assert.deepEqual(addresses.pageOf('impressum.html', from), { slug: 'impressum', lang: 'de', shown: true });
  assert.deepEqual(addresses.pageOf('impressum/', from), { slug: 'impressum', lang: 'en', shown: false });
  // A page only the default language has, as a draft.
  assert.deepEqual(addresses.pageOf('neu.html', from), { slug: 'neu', lang: 'de', shown: false });
  assert.deepEqual(addresses.pageOf('neu.html'), { slug: 'neu', lang: 'de', shown: false });
  assert.equal(siteAddresses({ site: { languages: ['de', 'en'] }, content, preview: true }).pageOf('neu.html').shown, true);
});

test('pageOf finds no page behind a post', () => {
  const content = site([published('index')], { types: { events: [{ slug: 'fest', title: 'Fest', status: 'published' }] } });
  const addresses = siteAddresses({ theme: { postTypes: [{ name: 'events', url: (p) => `termine/${p.slug}.html` }] }, content });
  assert.equal(addresses.pageOf('termine/fest.html'), null);
  assert.equal(addresses.pageOf('termine/fest/'), null);
});

test('menuNames names each page by the first menu item that leads to it', () => {
  const menus = {
    primary: { label: 'Haupt', items: [
      { label: 'Startseite', url: 'index.html' },
      { label: 'Salon', url: 'salon.html', items: [{ label: 'Preise im Salon', url: 'preise.html' }] },
      { label: '', url: 'tagen.html' },
      { label: 'Extern ↗', url: 'https://example.org/' },
    ] },
    footer: { items: [{ label: 'Der Salon', url: 'salon/' }, { label: 'Tagen', url: 'tagen/' }, { label: 'Impressum', url: 'impressum.html' }] },
  };
  const pageOf = (url) => ({ 'index.html': 'index', 'salon.html': 'salon', 'salon/': 'salon', 'preise.html': 'preise', 'tagen.html': 'tagen', 'tagen/': 'tagen', 'impressum.html': 'impressum' })[url] ?? null;
  const names = menuNames(menus, pageOf);
  assert.deepEqual(Object.fromEntries(names), {
    index: { label: 'Startseite', rank: 0 },
    salon: { label: 'Salon', rank: 1 },
    preise: { label: 'Preise im Salon', rank: 2 },
    tagen: { label: 'Tagen', rank: 6 },
    impressum: { label: 'Impressum', rank: 7 },
  });
  assert.equal(menuNames({}, pageOf).size, 0);
  assert.equal(menuNames({ main: { items: 'kaputt' }, other: null }, pageOf).size, 0);
});

test('a new page goes after the last link into the site, in the form of the items before it', () => {
  assert.equal(isSiteLink('salon.html'), true);
  assert.equal(isSiteLink('#anfrage'), true);
  assert.equal(isSiteLink('/salon/'), true);
  for (const url of ['https://example.org/', '//example.org/', 'mailto:a@b.de', 'tel:+4930', '', undefined]) assert.equal(isSiteLink(url), false, url);
  assert.equal(insertAt([]), 0);
  assert.equal(insertAt([{ url: 'https://example.org/' }]), 0);
  assert.equal(insertAt([{ url: 'index.html' }, { url: 'salon.html' }, { url: 'https://a.example/' }, { url: 'mailto:a@b.de' }]), 2);
  assert.equal(insertAt([{ url: 'https://a.example/' }, { url: 'salon.html' }, { url: 'https://b.example/' }]), 2);

  const forms = (slug) => ({ name: pageFile(slug), address: slug === 'index' ? '' : `${slug}/`, file: slug === 'index' ? 'index.html' : `${slug}/index.html` });
  assert.equal(sameForm('salon.html', forms('salon'), forms('neu')), 'neu.html');
  assert.equal(sameForm('salon.html#preise', forms('salon'), forms('neu')), 'neu.html');
  assert.equal(sameForm('./salon.html', forms('salon'), forms('neu')), './neu.html');
  assert.equal(sameForm('salon/', forms('salon'), forms('neu')), 'neu/');
  assert.equal(sameForm('/salon/', forms('salon'), forms('neu')), '/neu/');
  assert.equal(sameForm('/en/salon/', forms('salon'), forms('neu')), '/en/neu/');
  assert.equal(sameForm('salon/index.html', forms('salon'), forms('neu')), 'neu/index.html');
  assert.equal(sameForm('/tagen/preise/', { name: 'preise.html', address: 'tagen/preise/', file: 'tagen/preise/index.html' }, forms('neu')), '/neu/');
  assert.equal(sameForm('grossalon/', forms('salon'), forms('neu')), 'neu.html');
  // werft 0.6's addresses: a page's address ends in its name.
  const html = (slug, address = `${slug}.html`) => ({ name: `${slug}.html`, address, file: address });
  assert.equal(sameForm('tagen/preise.html', html('preise', 'tagen/preise.html'), html('neu')), 'neu.html');

  const pageOf = (url) => ({ 'index.html': 'index', './': 'index', 'salon.html': 'salon', 'salon/': 'salon', '/salon/': 'salon', '/kontakt/': 'kontakt', 'neu.html': 'neu', '/neu/': 'neu' })[url] ?? null;
  const entry = (items) => menuEntry(items, { slug: 'neu', label: 'Neu', pageOf, formsOf: forms });
  const external = { label: 'Eiswerder ↗', url: 'https://example.org/' };
  assert.deepEqual(entry([{ label: 'Start', url: 'index.html' }, { label: 'Salon', url: 'salon.html' }, external]), { at: 2, item: { label: 'Neu', url: 'neu.html' } });
  assert.deepEqual(entry([{ label: 'Start', url: './' }, { label: 'Salon', url: '/salon/' }, { label: 'Kontakt', url: '/kontakt/' }, external]), { at: 3, item: { label: 'Neu', url: '/neu/' } });
  assert.deepEqual(entry([{ label: 'Start', url: './' }, { label: 'Anfrage', url: '#anfrage' }]), { at: 2, item: { label: 'Neu', url: 'neu.html' } });
  assert.deepEqual(entry([]), { at: 0, item: { label: 'Neu', url: 'neu.html' } });
  // An address in the example's form that does not lead to the new page is not used.
  assert.deepEqual(entry([{ label: 'Salon', url: 'salon/' }]), { at: 1, item: { label: 'Neu', url: 'neu.html' } });
  assert.deepEqual(entry(undefined), { at: 0, item: { label: 'Neu', url: 'neu.html' } });
});

test('ctx.menu() leaves out items that lead to pages that are not published', () => {
  const now = new Date('2026-06-01T12:00:00Z');
  const pages = [
    published('index'), published('salon'), published('preise'),
    published('entwurf', { status: 'draft' }), published('pruefung', { status: 'pending' }),
    published('bald', { publish_date: '2026-07-01T00:00:00Z' }), published('vorbei', { unpublish_date: '2026-05-01T00:00:00Z' }),
  ];
  const menus = { main: { label: 'Haupt', items: [
    { label: 'Start', url: './' },
    { label: 'Salon', url: 'salon.html', items: [{ label: 'Preise', url: 'preise/' }, { label: 'Entwurf', url: 'entwurf.html' }] },
    { label: 'Entwurf', url: 'entwurf/', items: [{ label: 'Preise', url: 'preise.html' }] },
    { label: 'Prüfung', url: 'pruefung.html' },
    { label: 'Bald', url: '/bald/' },
    { label: 'Vorbei', url: 'vorbei.html#oben' },
    { label: 'Gelöscht', url: 'geloescht.html' },
    { label: 'Anker', url: '#anfrage' },
    { label: 'Datei', url: 'assets/files/preise.pdf' },
    { label: 'Extern', url: 'https://example.org/' },
    { label: 'Ohne Adresse' },
  ] }, footer: { items: [{ label: 'Entwurf', url: 'entwurf.html' }] } };
  const content = site(pages, { menus });
  const labels = (items) => items.map((i) => (i.items ? [i.label, labels(i.items)] : i.label));
  const ctx = createContext({ site: {}, theme: {}, content, now });
  // A page that is not there stays, so werft check reports the link.
  assert.deepEqual(labels(ctx.menu('main').items), ['Start', ['Salon', ['Preise']], 'Gelöscht', 'Anker', 'Datei', 'Extern', 'Ohne Adresse']);
  assert.equal(ctx.menu('main').label, 'Haupt');
  assert.deepEqual(ctx.menu('footer').items, []);
  assert.deepEqual(ctx.menu('fehlt'), { label: '', items: [] });
  // The stored menus stay as they are.
  assert.equal(content.menus.main.items.length, 11);
  // The editor's preview shows what is not published yet, where it will be.
  const preview = createContext({ site: {}, theme: {}, content, now, preview: true });
  assert.deepEqual(labels(preview.menu('main').items), ['Start', ['Salon', ['Preise', 'Entwurf']], ['Entwurf', ['Preise']], 'Prüfung', 'Bald', 'Vorbei', 'Gelöscht', 'Anker', 'Datei', 'Extern', 'Ohne Adresse']);
});

test('ctx.menu() of another language follows its fallback to the default language', () => {
  const content = site([published('index'), published('salon'), published('impressum'), published('neu', { status: 'draft' })], {
    menus: { main: { items: [{ label: 'Salon', url: 'salon.html' }, { label: 'Impressum', url: 'impressum.html' }, { label: 'Neu', url: 'neu.html' }] } },
    languages: { en: site([published('index'), published('salon', { status: 'draft' })], { menus: {} }) },
  });
  const ctx = createContext({ site: { languages: ['de', 'en'] }, theme: {}, content, lang: 'en' });
  // The English salon is a draft, but the link leads to the German one, as does the imprint's.
  assert.deepEqual(ctx.menu('main').items.map((i) => i.label), ['Salon', 'Impressum']);
});

// A new page added to a menu as the editor does it (admin/editor.js addToMenu): the addresses
// already know the page, read from the language's folder.
function addedItem({ site = {}, content, items, slug, lang }) {
  const addresses = siteAddresses({ site, content, preview: true });
  const prefix = lang && lang !== site.languages?.[0] ? `${lang}/` : '';
  const pageOf = (url) => addresses.pageOf(url, `${prefix}index.html`)?.slug ?? null;
  const local = (path) => (path.startsWith(prefix) ? path.slice(prefix.length) : path);
  const formsOf = (s) => { const at = addresses.page(s, lang); return { name: pageFile(s), address: local(at.url), file: local(at.file) }; };
  const { item } = menuEntry(items, { slug, label: 'Neu', pageOf, formsOf });
  return { url: item.url, leadsTo: pageOf(item.url) };
}

test('a new page in a menu gets an address that leads to it', () => {
  // werft 0.6's addresses, after an item for a page below another.
  const pages = [published('index'), published('tagen'), published('preise', { parent: 'tagen' }), published('neu', { status: 'draft' })];
  assert.deepEqual(addedItem({ site: { urls: 'html' }, content: site(pages), items: [{ label: 'Preise', url: 'tagen/preise.html' }], slug: 'neu' }), { url: 'neu.html', leadsTo: 'neu' });
  assert.deepEqual(addedItem({ site: { urls: 'html' }, content: site(pages), items: [{ label: 'Tagen', url: 'tagen.html' }], slug: 'neu' }), { url: 'neu.html', leadsTo: 'neu' });
  assert.deepEqual(addedItem({ content: site(pages), items: [{ label: 'Preise', url: '/tagen/preise/' }], slug: 'neu' }), { url: '/neu/', leadsTo: 'neu' });
  // A language's own new page after an item it takes from the default language (/salon/ is the
  // German page): /neu/ would name a German page that is not there.
  const content = site([published('index'), published('salon')], { languages: { en: site([published('index'), published('neu', { status: 'draft' })]) } });
  const languages = { languages: ['de', 'en'] };
  assert.deepEqual(addedItem({ site: languages, content, items: [{ label: 'Salon', url: '/salon/' }], slug: 'neu', lang: 'en' }), { url: 'neu.html', leadsTo: 'neu' });
  assert.deepEqual(addedItem({ site: languages, content, items: [{ label: 'Salon', url: 'salon/' }], slug: 'neu', lang: 'en' }), { url: 'neu.html', leadsTo: 'neu' });
  // The language's own items keep their form.
  const own = site([published('index'), published('salon')], { languages: { en: site([published('index'), published('salon'), published('neu', { status: 'draft' })]) } });
  assert.deepEqual(addedItem({ site: languages, content: own, items: [{ label: 'Salon', url: '/en/salon/' }], slug: 'neu', lang: 'en' }), { url: '/en/neu/', leadsTo: 'neu' });
});
