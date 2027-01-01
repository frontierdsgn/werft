// Forms for the editor, built from the field definitions of the admin schema: the side panel of the
// page view and the form view use the same controls. A form edits a value object in place and
// calls onChange after every change.
import { markdown, isExpired } from 'werft';
import { focusOf } from 'werft/images';
import { allowedProviders, parseEmbed, providersOf, resolveEmbed } from 'werft/embeds';
import { validateSchedule, validateField, visibleLength, fieldLimits, allowsSection, canShiftSections, isFixedSection, freezeFormFieldNames } from 'werft/schema';
import { toMarkdown, formatBar, editableAsRich } from './visual-rich.js';
import { NEW_WINDOW, isWebLink } from './links.js';
import { t, fieldText } from './i18n.js';
import { lengthStatus, listStatus, fieldIssues } from './limits.js';
import { same } from './unsaved.js';
import { autoOpenListCount, isPhoneViewport } from './phone.js';

const seededLists = new WeakMap();

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
};
const uid = () => `ve-${Math.random().toString(36).slice(2)}`;
// Controls that show another field of the same object (the focal point shows the image) follow
// when that field changes, as long as they are on the page.
const watchers = new WeakMap();
const watch = (holder, node, follow) => {
  if (!watchers.has(holder)) watchers.set(holder, new Map());
  const all = watchers.get(holder);
  for (const old of all.keys()) if (!old.isConnected) all.delete(old);
  all.set(node, follow);
};
const changedIn = (holder) => watchers.get(holder)?.forEach((follow, node, all) => (node.isConnected ? follow() : all.delete(node)));

const optionsOf = (field) => (field.options ?? []).map((o) => (typeof o === 'object' ? o : { label: String(o), value: o }));

// A new, empty value for a field: its default, or nothing.
export function emptyValue(field) {
  if (field.default !== undefined) return structuredClone(field.default);
  if (field.widget === 'object') return Object.fromEntries((field.fields ?? []).map((f) => [f.name, emptyValue(f)]).filter(([, v]) => v !== undefined));
  if (field.widget === 'list') return [];
  if (field.widget === 'boolean') return false;
  return undefined;
}

// ctx: { onChange(), pickImage(current), pickFile(current, accept), mediaURL(path), choices(collection) → [{ label, value }],
//   pickLink(current, { windowChoice, newWindow }) → Promise<{ href, text, newWindow }|null>: the link
//     dialog, for rich text and fields with `link: true`,
//   suggest(field) → [{ label, value }] offered for a text field,
//   pickItem(field) → Promise<item|null>: a new entry of a list with several kinds,
//   openItems: Set of the list entries shown open (their paths as JSON), kept across redraws,
//   confirmRemove(label) → Promise<boolean>, asked before a list entry is removed,
//   radios: show a choice of up to four options as radio buttons }
// `path` is where `value` sits in the edited entry; list entries carry theirs as data-path.
export function buildForm(fields, value, ctx, path = []) {
  const form = el('div', { className: 've-form' });
  for (const field of fields) {
    if (field.widget === 'hidden') continue;
    form.append(control(field, value, ctx, [...path, field.name], fields));
  }
  return form;
}

// Opens any collapsed ancestor (<details>) of the field at `fieldPath`, scrolls it into view and
// focuses its control. Returns true when a matching control was found.
export function revealField(root, fieldPath, openItems, { block } = {}) {
  const key = JSON.stringify(fieldPath);
  const target = [...root.querySelectorAll('[data-field-path]')].find((n) => n.dataset.fieldPath === key);
  if (!target) return false;
  for (let node = target; node && node !== root; node = node.parentElement) {
    if (node.localName === 'details') {
      node.open = true;
      if (openItems && node.dataset.path) openItems.add(node.dataset.path);
    }
  }
  const align = block ?? (typeof window !== 'undefined' && isPhoneViewport(window.innerWidth) ? 'nearest' : 'center');
  target.scrollIntoView({ block: align, behavior: 'smooth' });
  target.querySelector('input, textarea, select, [contenteditable], button')?.focus({ preventScroll: true });
  return true;
}

// Opens the list entry at `path` (its <details>, and any collapsed one around it) and scrolls
// `scroller`, the panel, so the entry starts at its top. Only the panel moves: scrollIntoView would
// also scroll the boxes around it, the editor's frame among them. `only` closes the other entries
// of the same list; `focus` puts the keyboard on the entry's summary. Returns the entry, or null.
export function revealItem(scroller, path, openItems, { only = false, focus = false } = {}) {
  const key = JSON.stringify(path);
  const item = [...scroller.querySelectorAll('details[data-path]')].find((n) => n.dataset.path === key);
  if (!item) return null;
  if (only) {
    for (const other of item.parentElement.children) {
      if (other === item || other.localName !== 'details' || !other.open) continue;
      other.open = false;
      openItems?.delete(other.dataset.path);
    }
  }
  for (let node = item; node && node !== scroller; node = node.parentElement) {
    if (node.localName !== 'details') continue;
    node.open = true;
    if (node.dataset.path) openItems?.add(node.dataset.path);
  }
  const top = scroller.scrollTop + item.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 12;
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  scroller.scrollTo({ top: Math.max(0, top), behavior: still ? 'auto' : 'smooth' });
  if (focus) item.querySelector(':scope > summary')?.focus({ preventScroll: true });
  return item;
}

