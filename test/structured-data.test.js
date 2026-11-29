// Structured data (JSON-LD) a theme declares for its post types and blocks, written by ctx.head()
// in one graph with the organization, and what `werft check` reports about it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build, html, fields } from '../lib/index.js';
import { check } from '../lib/check.js';

const memoryStore = (files) => ({
  list: async (dir) => Object.keys(files).filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)).sort(),
  readText: async (path) => { if (!(path in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' }); return files[path]; },
});
const json = (data) => JSON.stringify(data);
const NOW = new Date('2026-06-01T00:00:00Z');
const jsonLd = (text) => JSON.parse(text.match(/<script type="application\/ld\+json">(.*?)<\/script>/)?.[1] ?? 'null');

const faq = {
  label: 'Fragen',
  fields: [fields.list('items', 'Fragen', [fields.string('question', 'Frage'), fields.text('answer', 'Antwort')])],
  render: (section, ctx) => ctx.html`<dl>${section.items.map((i) => ctx.html`<dt>${i.question}</dt><dd>${i.answer}</dd>`)}</dl>`,
  structuredData: (section) => ({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: section.items.map((i) => ({ '@type': 'Question', name: i.question, acceptedAnswer: { '@type': 'Answer', text: i.answer } })),
  }),
};
const text = { label: 'Text', fields: [fields.markdown('body', 'Text')], render: (section, ctx) => ctx.md(section.body) };
const theme = {
  blocks: { faq, text },
  settingsFields: [fields.organization()],
  postTypes: [
    { name: 'news', label: 'Neuigkeiten', singular: 'Neuigkeit', date: 'date', structuredData: 'BlogPosting', url: (post) => `news/${post.slug}.html`, fields: [] },
    {
      name: 'events', label: 'Termine', singular: 'Termin', date: 'date', url: (post) => `termine/${post.slug}.html`, fields: [],
      structuredData: {
        type: 'Event',
        map: (post) => ({ endDate: post.end || undefined, location: post.place ? { '@type': 'Place', name: post.place, address: post.address } : undefined, description: undefined }),
      },
    },
    { name: 'leistungen', label: 'Leistungen', singular: 'Leistung', structuredData: 'Service', url: (post) => `leistungen/${post.slug}.html`, fields: [] },
    { name: 'notes', label: 'Notizen', singular: 'Notiz', url: (post) => `notizen/${post.slug}.html`, fields: [] },
  ],
  renderPage: (page, ctx) => html`<head>${ctx.head()}</head><main>${ctx.blocks(page.sections)}</main>`,
  renderPost: (post, ctx) => html`<head>${ctx.head({ description: post.teaser })}</head><main>${ctx.blocks(post.sections)}</main>`,
};
const files = {
  'content/settings/site.json': json({ title: 'Salon', url: 'https://salon.example/', organization: { type: 'LocalBusiness', city: 'Ort', street: 'Am Fluss 1' } }),
  'content/pages/index.json': json({ title: 'Start', sections: [{ type: 'text', body: 'Hallo' }] }),
  'content/pages/fragen.json': json({ title: 'Fragen', sections: [
    { type: 'faq', items: [{ question: 'Parken?', answer: 'Im Hof </script>' }] },
    { type: 'text', body: 'Mehr' },
    { type: 'pattern', pattern: 'mehr-fragen' },
    { type: 'faq', unpublish_date: '2026-05-01T00:00:00Z', items: [{ question: 'Alt?', answer: 'Abgelaufen' }] },
  ] }),
  'content/pages/kontakt.json': json({ title: 'Kontakt', sections: [{ type: 'text', body: 'Schreiben Sie uns' }] }),
  'content/patterns/mehr-fragen.json': json({ title: 'Mehr Fragen', sections: [{ type: 'faq', items: [{ question: 'Hunde?', answer: 'Gern.' }] }] }),
  'content/news/neu.json': json({ title: 'Neu', teaser: 'Ab Juni', date: '14.11.2026', image: { src: 'assets/img/neu.jpg', alt: 'Neu' } }),
  'content/events/fest.json': json({ title: 'Sommerfest', teaser: 'Mit Musik', date: '2026-03-14', end: '2026-03-15', place: 'Hof', address: 'Am Fluss 1, Ort' }),
  'content/events/ohne-ort.json': json({ title: 'Lesung', date: '2026-07-01' }),
  'content/leistungen/schnitt.json': json({ title: 'Haarschnitt', teaser: 'Waschen, schneiden, föhnen' }),
  'content/notes/x.json': json({ title: 'Notiz' }),
};
const built = async (t = theme, f = files, now = NOW) => {
  const result = await build({ site: { mediaDirs: ['assets/img'] }, theme: t, store: memoryStore(f), now });
  return Object.fromEntries(result.files.map((file) => [file.path, file.text]));
};
const ORG = { '@type': 'LocalBusiness', '@id': 'https://salon.example/#organization', name: 'Salon', url: 'https://salon.example/', address: { '@type': 'PostalAddress', streetAddress: 'Am Fluss 1', addressLocality: 'Ort' } };

test('a post type declares its schema.org type; werft maps the post and the theme adds the rest', async () => {
  const out = await built();
  assert.deepEqual(jsonLd(out['news/neu/index.html']), { '@context': 'https://schema.org', '@graph': [ORG, {
    '@type': 'BlogPosting', headline: 'Neu', url: 'https://salon.example/news/neu/', description: 'Ab Juni', image: 'https://salon.example/assets/img/neu.jpg',
    datePublished: '2026-11-14', publisher: { '@id': 'https://salon.example/#organization' },
  }] });
  assert.deepEqual(jsonLd(out['termine/fest/index.html'])['@graph'][1], {
    '@type': 'Event', name: 'Sommerfest', url: 'https://salon.example/termine/fest/', startDate: '2026-03-14', endDate: '2026-03-15',
    location: { '@type': 'Place', name: 'Hof', address: 'Am Fluss 1, Ort' },
  }, 'map() adds and removes properties; a past event stays as it is');
  assert.deepEqual(jsonLd(out['termine/ohne-ort/index.html'])['@graph'][1], { '@type': 'Event', name: 'Lesung', url: 'https://salon.example/termine/ohne-ort/', startDate: '2026-07-01' },
    'nothing invented: an event without a place has no location');
  assert.deepEqual(jsonLd(out['leistungen/schnitt/index.html'])['@graph'][1], {
    '@type': 'Service', name: 'Haarschnitt', url: 'https://salon.example/leistungen/schnitt/', description: 'Waschen, schneiden, föhnen', provider: { '@id': 'https://salon.example/#organization' },
  });
  assert.equal(jsonLd(out['notizen/x/index.html']), null, 'a post type without structuredData writes none');
  // An event's start is never the date it was published; without the site address there are no
  // addresses and no organization to refer to.
  const plain = { ...theme, settingsFields: [], postTypes: [{ ...theme.postTypes[1], date: undefined, structuredData: 'Event' }] };
  const bare = await built(plain, { ...files, 'content/settings/site.json': json({ title: 'Salon' }), 'content/events/fest.json': json({ title: 'Fest', publish_date: '2026-03-01T10:00:00.000Z' }) });
  assert.deepEqual(jsonLd(bare['termine/fest/index.html']), { '@context': 'https://schema.org', '@type': 'Event', name: 'Fest' });
  assert.equal((await built(theme, files, new Date('2027-01-01T00:00:00Z')))['termine/fest/index.html'], out['termine/fest/index.html'], 'the day of the build changes nothing');
});

test('blocks add JSON-LD to their page in one graph with the organization; FAQPage nodes become one', async () => {
  const out = await built();
  assert.deepEqual(jsonLd(out['fragen/index.html']), { '@context': 'https://schema.org', '@graph': [ORG, {
    '@type': 'FAQPage',
    mainEntity: [
      { '@type': 'Question', name: 'Parken?', acceptedAnswer: { '@type': 'Answer', text: 'Im Hof </script>' } },
      { '@type': 'Question', name: 'Hunde?', acceptedAnswer: { '@type': 'Answer', text: 'Gern.' } },
    ],
  }] }, 'the pattern\'s questions join; the expired section\'s are left out');
  assert.doesNotMatch(out['fragen/index.html'].match(/ld\+json">(.*?)<\/script>/)[1], /<\//, 'no text ends the script early');
  // An expired pattern's questions are left out, as ctx.blocks() leaves out the pattern.
  const expired = await built(theme, { ...files, 'content/patterns/mehr-fragen.json': json({ ...JSON.parse(files['content/patterns/mehr-fragen.json']), unpublish_date: '2026-05-01T00:00:00Z' }) });
  assert.doesNotMatch(expired['fragen/index.html'], /Hunde\?/);
  assert.deepEqual(jsonLd(expired['fragen/index.html'])['@graph'][1].mainEntity.map((q) => q.name), ['Parken?']);
  // Pages without such content stay as they were: the home page with only the organization, the
  // others without JSON-LD, the same as for a theme that declares no structured data.
  const without = await built({ ...theme, blocks: { faq: { ...faq, structuredData: undefined }, text }, postTypes: theme.postTypes.map((t) => ({ ...t, structuredData: undefined })) });
  for (const path of ['index.html', 'kontakt/index.html', 'notizen/x/index.html']) assert.equal(out[path], without[path], path);
  assert.deepEqual(jsonLd(out['index.html']), { '@context': 'https://schema.org', ...ORG });
  assert.equal(jsonLd(out['kontakt/index.html']), null);
});

test('werft check warns about JSON-LD that lacks what Google requires', async () => {
  const out = await built();
  const result = check({ files: Object.entries(out).map(([path, t]) => ({ path, size: t.length, text: t })) });
  assert.deepEqual(result.findings.filter((f) => f.rule === 'structured-data').map((f) => `${f.file}:${f.line} ${f.severity} ${f.message}`), [
    'termine/ohne-ort/index.html:1 warning the Event "Lesung" has no location, which Google requires',
  ]);
  const page = (data) => `<script type="application/ld+json">${typeof data === 'string' ? data : JSON.stringify(data)}</script>`;
  const findings = check({ files: [
    { path: 'a.html', text: page({ '@context': 'https://schema.org', '@graph': [{ '@type': 'Event', location: 'Hof' }, { '@type': 'FAQPage', mainEntity: [{ '@type': 'Question', name: 'Wann?' }] }] }) },
    { path: 'b.html', text: page('{ "@type": "Event", ') },
    { path: 'c.html', text: page({ '@type': 'FAQPage' }) + page({ '@type': 'Event', name: 'Online', startDate: '2026-01-01', location: { '@type': 'VirtualLocation', url: 'https://x.example/' } }) },
  ].map((f) => ({ ...f, size: f.text.length })), site: { check: { rules: { 'structured-data': 'error' } } } }).findings.filter((f) => f.rule === 'structured-data');
  assert.deepEqual(findings.map((f) => `${f.file} ${f.severity} ${f.message}`), [
    'a.html error an Event has no name, startDate, which Google requires',
    'a.html error an Event needs as location a Place with an address or a VirtualLocation with a url',
    'a.html error question 1 of an FAQPage needs a name and an acceptedAnswer with text, which Google requires',
    'b.html error the JSON-LD is not valid JSON',
    'c.html error an FAQPage has no questions (mainEntity), which Google requires',
  ]);
});
