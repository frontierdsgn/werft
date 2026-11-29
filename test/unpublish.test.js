// Hiding entries, patterns and single sections after an optional "Ausblenden am" (`unpublish_date`):
// predicates, static build, schema, preview links, duplication, search and gateway/Cloudflare tick.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, createContext, isPublic, isScheduled, isExpired, fields } from '../lib/index.js';
import { schema } from '../lib/schema.js';
import { createGateway } from '../gateway/core.js';
import { githubStorage } from '../gateway/storage/github.js';
import { hashPassword, serializeUsers } from '../gateway/auth.js';
import { pagesFunction } from '../adapters/cloudflare.js';
import { duplicatePage } from '../admin/duplicate.js';
import { textsOf } from '../admin/search.js';
import { fakeGitHub } from './fake-github.js';

const ORIGIN = 'https://site.test';
const json = (v) => JSON.stringify(v);
const memoryStore = (files) => ({
  list: async (dir) => Object.keys(files).filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)),
  readText: async (path) => { if (!(path in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files[path]; },
});

test('isExpired, isPublic and isScheduled handle unpublish_date on entries, drafts and sections', () => {
  const now = new Date('2026-06-15T12:00:00Z');
  const active = { status: 'published', unpublish_date: '2026-06-20T00:00:00Z' };
  const expired = { status: 'published', unpublish_date: '2026-06-15T12:00:00Z' };
  const scheduled = { status: 'published', publish_date: '2026-06-16T00:00:00Z', unpublish_date: '2026-06-20T00:00:00Z' };
  const expiredBeforePublish = { status: 'published', publish_date: '2026-06-20T00:00:00Z', unpublish_date: '2026-06-10T00:00:00Z' };
  const draft = { status: 'draft', unpublish_date: '2026-06-01T00:00:00Z' };
  const section = { type: 'notice', unpublish_date: '2026-06-01T00:00:00Z' };
  const sectionWithStatus = { type: 'job', status: 'offen', unpublish_date: '2026-06-01T00:00:00Z' };

  assert.deepEqual([isPublic(active, now), isScheduled(active, now), isExpired(active, now)], [true, false, false]);
  assert.deepEqual([isPublic(expired, now), isScheduled(expired, now), isExpired(expired, now)], [false, false, true]);
  assert.deepEqual([isPublic(scheduled, now), isScheduled(scheduled, now), isExpired(scheduled, now)], [false, true, false]);
  assert.deepEqual([isPublic(expiredBeforePublish, now), isScheduled(expiredBeforePublish, now), isExpired(expiredBeforePublish, now)], [false, false, true]);
  assert.deepEqual([isPublic(draft, now), isScheduled(draft, now)], [false, false], 'drafts stay non-public and unscheduled');
  assert.equal(isExpired(section, now), true, 'sections without status expire');
  assert.equal(isExpired(sectionWithStatus, now), true, 'blocks with their own status field still expire');
  assert.equal(isExpired({ type: 'notice', unpublish_date: '2026-06-20T00:00:00Z' }, now), false);
});

