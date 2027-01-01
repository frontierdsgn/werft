import { test } from 'node:test';
import assert from 'node:assert/strict';
import './admin-imports.js';
import { toolsOf } from '../lib/content.js';

const { editorModules, entryPanels, toolsFor, contextOf } = await import('../admin/modules.js');
const { helpContent } = await import('../admin/help.js');
const { setLocale, t } = await import('../admin/i18n.js');

function setup(options = {}) {
  const calls = [];
  const modules = editorModules({
    views: { theme: (tool) => tool.render }, hasSubmissions: () => true, theme: {}, countMedia: () => 3, countSubmissions: () => 2,
    role: 'editor', can: (kind) => ['content', 'media', 'post'].includes(kind),
    collection: () => true, settingsFile: (name) => name === 'menus',
    postTypes: [{ name: 'events', label: 'Events', singular: 'Event' }, { name: 'news', label: 'News' }],
    taxonomies: [{ name: 'tags', label: 'Tags', singular: 'Tag' }],
    newPage: () => calls.push('page'), newPost: (options) => calls.push(options), newEntry: (kind) => calls.push(kind),
    ...options,
  });
  return { modules, calls };
}

test('the theme supplies the collections, their creation commands and their preview context', () => {
  const { modules, calls } = setup();
  const events = modules.get('post.events');
  assert.equal(events.label, 'Events');
  assert.equal(events.folder, 'events');
  assert.ok(events.preview);
  assert.ok(!modules.get('term.tags').preview);
  events.create();
  modules.get('post.news').create();
  modules.get('term.tags').create();
  assert.deepEqual(calls, [{ type: 'events' }, { type: 'news' }, 'term.tags']);
});

test('the navigation respects roles and the settings a theme opens to editors', () => {
  const visible = (options) => [...setup(options).modules.values()].filter((m) => m.available).map((m) => m.id);
  const editor = visible({ collection: () => false });
  assert.ok(editor.includes('page') && editor.includes('menus') && editor.includes('media'));
  for (const id of ['users', 'settings', 'redirects', 'form']) assert.ok(!editor.includes(id));
  assert.deepEqual(visible({ role: 'contributor', can: (kind) => kind === 'post', settingsFile: () => false }),
    ['post.events', 'post.news', 'account']);
  const admin = visible({ role: 'administrator', can: () => true, settingsFile: () => true });
  for (const id of ['users', 'settings', 'form', 'redirects']) assert.ok(admin.includes(id));
});

test('links to unavailable tools and settings still resolve without granting edits', () => {
  const { modules } = setup({ role: 'contributor', can: () => false, settingsFile: () => false });
  const page = modules.get('page');
  const settings = modules.get('settings');
  const users = modules.get('users');
  assert.equal(page.kind, 'collection');
  assert.equal(settings.kind, 'settings');
  assert.equal(settings.file, 'site');
  assert.equal(users.kind, 'tool');
  for (const module of [page, settings, users]) assert.equal(module.available, false);
});

test('the editor language changes built-in module names and keeps the theme labels', () => {
  setLocale('de');
  assert.equal(setup().modules.get('page').label, 'Seiten');
  setLocale('en');
  assert.equal(setup().modules.get('page').label, 'Pages');
  assert.equal(setup().modules.get('term.tags').label, 'Tags');
  setLocale('de');
});

test('help only suggests creating content and uploading images where those tools are available', () => {
  const titles = (options) => helpContent({}, {}, setup(options).modules).guide.map((item) => item.title);
  const pages = titles({ postTypes: [] });
  assert.ok(pages.includes(t('help.addPage')) && !pages.includes(t('help.addPost')));
  const posts = titles({ role: 'contributor', can: (kind) => kind === 'post' });
  assert.ok(posts.includes(t('help.addPost')) && !posts.includes(t('help.addPage')) && !posts.includes(t('help.changeImage')));
});

test('each field has a single destination, including fields supplied by the theme', () => {
  const { modules } = setup();
  const fields = ['title', 'seo', 'hero', 'sections', 'status', 'publish_date'].map((name) => ({ name }));
  const panels = entryPanels(modules, 'page:index', fields);
  const names = (pane) => panels.filter((p) => p.pane === pane).flatMap((p) => p.fields ?? []).map((f) => f.name);
  assert.deepEqual(names('content'), ['title', 'hero', 'sections']);
  assert.deepEqual(names('settings'), ['status', 'publish_date', 'seo']);
  assert.equal(panels.find((p) => p.id === 'actions').remove, false);
  assert.ok(entryPanels(modules, 'page:contact', []).find((p) => p.id === 'actions').remove);
  const post = entryPanels(modules, 'post.events:concert', []);
  assert.ok(post.some((p) => p.id === 'previewLinks'));
  assert.ok(!post.some((p) => p.id === 'address'));
});

