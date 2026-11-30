// Accessible form controls and hidden gateway fields for themes (`ctx.formFields`, `ctx.formHidden`).
// The theme keeps its own <form> and styles; werft renders labelled controls, hints, inline
// validation errors, honeypot, _lang, _redirect and Turnstile when configured.
import { html, raw, attr, safeURL } from './html.js';

const FIELD_TYPES = new Set(['text', 'email', 'tel', 'select', 'checkbox', 'textarea', 'consent']);

// Language-independent default field names by type so submissions stay in one column across
// translations and label edits.
const DEFAULT_FIELD_NAMES = {
  text: 'text',
  email: 'email',
  tel: 'telefon',
  select: 'auswahl',
  checkbox: 'ankreuzen',
  textarea: 'nachricht',
  consent: 'einwilligung',
};

const COPY = {
  de: {
    choose: '– bitte wählen –',
    yes: 'Ja',
    consentText: 'Ich habe die Datenschutzerklärung gelesen und stimme der Verarbeitung meiner Angaben zu.',
    privacyLabel: 'Datenschutzerklärung',
    labels: { text: 'Text', email: 'E-Mail', tel: 'Telefon', select: 'Auswahl', checkbox: 'Ankreuzen', textarea: 'Nachricht', consent: 'Einwilligung' },
  },
  en: {
    choose: '– please choose –',
    yes: 'Yes',
    consentText: 'I have read the privacy policy and agree to the processing of my details.',
    privacyLabel: 'privacy policy',
    labels: { text: 'Text', email: 'Email', tel: 'Phone', select: 'Choice', checkbox: 'Checkbox', textarea: 'Message', consent: 'Consent' },
  },
};

const copyFor = (lang) => (String(lang ?? 'de').toLowerCase().split('-')[0] === 'en' ? COPY.en : COPY.de);

// Strips visual-map private-use markers (\uE000-\uE01F) when deriving HTML names and IDs.
const stripMarks = (value) => String(value ?? '').replace(/[\uE000-\uE01F]/g, '');

function slugId(value) {
  return stripMarks(value)
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .split('-').filter(Boolean).join('-');
}

// Normalizes a select field's options from the newline-separated string saved by the editor.
function parseOptions(rawOptions) {
  if (typeof rawOptions !== 'string') return [];
  return rawOptions.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((label) => ({ label, value: label }));
}

// Gateway discards fields starting with "_" and "cf-turnstile-response", so derived or unsafe names
// are sanitized to keep every visitor field accepted and stored.
export const isAllowedFieldName = (name) => !!name && !name.startsWith('_') && name !== 'cf-turnstile-response';
const normalizeType = (rawType) => {
  const type = typeof rawType === 'string' ? rawType.trim().toLowerCase() : 'text';
  return FIELD_TYPES.has(type) ? type : 'text';
};

// Writes resolved names into every unnamed existing field so adding, removing or reordering
// never shifts existing submission columns. Returns the set of resolved names.
export function freezeFormFieldNames(existing = []) {
  const list = Array.isArray(existing) ? existing : [];
  const resolved = resolveFormFieldNames(list);
  const used = new Set();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const name = resolved.get(item);
    if (name) {
      if (!isAllowedFieldName(stripMarks(item.name ?? '').trim())) item.name = name;
      used.add(name);
    }
  }
  return used;
}

// Freezes unnamed existing fields and returns the next unique name for `type`.
export function nextFormFieldName(type, existing = []) {
  const used = freezeFormFieldNames(existing);
  const base = DEFAULT_FIELD_NAMES[normalizeType(type)] ?? 'text';
  let candidate = base;
  let n = 2;
  while (used.has(candidate) || !isAllowedFieldName(candidate)) candidate = `${base}_${n++}`;
  return candidate;
}

