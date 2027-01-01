// The content panel: one entry at a time as a plain form with a short explanation of what it is and
// what each part does, its visibility, its earlier versions; and the sheets without a page (the
// image library, submissions, users, the account). Changes go into the editor's unsaved changes
// like those made on the page; "Speichern" stores both.
import { isImage, mediaAccept } from 'werft/media';
import { buildForm, revealField, revealItem } from './visual-form.js';
import { versionDiff, diffHTML } from './diff.js';
import { setupTwoFactor, recoveryCodes } from './two-factor.js';
import { t, locale, intlLocale, fieldText, LOCALES, browserLocale } from './i18n.js';
import { entryPanels } from './modules.js';
import { icon } from './icons.js';
import { csv } from './csv.js';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
};
const dateTime = (iso) => new Date(iso).toLocaleString(intlLocale(), { dateStyle: 'long', timeStyle: 'short' });

const statusHelp = (status) => ({
  draft: t('status.draftHelp'),
  pending: t('status.pendingHelp'),
  published: t('status.publishedHelp'),
})[status];
// A role's name; one the admin does not know by the gateway's label.
const roleName = (role, roles = {}) => ({
  administrator: t('role.administrator'),
  editor: t('role.editor'),
  author: t('role.author'),
  contributor: t('role.contributor'),
})[role] ?? roles[role]?.label ?? role;
const roleHelp = (role) => ({
  administrator: t('role.administratorHelp'),
  editor: t('role.editorHelp'),
  author: t('role.authorHelp'),
  contributor: t('role.contributorHelp'),
})[role];

// Which list entries are open, per entry, while the editor is open.
const openByEntry = new Map();

export function head(kind, title, lead, note) {
  return el('header', { className: 've-form-head' },
    el('p', { className: 've-kind' }, kind),
    el('h1', {}, title),
    lead ? el('p', { className: 've-lead' }, lead) : null,
    note ? el('p', { className: 've-note' }, note) : null);
}
export const card = (title, lead, ...children) => el('section', { className: 've-card' }, title ? el('h2', {}, title) : null, lead ? el('p', { className: 've-hint' }, lead) : null, ...children);