test('the submissions module is offered only on a form that has submissions to show, and opens anyway', () => {
  const { modules } = setup({ hasSubmissions: (entry) => entry === 'form:contact' });
  const offered = (source) => entryPanels(modules, source, []).flatMap((p) => p.tools ?? []).map((tool) => tool.id);
  assert.deepEqual(offered('form:newsletter'), []);
  assert.equal(modules.get('submissions').offered(), false, 'not in the menu');
  assert.equal(modules.get('submissions').available, true, 'its address works');
  assert.deepEqual(offered('form:contact'), ['submissions']);
  assert.deepEqual(offered('page:index'), []);
});

test('a tool\'s source names the entry it was opened from', () => {
  assert.equal(contextOf('submissions:form:contact'), 'form:contact');
  assert.equal(contextOf('tool.checklist:post.news:launch'), 'post.news:launch');
  for (const source of ['submissions', 'form:contact', 'page:index', 'tool.checklist']) assert.equal(contextOf(source), null, source);
});

test('a theme adds a tool of its own: in the menu, on the entries it names, for the roles it names', () => {
  const render = () => {};
  const theme = {
    postTypes: [{ name: 'events', label: 'Events' }], taxonomies: [{ name: 'tags', label: 'Tags' }],
    tools: [{ id: 'checklist', label: 'Checklist', hint: 'What is missing', icon: 'form', relatedTo: ['pages', 'events'], render }],
  };
  const { modules } = setup({ theme });
  const tool = modules.get('tool.checklist');
  assert.deepEqual([tool.kind, tool.label, tool.hint, tool.group, tool.available, tool.render === render], ['tool', 'Checklist', 'What is missing', 'more', true, true]);
  assert.deepEqual(toolsFor(modules, 'page:index').map((m) => m.id), ['tool.checklist']);
  assert.deepEqual(toolsFor(modules, 'post.events:concert').map((m) => m.id), ['tool.checklist']);
  assert.deepEqual(toolsFor(modules, 'post.news:launch').map((m) => m.id), []);
  assert.equal([...modules.keys()].at(-1), 'account', 'the account stays last');
  const author = setup({ theme, role: 'author' }).modules;
  assert.equal(author.get('tool.checklist').available, false, 'administrators and editors, unless the tool names others');
  assert.deepEqual(toolsFor(author, 'post.events:concert'), []);
});

test('a theme can leave optional tool settings undefined and still get the defaults', () => {
  const tool = { id: 'notes', label: 'Notes', render() {}, roles: undefined, group: undefined, relatedTo: undefined };
  const theme = { tools: [tool] };
  const notes = setup({ theme }).modules.get('tool.notes');
  assert.equal(notes.group, 'more');
  assert.equal(notes.available, true);
  assert.deepEqual(notes.relatedTo, []);
  assert.equal(setup({ theme, role: 'contributor' }).modules.get('tool.notes').available, false);
});

test('a mistake in a tool leaves that tool out, says what is wrong and keeps the others', () => {
  const render = () => {};
  const good = { id: 'good', label: 'Good', render };
  const { tools, problems } = toolsOf({ tools: [good, { ...good }, { id: 'Bad Id', label: 'x', render }, { id: 'nolabel', render },
    { id: 'norender', label: 'x' }, { id: 'group', label: 'x', render, group: 'top' }, { id: 'role', label: 'x', render, roles: ['admin'] },
    { id: 'place', label: 'x', render, relatedTo: ['events'] }] });
  assert.deepEqual(tools.map((tool) => tool.id), ['good']);
  assert.equal(problems.length, 7);
  assert.match(problems[0], /^tools\[1\] "good" uses an id twice/);
  assert.match(problems.at(-1), /names "events" in relatedTo/);
  assert.deepEqual(toolsOf({}), { tools: [], problems: [] });
  assert.equal(toolsOf({ tools: {} }).problems.length, 1);
  assert.ok(!setup({ theme: { tools: [{ id: 'norender', label: 'x' }] } }).modules.has('tool.norender'));
});

test('with fixed pages editors get no commands that change more than the sections', () => {
  const theme = { fixedPages: true };
  const { modules } = setup({ theme, postTypes: [], taxonomies: [] });
  assert.ok(modules.get('page').available && !modules.get('page').create);
  for (const id of ['pattern', 'form', 'deleted']) assert.ok(!modules.get(id).available, id);
  const panels = entryPanels(modules, 'page:contact', [{ name: 'sections' }]).map((p) => p.id);
  assert.ok(!panels.includes('actions') && !panels.includes('address'));
  assert.ok(panels.includes('versions'));
  assert.ok(!helpContent({}, {}, modules).guide.map((item) => item.title).includes(t('help.addPage')));
  const admin = setup({ theme, role: 'administrator', can: () => true }).modules;
  assert.ok(admin.get('page').create && admin.get('pattern').available);
});
