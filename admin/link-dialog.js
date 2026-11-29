// The link dialog of rich text and link fields: what a link leads to is chosen, not typed as an
// address. A page or post, a document or a place on the page is picked from a list with a search;
// a phone number, an e-mail address or another website is typed and checked (links.js). Works with
// the keyboard alone: arrow keys choose the kind, Enter in the search takes the first match.
import { safeURL } from 'werft';
import { linkValue, linkKind, matchTargets, isWebLink } from './links.js';
import { t } from './i18n.js';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
};
const uid = () => `ve-${Math.random().toString(36).slice(2)}`;

// Resolves with { href, text, newWindow } (href '' removes the link; text: what a new link shows;
// newWindow: open another website in a new window), or null when the dialog is closed without a
// choice. targets: [{ kind: 'page' | 'document' | 'anchor', value, label, note }], the value as
// stored. windowChoice: whether "In neuem Fenster öffnen" is offered; newWindow: its state.
export function chooseLink(dialog, { current = '', targets = [], windowChoice = true, newWindow = false } = {}) {
  const kinds = [
    ['page', t('link.page')], ['document', t('link.document')], ['anchor', t('link.anchor')],
    ['phone', t('link.phone')], ['email', t('link.email')], ['web', t('link.web')],
  ];
  const typed = {
    phone: { label: t('link.phoneLabel'), hint: t('link.phoneHint'), error: t('link.phoneError'), mode: 'tel', show: (v) => v.replace(/^tel:/i, '') },
    email: { label: t('link.emailLabel'), hint: '', error: t('link.emailError'), mode: 'email', show: (v) => v.replace(/^mailto:/i, '') },
    web: { label: t('link.webLabel'), hint: t('link.webHint'), error: t('link.webError'), mode: 'url', show: (v) => v },
  };
  const empty = { page: t('link.noPages'), document: t('link.noDocuments'), anchor: t('link.noAnchors') };
  const start = linkKind(current, targets);
  let kind = start;
  let result = null;
  const finish = (value) => { result = value; dialog.close(); };
  // A listed target is checked like a typed address.
  const pick = (target) => {
    if (safeURL(target.value)) finish({ href: target.value, text: target.label, newWindow: false });
    else error.textContent = t('link.unsafe');
  };

  const group = el('div', { className: 've-radios' });
  const radioName = uid();
  for (const [value, label] of kinds) {
    const input = el('input', { type: 'radio', name: radioName, value, checked: value === kind });
    input.addEventListener('change', () => { kind = value; show(); });
    group.append(el('label', { className: 've-radio' }, input, el('span', {}, label)));
  }
  const body = el('div', { className: 've-link-body' });
  const error = el('p', { className: 've-error', role: 'alert' });
  const actions = el('div', { className: 've-actions' });

  function show() {
    error.textContent = '';
    actions.replaceChildren();
    if (current) {
      const remove = el('button', { type: 'button', className: 've-tool ve-danger' }, t('link.remove'));
      remove.addEventListener('click', () => finish({ href: '', text: '', newWindow: false }));
      actions.append(remove);
    }
    if (typed[kind]) {
      const { label, hint, mode, error: message, show: shown } = typed[kind];
      const input = el('input', { type: 'text', inputMode: mode, autocomplete: 'off', value: kind === start ? shown(current) : '' });
      // Only a link to another website may open in a new window.
      const box = kind === 'web' && windowChoice && el('input', { type: 'checkbox', checked: newWindow });
      const apply = () => {
        const text = input.value.trim();
        // An address that was there stays as it is while it is unchanged and safe (kontakt/).
        const kept = kind === start && current && text === shown(current).trim() && safeURL(current) ? current : null;
        const href = kept ?? linkValue(kind, text);
        // Only another website opens in a new window.
        if (href) finish({ href, text: text.replace(/^(tel|mailto):\s*/i, ''), newWindow: !!box?.checked && isWebLink(href) });
        else { error.textContent = message; input.focus(); }
      };
      input.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); apply(); } });
      const ok = el('button', { type: 'button', className: 've-primary' }, t('link.apply'));
      ok.addEventListener('click', apply);
      actions.append(ok);
      body.replaceChildren(el('label', {}, el('span', {}, label), input), hint ? el('p', { className: 've-hint' }, hint) : null,
        box ? el('label', { className: 've-radio' }, box, el('span', {}, t('link.newWindow'))) : null);
      return input;
    }
    const items = targets.filter((target) => target.kind === kind);
    const search = el('input', { type: 'search', autocomplete: 'off' });
    const list = el('ul', { className: 've-link-list' });
    const draw = () => {
      const found = matchTargets(items, search.value);
      list.replaceChildren(...found.map((target) => {
        const choose = el('button', { type: 'button', className: 've-link-target' },
          el('strong', {}, target.label), el('small', {}, [target.note, target.value].filter(Boolean).join(' · ')));
        if (target.value === current) { choose.classList.add('ve-current'); choose.setAttribute('aria-current', 'true'); }
        choose.addEventListener('click', () => pick(target));
        return el('li', {}, choose);
      }));
      if (!found.length) list.append(el('li', { className: 've-hint' }, items.length ? t('link.noMatch') : empty[kind]));
    };
    search.addEventListener('input', draw);
    search.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        const first = matchTargets(items, search.value)[0];
        if (first) pick(first);
      } else if (event.key === 'ArrowDown') { event.preventDefault(); list.querySelector('button')?.focus(); }
    });
    // Up and down move through the list; up from the first goes back to the search.
    list.addEventListener('keydown', (event) => {
      const buttons = [...list.querySelectorAll('button')];
      const at = buttons.indexOf(document.activeElement);
      if (at < 0 || !['ArrowDown', 'ArrowUp'].includes(event.key)) return;
      event.preventDefault();
      (event.key === 'ArrowDown' ? buttons[at + 1] ?? buttons[at] : buttons[at - 1] ?? search).focus();
    });
    draw();
    body.replaceChildren(items.length ? el('label', {}, el('span', {}, t('link.search')), search) : null, list);
    return items.length ? search : null;
  }

  const cancel = el('button', { type: 'button', className: 've-tool' }, t('cancel'));
  cancel.addEventListener('click', () => dialog.close());
  const title = el('h2', { id: uid() }, current ? t('link.change') : t('link.title'));
  dialog.setAttribute('aria-labelledby', title.id);
  dialog.replaceChildren(el('header', {}, title, cancel), el('fieldset', { className: 've-link-kinds' }, el('legend', {}, t('link.kind')), group), body, error, actions);
  const first = show();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => { dialog.replaceChildren(); resolve(result); }, { once: true });
    dialog.showModal();
    (first ?? group.querySelector('input:checked')).focus();
  });
}