// One entry (page, post, pattern, form) or settings file. Returns { reveal(path) }, which opens and
// shows a list entry, e.g. the section clicked in the preview.
export function formView(app, root) {
  const source = app.selection;
  const data = app.dataOf(source);
  const [full, slug] = source.split(':');
  const module = app.modules.get(full);
  const { kind, title } = app.describe(source);
  if (!app.canEditEntry(source)) {
    root.replaceChildren(el('div', { className: 've-form-page' }, head(kind, title, t('entry.readOnly'))));
    return { reveal() {} };
  }
  const from = !data && app.translatableFrom(source);
  if (from) {
    // A page of another language, not translated into the editor's language yet.
    root.replaceChildren(el('div', { className: 've-form-page' }, head(kind, title, app.mayCreate(source) ? t('translate.lead', { language: app.languageName(from) }) : t('translate.adminsOnly', { language: app.languageName(from) })),
      app.mayCreate(source) && card(null, null, el('div', { className: 've-actions-row' }, app.button(t('translate'), null, () => app.translate(slug), 've-primary')))));
    return { reveal() {} };
  }
  if (!data) {
    root.replaceChildren(el('div', { className: 've-form-page' }, head(kind, title, t('entry.deleted'))));
    return { reveal() {} };
  }
  const fields = app.topFields(source) ?? [];
  if (!openByEntry.has(source)) openByEntry.set(source, new Set());

  // Undo steps: everything typed into one field is one step, each button press another.
  let last = app.snapshot();
  let started = false;
  const ctx = {
    ...app.formContext(() => {
      if (!started) { app.pushUndo(last); started = true; }
      app.changed();
      page.querySelector('.ve-form-head h1').textContent = app.describe(source).title;
    }, source),
    openItems: openByEntry.get(source),
    showErrors: app.showErrorsFor(source),
    radios: true,
    // Every removal asks first; the message after it offers to take it back.
    confirmRemove: async (label) => {
      const yes = await app.confirmDialog(t('remove.title'), t('remove.text', { label }), t('remove'));
      if (yes) setTimeout(() => app.toast(t('removed', { label }), false, true, { label: t('undo'), run: app.undo }));
      return yes;
    },
  };
  const page = el('div', { className: 've-form-page' });
  page.addEventListener('focusin', (event) => { if (event.target.closest('input, textarea, select, [contenteditable]')) { last = app.snapshot(); started = false; } });
  page.addEventListener('click', (event) => { if (event.target.closest('button')) { last = app.snapshot(); started = false; } }, true);
  // A section opened here is selected on the page too.
  page.addEventListener('click', (event) => {
    const summary = event.target.closest('summary');
    const path = summary?.parentElement?.dataset.path;
    if (!path || event.target.closest('button')) return;
    const [list, index, more] = JSON.parse(path);
    if (list === 'sections' && more === undefined) setTimeout(() => { if (summary.parentElement.open) app.showSection(index); });
  });

  const panels = entryPanels(app.modules, source, fields);
  const header = head(kind, title, module.lead, app.sharedNote(source));
  const content = el('div', { className: 've-entry-content' }, header);
  const settings = el('div', { className: 've-entry-settings' });
  const render = {
    fields: ({ fields }) => card(null, null, buildForm(fields, data, ctx)),
    sections: ({ fields }) => card(t('sections'), null, buildForm(fields, data, ctx)),
    tools: ({ tools }) => el('div', { className: 've-actions-row ve-entry-tools' }, ...tools.map((tool) => {
      const open = app.button(tool.label, null, () => app.open(`${tool.id}:${source}`));
      open.prepend(icon(tool.icon));
      return open;
    })),
    visibility: ({ fields }) => visibilityPanel(fields, data, ctx, () => { last = app.snapshot(); started = false; }),
    address: () => card(null, null, app.addressCard(slug)),
    seo: ({ fields }) => buildForm(fields, data, ctx),
    versions: () => versions(app, source),
    previewLinks: () => previewLinks(app, source),
    actions: ({ duplicate, remove }) => card(null, null, el('div', { className: 've-actions-row' },
      duplicate && app.button(t('page.duplicateMore'), null, () => app.duplicate(slug)),
      remove && app.button(t('delete.kindMore', { kind }), null, () => app.removeEntry(source), 've-tool ve-danger'))),
  };
  for (const panel of panels) {
    const target = panel.pane === 'settings' ? settings : content;
    target.append(render[panel.id](panel));
  }
  const split = module.preview;
  const showField = ([name]) => {
    const owner = panels.find((p) => p.fields?.some((field) => field.name === name));
    if (split && owner) app.selectPane(owner.pane);
  };
  if (split) header.classList.add('ve-entry-head');
  page.append(content, settings);
  root.replaceChildren(page);

  let flashed = null;
  return {
    split,
    sectionOpen(index) {
      return openByEntry.get(source).has(JSON.stringify(['sections', index]));
    },
    showPane(pane) {
      if (!split) return;
      content.hidden = pane === 'settings';
      settings.hidden = !content.hidden;
    },
    // Opens a list entry, e.g. the section clicked on the page, at the top of the panel and lights
    // it up briefly. options: { only, focus } of revealItem.
    reveal(path, options) {
      showField(path);
      const item = revealItem(root, path, openByEntry.get(source), options);
      if (!item) return;
      item.classList.remove('ve-flash');
      void item.offsetWidth;
      item.classList.add('ve-flash');
      clearTimeout(flashed);
      flashed = setTimeout(() => item.classList.remove('ve-flash'), 1600);
    },
    // Marks the section selected on the page (null: none).
    select(index) {
      const key = index == null ? null : JSON.stringify(['sections', index]);
      for (const item of page.querySelectorAll('[data-path^=\'["sections",\']')) item.classList.toggle('ve-selected', item.dataset.path === key);
    },
    revealField(fieldPath) {
      showField(fieldPath);
      return revealField(page, fieldPath, openByEntry.get(source));
    },
  };
}

function visibilityPanel(fields, data, ctx, beforeChange) {
  const status = fields.find((field) => field.name === 'status');
  const schedule = fields.filter((field) => field !== status);
  const help = el('p', { className: 've-hint ve-status-help' });
  const group = status && el('div', { className: 've-seg ve-status', role: 'radiogroup', ariaLabel: t('visibility') });
  if (status) {
    const options = (status.options ?? []).map((o) => (typeof o === 'object' ? o : { label: o, value: o }));
    const shown = () => { help.textContent = statusHelp(data.status ?? 'published') ?? ''; };
    for (const o of options) {
      const input = el('input', { type: 'radio', name: 've-status', checked: (data.status ?? 'published') === o.value });
      input.addEventListener('change', () => { beforeChange(); data.status = o.value; shown(); ctx.onChange(); });
      group.append(el('label', { className: 've-seg-option' }, input, el('span', {}, fieldText(o.label))));
    }
    shown();
  }
  const dated = () => schedule.some((f) => data[f.name]);
  const summary = el('small', { className: 've-hint' }, dated() ? t('schedule.set') : t('schedule.none'));
  const plan = schedule.length > 0 && el('details', { className: 've-fold ve-schedule', open: dated() },
    el('summary', {}, t('schedule'), summary),
    buildForm(schedule, data, { ...ctx, onChange() {
      ctx.onChange();
      summary.textContent = dated() ? t('schedule.set') : t('schedule.none');
    } }));
  const visibility = card(t('visibility'), null, group, status ? help : null, plan);
  if (status) visibility.dataset.fieldPath = JSON.stringify(['status']);
  return visibility;
}

