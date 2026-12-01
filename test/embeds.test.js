// Consent-gated third-party embeds: provider parsing and https-only enforcement, placeholder
// rendering via ctx.embed(), theme provider extension, schema/check integration and _werft/embed.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, createContext, fields } from '../lib/index.js';
import { parseEmbed, resolveEmbed, EMBED_PROVIDERS } from '../lib/embeds.js';
import { check, checkContent } from '../lib/check.js';

const memoryStore = (files) => ({
  list: async (dir) => Object.keys(files).filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)).sort(),
  readText: async (path) => { if (!(path in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files[path]; },
});
const json = (data) => JSON.stringify(data);

test('built-in providers parse links and embed codes for maps, videos and booking widgets', () => {
  // OpenStreetMap: embed iframe snippet and #map share URL
  const osmIframe = parseEmbed('<iframe width="425" height="350" src="https://www.openstreetmap.org/export/embed.html?bbox=13.37%2C52.51%2C13.42%2C52.53&amp;layer=mapnik&amp;marker=52.52%2C13.40"></iframe>');
  assert.equal(osmIframe.ok, true);
  assert.equal(osmIframe.value.provider, 'openstreetmap');
  assert.match(osmIframe.resolved.src, /^https:\/\/www\.openstreetmap\.org\/export\/embed\.html\?bbox=13\.37%2C52\.51%2C13\.42%2C52\.53&layer=mapnik&marker=52\.52%2C13\.4/);
  assert.equal(osmIframe.resolved.link, 'https://www.openstreetmap.org/?mlat=52.52&mlon=13.4#map=15/52.52/13.4');

  const osmShare = parseEmbed('https://www.openstreetmap.org/?mlat=52.5200&mlon=13.4050#map=16/52.5200/13.4050');
  assert.equal(osmShare.ok, true);
  assert.equal(osmShare.value.provider, 'openstreetmap');
  assert.match(osmShare.resolved.src, /^https:\/\/www\.openstreetmap\.org\/export\/embed\.html\?bbox=.*&layer=mapnik&marker=52\.52%2C13\.405$/);
  assert.equal(resolveEmbed(osmShare.value).src, osmShare.resolved.src);

  // Google Maps: embed snippet (pb links back to validated embed URL) and place link
  const gmEmbed = parseEmbed('<iframe src="https://www.google.com/maps/embed?pb=!1m18!1m12!1m3!1d2428.1!2d13.3777!3d52.5163"></iframe>');
  assert.equal(gmEmbed.ok, true);
  assert.equal(gmEmbed.value.provider, 'google-maps');
  assert.match(gmEmbed.resolved.src, /^https:\/\/www\.google\.com\/maps\/embed\?pb=/);
  assert.equal(gmEmbed.resolved.link, gmEmbed.resolved.src);

  const gmPlace = parseEmbed('https://www.google.de/maps/place/Brandenburger+Tor/@52.5162746,13.3777041,17z/data=!3m1');
  assert.equal(gmPlace.ok, true);
  assert.equal(gmPlace.value.provider, 'google-maps');
  assert.equal(gmPlace.resolved.src, 'https://www.google.com/maps?q=Brandenburger+Tor&output=embed&z=17');
  assert.equal(gmPlace.resolved.link, 'https://www.google.com/maps/search/?api=1&query=Brandenburger%20Tor');
  assert.equal(resolveEmbed(gmPlace.value).src, gmPlace.resolved.src);

  // YouTube: short link, watch link with timestamp, embed code -> youtube-nocookie.com
  const ytShort = parseEmbed('https://youtu.be/dQw4w9WgXcQ?t=1m30s');
  assert.equal(ytShort.ok, true);
  assert.deepEqual(ytShort.value, { provider: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s' });
  assert.equal(ytShort.resolved.src, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90');
  assert.match(ytShort.resolved.allow, /\bfullscreen\b/);

  const ytIframe = parseEmbed('<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" allowfullscreen></iframe>');
  assert.equal(ytIframe.ok, true);
  assert.deepEqual(ytIframe.value, { provider: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' });
  assert.equal(ytIframe.resolved.src, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');

  // Vimeo: unlisted link with hash -> player.vimeo.com with dnt=1
  const vimeo = parseEmbed('https://vimeo.com/123456789/abc123def');
  assert.equal(vimeo.ok, true);
  assert.deepEqual(vimeo.value, { provider: 'vimeo', url: 'https://vimeo.com/123456789/abc123def' });
  assert.equal(vimeo.resolved.src, 'https://player.vimeo.com/video/123456789?dnt=1&h=abc123def');

  // Calendly: official snippet with <script> and data-url
  const calendly = parseEmbed('<script src="https://assets.calendly.com/assets/external/widget.js"></script><div class="calendly-inline-widget" data-url="https://calendly.com/example/30min"></div>');
  assert.equal(calendly.ok, true);
  assert.deepEqual(calendly.value, { provider: 'calendly', url: 'https://calendly.com/example/30min' });
  assert.equal(calendly.resolved.src, 'https://calendly.com/example/30min');

  // Cal.com (including EU domain)
  const cal = parseEmbed('https://cal.eu/team/beratung');
  assert.equal(cal.ok, true);
  assert.deepEqual(cal.value, { provider: 'cal-com', url: 'https://cal.eu/team/beratung' });
  assert.equal(cal.resolved.src, 'https://cal.eu/team/beratung?embed=true');

  // Doctolib: frameable partners.* only
  const doctolib = parseEmbed('https://partners.doctolib.de/praxis/berlin/beispiel');
  assert.equal(doctolib.ok, true);
  assert.equal(doctolib.value.provider, 'doctolib');
  assert.equal(doctolib.resolved.src, 'https://partners.doctolib.de/praxis/berlin/beispiel');

  // OpenTable: single- and multi-restaurant widget snippets
  const opentable = parseEmbed('<script src="https://www.opentable.de/widget/reservation/loader?rid=123456&amp;type=standard"></script>');
  assert.equal(opentable.ok, true);
  assert.equal(opentable.value.provider, 'opentable');
  assert.equal(opentable.resolved.src, 'https://www.opentable.de/widget/reservation/canvas?rid=123456&type=standard&theme=standard&iframe=true');
  assert.equal(opentable.resolved.link, 'https://www.opentable.de/restref/client/?rid=123456');

  const otMulti = parseEmbed('<script src="https://www.opentable.de/widget/reservation/loader?rid=123456&amp;rid=789012&amp;type=multi&amp;theme=tall"></script>');
  assert.equal(otMulti.ok, true);
  assert.equal(otMulti.value.provider, 'opentable');
  assert.equal(otMulti.resolved.src, 'https://www.opentable.de/widget/reservation/canvas?rid=123456&rid=789012&type=multi&theme=tall&iframe=true');
  assert.equal(otMulti.resolved.link, otMulti.resolved.src);
  assert.equal(resolveEmbed(otMulti.value).src, otMulti.resolved.src);

  assert.deepEqual(Object.keys(EMBED_PROVIDERS).sort(), ['cal-com', 'calendly', 'doctolib', 'google-maps', 'openstreetmap', 'opentable', 'vimeo', 'youtube']);
});

test('non-frameable Doctolib profiles and OpenTable restaurant pages are refused clearly', () => {
  assert.deepEqual(
    parseEmbed('https://www.doctolib.de/praxis/berlin/beispiel', undefined, ['doctolib']),
    { ok: false, reason: 'notEmbeddable', provider: 'Doctolib' },
  );
  assert.equal(resolveEmbed({ provider: 'doctolib', url: 'https://www.doctolib.de/praxis/berlin/beispiel' }), null);

  assert.deepEqual(
    parseEmbed('https://www.opentable.de/r/beispiel-restaurant', undefined, ['opentable']),
    { ok: false, reason: 'notEmbeddable', provider: 'OpenTable' },
  );
  assert.equal(resolveEmbed({ provider: 'opentable', url: 'https://www.opentable.de/r/beispiel-restaurant' }), null);
  assert.equal(parseEmbed('https://www.opentable.de/widget/reservation/loader?rid=123&rid=abc&type=multi').ok, false);
  // When Doctolib is not allowed on the field, it stays 'unsupported' rather than 'notEmbeddable'.
  assert.deepEqual(
    parseEmbed('https://www.doctolib.de/praxis/berlin/beispiel', undefined, ['openstreetmap']),
    { ok: false, reason: 'unsupported' },
  );
});

test('non-https addresses, raw HTML, lookalike hosts and disallowed providers are rejected', () => {
  for (const bad of [
    'http://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    '//www.youtube.com/embed/dQw4w9WgXcQ',
    'https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ',
    '<script>alert(1)</script>',
    '<iframe src="http://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>',
  ]) {
    assert.deepEqual(parseEmbed(bad), { ok: false, reason: 'https' }, bad);
  }
  assert.deepEqual(parseEmbed(''), { ok: false, reason: 'empty' });
  assert.deepEqual(parseEmbed('https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ'), { ok: false, reason: 'unsupported' });
  assert.deepEqual(parseEmbed('https://www.youtube.com/watch?v=short'), { ok: false, reason: 'unsupported' });
  assert.deepEqual(parseEmbed('https://example.org/widget'), { ok: false, reason: 'unsupported' });

  // Provider allowlist restricts what a field accepts.
  assert.equal(parseEmbed('https://youtu.be/dQw4w9WgXcQ', undefined, ['openstreetmap', 'google-maps']).ok, false);
  assert.equal(parseEmbed('https://youtu.be/dQw4w9WgXcQ', undefined, ['youtube', 'vimeo']).ok, true);

  // Tampered stored objects are refused on resolve.
  assert.equal(resolveEmbed({ provider: 'youtube', url: 'https://evil.example/phish' }), null);
  assert.equal(resolveEmbed({ provider: 'youtube', url: 'http://www.youtube.com/watch?v=dQw4w9WgXcQ' }), null);
  assert.equal(resolveEmbed({ provider: '__proto__', url: 'https://example.org' }), null);
});

test('themes can extend providers via theme.embeds, ignoring stateful regex flags and enforcing https://', () => {
  const custom = {
    booking: {
      label: 'Buchungsdienst',
      match: /^https:\/\/booking\.example\.org\/([a-z0-9-]+)$/gi,
      embed: (url, m) => `https://booking.example.org/embed/${m[1]}`,
      allow: 'fullscreen',
      sandbox: 'allow-scripts',
      referrerPolicy: 'no-referrer',
    },
    arrayIgnored: {
      label: 'Array',
      match: [/^https:\/\/array\.example\.org\/.+$/],
    },
    unsafe: {
      label: 'Unsafe',
      match: /^https:\/\/unsafe\.example\.org\/.+$/i,
      embed: () => 'http://unsafe.example.org/frame',
    },
  };
  // Stateful /g flag must not alternate match/miss across calls.
  for (let i = 0; i < 3; i++) {
    const parsed = parseEmbed('https://booking.example.org/tisch-1', custom, ['booking']);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.value, { provider: 'booking', url: 'https://booking.example.org/tisch-1' });
    assert.equal(parsed.resolved.src, 'https://booking.example.org/embed/tisch-1');
    assert.equal(parsed.resolved.allow, 'fullscreen');
    assert.equal('sandbox' in parsed.resolved, false);
    assert.equal('referrerPolicy' in parsed.resolved, false);
  }

  // Array match form is not part of the theme API.
  assert.equal(parseEmbed('https://array.example.org/1', custom, ['arrayIgnored']).ok, false);

  // Even if a theme provider's embed() returns http://, werft refuses it.
  assert.equal(parseEmbed('https://unsafe.example.org/1', custom, ['unsafe']).ok, false);
  assert.equal(resolveEmbed({ provider: 'unsafe', url: 'https://unsafe.example.org/1' }, custom), null);
});

test('ctx.embed() renders an accessible placeholder with zero third-party loads and passes werft check', async () => {
  const theme = {
    embeds: {
      termin: {
        label: 'Terminservice',
        match: /^https:\/\/termin\.example\.org\/([a-z0-9-]+)$/i,
        embed: (url, m) => `https://termin.example.org/widget/${m[1]}`,
      },
    },
    blocks: {
      embed: {
        label: 'Einbettung',
        fields: [
          fields.string('title', 'Titel'),
          fields.embed('widget', 'Inhalt', { providers: ['youtube', 'termin'] }),
        ],
        render: (section, ctx) => ctx.embed(section.widget, { title: section.title }),
      },
    },
    renderPage: (page, ctx) => ctx.html`<!doctype html><html lang="${ctx.lang}"><head><title>${page.title}</title></head>
      <body><main><h1>${page.title}</h1>${ctx.blocks(page.sections)}</main></body></html>`,
  };
  const content = {
    'content/pages/index.json': json({
      title: 'Start', status: 'published',
      sections: [{ type: 'embed', title: 'Vorstellung', widget: { provider: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' } }],
    }),
    'content/pages/termin.json': json({
      title: 'Termin', status: 'published',
      sections: [{ type: 'embed', title: 'Termin buchen', widget: { provider: 'termin', url: 'https://termin.example.org/praxis' } }],
    }),
  };

  const { files } = await build({ site: {}, theme, store: memoryStore(content), media: {}, now: new Date('2026-01-01') });
  const byPath = Object.fromEntries(files.map((f) => [f.path, f.text]));

  // _werft/embed.js is emitted and ASCII-only.
  assert.ok(byPath['_werft/embed.js']);
  assert.match(byPath['_werft/embed.js'], /^\/\/ werft consent embeds/);
  assert.match(byPath['_werft/embed.js'], /^[\x00-\x7f]*$/);

  const index = byPath['index.html'];
  // Zero third-party requests before consent: no iframe, no third-party script/img/preconnect.
  assert.doesNotMatch(index, /<iframe\b/i);
  assert.doesNotMatch(index, /\ssrc="https:\/\//i);
  assert.doesNotMatch(index, /rel="preconnect"|rel="dns-prefetch"/i);
  // Accessible placeholder naming the provider, button and plain fallback link.
  assert.match(index, /class="werft-embed"/);
  assert.match(index, /role="region" aria-label="Vorstellung"/);
  assert.match(index, /data-provider="youtube"/);
  assert.match(index, /data-src="https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ"/);
  assert.match(index, /<button type="button" class="werft-embed-button" data-werft-embed-load>Inhalt von YouTube laden<\/button>/);
  assert.match(index, /<a class="werft-embed-link" href="https:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ" rel="noopener noreferrer">Bei YouTube öffnen<\/a>/);
  assert.match(index, /<script src="_werft\/embed\.js" defer><\/script>/);

  // Nested page uses relative path to _werft/embed.js and custom provider label.
  const booking = byPath['termin/index.html'];
  assert.match(booking, /Inhalt von Terminservice laden/);
  assert.match(booking, /data-src="https:\/\/termin\.example\.org\/widget\/praxis"/);
  assert.match(booking, /<script src="\.\.\/_werft\/embed\.js" defer><\/script>/);

  // werft check reports zero findings on both HTML and schema.
  const builtCheck = check({ files: files.map((f) => ({ path: f.path, size: Buffer.byteLength(f.text), text: f.text })), site: {} });
  assert.deepEqual(builtCheck.findings, []);
  const sources = Object.entries(content).map(([path, text]) => ({ path, text }));
  assert.deepEqual(checkContent({ site: {}, theme, sources }), []);
});

test('a site without embeds does not emit _werft/embed.js, and empty or invalid values render nothing', async () => {
  const theme = {
    blocks: {
      embed: {
        label: 'Einbettung',
        fields: [fields.optional(fields.embed('widget', 'Inhalt'))],
        render: (section, ctx) => ctx.embed(section.widget, { title: 'Leer' }),
      },
    },
    renderPage: (page, ctx) => ctx.html`<main>${ctx.blocks(page.sections)}</main>`,
  };
  const content = {
    'content/pages/index.json': json({ title: 'Start', status: 'published', sections: [{ type: 'embed' }] }),
  };
  const { files } = await build({ site: {}, theme, store: memoryStore(content), media: {}, now: new Date('2026-01-01') });
  assert.equal(files.some((f) => f.path.includes('embed.js')), false);
  assert.equal(files.find((f) => f.path === 'index.html').text, '<main></main>');

  // Direct createContext check: ctx.embed() accepts stored { provider, url } only, never raw strings or HTML.
  const ctx = createContext({ site: {}, theme, content: { pages: [], posts: [], patterns: [], forms: [], settings: {}, menus: {}, redirects: [] } });
  assert.equal(ctx.embed('https://youtu.be/dQw4w9WgXcQ').value, '');
  assert.equal(ctx.embed('<iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>').value, '');
  const custom = ctx.embed({ provider: 'vimeo', url: 'https://vimeo.com/123456' }, {
    title: 'Film',
    text: 'External video',
    button: 'Load video',
    link: 'Open on Vimeo',
    remember: false,
    class: 'wide',
  }).value;
  assert.match(custom, /class="werft-embed wide"/);
  assert.match(custom, /External video/);
  assert.match(custom, />Load video<\/button>/);
  assert.match(custom, />Open on Vimeo<\/a>/);
  assert.doesNotMatch(custom, /data-werft-embed-remember/);
  assert.doesNotMatch(custom, /data-remember/);
});

test('werft check schema validation catches invalid embeds, wrong providers and non-https URLs', () => {
  const theme = {
    blocks: {
      map: {
        label: 'Karte',
        fields: [fields.embed('map', 'Karte', { providers: ['openstreetmap'] })],
        render: (s, ctx) => ctx.embed(s.map),
      },
    },
    renderPage: (p, ctx) => ctx.html`${ctx.blocks(p.sections)}`,
  };
  const checkPage = (mapValue) => checkContent({
    site: {},
    theme,
    sources: [{ path: 'content/pages/index.json', text: json({ title: 'Start', status: 'published', sections: [{ type: 'map', map: mapValue }] }) }],
  });

  assert.deepEqual(checkPage(''), []);
  assert.deepEqual(checkPage({ provider: 'openstreetmap', url: 'https://www.openstreetmap.org/#map=15/52.52/13.40' }), []);
  assert.equal(checkPage('<iframe>').length, 1);
  assert.equal(checkPage({ provider: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })[0].field, 'sections[0].map.provider');
  assert.equal(checkPage({ provider: 'openstreetmap', url: 'http://www.openstreetmap.org/#map=15/52.52/13.40' })[0].field, 'sections[0].map.url');
  assert.equal(checkPage({ provider: 'openstreetmap', url: 'https://www.openstreetmap.org/#map=15/52.52/13.40', html: '<b>no</b>' })[0].field, 'sections[0].map.html');
});

function fakeElement(tag, attrs = {}) {
  const listeners = {};
  const classes = new Set();
  return {
    tag,
    attributes: { ...attrs },
    children: [],
    checked: false,
    focused: false,
    classList: { add: (c) => classes.add(c), has: (c) => classes.has(c) },
    getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; },
    setAttribute(name, value) { this.attributes[name] = String(value); },
    hasAttribute(name) { return Object.hasOwn(this.attributes, name); },
    addEventListener(type, fn) { (listeners[type] ??= []).push(fn); },
    dispatch(type) { for (const fn of listeners[type] ?? []) fn({ preventDefault() {} }); },
    querySelector(selector) { return this.bySelector?.[selector] ?? null; },
    replaceChildren(...nodes) { this.children = nodes; },
    focus() { this.focused = true; },
  };
}

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    size: () => map.size,
  };
}

test('_werft/embed.js loads an iframe only after click, supports per-visit remember and rejects non-https', async () => {
  const theme = {
    blocks: { embed: { label: 'E', fields: [fields.embed('e', 'E')], render: (s, ctx) => ctx.embed(s.e) } },
    renderPage: (p, ctx) => ctx.html`${ctx.blocks(p.sections)}`,
  };
  const { files } = await build({
    site: {},
    theme,
    store: memoryStore({ 'content/pages/index.json': json({ title: 'Start', status: 'published', sections: [{ type: 'embed', e: { provider: 'youtube', url: 'https://youtu.be/dQw4w9WgXcQ' } }] }) }),
    media: {},
    now: new Date('2026-01-01'),
  });
  const script = files.find((f) => f.path === '_werft/embed.js').text;
  const run = new Function('document', 'sessionStorage', script);

  const makeBox = (attrs, withRemember = true) => {
    const box = fakeElement('div', { 'data-werft-embed': '', ...(withRemember ? { 'data-remember': '' } : {}), ...attrs });
    const button = fakeElement('button');
    const link = fakeElement('a', { class: 'werft-embed-link', href: 'https://example.org/fallback' });
    const checkbox = withRemember ? fakeElement('input') : null;
    box.bySelector = { '[data-werft-embed-load]': button, '[data-werft-embed-remember]': checkbox, '.werft-embed-link': link };
    return { box, button, checkbox, link };
  };

  // 1. Click without "remember": only that embed loads, sessionStorage stays empty, iframe stays in Tab order and keeps fallback link.
  const first = makeBox({
    'data-provider': 'youtube',
    'data-src': 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    'data-title': 'Video 1',
    'data-allow': 'fullscreen; picture-in-picture',
  });
  const second = makeBox({
    'data-provider': 'youtube',
    'data-src': 'https://www.youtube-nocookie.com/embed/abcdefghijk',
    'data-title': 'Video 2',
  });
  const noRemember = makeBox({
    'data-provider': 'youtube',
    'data-src': 'https://www.youtube-nocookie.com/embed/12345678901',
    'data-title': 'Video 3',
  }, false);
  const unsafe = makeBox({
    'data-provider': 'youtube',
    'data-src': 'http://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    'data-title': 'Unsafe',
  });
  const boxes = [first.box, second.box, noRemember.box, unsafe.box];
  const doc = { querySelectorAll: () => boxes, createElement: fakeElement };
  const storage = fakeStorage();

  run(doc, storage);
  run(doc, storage); // running twice binds nothing twice
  assert.equal(first.box.children.length, 0, 'nothing loads before consent');
  assert.equal(storage.size(), 0);

  first.button.dispatch('click');
  assert.equal(first.box.children.length, 2, 'loaded embed keeps iframe and fallback link');
  assert.equal(first.box.children[0].tag, 'iframe');
  assert.equal(first.box.children[0].src, 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  assert.equal(first.box.children[0].title, 'Video 1');
  assert.equal(first.box.children[0].loading, 'lazy');
  assert.equal(first.box.children[0].referrerPolicy, 'strict-origin-when-cross-origin');
  assert.equal(first.box.children[0].attributes.allow, 'fullscreen; picture-in-picture');
  assert.equal(first.box.children[0].tabIndex, undefined, 'iframe stays in natural Tab order');
  assert.equal(first.box.children[0].focused, true);
  assert.equal(first.box.children[1], first.link, 'fallback link stays usable after activation');
  assert.equal(second.box.children.length, 0, 'sibling stays unloaded without remember');
  assert.equal(storage.size(), 0);

  // Tampered http:// data-src is refused by client script too.
  unsafe.button.dispatch('click');
  assert.equal(unsafe.box.children.length, 0);

  // 2. Click WITH remember: stores provider in sessionStorage and loads other rememberable boxes of same provider.
  const third = makeBox({
    'data-provider': 'youtube',
    'data-src': 'https://www.youtube-nocookie.com/embed/zyxwvutsrqp',
    'data-title': 'Video 4',
  });
  boxes.push(third.box);
  second.checkbox.checked = true;
  second.button.dispatch('click');
  assert.equal(second.box.children.length, 2);
  assert.equal(third.box.children.length, 2, 'sibling of same provider loads once remembered');
  assert.equal(third.box.children[0].focused, false, 'auto-loaded sibling does not steal focus');
  assert.equal(noRemember.box.children.length, 0, 'embed with remember: false stays gated');
  assert.deepEqual(JSON.parse(storage.getItem('werft-embed-consent')), ['youtube']);

  // 3. Next page load during the same visit auto-loads remembered provider without clicking.
  const nextPage = makeBox({
    'data-provider': 'youtube',
    'data-src': 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    'data-title': 'Next page video',
  });
  const otherProvider = makeBox({
    'data-provider': 'vimeo',
    'data-src': 'https://player.vimeo.com/video/123456?dnt=1',
    'data-title': 'Other provider',
  });
  run({ querySelectorAll: () => [nextPage.box, otherProvider.box], createElement: fakeElement }, storage);
  assert.equal(nextPage.box.children.length, 2);
  assert.equal(nextPage.box.children[0].focused, false);
  assert.equal(otherProvider.box.children.length, 0, 'other providers stay gated');
});
