// Consent-gated third-party embeds (maps, videos, booking widgets).
// Editors paste a link or embed code; werft stores only { provider, url }, never raw HTML.
// `ctx.embed()` renders a neutral, accessible placeholder with zero third-party requests until
// the visitor consents; `_werft/embed.js` swaps the placeholder for the verified https:// iframe.
import { html, raw, attr } from './html.js';

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decodeEntities = (value) => String(value).replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (m, hex, dec, name) => {
  if (name) return NAMED[name.toLowerCase()] ?? m;
  try { return String.fromCodePoint(hex ? parseInt(hex, 16) : Number(dec)); } catch { return m; }
});

// Parses an https:// URL without embedded credentials; null for any other scheme or invalid address.
export function httpsURL(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^https:\/\//i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

// Extracts candidate addresses from a pasted link or HTML embed snippet, prioritized as:
// iframe src, data-url, a href, then any other src/href. Callers still enforce https:// and provider rules.
function extractAddresses(input) {
  if (typeof input !== 'string') return [];
  const text = input.trim();
  if (!text) return [];
  if (!text.includes('<')) return [text];
  const found = [];
  const add = (value) => {
    const clean = decodeEntities(value ?? '').trim();
    if (clean && !found.includes(clean)) found.push(clean);
  };
  for (const re of [
    /<iframe\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi,
    /\bdata-url\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi,
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi,
    /\b(?:src|href)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi,
  ]) {
    for (const m of text.matchAll(re)) add(m[1] ?? m[2] ?? m[3]);
  }
  return found;
}

const finiteIn = (value, min, max) => {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

const parseStartSeconds = (rawValue) => {
  if (!rawValue) return null;
  const value = String(rawValue).trim();
  if (/^\d+$/.test(value)) { const s = Number(value); return s > 0 ? s : null; }
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(value);
  if (!match || !match[0]) return null;
  const total = Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  return total > 0 ? total : null;
};

const roundCoord = (n) => Number(n.toFixed(5));
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

const YOUTUBE_HOSTS = new Set(['www.youtube.com', 'youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com', 'youtube-nocookie.com', 'youtu.be']);
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const VIMEO_HOSTS = new Set(['vimeo.com', 'www.vimeo.com', 'player.vimeo.com']);
const OSM_HOSTS = new Set(['www.openstreetmap.org', 'openstreetmap.org']);
const GOOGLE_MAPS_HOST = /^(?:www\.|maps\.)google\.[a-z]{2,3}(?:\.[a-z]{2})?$/i;
const GOOGLE_EMBED_MODES = new Set(['place', 'view', 'directions', 'search', 'streetview']);
const CALENDLY_HOSTS = new Set(['calendly.com', 'www.calendly.com']);
const CAL_COM_HOSTS = new Set(['cal.com', 'www.cal.com', 'app.cal.com', 'cal.eu', 'www.cal.eu', 'app.cal.eu']);
const DOCTOLIB_HOSTS = new Set(['partners.doctolib.de', 'partners.doctolib.fr', 'partners.doctolib.it']);
const DOCTOLIB_PROFILE_HOST = /^(?:www\.)?doctolib\.(?:de|fr|it)$/i;
const OPENTABLE_HOST = /^(?:www\.)?opentable\.(?:de|com|co\.uk|ch|at|fr|nl|es|it|ie|ca|com\.au|jp)$/i;
const OPENTABLE_THEMES = new Set(['standard', 'tall', 'wide', 'button']);
const SLUG_PATH = /^\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\/?$/;

// Internal helper for built-in providers: detects non-frameable pages of an allowed provider so
// the editor can give a clear message instead of claiming the provider is disallowed.
const NON_EMBEDDABLE = {
  doctolib: (url) => DOCTOLIB_PROFILE_HOST.test(url.hostname),
  opentable: (url) => OPENTABLE_HOST.test(url.hostname),
};

// Internal URL normalization for built-in providers (custom theme.embeds store the matched URL).
const BUILTIN_STORED_URL = {
  openstreetmap: (url, m, p) => (m.kind === 'embed' ? p.embed(url, m) : p.link(url, m)),
  'google-maps': (url, m, p) => {
    if (m.kind === 'pb' || m.kind === 'v1') return p.embed(url, m);
    if (m.kind === 'query' && m.z && /^\d{1,2}$/.test(m.z)) {
      const params = new URLSearchParams({ q: m.q, z: m.z });
      if (m.hl) params.set('hl', m.hl);
      return `https://www.google.com/maps?${params}`;
    }
    return p.link(url, m);
  },
  youtube: (url, m, p) => p.link(url, m),
  vimeo: (url, m, p) => p.link(url, m),
  calendly: (url, m, p) => p.link(url, m),
  'cal-com': (url, m, p) => p.link(url, m),
  doctolib: (url, m, p) => p.link(url, m),
  opentable: (url, m, p) => p.embed(url, m),
};

// Built-in embed providers: maps, videos and booking widgets. A theme extends or overrides them
// through `theme.embeds` with `{ label, match, embed, link, allow }`.
export const EMBED_PROVIDERS = {
  openstreetmap: {
    label: 'OpenStreetMap',
    match(url) {
      if (!OSM_HOSTS.has(url.hostname.toLowerCase())) return null;
      if (url.pathname === '/export/embed.html') {
        const parts = (url.searchParams.get('bbox') ?? '').split(',');
        if (parts.length !== 4) return null;
        const [minLon, minLat, maxLon, maxLat] = [
          finiteIn(parts[0], -180, 180), finiteIn(parts[1], -90, 90),
          finiteIn(parts[2], -180, 180), finiteIn(parts[3], -90, 90),
        ];
        if ([minLon, minLat, maxLon, maxLat].some((v) => v === null)) return null;
        const rawLayer = url.searchParams.get('layer') ?? 'mapnik';
        const layer = /^[a-z0-9_-]+$/i.test(rawLayer) ? rawLayer : 'mapnik';
        const rawMarker = (url.searchParams.get('marker') ?? '').split(',');
        const marker = rawMarker.length === 2
          && finiteIn(rawMarker[0], -90, 90) !== null
          && finiteIn(rawMarker[1], -180, 180) !== null
          ? [Number(rawMarker[0]), Number(rawMarker[1])] : null;
        return { kind: 'embed', bbox: [minLon, minLat, maxLon, maxLat], layer, marker };
      }
      const map = /^#map=(\d{1,2})\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/.exec(url.hash);
      if (!map) return null;
      const zoom = clamp(Number(map[1]), 1, 19);
      const lat = finiteIn(map[2], -85, 85);
      const lon = finiteIn(map[3], -180, 180);
      if (lat === null || lon === null) return null;
      const mlat = url.searchParams.has('mlat') ? finiteIn(url.searchParams.get('mlat'), -85, 85) : null;
      const mlon = url.searchParams.has('mlon') ? finiteIn(url.searchParams.get('mlon'), -180, 180) : null;
      const marker = mlat !== null && mlon !== null ? [mlat, mlon] : [lat, lon];
      return { kind: 'map', zoom, lat, lon, marker };
    },
    embed(url, m) {
      if (m.kind === 'embed') {
        const params = new URLSearchParams({ bbox: m.bbox.join(','), layer: m.layer });
        if (m.marker) params.set('marker', m.marker.join(','));
        return `https://www.openstreetmap.org/export/embed.html?${params}`;
      }
      const dLon = 180 / (2 ** m.zoom);
      const dLat = 90 / (2 ** m.zoom);
      const bbox = [
        roundCoord(clamp(m.lon - dLon, -180, 180)),
        roundCoord(clamp(m.lat - dLat, -85, 85)),
        roundCoord(clamp(m.lon + dLon, -180, 180)),
        roundCoord(clamp(m.lat + dLat, -85, 85)),
      ];
      const params = new URLSearchParams({ bbox: bbox.join(','), layer: 'mapnik', marker: m.marker.join(',') });
      return `https://www.openstreetmap.org/export/embed.html?${params}`;
    },
    link(url, m) {
      if (m.kind === 'map') return `https://www.openstreetmap.org/?mlat=${m.marker[0]}&mlon=${m.marker[1]}#map=${m.zoom}/${m.lat}/${m.lon}`;
      if (m.marker) return `https://www.openstreetmap.org/?mlat=${m.marker[0]}&mlon=${m.marker[1]}#map=15/${m.marker[0]}/${m.marker[1]}`;
      const centerLat = roundCoord((m.bbox[1] + m.bbox[3]) / 2);
      const centerLon = roundCoord((m.bbox[0] + m.bbox[2]) / 2);
      return `https://www.openstreetmap.org/#map=15/${centerLat}/${centerLon}`;
    },
    allow: 'fullscreen',
  },

  'google-maps': {
    label: 'Google Maps',
    match(url) {
      if (!GOOGLE_MAPS_HOST.test(url.hostname)) return null;
      if (url.pathname === '/maps/embed' && url.searchParams.get('pb')) {
        return { kind: 'pb', pb: url.searchParams.get('pb'), hl: url.searchParams.get('hl') };
      }
      const v1 = /^\/maps\/embed\/v1\/([a-z]+)$/i.exec(url.pathname);
      if (v1 && GOOGLE_EMBED_MODES.has(v1[1].toLowerCase()) && url.searchParams.get('key')) {
        return { kind: 'v1', mode: v1[1].toLowerCase(), params: url.searchParams };
      }
      if (url.pathname === '/maps' && (url.searchParams.get('q') || url.searchParams.get('ll'))) {
        return { kind: 'query', q: url.searchParams.get('q') ?? url.searchParams.get('ll'), z: url.searchParams.get('z'), hl: url.searchParams.get('hl') };
      }
      if (url.pathname === '/maps/search/' && url.searchParams.get('query')) {
        return { kind: 'query', q: url.searchParams.get('query') };
      }
      const place = /^\/maps\/place\/([^/]+)/.exec(url.pathname);
      if (place) {
        let q;
        try { q = decodeURIComponent(place[1]).replace(/\+/g, ' ').trim(); } catch { return null; }
        if (!q) return null;
        const zoom = /\/@-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,(\d+(?:\.\d+)?)z/.exec(url.pathname);
        return { kind: 'query', q, z: zoom ? String(clamp(Math.round(Number(zoom[1])), 1, 21)) : null };
      }
      return null;
    },
    embed(url, m) {
      if (m.kind === 'pb') {
        const params = new URLSearchParams({ pb: m.pb });
        if (m.hl) params.set('hl', m.hl);
        return `https://www.google.com/maps/embed?${params}`;
      }
      if (m.kind === 'v1') return `https://www.google.com/maps/embed/v1/${m.mode}?${m.params}`;
      const params = new URLSearchParams({ q: m.q, output: 'embed' });
      if (m.z && /^\d{1,2}$/.test(m.z)) params.set('z', m.z);
      if (m.hl) params.set('hl', m.hl);
      return `https://www.google.com/maps?${params}`;
    },
    link(url, m) {
      if (m.kind === 'query') return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(m.q)}`;
      if (m.kind === 'v1' && m.params.get('q')) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(m.params.get('q'))}`;
      return this.embed(url, m);
    },
    allow: 'fullscreen',
  },

  youtube: {
    label: 'YouTube',
    match(url) {
      const host = url.hostname.toLowerCase();
      if (!YOUTUBE_HOSTS.has(host)) return null;
      let id = null;
      if (host === 'youtu.be') {
        id = url.pathname.replace(/^\/+|\/+$/g, '').split('/')[0];
      } else if (url.pathname === '/watch') {
        id = url.searchParams.get('v');
      } else {
        const segment = /^\/(?:embed|shorts|live)\/([^/?#]+)/.exec(url.pathname);
        if (segment) id = segment[1];
      }
      if (!id || !YOUTUBE_ID.test(id)) return null;
      const start = parseStartSeconds(url.searchParams.get('start') ?? url.searchParams.get('t'));
      return { id, start };
    },
    embed(url, m) {
      return `https://www.youtube-nocookie.com/embed/${m.id}${m.start ? `?start=${m.start}` : ''}`;
    },
    link(url, m) {
      return `https://www.youtube.com/watch?v=${m.id}${m.start ? `&t=${m.start}s` : ''}`;
    },
    allow: 'accelerometer; autoplay; clipboard-write; encrypted-media; fullscreen; gyroscope; picture-in-picture; web-share',
  },

  vimeo: {
    label: 'Vimeo',
    match(url) {
      const host = url.hostname.toLowerCase();
      if (!VIMEO_HOSTS.has(host)) return null;
      let id = null;
      let hash = null;
      if (host === 'player.vimeo.com') {
        const m = /^\/video\/(\d{1,15})\/?$/.exec(url.pathname);
        if (m) {
          id = m[1];
          const h = url.searchParams.get('h');
          if (h && /^[a-z0-9]+$/i.test(h)) hash = h;
        }
      } else {
        const m = /^\/(?:(?:channels\/[^/]+|manage\/videos)\/)?(\d{1,15})(?:\/([a-z0-9]+))?\/?$/i.exec(url.pathname);
        if (m) [, id, hash] = m;
      }
      return id ? { id, hash: hash ?? null } : null;
    },
    embed(url, m) {
      const params = new URLSearchParams({ dnt: '1' });
      if (m.hash) params.set('h', m.hash);
      return `https://player.vimeo.com/video/${m.id}?${params}`;
    },
    link(url, m) {
      return `https://vimeo.com/${m.id}${m.hash ? `/${m.hash}` : ''}`;
    },
    allow: 'autoplay; fullscreen; picture-in-picture',
  },

  calendly: {
    label: 'Calendly',
    match(url) {
      if (!CALENDLY_HOSTS.has(url.hostname.toLowerCase())) return null;
      if (!SLUG_PATH.test(url.pathname)) return null;
      return { path: url.pathname.replace(/\/+$/, '') };
    },
    embed(url, m) {
      return `https://calendly.com${m.path}`;
    },
    link(url, m) {
      return `https://calendly.com${m.path}`;
    },
  },

  'cal-com': {
    label: 'Cal.com',
    match(url) {
      const host = url.hostname.toLowerCase();
      if (!CAL_COM_HOSTS.has(host)) return null;
      if (!SLUG_PATH.test(url.pathname)) return null;
      return { host: host.replace(/^www\./, ''), path: url.pathname.replace(/\/+$/, '') };
    },
    embed(url, m) {
      return `https://${m.host}${m.path}?embed=true`;
    },
    link(url, m) {
      return `https://${m.host}${m.path}`;
    },
  },

  doctolib: {
    label: 'Doctolib',
    match(url) {
      const host = url.hostname.toLowerCase();
      if (!DOCTOLIB_HOSTS.has(host)) return null;
      if (!url.pathname || url.pathname === '/') return null;
      return { href: `https://${host}${url.pathname}${url.search}` };
    },
    embed(url, m) { return m.href; },
    link(url, m) { return m.href; },
  },

  opentable: {
    label: 'OpenTable',
    match(url) {
      const host = url.hostname.toLowerCase();
      if (!OPENTABLE_HOST.test(host)) return null;
      if (url.pathname !== '/widget/reservation/loader' && url.pathname !== '/widget/reservation/canvas') return null;
      const rids = url.searchParams.getAll('rid').flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);
      if (!rids.length || rids.some((r) => !/^\d+$/.test(r))) return null;
      const rawType = (url.searchParams.get('type') ?? '').toLowerCase();
      const type = rawType === 'multi' || rids.length > 1
        ? 'multi'
        : (!rawType || rawType === 'standard' || rawType === 'button' ? 'standard' : null);
      if (!type) return null;
      const rawTheme = (url.searchParams.get('theme') ?? 'standard').toLowerCase();
      const theme = OPENTABLE_THEMES.has(rawTheme) ? rawTheme : 'standard';
      return { host, rids, type, theme };
    },
    embed(url, m) {
      const params = new URLSearchParams();
      for (const rid of m.rids) params.append('rid', rid);
      params.set('type', m.type);
      params.set('theme', m.theme);
      params.set('iframe', 'true');
      return `https://${m.host}/widget/reservation/canvas?${params}`;
    },
    link(url, m) {
      if (m.rids.length === 1 && m.type !== 'multi') return `https://${m.host}/restref/client/?rid=${m.rids[0]}`;
      return this.embed(url, m);
    },
  },
};

// Combines werft's built-in providers with any theme-defined providers (`theme.embeds`).
export function providersOf(custom) {
  if (!custom || typeof custom !== 'object' || Array.isArray(custom)) return { ...EMBED_PROVIDERS };
  const merged = { ...EMBED_PROVIDERS };
  for (const [id, def] of Object.entries(custom)) {
    if (def && typeof def === 'object') merged[id] = def;
  }
  return merged;
}

// Tests `url` (a verified https:// URL object) against a provider's `match` rule (function or RegExp).
// Strips stateful RegExp flags (`g`, `y`) so matching never depends on `lastIndex`.
function matchProvider(provider, url) {
  const { match } = provider;
  if (typeof match === 'function') return match(url);
  if (match instanceof RegExp) return new RegExp(match.source, match.flags.replace(/[gy]/g, '')).exec(url.href);
  return null;
}

// Resolves a single provider + verified https:// URL into validated iframe and link details.
function buildResolved(id, provider, url, matched) {
  const rawSrc = typeof provider.embed === 'function' ? provider.embed(url, matched) : url.href;
  const rawLink = typeof provider.link === 'function' ? provider.link(url, matched) : url.href;
  const rawStored = Object.hasOwn(BUILTIN_STORED_URL, id) && provider === EMBED_PROVIDERS[id]
    ? BUILTIN_STORED_URL[id](url, matched, provider)
    : url.href;
  const src = httpsURL(rawSrc)?.href;
  const link = httpsURL(rawLink)?.href;
  const stored = httpsURL(rawStored)?.href;
  if (!src || !link || !stored) return null;
  return {
    provider: id,
    label: provider.label || id,
    url: stored,
    src,
    link,
    allow: typeof provider.allow === 'string' ? provider.allow : '',
  };
}

// Returns the list of allowed provider ids in order, narrowed by `allowed` when given.
export function allowedProviders(custom, allowed) {
  const providers = providersOf(custom);
  const ids = Array.isArray(allowed) ? allowed.filter((id) => Object.hasOwn(providers, id)) : Object.keys(providers);
  return ids.map((id) => ({ id, label: providers[id].label || id, provider: providers[id] }));
}

// Parses editor input (a link or embed code) against the allowed providers.
// Returns { ok: true, value: { provider, url }, resolved } or
// { ok: false, reason: 'empty'|'https'|'notEmbeddable'|'unsupported', provider? }.
export function parseEmbed(input, custom, allowed) {
  if (typeof input !== 'string' || !input.trim()) return { ok: false, reason: 'empty' };
  const candidates = extractAddresses(input);
  if (!candidates.length) return { ok: false, reason: 'https' };
  const urls = candidates.map(httpsURL).filter(Boolean);
  if (!urls.length) return { ok: false, reason: 'https' };
  const providers = allowedProviders(custom, allowed);
  for (const url of urls) {
    for (const { id, provider } of providers) {
      const matched = matchProvider(provider, url);
      if (!matched) continue;
      const resolved = buildResolved(id, provider, url, matched);
      if (resolved) return { ok: true, value: { provider: id, url: resolved.url }, resolved };
    }
  }
  for (const url of urls) {
    for (const { id, label, provider } of providers) {
      if (provider === EMBED_PROVIDERS[id] && Object.hasOwn(NON_EMBEDDABLE, id) && NON_EMBEDDABLE[id](url)) {
        return { ok: false, reason: 'notEmbeddable', provider: label };
      }
    }
  }
  return { ok: false, reason: 'unsupported' };
}

// Resolves a stored embed value ({ provider, url }) against providers.
// Always re-validates https:// and the provider's rule so tampered JSON cannot bypass restrictions.
export function resolveEmbed(value, custom, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { provider: id, url: rawUrl } = value;
  if (typeof id !== 'string' || typeof rawUrl !== 'string') return null;
  const providers = providersOf(custom);
  if (!Object.hasOwn(providers, id)) return null;
  if (Array.isArray(allowed) && !allowed.includes(id)) return null;
  const url = httpsURL(rawUrl);
  if (!url) return null;
  const matched = matchProvider(providers[id], url);
  if (!matched) return null;
  return buildResolved(id, providers[id], url, matched);
}

// Renders the consent-gated placeholder for `ctx.embed(value, options)`.
// Nothing from the third party is placed in src/href/preconnect attributes until the visitor clicks.
export function embedBox(resolved, url, options = {}) {
  if (!resolved) return raw('');
  const title = options.title || resolved.label;
  const text = options.text ?? `Hier wird ein Inhalt von ${resolved.label} eingebettet. Beim Laden werden Daten an ${resolved.label} übertragen.`;
  const button = options.button ?? `Inhalt von ${resolved.label} laden`;
  const linkLabel = options.link ?? `Bei ${resolved.label} öffnen`;
  const remember = options.remember === false
    ? null
    : (typeof options.remember === 'string' ? options.remember : `Inhalte von ${resolved.label} für diesen Besuch immer laden`);
  const className = ['werft-embed', options.class].filter(Boolean).join(' ');
  return html`<div class="${className}" data-werft-embed data-provider="${resolved.provider}" data-src="${resolved.src}" data-title="${title}"${attr('data-allow', resolved.allow)}${attr('data-remember', !!remember)} role="region" aria-label="${title}">
    <p class="werft-embed-text">${text}</p>
    ${remember ? html`<label class="werft-embed-remember"><input type="checkbox" data-werft-embed-remember> ${remember}</label>` : ''}
    <div class="werft-embed-actions">
      <button type="button" class="werft-embed-button" data-werft-embed-load>${button}</button>
      <a class="werft-embed-link" href="${resolved.link}" rel="noopener noreferrer">${linkLabel}</a>
    </div>
  </div><script src="${url('_werft/embed.js')}" defer></script>`;
}

// The browser half, written to _werft/embed.js: swaps placeholders for verified https:// iframes
// only after visitor consent, optionally remembered per provider in sessionStorage for the visit.
function client() {
  const KEY = 'werft-embed-consent';
  const read = () => {
    try { return new Set(JSON.parse(sessionStorage.getItem(KEY) || '[]')); } catch { return new Set(); }
  };
  const save = (providers) => {
    try { sessionStorage.setItem(KEY, JSON.stringify([...providers])); } catch { /* private or sandboxed */ }
  };
  const safe = (value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
    } catch { return null; }
  };
  const load = (box, focus) => {
    if (box.werftEmbedLoaded) return;
    const src = safe(box.getAttribute('data-src'));
    if (!src) return;
    box.werftEmbedLoaded = true;
    const iframe = document.createElement('iframe');
    iframe.className = 'werft-embed-frame';
    iframe.src = src;
    iframe.title = box.getAttribute('data-title') || '';
    iframe.loading = 'lazy';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    const allow = box.getAttribute('data-allow');
    if (allow) iframe.setAttribute('allow', allow);
    const link = box.querySelector('.werft-embed-link');
    box.classList?.add('werft-embed-loaded');
    box.setAttribute?.('data-werft-embed-loaded', '');
    box.replaceChildren(...(link ? [iframe, link] : [iframe]));
    if (focus) iframe.focus?.();
  };
  const boxes = [...document.querySelectorAll('[data-werft-embed]')];
  const allowed = read();
  for (const box of boxes) {
    if (box.werftEmbed) continue;
    box.werftEmbed = true;
    const provider = box.getAttribute('data-provider') || '';
    if (provider && box.hasAttribute('data-remember') && allowed.has(provider)) {
      load(box, false);
      continue;
    }
    const button = box.querySelector('[data-werft-embed-load]');
    if (!button) continue;
    button.addEventListener('click', () => {
      const remember = box.querySelector('[data-werft-embed-remember]');
      if (provider && remember && remember.checked) {
        const next = read();
        next.add(provider);
        save(next);
        for (const other of document.querySelectorAll('[data-werft-embed]')) {
          if (other !== box && other.getAttribute('data-provider') === provider && other.hasAttribute('data-remember')) load(other, false);
        }
      }
      load(box, true);
    });
  }
}

// ASCII only, so it reads the same whatever charset a host serves it with.
export const EMBED_SCRIPT = `// werft consent embeds (lib/embeds.js)\n(${client})();\n`;
