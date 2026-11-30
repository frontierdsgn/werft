// Accessible form controls and hidden gateway fields for themes (`ctx.formFields`, `ctx.formHidden`).
// The theme keeps its own <form> and styles; werft renders labelled controls, hints, inline
// validation errors, honeypot, _lang, _redirect and Turnstile when configured.
import { html, raw, attr, safeURL } from './html.js';

const FIELD_TYPES = new Set(['text', 'email', 'tel', 'select', 'checkbox', 'textarea', 'consent']);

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

function slugName(value) {
  return stripMarks(value)
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function slugId(value) {
  return stripMarks(value)
    .toLowerCase()
    .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Normalizes a select field's options: either a newline-separated string (as the editor saves) or
// an array of strings / { label, value } objects (when a theme builds fields programmatically).
function parseOptions(rawOptions) {
  if (typeof rawOptions === 'string') {
    return rawOptions.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((label) => ({ label, value: label }));
  }
  if (!Array.isArray(rawOptions)) return [];
  return rawOptions.flatMap((entry) => {
    if (typeof entry === 'string') {
      const label = entry.trim();
      return label ? [{ label, value: label }] : [];
    }
    if (entry && typeof entry === 'object') {
      const label = String(entry.label ?? entry.value ?? '').trim();
      const value = String(entry.value ?? entry.label ?? '').trim();
      return label || value ? [{ label: label || value, value: value || label }] : [];
    }
    return [];
  });
}

// Gateway discards fields starting with "_" and "cf-turnstile-response", so derived or unsafe names
// are sanitized to keep every visitor field accepted and stored.
const isAllowedFieldName = (name) => !!name && !name.startsWith('_') && name !== 'cf-turnstile-response';

function deriveFieldName(field, type, index, usedNames, isEn) {
  const explicit = stripMarks(field.name ?? '').trim();
  if (isAllowedFieldName(explicit)) {
    usedNames.add(explicit);
    return explicit;
  }
  let base = '';
  if (type === 'email' && !usedNames.has('email')) base = 'email';
  else if (type === 'consent') base = isEn ? 'consent' : 'einwilligung';
  else base = slugName(field.label) || (type === 'email' ? 'email' : `feld_${index + 1}`);
  let candidate = base;
  let n = 2;
  while (usedNames.has(candidate) || !isAllowedFieldName(candidate)) candidate = `${base}_${n++}`;
  usedNames.add(candidate);
  return candidate;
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
export function renderFormFields(input, { lang = 'de', url = (p) => p, resolveLink = (p) => url(p), defaultPrivacy = null, usedIds = new Set(), includeScript = true } = {}) {
  const { slug, list } = extractFields(input);
  if (!list.length) return raw('');
  const copy = copyFor(lang);
  const isEn = copy === COPY.en;
  const slugPart = slugId(slug);
  const usedNames = new Set();

  const items = list.map((field, index) => {
    const rawType = typeof field.type === 'string' ? field.type.trim().toLowerCase() : 'text';
    const type = FIELD_TYPES.has(rawType) ? rawType : 'text';
    const name = deriveFieldName(field, type, index, usedNames, isEn);
    const idBase = `wf-${slugPart ? `${slugPart}-` : ''}${slugId(name) || `field-${index + 1}`}`;
    const id = uniqueId(idBase, usedIds);
    const required = field.required === true;
    const rawLabel = typeof field.label === 'string' && field.label.trim() ? field.label.trim() : '';
    const label = rawLabel || (type === 'consent' ? copy.consentText : stripMarks(field.name ?? '').trim() || copy.labels[type]);
    const hint = typeof field.hint === 'string' && field.hint.trim() ? field.hint.trim() : '';
    const placeholder = typeof field.placeholder === 'string' && field.placeholder.trim() ? field.placeholder.trim() : '';
    const describedBy = hint ? `${id}-hint` : '';
    const hintTag = hint ? html`<p class="werft-field-hint" id="${id}-hint">${hint}</p>` : '';
    const errorTag = html`<p class="werft-field-error" id="${id}-error" hidden></p>`;
    const star = required ? html` <span class="werft-field-required" aria-hidden="true">*</span>` : '';

    if (type === 'checkbox' || type === 'consent') {
      let labelContent = html`${label}`;
      if (type === 'consent') {
        const rawPrivacy = typeof field.privacy_url === 'string' && field.privacy_url.trim() ? field.privacy_url.trim() : defaultPrivacy;
        const privacyHref = rawPrivacy && safeURL(rawPrivacy) ? resolveLink(rawPrivacy) : null;
        const privacyText = typeof field.privacy_label === 'string' && field.privacy_label.trim() ? field.privacy_label.trim() : copy.privacyLabel;
        labelContent = consentLabel(label, privacyHref, privacyText);
      }
      return html`<div class="werft-field werft-field-${type}" data-werft-field data-werft-type="${type}" data-werft-lang="${lang}">
        <div class="werft-field-check">
          <input class="werft-field-input" type="checkbox" id="${id}" name="${name}" value="${copy.yes}"${attr('required', required)}${attr('aria-describedby', describedBy)}>
          <label class="werft-field-label" for="${id}">${labelContent}${star}</label>
        </div>
        ${hintTag}${errorTag}
      </div>`;
    }

    let control;
    if (type === 'textarea') {
      control = html`<textarea class="werft-field-input" id="${id}" name="${name}" rows="5"${attr('required', required)}${attr('placeholder', placeholder)}${attr('aria-describedby', describedBy)}></textarea>`;
    } else if (type === 'select') {
      const options = parseOptions(field.options);
      control = html`<select class="werft-field-input" id="${id}" name="${name}"${attr('required', required)}${attr('aria-describedby', describedBy)}>
        <option value="">${copy.choose}</option>
        ${options.map((opt) => html`<option value="${opt.value}">${opt.label}</option>`)}
      </select>`;
    } else {
      const autocomplete = typeof field.autocomplete === 'string' && field.autocomplete.trim()
        ? field.autocomplete.trim()
        : type === 'email' ? 'email' : type === 'tel' ? 'tel' : '';
      control = html`<input class="werft-field-input" type="${type}" id="${id}" name="${name}"${attr('required', required)}${attr('placeholder', placeholder)}${attr('autocomplete', autocomplete)}${attr('aria-describedby', describedBy)}>`;
    }

    return html`<div class="werft-field werft-field-${type}" data-werft-field data-werft-type="${type}" data-werft-lang="${lang}">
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
  const siteKey = String(options.turnstileSiteKey ?? form?.turnstile_site_key ?? turnstileSiteKey ?? '').trim();
  return html`<input type="text" name="_gotcha" tabindex="-1" autocomplete="off" aria-hidden="true" hidden>
    <input type="hidden" name="_lang" value="${lang}">
    ${redirect ? html`<input type="hidden" name="_redirect" value="${redirect}">` : ''}
    ${siteKey ? html`<div class="cf-turnstile" data-sitekey="${siteKey}"></div>${!preview && includeTurnstileScript ? html`<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>` : ''}` : ''}`;
}

// The browser half, written to _werft/form.js: validates werft-rendered controls on submit and
// displays accessible inline error messages in German or English, keeping native form submission
// intact when valid. Without JS, native HTML constraint validation still protects required fields.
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
    const empty = control.required && (control.type === 'checkbox' ? !control.checked : !control.value.trim());
    if (empty || control.validity.valueMissing) {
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
  for (const box of document.querySelectorAll('[data-werft-field]')) {
    const form = box.closest('form');
    if (form) forms.add(form);
  }
  for (const form of forms) {
    if (form.werftForm) continue;
    form.werftForm = true;
    form.noValidate = true;
    const validateBox = (box) => {
      const control = box.querySelector('input, select, textarea');
      if (!control || control.disabled) return null;
      const message = messageFor(box, control);
      showError(box, control, message);
      return message ? control : null;
    };
    for (const box of form.querySelectorAll('[data-werft-field]')) {
      const control = box.querySelector('input, select, textarea');
      if (!control) continue;
      const recheck = () => { if (box.classList.contains('werft-field-invalid')) validateBox(box); };
      control.addEventListener('input', recheck);
      control.addEventListener('change', recheck);
    }
    form.addEventListener('submit', (event) => {
      let firstInvalid = null;
      let otherInvalid = null;
      for (const control of form.elements) {
        if (!control || control.disabled || control.type === 'hidden' || control.hidden) continue;
        const box = control.closest('[data-werft-field]');
        if (box) {
          const invalid = validateBox(box);
          if (invalid && !firstInvalid) firstInvalid = invalid;
        } else if (typeof control.checkValidity === 'function' && !control.checkValidity() && !otherInvalid) {
          otherInvalid = control;
        }
      }
      if (firstInvalid) {
        event.preventDefault();
        firstInvalid.focus();
      } else if (otherInvalid) {
        event.preventDefault();
        otherInvalid.reportValidity();
      }
    });
  }
}

// ASCII only, so it reads the same whatever charset a host serves it with.
export const FORM_SCRIPT = `// werft forms (lib/forms.js)\n(${client})();\n`;
