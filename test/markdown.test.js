// Text editors write: Markdown with some HTML, and URLs in theme templates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { markdown, inline } from '../lib/markdown.js';
import { html, attr, lines, escape } from '../lib/index.js';

test('Markdown keeps simple HTML and drops anything that could run', () => {
  assert.equal(markdown('<p class="price-rate"><span class="nobr">32 €</span></p>\n\nAb **10**'), '<p class="price-rate"><span class="nobr">32 €</span></p><p>Ab <strong>10</strong></p>');
  assert.equal(markdown('<img src="x.jpg" alt="A" onerror="alert(1)">'), '<img src="x.jpg" alt="A">');
  assert.equal(markdown('<script>alert(1)</script>'), '&lt;script>alert(1)&lt;/script>');
  assert.equal(inline('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)>');
  assert.equal(inline('[a](javascript:alert(1)) <a href="jav&#x61;script:alert(1)">b</a>'), '<a>a</a> <a>b</a>');
  assert.equal(inline('[a](https://example.org/?a=1&b=2) [m](mailto:a@b.de)'), '<a href="https://example.org/?a=1&amp;b=2">a</a> <a href="mailto:a@b.de">m</a>');
});

test('theme templates turn unsafe link targets into #', () => {
  const link = (url) => html`<a href="${url}">x</a>`.value;
  assert.equal(link('kontakt.html#anfrage'), '<a href="kontakt.html#anfrage">x</a>');
  assert.equal(link('https://example.org/'), '<a href="https://example.org/">x</a>');
  assert.equal(link(' JavaScript:alert(1)'), '<a href="#">x</a>');
  assert.equal(attr('src', 'data:text/html,<script>').value, ' src="#"');
  assert.equal(html`<p title="${'javascript:x'}"></p>`.value, '<p title="javascript:x"></p>', 'only URL attributes');
});

test('theme templates escape apostrophes in text and quoted attributes', () => {
  const title = "D'Artagnan";
  const label = "' data-label='example";
  assert.equal(html`<a href='${label}'>Link</a>`.value, "<a href='&#39; data-label=&#39;example'>Link</a>");
  assert.equal(html`<p title="${title}">${title}</p>`.value, '<p title="D&#39;Artagnan">D&#39;Artagnan</p>');
  assert.equal(attr('title', title).value, ' title="D&#39;Artagnan"');
  assert.equal(lines(title).value, 'D&#39;Artagnan');
  assert.equal(escape(title), 'D&#39;Artagnan');
});

test('theme templates check single-quoted URL attributes', () => {
  const link = (url) => html`<a HREF = '${url}'>Link</a>`.value;
  assert.equal(link('javascript:'), "<a HREF = '#'>Link</a>");
  assert.equal(link('/kontakt/'), "<a HREF = '/kontakt/'>Link</a>");
  assert.equal(html`<p title='${'javascript:'}'>Text</p>`.value, "<p title='javascript:'>Text</p>");
});

test('theme templates reject interpolation in unquoted attribute values', () => {
  assert.throws(() => html`<a href=${'/kontakt/'}>Link</a>`, /Quote the href attribute/);
  assert.throws(() => html`<p class=prefix-${'example'}>Text</p>`, /Quote the class attribute/);
  assert.equal(html`<p>Formula: value=${2}</p>`.value, '<p>Formula: value=2</p>');
  assert.equal(html`<p title="value=${2}">Text</p>`.value, '<p title="value=2">Text</p>');
});