function dateInputValue(value, dateOnly) {
  if (typeof value !== 'string' || !value.trim()) return '';
  if (dateOnly) return value.trim().slice(0, 10);
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function attachFeedback(wrapper, field, input, path, getValue, ctx, { watchBlur = true, validate = validateField } = {}) {
  wrapper.dataset.fieldPath = JSON.stringify(path);
  const msg = el('small', { className: 've-field-msg', id: uid(), hidden: true });
  const count = el('small', { className: 've-field-count', hidden: true });
  const meta = el('div', { className: 've-field-meta', hidden: true }, msg, count);
  wrapper.append(meta);
  if (field.required === true && input && (/^(input|select|textarea)$/.test(input.localName) || input.getAttribute?.('role') === 'textbox')) {
    input.setAttribute('aria-required', 'true');
  }
  let touched = !!ctx.showErrors;
  const update = (markTouched = false) => {
    if (markTouched) touched = true;
    delete wrapper.dataset.dupError;
    const val = getValue();
    const counter = lengthStatus(val, field, visibleLength);
    const { errors, warnings } = fieldIssues(val, field, validate, { includeEmpty: touched || !!ctx.showErrors });
    if (counter) {
      count.textContent = counter.text;
      count.className = `ve-field-count${counter.state === 'error' ? ' ve-invalid-text' : counter.state === 'warning' ? ' ve-warn-text' : ''}`;
      count.hidden = false;
    } else {
      count.textContent = '';
      count.hidden = true;
    }
    if (errors.length) {
      msg.textContent = errors[0].message;
      msg.className = 've-field-msg';
      msg.hidden = false;
    } else if (warnings.length && !counter) {
      msg.textContent = warnings[0].message;
      msg.className = 've-field-msg ve-warn-text';
      msg.hidden = false;
    } else {
      msg.textContent = '';
      msg.hidden = true;
    }
    meta.hidden = msg.hidden && count.hidden;
    wrapper.classList.toggle('ve-invalid', errors.length > 0);
    wrapper.classList.toggle('ve-warning', !errors.length && (warnings.length > 0 || counter?.state === 'warning'));
    if (input) {
      if (errors.length) {
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', msg.id);
      } else {
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
      }
    }
  };
  if (watchBlur && input) input.addEventListener('blur', () => {
    if (!wrapper.dataset.dupError) update(true);
  });
  update(false);
  return update;
}

function labelled(field, input, { inline = false, before = null } = {}) {
  const label = el('label', { className: 've-label', id: uid() },
    fieldText(field.label) ?? field.name,
    field.required === true ? el('span', { className: 've-required', 'aria-hidden': 'true' }, ' *') : null);
  if (/^(input|select|textarea)$/.test(input.localName)) { input.id = uid(); label.htmlFor = input.id; } else input.setAttribute('aria-labelledby', label.id);
  const hintText = field.hint ? fieldText(field.hint) : field.patternHint ? fieldText(field.patternHint) : null;
  const hint = hintText ? el('small', { className: 've-hint' }, hintText) : null;
  return el('div', { className: `ve-control${inline ? ' ve-inline' : ''}` }, ...(inline ? [input, label] : [label, hint, before, input]), inline ? hint : null);
}

// siblings: the fields of the object `holder` is (a link's address keeps its window beside it).
function control(field, holder, ctx, path, siblings = []) {
  const name = field.name;
  let update = () => {};
  const set = (v) => {
    if (v === undefined || v === '') { if (field.required === false) delete holder[name]; else holder[name] = v ?? ''; } else holder[name] = v;
    update(true);
    ctx.onChange();
  };
  const current = holder[name];
  const wrap = (node, input, options) => {
    update = attachFeedback(node, field, input, path, () => holder[name], ctx, options);
    return node;
  };
  switch (field.widget) {
    case 'richtext': {
      // Formatted like on the page where the text allows it, else as Markdown.
      if (editableAsRich(current ?? '')) {
        const editor = el('div', { className: 've-rich', contentEditable: 'true', role: 'textbox', spellcheck: true });
        editor.setAttribute('aria-multiline', 'true');
        editor.innerHTML = markdown(current ?? '');
        editor.addEventListener('input', () => set(toMarkdown(editor)));
        editor.addEventListener('paste', (event) => { event.preventDefault(); document.execCommand('insertText', false, event.clipboardData.getData('text/plain')); });
        return wrap(labelled(field, editor, { before: formatBar(document, () => editor.dispatchEvent(new Event('input')), ctx.pickLink) }), editor);
      }
      const input = el('textarea', { value: current ?? '', rows: 8 });
      input.addEventListener('input', () => set(input.value));
      return wrap(labelled({ ...field, hint: field.hint ?? t('field.markdownHint') }, input), input);
    }
    case 'text': {
      const input = el('textarea', { value: current ?? '', rows: 3 });
      input.addEventListener('input', () => set(input.value));
      return wrap(labelled(field, input), input);
    }
    case 'number': {
      const input = el('input', { type: 'number', value: current ?? '' });
      if (typeof field.min === 'number' && Number.isFinite(field.min)) input.min = String(field.min);
      if (typeof field.max === 'number' && Number.isFinite(field.max)) input.max = String(field.max);
      input.addEventListener('input', () => set(input.value === '' ? undefined : Number(input.value)));
      return wrap(labelled(field, input), input);
    }
    case 'boolean': {
      const input = el('input', { type: 'checkbox', checked: !!(current ?? field.default) });
      input.addEventListener('change', () => { holder[name] = input.checked; update(true); ctx.onChange(); });
      return wrap(labelled(field, input, { inline: true }), input);
    }
    case 'select': {
      const options = optionsOf(field);
      if (ctx.radios && options.length <= 4) {
        const group = el('div', { className: 've-radios', role: 'radiogroup' });
        const radioName = uid();
        for (const o of options) {
          const input = el('input', { type: 'radio', name: radioName, checked: o.value === (current ?? field.default) });
          input.addEventListener('change', () => set(o.value));
          group.append(el('label', { className: 've-radio' }, input, el('span', {}, fieldText(o.label))));
        }
        return wrap(labelled(field, group), group, { watchBlur: false });
      }
      const input = el('select');
      if (field.required === false || !options.some((o) => o.value === current)) input.append(el('option', { value: '' }, '–'));
      for (const o of options) input.append(el('option', { value: String(o.value), selected: o.value === current }, fieldText(o.label)));
      input.addEventListener('change', () => set(options.find((o) => String(o.value) === input.value)?.value));
      return wrap(labelled(field, input), input);
    }
    case 'relation': {
      // Several entries (a post's terms, fields.terms()): one box each, stored as a list of slugs.
      if (field.multiple) {
        const chosen = new Set(Array.isArray(current) ? current : []);
        const group = el('div', { className: 've-radios', role: 'group' });
        for (const o of ctx.choices(field.collection)) {
          const box = el('input', { type: 'checkbox', checked: chosen.has(o.value) });
          box.addEventListener('change', () => {
            if (box.checked) chosen.add(o.value); else chosen.delete(o.value);
            const order = ctx.choices(field.collection).map((c) => c.value);
            set(chosen.size ? [...chosen].sort((a, b) => order.indexOf(a) - order.indexOf(b)) : undefined);
          });
          group.append(el('label', { className: 've-radio' }, box, el('span', {}, o.label)));
        }
        return wrap(labelled(field, group), group, { watchBlur: false });
      }
      const input = el('select');
      input.append(el('option', { value: '' }, t('field.choose')));
      for (const o of ctx.choices(field.collection)) input.append(el('option', { value: o.value, selected: o.value === current }, o.label));
      input.addEventListener('change', () => set(input.value || undefined));
      return wrap(labelled(field, input), input);
    }
    case 'datetime': {
      const dateOnly = field.type === 'date';
      const input = el('input', { type: dateOnly ? 'date' : 'datetime-local' });
      input.value = dateInputValue(current, dateOnly);
      const { minDate, maxDate } = fieldLimits(field);
      if (minDate) input.min = dateInputValue(minDate.iso, dateOnly);
      if (maxDate) input.max = dateInputValue(maxDate.iso, dateOnly);
      // Times are entered in the editor's time zone and stored in UTC.
      let invalid = false;
      const apply = () => {
        const value = input.value;
        const date = value && !dateOnly ? new Date(value) : null;
        invalid = input.validity?.badInput || (date !== null && Number.isNaN(date.getTime()));
        if (invalid) {
          update(true);
          return;
        }
        set(date ? date.toISOString() : value || undefined);
        if (name === 'publish_date') changedIn(holder);
      };
      input.addEventListener('change', apply);
      input.addEventListener('input', apply);
      const scheduleEnd = name === 'unpublish_date' && siblings.some((f) => f.name === 'publish_date');
      const node = wrap(labelled(field, input), input, { validate: (value, definition, report, options) => {
        if (invalid) {
          report(options.path, '', { kind: 'date', severity: 'error', field });
          return;
        }
        validateField(value, definition, report, options);
        if (scheduleEnd) validateSchedule(holder, field, (path, message, detail) => report(path, message, { ...detail, severity: 'error' }), options.path);
      } });
      if (scheduleEnd) watch(holder, node, () => update());
      return node;
    }
    case 'image': {
      const preview = el('img', { className: 've-thumb', alt: '' });
      const button = el('button', { type: 'button', className: 've-button' });
      const clear = field.clearable && el('button', { type: 'button', className: 've-tool' }, t('file.clearPoster'));
      let camera = null;
      if (ctx.uploadImage) {
        const cameraText = el('span', {}, t('image.takePhoto'));
        const cameraInput = el('input', { type: 'file', accept: 'image/*' });
        cameraInput.setAttribute('capture', 'environment');
        cameraInput.addEventListener('change', async () => {
          const file = cameraInput.files[0];
          if (!file) return;
          cameraInput.disabled = true;
          button.disabled = true;
          cameraText.textContent = t('image.preparing');
          try {
            await ctx.uploadImage(file, holder[name], path);
          } finally {
            cameraInput.value = '';
            cameraInput.disabled = false;
            button.disabled = false;
            cameraText.textContent = t('image.takePhoto');
          }
        });
        camera = el('label', { className: 've-tool ve-upload ve-camera' }, cameraText, cameraInput);
      }
      const show = () => {
        const src = holder[name];
        preview.src = src ? ctx.mediaURL(src) : '';
        preview.hidden = !src;
        button.textContent = src ? t('image.change') : t('image.pick');
        if (clear) clear.hidden = !src;
      };
      show();
      button.addEventListener('click', async () => {
        const picked = await ctx.pickImage(holder[name]);
        if (picked) { set(picked); show(); changedIn(holder); }
      });
      if (clear) clear.onclick = () => { set(undefined); show(); changedIn(holder); button.focus(); };
      return wrap(labelled(field, el('div', { className: 've-image-field', role: 'group' }, preview, button, camera, clear)), button, { watchBlur: false });
    }
    case 'file': {
      const group = el('div', { role: 'group' });
      const draw = () => {
        const file = holder[name];
        const choose = el('button', { type: 'button', className: 've-button' }, file?.src ? t('file.change') : t('file.pick'));
        choose.onclick = async () => {
          const picked = await ctx.pickFile(file, field.accept);
          if (!picked) return;
          if (picked.src === file?.src) return;
          set({ ...picked, title: file?.title ?? '', ...(file?.poster && { poster: file.poster }) });
          draw();
          group.querySelector('button').focus();
        };
        group.replaceChildren(el('div', { className: 've-actions-row' }, choose));
        if (!file?.src) return;
        const clear = el('button', { type: 'button', className: 've-tool' }, t('file.clear'));
        clear.onclick = () => { set(undefined); draw(); group.querySelector('button').focus(); };
        group.firstChild.prepend(el('span', {}, file.src.split('/').pop()));
        group.firstChild.append(clear);
        const fields = [{ name: 'title', label: t('file.title'), widget: 'string', required: false }];
        if (field.poster) fields.push({ name: 'poster', label: t('file.poster'), widget: 'image', required: false, clearable: true });
        group.append(buildForm(fields, file, ctx, path));
      };
      draw();
      return wrap(labelled(field, group), group, { watchBlur: false });
    }
    case 'embed': {
      const allowed = allowedProviders(ctx.embeds, field.providers);
      const names = allowed.map((p) => p.label).join(', ');
      const input = el('input', { type: 'text', value: current?.url ?? '', autocomplete: 'off', spellcheck: false });
      const badge = el('small', { className: 've-hint' });
      const clear = el('button', { type: 'button', className: 've-tool' }, t('embed.clear'));
      const status = el('div', { className: 've-actions-row', hidden: true }, badge, clear);
      const showResolved = (resolved) => {
        badge.textContent = resolved ? t('embed.recognized', { provider: resolved.label }) : '';
        status.hidden = !resolved;
      };
      const invalidMessage = (parsed) => !allowed.length ? t('embed.noProviders')
        : parsed.reason === 'https' ? t('embed.httpsOnly')
        : parsed.reason === 'notEmbeddable' ? t('embed.notEmbeddable', { provider: parsed.provider })
        : t('embed.unsupported', { providers: names });
      const apply = (rawText) => {
        const trimmed = rawText.trim();
        const parsed = trimmed ? parseEmbed(trimmed, ctx.embeds, field.providers) : null;
        if (parsed?.ok && trimmed.includes('<')) input.value = parsed.value.url;
        showResolved(parsed?.resolved);
        set(parsed ? parsed.ok ? parsed.value : { url: rawText } : undefined);
      };
      showResolved(resolveEmbed(current, ctx.embeds, field.providers));
      input.addEventListener('input', () => apply(input.value));
      clear.addEventListener('click', () => {
        input.value = '';
        apply('');
        input.focus();
      });
      const hint = field.hint ?? (allowed.length ? t('embed.hint', { providers: names }) : t('embed.noProviders'));
      const node = labelled({ ...field, hint }, input);
      node.append(status);
      return wrap(node, input, { validate: (value, definition, report, options) => {
        validateField(value, definition, (at, message, detail) => {
          if (detail.kind === 'embed' && value?.url) {
            message = invalidMessage(parseEmbed(value.url, ctx.embeds, field.providers));
          }
          report(detail.controlPath ?? at, message, detail);
        }, { ...options, embeds: ctx.embeds });
      } });
    }
    case 'focus': {
      // The point of the image that stays visible when the theme crops it: a click on the image
      // or the arrow keys set it, stored as "x% y%" for object-position.
      const image = el('img', { alt: '' });
      const dot = el('span', { className: 've-focus-dot' });
      const area = el('div', { className: 've-focus', tabIndex: 0, role: 'group' }, image, dot);
      const none = el('small', { className: 've-hint' }, t('focus.noImage'));
      const reset = el('button', { type: 'button', className: 've-tool' }, t('focus.reset'));
      const point = () => (focusOf(holder) ?? '50% 50%').split(' ').map((v) => parseFloat(v));
      const draw = () => {
        const src = holder[field.image ?? 'src'];
        if (src) image.src = ctx.mediaURL(src);
        area.hidden = !src;
        none.hidden = !!src;
        const [x, y] = point();
        dot.style.left = `${x}%`;
        dot.style.top = `${y}%`;
        area.setAttribute('aria-label', t('focus.label', { x: Math.round(x), y: Math.round(y) }));
        reset.hidden = !src || holder[name] === undefined;
      };
      const place = (x, y) => {
        const clamp = (v) => Math.round(Math.min(100, Math.max(0, v)));
        set(`${clamp(x)}% ${clamp(y)}%`);
        draw();
      };
      area.addEventListener('click', (event) => {
        const box = image.getBoundingClientRect();
        place(((event.clientX - box.left) / box.width) * 100, ((event.clientY - box.top) / box.height) * 100);
      });
      area.addEventListener('keydown', (event) => {
        const step = { ArrowLeft: [-5, 0], ArrowRight: [5, 0], ArrowUp: [0, -5], ArrowDown: [0, 5] }[event.key];
        if (!step) return;
        event.preventDefault();
        const [x, y] = point();
        place(x + step[0], y + step[1]);
      });
      reset.addEventListener('click', () => { set(undefined); draw(); });
      // Another image has other important parts.
      let shown = holder[field.image ?? 'src'];
      watch(holder, area, () => {
        if (holder[field.image ?? 'src'] !== shown && holder[name] !== undefined) set(undefined);
        shown = holder[field.image ?? 'src'];
        draw();
      });
      draw();
      return labelled(field, el('div', { className: 've-focus-field' }, area, none, reset));
    }
    case 'object': {
      // A missing group joins the content on its first edit, so opening a form changes nothing, and
      // leaves it once it is empty again.
      const value = holder[name] ?? emptyValue(field) ?? {};
      const empty = holder[name] === undefined ? structuredClone(value) : null;
      const inner = buildForm(field.fields ?? [], value, { ...ctx, inCollapsed: Boolean(ctx.inCollapsed || field.collapsed), onChange: () => { if (empty && same(value, empty)) delete holder[name]; else holder[name] ??= value; update(true); ctx.onChange(); } }, path);
      const labelNode = [fieldText(field.label) ?? name, field.required === true ? el('span', { className: 've-required', 'aria-hidden': 'true' }, ' *') : null];
      const container = field.collapsed
        ? el('details', { className: 've-details' }, el('summary', {}, ...labelNode), inner)
        : el('fieldset', { className: 've-object' }, el('legend', {}, ...labelNode), inner);
      container.dataset.fieldPath = JSON.stringify(path);
      if (field.required === true) update = attachFeedback(container, field, null, path, () => holder[name], ctx, { watchBlur: false });
      return container;
    }
    case 'list': return listControl(field, holder, ctx, path);
    default: {
      const input = el('input', { type: 'text', value: current ?? '' });
      // Only another website opens in a new window.
      const windowChoice = field.link && siblings.some((f) => f.name === NEW_WINDOW);
      input.addEventListener('input', () => {
        if (windowChoice && !isWebLink(input.value)) delete holder[NEW_WINDOW];
        set(input.value);
      });
      // A link's address is chosen in the link dialog; it can still be typed.
      const labelledInput = labelled(field, input);
      if (field.link) {
        const choose = el('button', { type: 'button', className: 've-button' }, t('link.choose'));
        choose.addEventListener('click', async () => {
          const picked = await ctx.pickLink(input.value, { windowChoice, newWindow: !!holder[NEW_WINDOW] });
          if (picked) {
            if (windowChoice) { if (picked.newWindow) holder[NEW_WINDOW] = true; else delete holder[NEW_WINDOW]; }
            input.value = picked.href;
            set(picked.href);
          }
          choose.focus();
        });
        const row = el('div', { className: 've-link-field' });
        input.replaceWith(row);
        row.append(input, choose);
      }
      // Addresses offer the site's pages; anything else can still be typed.
      const suggestions = ctx.suggest?.(field) ?? [];
      if (!suggestions.length) return wrap(labelledInput, input);
      const list = el('datalist', { id: uid() }, ...suggestions.map((o) => el('option', { value: o.value, label: o.label })));
      input.setAttribute('list', list.id);
      return el('div', {}, wrap(labelledInput, input), list);
    }
  }
}

// The text an entry is listed with: its summary template ({{fields.label}}), else its first text in
// the order of its fields (a chosen pattern or form by its name).
function summaryOf(def, item, ctx) {
  const plain = (v) => String(v).replace(/[*_#>[\]()`]/g, '').replace(/\s+/g, ' ').trim();
  if (def?.summary && item && typeof item === 'object') {
    const text = def.summary.replace(/\{\{fields\.(\w+)\}\}/g, (_, key) => (typeof item[key] === 'string' || typeof item[key] === 'number' ? item[key] : ''));
    if (plain(text.replace(/→/g, ''))) return plain(text);
  }
  if (typeof item !== 'object' || item === null) return plain(item ?? '');
  const first = (fields, value) => {
    for (const field of fields ?? []) {
      const v = value?.[field.name];
      if (v == null || v === '' || field.name === 'id') continue;
      if (field.widget === 'relation') return [v].flat().map((one) => ctx.choices(field.collection).find((o) => o.value === one)?.label ?? plain(one)).join(', ');
      if (field.widget === 'embed' && v?.provider) return providersOf(ctx.embeds)[v.provider]?.label ?? plain(v.provider);
      if (['string', 'text', 'richtext', undefined].includes(field.widget) && typeof v === 'string' && plain(v)) return plain(v);
      if (field.widget === 'object') { const f = first(field.fields, v); if (f) return f; }
      if (field.widget === 'list' && Array.isArray(v)) {
        for (const entry of v) { const f = field.field ? (typeof entry === 'string' ? plain(entry) : '') : first(field.fields, entry); if (f) return f; }
      }
    }
    return '';
  };
  return first(def?.fields, item);
}

// The ⋯ button of a section and the menu it opens with the section's tools (move, duplicate,
// remove), each named in words. Clicks stay in the summary, so the section does not open or close.
function sectionMenu(tools, name) {
  const items = [...tools.children];
  for (const item of items) item.setAttribute('role', 'menuitem');
  const list = el('div', { className: 've-menu', role: 'menu', hidden: true }, ...items);
  const more = el('button', { type: 'button', className: 've-icon ve-more', title: t('section.menu') }, el('span', { 'aria-hidden': 'true' }, '⋯'));
  more.setAttribute('aria-label', `${t('section.menu')}: ${name}`);
  more.setAttribute('aria-haspopup', 'menu');
  more.setAttribute('aria-expanded', 'false');
  const close = () => { list.hidden = true; more.setAttribute('aria-expanded', 'false'); };
  more.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const opening = list.hidden;
    document.querySelectorAll('.ve-menu:not([hidden])').forEach((m) => { m.hidden = true; m.previousElementSibling?.setAttribute('aria-expanded', 'false'); });
    list.hidden = !opening;
    more.setAttribute('aria-expanded', String(opening));
    if (opening) {
      list.querySelector('button:not(:disabled)')?.focus();
      setTimeout(() => document.addEventListener('click', close, { once: true }));
    }
  });
  // The keys of a menu: arrows and Home / End move between its items, Escape closes it.
  list.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); more.focus(); return; }
    const enabled = items.filter((item) => !item.disabled);
    const at = enabled.indexOf(document.activeElement);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: enabled.length - 1 }[event.key];
    if (next === undefined || !enabled.length) return;
    event.preventDefault();
    enabled[(next + enabled.length) % enabled.length].focus();
  });
  return el('span', { className: 've-menu-wrap' }, more, list);
}