// Resolves stable, collision-free names once over a whole form's fields array: explicit valid names
// are reserved first, then unnamed fields get language-independent type-based names.
export function resolveFormFieldNames(fields = []) {
  const names = new Map();
  const used = new Set();
  for (const field of fields) {
    if (!field || typeof field !== 'object') continue;
    const explicit = stripMarks(field.name ?? '').trim();
    if (isAllowedFieldName(explicit)) {
      names.set(field, explicit);
      used.add(explicit);
    }
  }
  for (const field of fields) {
    if (!field || typeof field !== 'object' || names.has(field)) continue;
    const base = DEFAULT_FIELD_NAMES[normalizeType(field.type)] ?? 'text';
    let candidate = base;
    let n = 2;
    while (used.has(candidate) || !isAllowedFieldName(candidate)) candidate = `${base}_${n++}`;
    used.add(candidate);
    names.set(field, candidate);
  }
  return names;
}

function uniqueId(base, usedIds) {
  let candidate = base;
  let n = 2;
  while (usedIds.has(candidate)) candidate = `${base}-${n++}`;
  usedIds.add(candidate);
  return candidate;
}

// Renders consent text with a safe link to the privacy page. If `privacyLabel` appears in `text`,
// that exact substring is linked; otherwise the link follows after a space.
function consentLabel(text, privacyHref, privacyLabel) {
  if (!privacyHref || !safeURL(privacyHref)) return html`${text}`;
  const needle = privacyLabel.trim();
  if (needle) {
    const at = text.toLowerCase().indexOf(needle.toLowerCase());
    if (at >= 0) {
      return html`${text.slice(0, at)}<a class="werft-field-link" href="${privacyHref}">${text.slice(at, at + needle.length)}</a>${text.slice(at + needle.length)}`;
    }
  }
  return html`${text} <a class="werft-field-link" href="${privacyHref}">${needle || privacyHref}</a>`;
}

// Normalizes the first argument of `ctx.formFields()`: a form object, a list of fields, or a single field.
function extractFields(input) {
  if (!input || typeof input !== 'object') return { slug: '', list: [] };
  if (Array.isArray(input)) return { slug: '', list: input.filter((f) => f && typeof f === 'object') };
  if (Array.isArray(input.fields)) return { slug: typeof input.slug === 'string' ? input.slug : '', list: input.fields.filter((f) => f && typeof f === 'object') };
  if ('type' in input || 'label' in input || 'name' in input) return { slug: '', list: [input] };
  return { slug: '', list: [] };
}