test('the build hides expired pages, posts, patterns and single sections, and records next_unpublish', async () => {
  const theme = {
    search: true,
    blocks: {
      text: { label: 'Text', fields: [fields.string('body', 'Text')], render: (s, ctx) => ctx.html`<p>${s.body}</p>` },
      banner: { label: 'Hinweis', fields: [fields.string('body', 'Text')], render: (s, ctx) => ctx.html`<aside>${s.body}</aside>` },
    },
    postType: { name: 'events', label: 'Termine', singular: 'Termin', url: (p) => `termine/${p.slug}.html`, fields: [fields.string('title', 'Titel'), fields.terms('kategorien', 'Kategorien')] },
    taxonomies: [{ name: 'kategorien', label: 'Kategorien', singular: 'Kategorie' }],
    renderPage: (page, ctx) => ctx.html`<!doctype html><html lang="${ctx.lang}" data-banner="${ctx.uses('banner') ? 'yes' : 'no'}"><head>${ctx.head()}</head><body><main>${ctx.blocks(page.sections)}${ctx.posts().map((p) => ctx.html`<li>${p.title}</li>`)}</main></body></html>`,
    renderPost: (post, ctx) => ctx.html`<!doctype html><html><head>${ctx.head()}</head><body><main><h1>${post.title}</h1></main></body></html>`,
    renderTerm: (term, ctx) => ctx.html`<!doctype html><html><body><h1>${term.title}</h1>${term.posts.map((p) => ctx.html`<p>${p.title}</p>`)}</body></html>`,
  };
  const files = {
    'content/settings/site.json': json({ title: 'Site', url: 'https://site.test/' }),
    'content/pages/index.json': json({
      title: 'Start', status: 'published',
      sections: [
        { type: 'text', body: 'Immer da' },
        { type: 'banner', status: 'offen', body: 'Urlaubshinweis', unpublish_date: '2026-06-10T00:00:00Z' },
        { type: 'pattern', pattern: 'saison' },
        { type: 'pattern', pattern: 'dauer', unpublish_date: '2026-06-12T00:00:00Z' },
      ],
    }),
    'content/pages/angebot.json': json({ title: 'Sommerangebot', status: 'published', unpublish_date: '2026-06-15T00:00:00Z', sections: [{ type: 'text', body: 'Nur im Juni' }] }),
    'content/pages/kontakt.json': json({ title: 'Kontakt', status: 'published', sections: [{ type: 'pattern', pattern: 'dauer' }] }),
    'content/patterns/saison.json': json({ title: 'Saison', unpublish_date: '2026-06-11T00:00:00Z', sections: [{ type: 'text', body: 'Saisonmuster' }] }),
    'content/patterns/dauer.json': json({
      title: 'Dauer',
      sections: [
        { type: 'text', body: 'Bleibt im Muster' },
        { type: 'text', body: 'Läuft im Muster ab', unpublish_date: '2026-06-09T00:00:00Z' },
      ],
    }),
    'content/events/fest.json': json({ title: 'Sommerfest', status: 'published', unpublish_date: '2026-06-14T00:00:00Z', kategorien: ['feste'] }),
    'content/events/immer.json': json({ title: 'Stammtisch', status: 'published' }),
    'content/kategorien/feste.json': json({ title: 'Feste' }),
  };

  const run = async (iso) => {
    const res = await build({ site: {}, theme, store: memoryStore(files), media: {}, now: new Date(iso) });
    return { ...res, map: Object.fromEntries(res.files.map((f) => [f.path, f.text])) };
  };

  // Before any expiry date: everything is present and next_unpublish points to the earliest one.
  const before = await run('2026-06-01T00:00:00Z');
  assert.match(before.map['index.html'], /data-banner="yes"/);
  assert.match(before.map['index.html'], /Urlaubshinweis/);
  assert.match(before.map['index.html'], /Saisonmuster/);
  assert.match(before.map['index.html'], /Bleibt im Muster/);
  assert.match(before.map['index.html'], /Läuft im Muster ab/);
  assert.match(before.map['index.html'], /<li>Sommerfest<\/li>/);
  assert.ok(before.map['angebot/index.html'], 'page exists before unpublish_date');
  assert.ok(before.map['termine/fest/index.html'], 'post page exists before unpublish_date');
  assert.ok(before.map['kategorien/feste/index.html'], 'term page exists while its post is public');
  assert.match(before.map['sitemap.xml'], /angebot\//);
  assert.match(before.map['feed.xml'], /Sommerfest/);
  assert.match(before.map['_werft/search/de.json'], /Sommerangebot/);
  assert.equal(JSON.parse(before.map['_werft/build.json']).next_unpublish, '2026-06-09T00:00:00.000Z');
  assert.equal(before.schedule.next_unpublish, '2026-06-09T00:00:00.000Z');

  // After all expiry dates: expired page, post, pattern and sections are gone.
  const after = await run('2026-06-20T00:00:00Z');
  assert.match(after.map['index.html'], /data-banner="no"/, 'ctx.uses skips expired sections');
  assert.match(after.map['index.html'], /Immer da/);
  assert.doesNotMatch(after.map['index.html'], /Urlaubshinweis/, 'expired section omitted');
  assert.doesNotMatch(after.map['index.html'], /Saisonmuster/, 'expired pattern omitted');
  assert.doesNotMatch(after.map['index.html'], /Bleibt im Muster/, 'expired pattern-reference section omitted on this page');
  assert.match(after.map['kontakt/index.html'], /Bleibt im Muster/, 'other page using the same pattern keeps non-expired sections');
  assert.doesNotMatch(after.map['kontakt/index.html'], /Läuft im Muster ab/, 'expired section inside pattern omitted');
  assert.doesNotMatch(after.map['index.html'], /Sommerfest/, 'expired post gone from ctx.posts()');
  assert.match(after.map['index.html'], /<li>Stammtisch<\/li>/);
  assert.equal(after.map['angebot/index.html'], undefined, 'expired page not built');
  assert.equal(after.map['termine/fest/index.html'], undefined, 'expired post page not built');
  assert.equal(after.map['kategorien/feste/index.html'], undefined, 'term page gone when its only post expired');
  assert.doesNotMatch(after.map['sitemap.xml'], /angebot\/|termine\/fest/);
  assert.doesNotMatch(after.map['feed.xml'], /Sommerfest/);
  assert.doesNotMatch(after.map['_werft/search/de.json'], /Sommerangebot|Sommerfest/);
  assert.equal(JSON.parse(after.map['_werft/build.json']).next_unpublish, undefined, 'no upcoming unpublish_date left');

  // In preview mode, expired sections and patterns still render so editors can see and edit them.
  const previewCtx = createContext({ site: {}, theme, content: after.content, now: new Date('2026-06-20T00:00:00Z'), preview: true });
  const index = after.content.pages.find((p) => p.slug === 'index');
  const html = theme.renderPage(index, previewCtx.for(index)).value;
  assert.match(html, /Urlaubshinweis/);
  assert.match(html, /Saisonmuster/);
});

test('the schema adds Ausblenden am (unpublish_date) to pages, posts, patterns and sections', () => {
  assert.ok(fields.status().some((f) => f.name === 'unpublish_date'), 'fields.status() carries unpublish_date');
  assert.equal('unpublishDate' in fields, false, 'no extra public helper on fields');
  const theme = {
    blocks: {
      hero: { label: 'Kopfbereich', fields: [fields.string('heading', 'Überschrift')] },
    },
    postType: { name: 'events', label: 'Termine', singular: 'Termin', fields: [fields.string('title', 'Titel')] },
  };
  const { collections } = schema({ site: { name: 'S' }, theme });
  const fieldNames = (name) => collections.find((c) => c.name === name).fields.map((f) => f.name);
  assert.ok(fieldNames('pages').includes('unpublish_date'));
  assert.ok(fieldNames('events').includes('unpublish_date'));
  assert.ok(fieldNames('patterns').includes('unpublish_date'));
  const types = collections.find((c) => c.name === 'pages').fields.find((f) => f.name === 'sections').types;
  assert.ok(types.find((t) => t.name === 'hero').fields.some((f) => f.name === 'unpublish_date'));
  assert.ok(types.find((t) => t.name === 'pattern').fields.some((f) => f.name === 'unpublish_date'));
});

test('tick rebuilds when an entry, pattern, section or translation passes its unpublish_date', async () => {
  const hub = fakeGitHub();
  const users = [{ email: 'admin@test', name: 'Ada', role: 'administrator', password: await hashPassword('admin-password', 1000) }];
  let clock = Date.parse('2026-06-01T00:00:00Z');
  let builtAt = '2026-06-01T00:00:00Z';
  const ticks = [];
  hub.seed({
    '.werft/users.json': serializeUsers(users),
    'content/pages/index.json': json({
      title: 'Start', status: 'published',
      sections: [{ type: 'notice', body: 'Ferien', unpublish_date: '2026-06-02T10:00:00Z' }],
    }),
    'content/pages/entwurf.json': json({ title: 'Entwurf', status: 'draft', unpublish_date: '2026-05-01T00:00:00Z', sections: [{ type: 'notice', unpublish_date: '2026-06-02T09:00:00Z' }] }),
    'content/pages/never.json': json({ title: 'Never', status: 'published', publish_date: '2026-06-10T00:00:00Z', unpublish_date: '2026-06-05T00:00:00Z' }),
    'content/events/angebot.json': json({ title: 'Angebot', status: 'published', unpublish_date: '2026-06-03T10:00:00Z' }),
    'content/patterns/hinweis.json': json({ title: 'Hinweis', unpublish_date: '2026-06-04T10:00:00Z', sections: [] }),
    'content/en/pages/offer.json': json({ title: 'Offer', status: 'published', unpublish_date: '2026-06-05T10:00:00Z' }),
  });
  const gateway = createGateway({
    storage: githubStorage({ owner: hub.owner, repo: hub.repo, token: 't', api: hub.api, fetch: hub.fetch }),
    secret: 'x'.repeat(32),
    tickKey: 'tick-secret',
    site: { name: 'T', contentDir: 'content', postType: 'events', languages: ['de', 'en'] },
    now: () => clock,
    lastBuild: () => builtAt,
    onTick: ({ due }) => { ticks.push(due); },
  });
  const tick = async () => (await gateway(new Request(`${ORIGIN}/api/werft/tick?key=tick-secret`))).json();

  // Before any unpublish_date: nothing due, next_unpublish names the earliest (the section on index).
  let res = await tick();
  assert.deepEqual([res.rebuilt, res.due, res.next_unpublish], [false, [], '2026-06-02T10:00:00Z']);

  // The section on index expires.
  clock = Date.parse('2026-06-02T10:01:00Z');
  res = await tick();
  assert.deepEqual([res.rebuilt, res.due, res.next_unpublish], [true, ['index'], '2026-06-03T10:00:00Z']);
  assert.deepEqual(ticks.at(-1), ['index']);
  // Repeated call before rebuild completes stays pending.
  res = await tick();
  assert.deepEqual([res.rebuilt, res.pending, ticks.length], [false, true, 1]);

  // After the rebuild completes, tick sees nothing due.
  builtAt = '2026-06-02T10:02:00Z';
  assert.deepEqual((await tick()).due, []);

  // The post expires.
  clock = Date.parse('2026-06-03T10:01:00Z');
  res = await tick();
  assert.deepEqual([res.rebuilt, res.due, res.next_unpublish], [true, ['angebot'], '2026-06-04T10:00:00Z']);
  builtAt = '2026-06-03T10:02:00Z';

  // The pattern expires.
  clock = Date.parse('2026-06-04T10:01:00Z');
  res = await tick();
  assert.deepEqual([res.rebuilt, res.due, res.next_unpublish], [true, ['hinweis'], '2026-06-05T10:00:00Z']);
  builtAt = '2026-06-04T10:02:00Z';

  // The translated page expires; never.json (unpublish_date <= publish_date) and draft never fire.
  clock = Date.parse('2026-06-05T10:01:00Z');
  res = await tick();
  assert.deepEqual([res.rebuilt, res.due, res.next_unpublish], [true, ['offer'], null]);
});

test('Cloudflare adapter triggers deploy when an unpublish_date passes', async () => {
  const hub = fakeGitHub();
  hub.seed({
    '.werft/users.json': serializeUsers([]),
    'content/pages/index.json': json({ title: 'Start', status: 'published', sections: [{ type: 'notice', unpublish_date: '2020-01-02T00:00:00Z' }] }),
  });
  const hooks = [];
  const fn = pagesFunction({
    site: { name: 'T', contentDir: 'content' },
    theme: { blocks: {} },
    fetch: (url, init) => (new URL(url).host === 'hook.test' ? (hooks.push(url), Promise.resolve(new Response('ok'))) : hub.fetch(url, init)),
  });
  const env = {
    WERFT_SECRET: 's'.repeat(32), GITHUB_TOKEN: 't', WERFT_REPO: `${hub.owner}/${hub.repo}`, WERFT_GITHUB_API: hub.api,
    WERFT_TICK_KEY: 'k'.repeat(32), WERFT_DEPLOY_HOOK: 'https://hook.test/build',
    ASSETS: { fetch: async (u) => (new URL(u).pathname === '/_werft/build.json' ? Response.json({ built_at: '2020-01-01T00:00:00Z' }) : new Response('', { status: 404 })) },
  };
  const res = await fn({ request: new Request(`https://site.test/api/werft/tick?key=${'k'.repeat(32)}`), env });
  const data = await res.json();
  assert.deepEqual([data.rebuilt, data.due, hooks.length], [true, ['index'], 1]);
});

test('preview links still show an expired entry, duplicatePage drops unpublish_date, and search skips it', async () => {
  const hub = fakeGitHub();
  const users = [{ email: 'ed@test', name: 'Ed', role: 'editor', password: await hashPassword('editor-password', 1000) }];
  hub.seed({
    '.werft/users.json': serializeUsers(users),
    'content/pages/alt.json': json({ title: 'Alte Aktion', status: 'published', unpublish_date: '2026-01-01T00:00:00Z' }),
    'content/settings/site.json': json({ title: 'T' }),
  });
  const theme = { blocks: {}, renderPage: (page, ctx) => ctx.html`<html><head></head><body><h1>${page.title}</h1></body></html>` };
  const gateway = createGateway({
    storage: githubStorage({ owner: hub.owner, repo: hub.repo, token: 't', api: hub.api, fetch: hub.fetch }),
    secret: 'x'.repeat(32),
    now: () => Date.parse('2026-06-01T00:00:00Z'),
    site: { name: 'T', contentDir: 'content' },
    render: { site: { name: 'T', contentDir: 'content' }, theme },
  });
  const token = (await (await gateway(new Request(`${ORIGIN}/api/werft/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: json({ email: 'ed@test', password: 'editor-password' }) }))).json()).access_token;
  const [link] = (await (await gateway(new Request(`${ORIGIN}/api/werft/previews`, { method: 'POST', headers: { authorization: `token ${token}`, 'content-type': 'application/json' }, body: json({ path: 'content/pages/alt.json' }) }))).json()).previews;
  const page = await gateway(new Request(`${ORIGIN}${link.url}`));
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<h1>Alte Aktion<\/h1>/);

  const copy = duplicatePage({ title: 'Aktion', status: 'published', publish_date: '2026-05-01T00:00:00Z', unpublish_date: '2026-06-01T00:00:00Z' }, 'Neu');
  assert.equal('unpublish_date' in copy, false);
  assert.deepEqual(textsOf({ title: 'Aktion', unpublish_date: '2026-06-01T00:00:00Z' }), ['Aktion']);
});