function listControl(field, holder, ctx, path) {
  const typed = !!field.types;
  const typeOf = (item) => (typed ? field.types.find((t) => t.name === item?.[field.typeKey ?? 'type']) : null);
  const hasMaxItems = typeof field.maxItems === 'number' && Number.isFinite(field.maxItems) && field.maxItems >= 0;
  const box = el('fieldset', { className: `ve-object ve-list${typed ? ' ve-typed' : ''}` },
    el('legend', {}, fieldText(field.label) ?? field.name,
      field.required === true || (typeof field.minItems === 'number' && field.minItems > 0) ? el('span', { className: 've-required', 'aria-hidden': 'true' }, ' *') : null));
  box.dataset.fieldPath = JSON.stringify(path);
  const listMsg = el('small', { className: 've-field-msg', hidden: true });
  const listCount = el('small', { className: 've-field-count', hidden: true });
  const listMeta = el('div', { className: 've-list-meta', hidden: true }, listMsg, listCount);
  const body = el('div', { className: 've-list-items' });
  box.append(listMeta, body);
  const single = field.field;
  const openItems = ctx.openItems ?? new Set();
  const key = (i) => JSON.stringify([...path, i]);
  const initialCount = autoOpenListCount({ phone: !!ctx.phone, inCollapsed: !!ctx.inCollapsed, typed, count: (holder[field.name] ?? []).length });
  if (initialCount > 0) {
    let seen = seededLists.get(openItems);
    if (!seen) { seen = new Set(); seededLists.set(openItems, seen); }
    const listKey = JSON.stringify(path);
    if (!seen.has(listKey)) {
      seen.add(listKey);
      for (let i = 0; i < initialCount; i++) openItems.add(key(i));
    }
  }
  const label = (item, i) => {
    const type = typeOf(item);
    if (typed && !type) return { kind: fieldText(item?.[field.typeKey ?? 'type']) ?? t('section'), text: t('section.unknown') };
    const text = summaryOf(type ?? field, item, ctx).slice(0, 80);
    return { kind: fieldText(type?.label) ?? (typed ? t('section') : null), text: text || (typed ? '' : t('item.numbered', { number: i + 1 })) };
  };
  // Moves the open state with an entry.
  const swapOpen = (i, j) => {
    const a = openItems.has(key(i)), b = openItems.has(key(j));
    openItems[b ? 'add' : 'delete'](key(i));
    openItems[a ? 'add' : 'delete'](key(j));
  };
  let touched = !!ctx.showErrors;
  const canPick = ctx.canPickItem?.(field, path) !== false;
  const atMax = (list) => hasMaxItems && list.length >= field.maxItems;
  const add = el('button', { type: 'button', className: 've-button ve-add-item' },
    typed && field.name === 'sections' ? t('section.addPlus') : field.formFieldsList ? t('formField.addPlus') : t('item.addPlus'));
  const updateListMeta = (markTouched = false) => {
    if (markTouched) touched = true;
    const list = holder[field.name] ?? [];
    const status = listStatus(list.length, field);
    const { errors, warnings } = fieldIssues(holder[field.name], field, validateField, { includeEmpty: touched || !!ctx.showErrors });
    if (status) {
      listCount.textContent = status.text;
      listCount.className = `ve-field-count${status.state === 'error' && (touched || !!ctx.showErrors || (hasMaxItems && list.length > field.maxItems)) ? ' ve-invalid-text' : ''}`;
      listCount.hidden = false;
    } else {
      listCount.textContent = '';
      listCount.hidden = true;
    }
    if (errors.length) {
      listMsg.textContent = errors[0].message;
      listMsg.className = 've-field-msg';
      listMsg.hidden = false;
    } else if (warnings.length) {
      listMsg.textContent = warnings[0].message;
      listMsg.className = 've-field-msg ve-warn-text';
      listMsg.hidden = false;
    } else {
      listMsg.textContent = '';
      listMsg.hidden = true;
    }
    listMeta.hidden = listMsg.hidden && listCount.hidden;
    box.classList.toggle('ve-invalid', errors.length > 0);
    box.classList.toggle('ve-warning', !errors.length && warnings.length > 0);
    if (field.formFieldsList) {
      const byPath = new Map([...errors, ...warnings].filter((e) => e.detail?.kind === 'duplicateFieldName')
        .map((e) => [JSON.stringify([...path, ...e.path.slice(1)]), e]));
      for (const wrapper of body.querySelectorAll('[data-field-path]')) {
        const dup = byPath.get(wrapper.dataset.fieldPath);
        const input = wrapper.querySelector('input, select, textarea');
        const msg = wrapper.querySelector('.ve-field-msg');
        const meta = wrapper.querySelector('.ve-field-meta');
        if (dup) {
          const isWarn = dup.severity === 'warning';
          wrapper.dataset.dupError = '1';
          wrapper.classList.toggle('ve-invalid', !isWarn);
          wrapper.classList.toggle('ve-warning', isWarn);
          if (msg) { msg.textContent = dup.message; msg.className = isWarn ? 've-field-msg ve-warn-text' : 've-field-msg'; msg.hidden = false; }
          if (meta) meta.hidden = false;
          if (input) {
            if (!isWarn) input.setAttribute('aria-invalid', 'true');
            else input.removeAttribute('aria-invalid');
            if (msg?.id) input.setAttribute('aria-describedby', msg.id);
          }
        } else if (wrapper.dataset.dupError) {
          delete wrapper.dataset.dupError;
          wrapper.classList.remove('ve-invalid', 've-warning');
          if (msg) { msg.textContent = ''; msg.hidden = true; }
          if (meta) meta.hidden = !wrapper.querySelector('.ve-field-count:not([hidden])');
          if (input) {
            input.removeAttribute('aria-invalid');
            input.removeAttribute('aria-describedby');
          }
        }
      }
    }
    add.hidden = !canPick;
    add.disabled = atMax(list);
  };
  const rowAt = (index) => [...body.children].find((child) => child.dataset.path === key(index));
  const draw = () => {
    const list = holder[field.name] ?? [];
    body.replaceChildren(...list.flatMap((item, i) => {
      const { kind, text } = label(item, i);
      const type = typeOf(item);
      const unknown = typed && !type;
      // A locked section without fields has nothing to change.
      if (field.locked && !type?.fields.length) return [];
      const fixed = isFixedSection(field, item);
      const isSectionExpired = (entry) => typed && field.name === 'sections' && (isExpired(entry) || (entry?.type === 'pattern' && !!ctx.isPatternExpired?.(entry.pattern)));
      const title = el('span', { className: 've-list-title' }, kind ? el('strong', {}, kind) : null, el('span', {}, text));
      const badge = typed && field.name === 'sections' ? el('span', { className: 've-badge', hidden: !isSectionExpired(item) }, t('status.expired')) : null;
      const tool = (glyph, words, fn, { disabled = false, danger = false, focusAt } = {}) => {
        const b = el('button', { type: 'button', className: `ve-icon${danger ? ' ve-danger' : ''}`, title: words, disabled }, el('span', { 'aria-hidden': 'true' }, glyph), el('span', { className: 've-btn-text' }, words));
        b.setAttribute('aria-label', `${words}: ${kind ?? ''} ${text}`.trim());
        b.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          if ((await fn()) === false) return;
          touched = true;
          ctx.onChange();
          draw();
          if (focusAt !== undefined && field.name === 'sections') {
            const row = rowAt(Math.min(focusAt, list.length - 1));
            const target = row?.querySelector('summary .ve-more')
              ?? row?.querySelector('summary') ?? add;
            target.focus();
          }
        });
        return b;
      };
      const mayDuplicate = !fixed && !unknown && (field.name === 'sections' || field.fixed?.size) && allowsSection(field, type?.name);
      const tools = el('span', { className: 've-list-tools' },
        mayDuplicate ? tool('⧉', t('duplicate'), () => {
          for (let j = list.length; j > i + 1; j--) swapOpen(j, j - 1);
          const copy = structuredClone(item);
          if (copy != null) delete copy.template_slot;
          list.splice(i + 1, 0, copy);
        }, { disabled: atMax(list) }) : null,
        !fixed && tool('↑', t('moveUp'), () => { if (field.formFieldsList) freezeFormFieldNames(list); swapOpen(i, i - 1); list.splice(i - 1, 0, ...list.splice(i, 1)); }, { disabled: i === 0 || !canShiftSections(field, list, i, i - 1), focusAt: i - 1 }),
        !fixed && tool('↓', t('moveDown'), () => { if (field.formFieldsList) freezeFormFieldNames(list); swapOpen(i, i + 1); list.splice(i + 1, 0, ...list.splice(i, 1)); }, { disabled: i === list.length - 1 || !canShiftSections(field, list, i, i + 1), focusAt: i + 1 }),
        !fixed && tool('✕', t('remove'), async () => {
          if (ctx.confirmRemove && !(await ctx.confirmRemove(`${kind ? `${kind}: ` : ''}${text}`))) return false;
          if (field.formFieldsList) freezeFormFieldNames(list);
          for (let j = i; j < list.length - 1; j++) swapOpen(j, j + 1);
          openItems.delete(key(list.length - 1));
          list.splice(i, 1);
        }, { danger: true, focusAt: i }));
      const fixedBadge = fixed && !field.locked && el('span', { className: 've-badge' }, t('section.fixed'));
      // A page's sections keep their tools in one menu (⋯), with the words visible.
      const menu = typed && field.name === 'sections' && tools.childElementCount ? sectionMenu(tools, `${kind ?? ''} ${text}`.trim()) : null;
      const details = el('details', { className: 've-list-item', open: openItems.has(key(i)) }, el('summary', {}, title, badge, fixedBadge, menu ?? tools));
      details.dataset.path = key(i);
      details.addEventListener('toggle', () => openItems[details.open ? 'add' : 'delete'](key(i)));
      const retitle = () => {
        const next = label(list[i], i);
        title.lastChild.textContent = next.text;
        if (badge) badge.hidden = !isSectionExpired(list[i]);
      };
      const insert = fixed && item.template_slot !== 0 && canPick && el('button', {
        type: 'button', className: 've-button ve-add-item', disabled: atMax(list),
      }, t('section.addPlus'));
      if (insert) {
        insert.setAttribute('aria-label', t('section.insertBefore', { section: text || kind }));
        insert.addEventListener('click', () => addAt(i));
      }
      const row = insert ? [insert, details] : [details];
      if (unknown) return row;
      if (single) {
        const wrapper = { value: item };
        const singleForm = el('div', { className: 've-form' },
          control({ ...single, name: 'value', label: single.label ?? field.label }, wrapper,
            { ...ctx, onChange: () => { list[i] = wrapper.value; retitle(); ctx.onChange(); } }, [...path, i]));
        details.append(singleForm);
      } else {
        const fields = typed ? (type?.fields ?? []) : (field.fields ?? []);
        const inner = buildForm(fields, item, { ...ctx, onChange: () => { retitle(); if (field.formFieldsList) updateListMeta(true); ctx.onChange(); } }, [...path, i]);
        details.append(fields.length ? inner : el('p', { className: 've-hint' }, t('section.nothingToSet')));
      }
      return row;
    }));
    updateListMeta(false);
  };
  async function addAt(index) {
    if (!canPick) return;
    if (atMax(holder[field.name] ?? [])) return;
    let item;
    if (typed) {
      const picking = ctx.pickItem?.(field, path, holder[field.name] ?? []);
      item = picking ? await picking : { [field.typeKey ?? 'type']: field.types[0].name, ...emptyValue({ widget: 'object', fields: field.types[0].fields }) };
      if (!item) return;
    } else item = single ? (emptyValue(single) ?? '') : emptyValue({ widget: 'object', fields: field.fields });
    const list = holder[field.name] ??= [];
    for (let i = list.length; i > index; i--) swapOpen(i, i - 1);
    list.splice(index, 0, item);
    openItems.add(key(index));
    touched = true;
    ctx.onChange();
    draw();
    const row = rowAt(index);
    row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    const first = row?.querySelector('input, textarea, select, [contenteditable]');
    if (first && field.name === 'sections' && first.closest('#ve-form')) {
      first.dataset.undoAddition = '';
      const edited = () => { delete first.dataset.undoAddition; };
      first.addEventListener('input', edited, { once: true });
      first.addEventListener('blur', edited, { once: true });
    }
    first?.focus({ preventScroll: true });
  }
  add.addEventListener('click', () => addAt(holder[field.name]?.length ?? 0));
  box.append(add);
  draw();
  return box;
}