// Renders labelled, accessible controls for `ctx.formFields(form)`.
export function renderFormFields(input, { lang = 'de', url = (p) => p, resolveLink = (p) => url(p), defaultPrivacy = null, knownFields = new WeakMap(), usedIds = new Set(), includeScript = true } = {}) {
  const { slug, list } = extractFields(input);
  if (!list.length) return raw('');
  const copy = copyFor(lang);
  // Resolve names for fields not already mapped from a known form in content.forms.
  const localNames = resolveFormFieldNames(list.filter((f) => !knownFields.has(f)));

  const items = list.map((field, index) => {
    const type = normalizeType(field.type);
    const known = knownFields.get(field);
    const name = known?.name ?? localNames.get(field) ?? nextFormFieldName(type);
    const slugPart = slugId(slug || known?.slug || '');
    const idBase = `wf-${slugPart ? `${slugPart}-` : ''}${slugId(name) || `field-${index + 1}`}`;
    const id = uniqueId(idBase, usedIds);
    const required = field.required === true;
    const rawLabel = typeof field.label === 'string' && field.label.trim() ? field.label.trim() : '';
    const label = rawLabel || (type === 'consent' ? copy.consentText : stripMarks(field.name ?? '').trim() || copy.labels[type]);
    const hint = typeof field.hint === 'string' && field.hint.trim() ? field.hint.trim() : '';
    const placeholder = typeof field.placeholder === 'string' && field.placeholder.trim() ? field.placeholder.trim() : '';
    const hintId = hint ? uniqueId(`${id}-hint`, usedIds) : '';
    const errorId = uniqueId(`${id}-error`, usedIds);
    const hintTag = hint ? html`<p class="werft-field-hint" id="${hintId}">${hint}</p>` : '';
    const errorTag = html`<p class="werft-field-error" id="${errorId}" hidden></p>`;
    const star = required ? html` <span class="werft-field-required" aria-hidden="true">*</span>` : '';

    if (type === 'checkbox' || type === 'consent') {
      let labelContent = html`${label}`;
      if (type === 'consent') {
        const rawPrivacy = typeof field.privacy_url === 'string' && field.privacy_url.trim() ? field.privacy_url.trim() : defaultPrivacy;
        const privacyHref = rawPrivacy && safeURL(rawPrivacy) ? resolveLink(rawPrivacy) : null;
        const privacyText = typeof field.privacy_label === 'string' && field.privacy_label.trim() ? field.privacy_label.trim() : copy.privacyLabel;
        labelContent = consentLabel(label, privacyHref, privacyText);
      }
      return html`<div class="werft-field werft-field-${type}" data-werft-control data-werft-type="${type}" data-werft-lang="${lang}">
        <div class="werft-field-check">
          <input class="werft-field-input" type="checkbox" id="${id}" name="${name}" value="${copy.yes}"${attr('required', required)}${attr('aria-describedby', hintId)}>
          <label class="werft-field-label" for="${id}">${labelContent}${star}</label>
        </div>
        ${hintTag}${errorTag}
      </div>`;
    }

    let control;
    if (type === 'textarea') {
      control = html`<textarea class="werft-field-input" id="${id}" name="${name}" rows="5"${attr('required', required)}${attr('placeholder', placeholder)}${attr('aria-describedby', hintId)}></textarea>`;
    } else if (type === 'select') {
      const options = parseOptions(field.options);
      control = html`<select class="werft-field-input" id="${id}" name="${name}"${attr('required', required)}${attr('aria-describedby', hintId)}>
        <option value="">${copy.choose}</option>
        ${options.map((opt) => html`<option value="${opt.value}">${opt.label}</option>`)}
      </select>`;
    } else {
      const autocomplete = type === 'email' ? 'email' : type === 'tel' ? 'tel' : '';
      control = html`<input class="werft-field-input" type="${type}" id="${id}" name="${name}"${attr('required', required)}${attr('placeholder', placeholder)}${attr('autocomplete', autocomplete)}${attr('aria-describedby', hintId)}>`;
    }

    return html`<div class="werft-field werft-field-${type}" data-werft-control data-werft-type="${type}" data-werft-lang="${lang}">
      <label class="werft-field-label" for="${id}">${label}${star}</label>
      ${control}${hintTag}${errorTag}
    </div>`;
  });

  return html`${items}${includeScript ? html`<script src="${url('_werft/form.js')}" defer></script>` : ''}`;
}

// Same safe root-relative redirect rule enforced by gateway/submissions.js.
const SAFE_REDIRECT = /^\/(?![/\\])[^\x00-\x20\x7f\\]*$/;
function safeRedirectPath(value) {
  if (typeof value !== 'string' || !SAFE_REDIRECT.test(value)) return null;
  try {
    return new URL(value, 'https://werft.invalid').pathname.startsWith('//') ? null : value;
  } catch {
    return null;
  }
}

// Renders the hidden gateway parts for `ctx.formHidden(form, options)`: honeypot, `_lang`,
// optional `_redirect` and Cloudflare Turnstile widget when configured.
export function renderFormHidden(form, options = {}, { lang = 'de', resolveRedirect = (v) => v, turnstileSiteKey, preview = false, includeTurnstileScript = true } = {}) {
  const rawRedirect = options.redirect ?? form?.redirect;
  const resolved = typeof rawRedirect === 'string' && rawRedirect.trim() ? resolveRedirect(rawRedirect.trim()) : null;
  const redirect = safeRedirectPath(resolved);
  const siteKey = String(options.turnstileSiteKey ?? turnstileSiteKey ?? '').trim();
  return html`<input type="text" name="_gotcha" tabindex="-1" autocomplete="off" aria-hidden="true" hidden>
    <input type="hidden" name="_lang" value="${lang}">
    ${redirect ? html`<input type="hidden" name="_redirect" value="${redirect}">` : ''}
    ${siteKey ? html`<div class="cf-turnstile" data-sitekey="${siteKey}"></div>${!preview && includeTurnstileScript ? html`<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>` : ''}` : ''}`;
}