// The saved versions of an entry, newest first, each restorable as an unsaved change.
function versions(app, source) {
  const path = app.fileOf(source);
  const list = el('div', { className: 've-versions' });
  const load = app.button(t('versions.show'), null, async () => {
    load.disabled = true;
    load.textContent = t('loading');
    try {
      const commits = await app.api(`${app.REPO}/commits?sha=${encodeURIComponent(app.branch)}&path=${encodeURIComponent(path)}&limit=30`);
      load.remove();
      if (!commits.length) { list.append(el('p', { className: 've-hint' }, t('versions.none'))); return; }
      list.append(...commits.map((c, i) => version(app, source, path, c, i === 0)));
    } catch (error) {
      load.disabled = false;
      load.textContent = t('versions.show');
      app.toast(t('versions.failed', { message: error.message }), true);
    }
  }, 've-tool');
  return card(t('versions'), t('versions.lead'), list, load);
}

// Links that show the saved entry, drafts too, to people without an account, until they expire or
// are revoked (gateway/core.js). Loaded on request, since listing them reads the repository.
function previewLinks(app, source) {
  const path = app.fileOf(source);
  const list = el('div', { className: 've-versions' });
  const days = el('select', { ariaLabel: t('previewLink.validFor') }, ...[1, 7, 30].map((value) => el('option', { value, selected: value === 7 }, t('previewLink.days', { count: value }))));
  const draw = (previews) => list.replaceChildren(...(previews.length ? previews.map((link) => {
    const url = new URL(link.url, location.origin).href;
    const field = el('input', { type: 'text', readOnly: true, value: url, ariaLabel: t('previewLink') });
    return el('div', { className: 've-version' },
      el('div', { className: 've-control' }, field, el('small', {}, t('previewLink.validUntil', { date: dateTime(link.expires_at), by: link.by }))),
      el('div', { className: 've-actions-row' },
        app.button(t('copy'), null, async () => {
          try { await navigator.clipboard.writeText(url); app.toast(t('previewLink.copied')); } catch { field.select(); app.toast(t('previewLink.selected')); }
        }, 've-tool'),
        app.button(t('previewLink.revoke'), null, async () => {
          if (!(await app.confirmDialog(t('previewLink.revokeTitle'), t('previewLink.revokeText'), t('previewLink.revoke')))) return;
          send({ path, revoke: link.id }, t('previewLink.revoked'));
        }, 've-tool ve-danger')));
  }) : [el('p', { className: 've-hint' }, t('previewLink.none'))]));
  const send = async (body, done) => {
    try { draw((await app.api('/previews', body ? { method: 'POST', body } : undefined)).previews); if (done) app.toast(done); } catch (error) { app.toast(error.message, true); }
  };
  const load = app.button(t('previewLink.show'), null, async () => {
    load.disabled = true;
    try { draw((await app.api(`/previews?path=${encodeURIComponent(path)}`)).previews); load.replaceWith(el('div', { className: 've-actions-row' }, el('div', { className: 've-control' }, days), app.button(t('previewLink.create'), null, () => send({ path, days: Number(days.value) }, t('previewLink.created')), 've-tool'))); } catch (error) { load.disabled = false; app.toast(error.message, true); }
  }, 've-tool');
  return card(t('previewLink'), t('previewLink.lead'), list, load);
}

function version(app, source, path, commit, newest) {
  const { date, name } = commit.commit.author;
  const row = el('div', { className: 've-version' },
    el('div', {}, el('strong', {}, dateTime(date)), el('small', {}, `${name} · ${commit.commit.message.split('\n')[0]}`)));
  const read = async () => {
    const response = await app.api(`${app.REPO}/raw/${path.split('/').map(encodeURIComponent).join('/')}?ref=${commit.sha}`, { raw: true });
    if (!response.ok) throw new Error(t('version.unreadable'));
    return response.text();
  };
  if (newest && app.savedText(source) !== null) row.append(el('span', { className: 've-badge' }, t('version.saved')));
  const diff = el('details', { className: 've-diff' }, el('summary', {}, t('version.diff')));
  diff.addEventListener('toggle', async () => {
    if (!diff.open || diff.dataset.loaded) return;
    diff.dataset.loaded = '1';
    try {
      const lines = versionDiff(`${JSON.stringify(app.fileData(source) ?? {}, null, 2)}\n`, await read());
      const pre = el('pre');
      if (lines.some(([k]) => k !== ' ')) pre.innerHTML = diffHTML(lines); else pre.textContent = t('version.same');
      diff.append(el('p', { className: 've-hint' }, t('version.diffHint')), pre);
    } catch (error) { diff.append(el('p', { className: 've-error' }, error.message)); }
  });
  row.append(app.button(t('version.restore'), null, async () => {
    if (!(await app.confirmDialog(t('version.restoreTitle'), t('version.restoreText', { date: dateTime(date) }), t('version.restoreYes')))) return;
    try {
      const data = JSON.parse(await read());
      if (!app.mayReplace(source, data)) { app.toast(t('page.otherFrame'), true); return; }
      app.change(() => app.replaceData(source, data));
      app.toast(t('version.restored'));
    } catch (error) { app.toast(t('version.restoreFailed', { message: error.message }), true); }
  }, 've-tool'), diff);
  return row;
}

