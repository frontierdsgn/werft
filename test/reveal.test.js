// "Abschnitt bearbeiten" and a section clicked on the page (admin/visual-form.js revealItem): the
// section's card opens at the top of the panel, only the panel scrolls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

const libDir = new URL('../lib/', import.meta.url);
registerHooks({
  resolve: (specifier, context, next) => {
    if (specifier === 'werft') return next(new URL('index.js', libDir).href, context);
    if (specifier.startsWith('werft/')) return next(new URL(`${specifier.slice(6)}.js`, libDir).href, context);
    return next(specifier, context);
  },
});
const { revealItem } = await import('../admin/visual-form.js');

// A panel scrolled to 500 px, with the cards of a page's sections at `tops` (their top edges
// relative to the panel's top). Cards have no scrollIntoView: calling it fails the test.
function panel(tops, { open = [] } = {}) {
  const scrolls = [];
  const focused = [];
  const scroller = {
    scrollTop: 500,
    getBoundingClientRect: () => ({ top: 60 }),
    scrollTo(options) { scrolls.push(options); },
    querySelectorAll: (selector) => {
      assert.equal(selector, 'details[data-path]');
      return [outer, ...cards];
    },
  };
  const list = { localName: 'div', children: [], parentElement: null };
  const outer = { localName: 'details', open: false, dataset: {}, parentElement: scroller };
  list.parentElement = outer;
  const cards = tops.map((top, i) => {
    const summary = { focus: (options) => focused.push([i, options]) };
    return {
      localName: 'details',
      open: open.includes(i),
      dataset: { path: JSON.stringify(['sections', i]) },
      parentElement: list,
      getBoundingClientRect: () => ({ top: 60 + top }),
      querySelector: (selector) => (selector === ':scope > summary' ? summary : null),
    };
  });
  list.children.push(...cards);
  return { scroller, cards, outer, scrolls, focused };
}

test('the section opens at the top of the panel, the only one open there, with the keyboard on it', () => {
  const { scroller, cards, outer, scrolls, focused } = panel([-900, -420, 300], { open: [0, 1] });
  const openItems = new Set(['["sections",0]', '["sections",1]']);
  // The card of section 1 is open and taller than the panel, its top scrolled out of view (as
  // when its fields are shown): it comes to the top, not "nearest" (which would not move at all).
  assert.equal(revealItem(scroller, ['sections', 1], openItems, { only: true, focus: true }), cards[1]);
  assert.deepEqual(cards.map((c) => c.open), [false, true, false]);
  assert.equal(outer.open, true);
  assert.deepEqual([...openItems], ['["sections",1]']);
  assert.deepEqual(scrolls, [{ top: 500 - 420 - 12, behavior: 'smooth' }]);
  assert.deepEqual(focused, [[1, { preventScroll: true }]]);
});

test('without "only" the other open sections stay open and the keyboard stays where it is', () => {
  const { scroller, cards, scrolls, focused } = panel([0, 200, 1400], { open: [0] });
  const openItems = new Set(['["sections",0]']);
  revealItem(scroller, ['sections', 2], openItems);
  assert.deepEqual(cards.map((c) => c.open), [true, false, true]);
  assert.deepEqual([...openItems].sort(), ['["sections",0]', '["sections",2]']);
  assert.deepEqual(scrolls, [{ top: 500 + 1400 - 12, behavior: 'smooth' }]);
  assert.deepEqual(focused, []);
});

test('the panel does not scroll past its start, and an entry the form lacks changes nothing', () => {
  const { scroller, scrolls } = panel([-600, 0]);
  revealItem(scroller, ['sections', 0], new Set());
  assert.deepEqual(scrolls, [{ top: 0, behavior: 'smooth' }]);
  assert.equal(revealItem(scroller, ['sections', 7], new Set()), null);
  assert.equal(scrolls.length, 1);
});

test('with reduced motion the panel jumps instead of gliding', (t) => {
  const before = globalThis.matchMedia;
  globalThis.matchMedia = (query) => ({ matches: query === '(prefers-reduced-motion: reduce)' });
  t.after(() => { globalThis.matchMedia = before; });
  const { scroller, scrolls } = panel([300]);
  revealItem(scroller, ['sections', 0], new Set());
  assert.deepEqual(scrolls, [{ top: 500 + 300 - 12, behavior: 'auto' }]);
});