// The browser half, written to _werft/form.js: keeps native HTML constraint validation intact
// (so theme submit handlers never run with invalid fields) and renders accessible inline error
// messages in German or English via a capturing `invalid` listener on werft-rendered controls.
function client() {
  const MESSAGES = {
    de: {
      required: 'Bitte f\u00fcllen Sie dieses Feld aus.',
      select: 'Bitte w\u00e4hlen Sie eine M\u00f6glichkeit aus.',
      checkbox: 'Bitte setzen Sie hier ein H\u00e4kchen.',
      consent: 'Bitte stimmen Sie zu, um das Formular abzuschicken.',
      email: 'Bitte geben Sie eine g\u00fcltige E-Mail-Adresse ein.',
    },
    en: {
      required: 'Please fill in this field.',
      select: 'Please choose an option.',
      checkbox: 'Please tick this box.',
      consent: 'Please agree to send this form.',
      email: 'Please enter a valid email address.',
    },
  };
  const textsOf = (box) => {
    const code = (box.getAttribute('data-werft-lang') || document.documentElement.lang || 'de').toLowerCase().split('-')[0];
    return code === 'en' ? MESSAGES.en : MESSAGES.de;
  };
  const describe = (control, errorId, on) => {
    const parts = (control.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean).filter((id) => id !== errorId);
    if (on && errorId) parts.push(errorId);
    if (parts.length) control.setAttribute('aria-describedby', parts.join(' '));
    else control.removeAttribute('aria-describedby');
  };
  const messageFor = (box, control) => {
    const t = textsOf(box);
    const type = box.getAttribute('data-werft-type') || '';
    if (control.validity.valueMissing) {
      if (type === 'consent') return t.consent;
      if (type === 'checkbox' || control.type === 'checkbox') return t.checkbox;
      if (type === 'select' || control.tagName === 'SELECT') return t.select;
      return t.required;
    }
    if (!control.validity.valid) {
      if (control.validity.typeMismatch && control.type === 'email') return t.email;
      return control.validationMessage || t.required;
    }
    return '';
  };
  const showError = (box, control, message) => {
    const error = box.querySelector('.werft-field-error');
    if (error) {
      error.textContent = message;
      error.hidden = !message;
      describe(control, error.id, !!message);
    }
    box.classList.toggle('werft-field-invalid', !!message);
    if (message) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
  };
  const forms = new Set();
  for (const box of document.querySelectorAll('[data-werft-control]')) {
    const form = box.closest('form');
    if (form) forms.add(form);
  }
  for (const form of forms) {
    if (form.werftForm) continue;
    form.werftForm = true;
    let focused = false;
    form.addEventListener('invalid', (event) => {
      const control = event.target;
      const box = control?.closest?.('[data-werft-control]');
      if (!box) return;
      event.preventDefault();
      showError(box, control, messageFor(box, control));
      if (!focused) {
        focused = true;
        control.focus();
        setTimeout(() => { focused = false; }, 0);
      }
    }, true);
    for (const box of form.querySelectorAll('[data-werft-control]')) {
      const control = box.querySelector('input, select, textarea');
      if (!control) continue;
      const recheck = () => {
        if (!box.classList.contains('werft-field-invalid')) return;
        showError(box, control, messageFor(box, control));
      };
      control.addEventListener('input', recheck);
      control.addEventListener('change', recheck);
    }
  }
}

// ASCII only, so it reads the same whatever charset a host serves it with.
export const FORM_SCRIPT = `// werft forms (lib/forms.js)\n(${client})();\n`;