// What the media library is narrowed to, kept while the editor is open.
const library = { query: '', filter: 'all' };

export function mediaView(app, root) {
  if (!app.can('media')) {
    root.replaceChildren(el('div', { className: 've-form-page' }, head(t('site'), t('images'), t('media.notAllowed'))));
    return { reveal() {} };
  }
  const draw = () => { if (app.selection === 'media') mediaView(app, root); };
  const handleUpload = (sourceInput) => async () => {
    const notes = [];
    const errors = [];
    sourceInput.disabled = true;
    for (const file of sourceInput.files) {
      try { notes.push((await app.upload(file)).note); }
      catch (error) { errors.push(`${file.name} – ${error.message}`); }
    }
    const messages = [
      notes.length && t('images.added', { count: notes.length }),
      ...notes,
      errors.length && t('images.uploadFailed', { message: errors.join(', ') }),
    ];
    app.toast(messages.filter(Boolean).join(' '), !!errors.length, !!errors.length || notes.some(Boolean));
    draw();
  };
  const input = el('input', { type: 'file', accept: mediaAccept().join(','), multiple: true });
  input.addEventListener('change', handleUpload(input));
  const upload = el('label', { className: 've-primary ve-upload' }, t('images.upload'), input);
  const cameraInput = el('input', { type: 'file', accept: 'image/*' });
  cameraInput.setAttribute('capture', 'environment');
  cameraInput.addEventListener('change', handleUpload(cameraInput));
  const camera = el('label', { className: 've-tool ve-upload ve-camera' }, t('image.takePhoto'), cameraInput);
  const fileName = (path) => path.split('/').pop();
  const files = app.mediaFiles().sort((a, b) => fileName(a).localeCompare(fileName(b), locale()))
    .map((path) => ({
      path, name: fileName(path), used: app.usesOf(path), isImage: isImage(path),
      ...(isImage(path) ? app.altsOf(path) : { alts: [], missing: [] }),
    }));
  const filters = {
    all: [t('images.all'), () => true],
    unused: [t('images.unused'), (entry) => !entry.used.length],
    noalt: [t('images.noAlt'), (entry) => entry.missing.length > 0],
  };
  const matches = (entry) => {
    const text = [entry.name, ...entry.alts, ...entry.used].join(' ').toLocaleLowerCase(locale());
    return filters[library.filter][1](entry) && library.query.toLocaleLowerCase(locale()).split(/\s+/).every((word) => text.includes(word));
  };
  const replace = (entry) => {
    const accept = entry.isImage ? mediaAccept('image/*') : [entry.path.slice(entry.path.lastIndexOf('.')).toLowerCase()];
    const file = el('input', { type: 'file', accept: accept.join(',') });
    file.addEventListener('change', async () => {
      if (!file.files[0]) return;
      let added;
      file.disabled = true;
      try {
        const replacement = file.files[0];
        if (!accept.some((suffix) => replacement.name.toLowerCase().endsWith(suffix))) throw new Error(t('upload.type'));
        added = await app.upload(replacement);
      } catch (error) {
        app.toast(t('images.uploadFailed', { message: error.message }), true);
        return;
      } finally {
        file.value = '';
        file.disabled = false;
      }
      const left = app.replaceFile(entry.path, added.path);
      const name = fileName(added.path);
      const where = left.length ? t('images.replacedLeft', { name, old: entry.name, entries: left.join(', ') })
        : entry.used.length ? t('images.replacedAll', { name, old: entry.name, entries: entry.used.join(', ') }) : t('images.replaced', { name, old: entry.name });
      app.toast([where, t('images.saveToPublish'), added.note].filter(Boolean).join(' '), false, true);
      draw();
    });
    const label = el('label', { className: 've-tool ve-upload', title: t('images.replaceTitle', { name: entry.name }) }, t('images.replace'), file);
    return label;
  };
  const item = (entry) => {
    const { size } = app.mediaInfo(entry.path);
    const type = entry.name.split('.').pop().toUpperCase();
    const [unit, scale] = size >= 1e6 ? ['MB', 1e6] : size >= 1000 ? ['kB', 1000] : ['B', 1];
    const amount = Number.isFinite(size) ? (size / scale).toLocaleString(intlLocale(), { maximumFractionDigits: 1 }) : null;
    const info = amount === null ? type : `${type} · ${amount} ${unit}`;
    const node = el('li', {},
      entry.isImage ? el('img', { src: app.mediaURL(entry.path), alt: '', loading: 'lazy' }) : null,
      el('strong', {}, entry.name),
      entry.isImage ? null : el('small', {}, info),
      el('small', {}, entry.used.length ? t('images.usedOn', { entries: entry.used.join(', ') }) : t('images.notUsed')),
      entry.missing.length ? el('small', { className: 've-alt-missing' }, t('images.noAltOn', { entries: entry.missing.join(', ') })) : null);
    if (app.isUnsaved(entry.path)) node.append(el('span', { className: 've-badge' }, t('images.unsaved')));
    const tools = el('div', { className: 've-actions-row' });
    if (app.mayDeleteMedia) tools.append(replace(entry));
    if (app.mayDeleteMedia && !entry.used.length) {
      tools.append(app.button(t('delete'), t('deleteThing', { name: entry.name }), async () => {
        if (await app.confirmDialog(t('images.deleteTitle'), t('images.deleteText', { name: entry.name }), t('delete'))) await app.removeFile(entry.path);
      }, 've-tool ve-danger'));
    }
    if (tools.childElementCount) node.append(tools);
    return node;
  };
  const list = el('div');
  const showList = () => {
    const shown = files.filter(matches);
    list.replaceChildren(shown.length ? el('ul', { className: 've-library' }, ...shown.map(item))
      : card(null, files.length ? t('images.noMatch') : t('images.none')));
  };
  const search = el('input', { type: 'search', value: library.query, placeholder: t('images.searchPlaceholder') });
  search.setAttribute('aria-label', t('images.search'));
  search.addEventListener('input', () => { library.query = search.value; showList(); });
  const filter = el('select', {}, ...Object.entries(filters).map(([value, [label, test]]) => el('option', { value, selected: value === library.filter }, `${label} (${files.filter(test).length})`)));
  filter.setAttribute('aria-label', t('images.filter'));
  filter.addEventListener('change', () => { library.filter = filter.value; showList(); });
  showList();
  root.replaceChildren(el('div', { className: 've-form-page ve-wide-page' },
    head(t('site'), t('images'), t('images.lead')),
    el('p', { className: 've-actions-row' }, upload, camera),
    files.length ? el('p', { className: 've-actions-row ve-library-tools' }, search, filter) : null,
    list));
  return { reveal() {} };
}

// Pages, posts, patterns and forms deleted in the history, each restorable as an unsaved change.
export function deletedView(app, root) {
  const page = el('div', { className: 've-form-page' }, head(t('site'), t('deleted'), t('deleted.lead')));
  root.replaceChildren(page);
  if (!app.can('content')) { page.append(card(null, t('deleted.notAllowed'))); return { reveal() {} }; }
  const list = card(null, null, el('p', { className: 've-hint' }, t('searching')));
  page.append(list);
  const load = (limit) => app.findDeleted(limit).then(({ entries, searched, more }) => {
    list.replaceChildren(
      el('p', { className: 've-hint' }, t('deleted.searched', { count: searched })),
      entries.length ? el('ul', { className: 've-people' }, ...entries.map((e) => el('li', {},
        el('div', {}, el('strong', {}, t('deleted.entry', { kind: e.kindName, title: e.title })), el('small', {}, `${t('deleted.when', { date: dateTime(e.deleted.date), author: e.deleted.author })}${e.language ? ` · ${e.language}` : ''}`)),
        app.button(t('deleted.restore'), t('deleted.restoreTitle', { kind: e.kindName, title: e.title }), () => app.restoreDeleted(e), 've-tool'))))
        : el('p', {}, t('deleted.none')),
      ...(more ? [el('div', { className: 've-actions-row' }, app.button(t('deleted.searchMore'), null, () => { list.replaceChildren(el('p', { className: 've-hint' }, t('searching'))); load(100); }, 've-tool'))] : []));
  }, (e) => { list.replaceChildren(el('p', { className: 've-error', role: 'alert' }, t('deleted.failed', { message: e.message }))); });
  load(30);
  return { reveal() {} };
}

// What visitors sent through the site's forms (gateway/submissions.js): read, download as CSV,
// delete. Like users, a deletion is stored at once.
// entry: the form whose submissions alone are shown ("form:<slug>"); none: every form's.
export function submissionsView(app, root, { entry } = {}) {
  const page = el('div', { className: 've-form-page' }, head(t('site'), t('submissions'), t('submissions.lead')));
  root.replaceChildren(page);
  if (!app.can('content')) { page.append(card(null, t('submissions.notAllowed'))); return { reveal() {} }; }
  const list = el('div', {}, card(null, null, el('p', { className: 've-hint' }, t('loading'))));
  page.append(list);
  const text = (value) => [value].flat().join(', ');
  const download = (form) => {
    const names = [...new Set(form.submissions.flatMap((s) => Object.keys(s.fields)))];
    const rows = [[t('submissions.received'), ...names], ...form.submissions.map((s) => [s.received_at, ...names.map((n) => text(s.fields[n] ?? ''))])];
    const blob = new Blob([csv(rows)], { type: 'text/csv;charset=utf-8' });
    const link = el('a', { href: URL.createObjectURL(blob), download: `${form.slug}.csv` });
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const draw = (forms) => {
    const shown = entry ? forms.filter((form) => `form:${form.slug}` === entry) : forms;
    list.replaceChildren(...(shown.length ? shown.map((form) => card(`${form.title} (${form.submissions.length})`, form.submissions.length ? null : t('submissions.none'),
      form.submissions.length ? el('div', { className: 've-actions-row' }, app.button(t('submissions.download'), t('submissions.downloadTitle', { title: form.title }), () => download(form), 've-tool')) : null,
      el('ul', { className: 've-people ve-submissions' }, ...form.submissions.map((s) => el('li', {},
        el('div', {}, el('strong', {}, dateTime(s.received_at)), ...Object.entries(s.fields).map(([name, value]) => el('small', {}, `${name}: ${text(value)}`))),
        app.button(t('delete'), t('submissions.deleteThing', { date: dateTime(s.received_at) }), async () => {
          if (await app.confirmDialog(t('submissions.deleteTitle'), t('submissions.deleteText'), t('delete'))) load({ method: 'POST', body: { delete: [s.id] } });
        }, 've-tool ve-danger'))))))
      : [card(null, entry ? t('submissions.none') : t('submissions.noForms'))]));
  };
  const load = (options) => app.api('/submissions', options).then(({ forms }) => { draw(forms); if (options) app.toast(t('submissions.deleted')); },
    (e) => { list.replaceChildren(card(null, null, el('p', { className: 've-error', role: 'alert' }, e.message))); });
  load();
  return { reveal() {} };
}

// Who may edit the site. Each change applies at once.
export function usersView(app, root) {
  const page = el('div', { className: 've-form-page' }, head(t('site'), t('users'), t('users.lead')));
  root.replaceChildren(page);
  if (app.me.role !== 'administrator') { page.append(card(null, t('users.notAllowed'))); return { reveal() {} }; }
  const listCard = card(t('users.all'), null, el('p', { className: 've-hint' }, t('loading')));
  const formCard = el('section', { className: 've-card' });
  page.append(listCard, formCard);
  let users = [], roles = {};
  const error = el('p', { className: 've-error', role: 'alert' });

  const send = async (body) => {
    error.textContent = '';
    try { ({ users } = await app.api('/users', { method: 'POST', body })); drawList(); return true; } catch (e) { error.textContent = e.message; return false; }
  };
  const drawList = () => {
    listCard.replaceChildren(el('h2', {}, t('users.all')), el('ul', { className: 've-people' }, ...users.map((u) => el('li', {},
      el('div', {}, el('strong', {}, u.name || u.email), el('small', {}, `${u.email} · ${roleName(u.role, roles)}${u.two_factor ? ` · ${t('users.twoFactor')}` : ''}${u.email === app.me.email ? ` · ${t('users.you')}` : ''}`)),
      el('div', { className: 've-actions-row' },
        app.button(t('edit'), t('editThing', { name: u.name || u.email }), () => drawForm(u), 've-tool'),
        app.button(t('signOutEverywhere'), t('users.signOutTitle', { name: u.name || u.email }), async () => {
          const self = u.email === app.me.email;
          if (!(await app.confirmDialog(t('signOutEverywhere.title'), self ? t('signOutEverywhere.self') : t('users.signOutText', { name: u.name || u.email }), t('signOut')))) return;
          if (self) app.signOut({ everywhere: true });
          else if (await send({ action: 'signout', email: u.email })) app.toast(t('users.signedOut', { name: u.name || u.email }));
        }, 've-tool'),
        u.two_factor && u.email !== app.me.email ? app.button(t('users.twoFactorReset'), t('users.twoFactorResetTitle', { name: u.name || u.email }), async () => {
          if (!(await app.confirmDialog(t('users.twoFactorResetQuestion'), t('users.twoFactorResetText', { name: u.name || u.email }), t('reset')))) return;
          if (await send({ action: 'two-factor-off', email: u.email })) app.toast(t('users.twoFactorResetDone'));
        }, 've-tool') : null,
        u.email === app.me.email ? null : app.button(t('delete'), t('deleteThing', { name: u.name || u.email }), async () => {
          if (await app.confirmDialog(t('users.deleteTitle'), t('users.deleteText', { name: u.name || u.email }), t('delete'))) send({ action: 'delete', email: u.email });
        }, 've-tool ve-danger'))))));
  };
  const drawForm = (user = null) => {
    const form = el('form', { className: 've-form ve-user-form' });
    const field = (label, input, hint) => el('div', { className: 've-control' }, el('label', { className: 've-label', htmlFor: input.id }, label), hint ? el('small', { className: 've-hint' }, hint) : null, input);
    const name = el('input', { id: 've-user-name', type: 'text', value: user?.name ?? '', required: true, autocomplete: 'off' });
    const email = el('input', { id: 've-user-email', type: 'email', value: user?.email ?? '', required: true, readOnly: !!user, autocomplete: 'off' });
    const password = el('input', { id: 've-user-password', type: 'password', minLength: 10, required: !user, autocomplete: 'new-password' });
    const choices = el('div', { className: 've-choices', role: 'radiogroup', ariaLabel: t('users.role') }, ...Object.keys(roles).map((id) => el('label', { className: 've-choice' },
      el('input', { type: 'radio', name: 've-role', value: id, checked: (user?.role ?? 'editor') === id }),
      el('span', {}, el('strong', {}, roleName(id, roles)), el('small', {}, roleHelp(id) ?? '')))));
    form.append(field(t('name'), name), field(t('users.email'), email, user ? t('users.emailFixed') : t('users.emailNew')),
      el('div', { className: 've-control' }, el('span', { className: 've-label' }, t('users.mayDo')), choices),
      field(t('password'), password, user ? t('users.passwordKeep') : t('users.passwordNew')),
      error,
      el('div', { className: 've-actions-row' }, el('button', { type: 'submit', className: 've-primary' }, user ? t('users.apply') : t('users.create')),
        user ? app.button(t('cancel'), null, () => drawForm(), 've-tool') : null));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const body = { email: email.value, name: name.value, role: form.querySelector('input[name=ve-role]:checked')?.value, ...(password.value && { password: password.value }) };
      if (await send(body)) { app.toast(user ? t('users.changed') : t('users.created')); drawForm(); }
    });
    formCard.replaceChildren(el('h2', {}, user ? t('editThing', { name: user.name || user.email }) : t('users.new')), form);
    if (user) { formCard.scrollIntoView({ behavior: 'smooth', block: 'start' }); name.focus({ preventScroll: true }); }
  };
  app.api('/users').then((result) => { ({ users, roles } = result); drawList(); drawForm(); }, (e) => { listCard.replaceChildren(el('p', { className: 've-error' }, e.message)); });
  return { reveal() {} };
}

// "Mein Konto", for every role: one's own name and password, and signing out on all devices.
export function accountView(app, root) {
  const page = el('div', { className: 've-form-page' }, head(t('account.kind'), t('account'), t('account.lead', { email: app.me.email })));
  root.replaceChildren(page);
  const field = (label, input, hint) => el('div', { className: 've-control' }, el('label', { className: 've-label', htmlFor: input.id }, label), hint ? el('small', { className: 've-hint' }, hint) : null, input);
  const form = (card, inputs, submit, onSubmit) => {
    const error = el('p', { className: 've-error', role: 'alert' });
    const f = el('form', { className: 've-form ve-user-form' }, ...inputs, error, el('div', { className: 've-actions-row' }, el('button', { type: 'submit', className: 've-primary' }, submit)));
    f.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.textContent = '';
      try { await onSubmit(); } catch (e) { error.textContent = e.message; }
    });
    card.append(f);
    return card;
  };

  const name = el('input', { id: 've-account-name', type: 'text', value: app.me.name ?? '', required: true, maxLength: 100, autocomplete: 'name' });
  const nameCard = form(card(t('name'), t('account.nameLead')), [field(t('name'), name)], t('account.saveName'), async () => {
    const result = await app.api('/me', { method: 'POST', body: { name: name.value } });
    app.me.name = result.name;
    document.querySelector('#ve-user').textContent = result.name;
    app.toast(t('account.nameSaved'));
  });

  // The admin's language for this user; empty: the browser's. Each language is named in itself.
  const ownName = (code) => { try { return new Intl.DisplayNames([code], { type: 'language' }).of(code); } catch { return code; } };
  const language = el('select', { id: 've-account-locale' }, el('option', { value: '' }, t('account.localeBrowser', { language: ownName(browserLocale()) })),
    ...Object.keys(LOCALES).map((code) => el('option', { value: code, selected: app.me.locale === code }, ownName(code))));
  const localeCard = form(card(t('account.locale'), t('account.localeLead')), [field(t('account.locale'), language)], t('account.saveLocale'), async () => {
    const result = await app.api('/me', { method: 'POST', body: { locale: language.value || null } });
    app.me.locale = result.locale;
    app.useLocale();
    app.toast(t('account.localeSaved'));
  });

  const current = el('input', { id: 've-account-current', type: 'password', required: true, autocomplete: 'current-password' });
  const next = el('input', { id: 've-account-new', type: 'password', required: true, minLength: 10, autocomplete: 'new-password' });
  const repeat = el('input', { id: 've-account-repeat', type: 'password', required: true, minLength: 10, autocomplete: 'new-password' });
  const passwordCard = form(card(t('account.password'), t('account.passwordLead')),
    [field(t('account.currentPassword'), current), field(t('password.new'), next, t('password.min')), field(t('password.repeat'), repeat)], t('account.password'), async () => {
      if (next.value !== repeat.value) throw new Error(t('account.passwordsDiffer'));
      await app.api('/me', { method: 'POST', body: { password: next.value, current_password: current.value } });
      for (const input of [current, next, repeat]) input.value = '';
      app.toast(t('account.passwordChanged'));
    });

  const devices = card(t('account.devices'), t('account.devicesLead'),
    el('div', { className: 've-actions-row' }, app.button(t('signOutEverywhere'), null, async () => {
      if (await app.confirmDialog(t('signOutEverywhere.title'), t('signOutEverywhere.self'), t('signOut'))) app.signOut({ everywhere: true });
    }, 've-tool')));
  page.append(nameCard, localeCard, passwordCard, twoFactorCard(app), devices);
  return { reveal() {} };
}

// "Zwei-Faktor-Anmeldung" in "Mein Konto": off, it offers to set it up; on, new recovery codes and
// switching it off (not where the site requires it), each with the password.
function twoFactorCard(app) {
  const section = card(t('twoFactor'), null);
  const body = el('div');
  section.append(body);
  const withPassword = (label, action, then) => {
    const password = el('input', { id: `ve-2fa-${action}`, type: 'password', autocomplete: 'current-password', required: true });
    const error = el('p', { className: 've-error', role: 'alert' });
    const form = el('form', { className: 've-form ve-user-form' }, el('div', { className: 've-control' }, el('label', { className: 've-label', htmlFor: password.id }, t('twoFactor.confirmPassword')), password), error,
      el('div', { className: 've-actions-row' }, el('button', { type: 'submit', className: 've-primary' }, label), app.button(t('cancel'), null, draw, 've-tool')));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      try { then(await app.api('/me/two-factor', { method: 'POST', body: { action, current_password: password.value } })); } catch (e) { error.textContent = e.message; }
    });
    body.replaceChildren(form);
    password.focus();
  };
  const draw = () => {
    if (!app.me.two_factor) {
      body.replaceChildren(el('p', { className: 've-hint' }, t('twoFactor.off')), el('div'));
      setupTwoFactor(body.lastChild, { api: app.api, siteName: app.site.name, onDone: (result) => { Object.assign(app.me, { two_factor: true, recovery_left: result.recovery_codes.length }); app.toast(t('twoFactor.enabled')); draw(); } });
      return;
    }
    body.replaceChildren(
      el('p', { className: 've-hint' }, t('twoFactor.on', { count: app.me.recovery_left ?? 0 })),
      el('div', { className: 've-actions-row' },
        app.button(t('twoFactor.newCodes'), null, () => withPassword(t('twoFactor.makeCodes'), 'recovery', (result) => {
          app.me.recovery_left = result.recovery_codes.length;
          body.replaceChildren(el('p', { className: 've-hint' }, t('twoFactor.oldCodes')), recoveryCodes(result.recovery_codes, app.site.name, draw, t('done')));
        }), 've-tool'),
        app.me.two_factor_mandatory ? null : app.button(t('twoFactor.disable'), null, () => withPassword(t('twoFactor.disable'), 'disable', () => { Object.assign(app.me, { two_factor: false, recovery_left: null }); app.toast(t('twoFactor.disabled')); draw(); }), 've-tool ve-danger')));
  };
  draw();
  return section;
}
