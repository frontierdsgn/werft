// Rich text in the visual editor: an editable element holds the HTML that the site's Markdown
// renders, and its content is turned back into Markdown on every change. Only what the CMS's
// rich-text field offers survives: paragraphs, line breaks, bold, italic, links, headings, lists.
import { markdown, escape } from 'werft';
import { t } from './i18n.js';

const BLOCKS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote', 'section', 'article']);

// A link in Markdown: [text](address), the address in <…> where it has spaces or brackets, so it
// stays as it is. A link that opens in a new window is written as HTML, which Markdown keeps.
function linkMarkdown(a, inner) {
  const href = a.getAttribute('href') ?? '';
  if (a.getAttribute('target') === '_blank') return `<a href="${escape(href)}" target="_blank" rel="noopener">${inner}</a>`;
  const safe = href.replace(/[<>]/g, encodeURIComponent);
  return `[${inner}](${/[\s()\\]/.test(safe) ? `<${safe}>` : safe})`;
}

function inline(node) {
  let out = '';
  for (const child of node.childNodes) {
    if (child.nodeType === 3) { out += child.data.replace(/ /g, ' '); continue; }
    if (child.nodeType !== 1) continue;
    const name = child.localName;
    const inner = inline(child);
    if (name === 'br') out += '\n';
    else if (!inner.trim()) out += inner;
    else if (name === 'strong' || name === 'b') out += `**${inner}**`;
    else if (name === 'em' || name === 'i') out += `*${inner}*`;
    else if (name === 'a') out += linkMarkdown(child, inner);
    else if (BLOCKS.has(name)) out += `\n${inner}\n`;
    else out += inner;
  }
  return out;
}

const tidy = (text) => text.replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim();

export function toMarkdown(root) {
  const blocks = [];
  let run = '';
  const flush = () => { if (tidy(run)) blocks.push(tidy(run)); run = ''; };
  for (const child of root.childNodes) {
    const name = child.nodeType === 1 ? child.localName : '';
    if (!BLOCKS.has(name)) { run += child.nodeType === 3 ? child.data : child.nodeType === 1 ? inline({ childNodes: [child] }) : ''; continue; }
    flush();
    if (name === 'ul' || name === 'ol') {
      const items = [...child.children].filter((li) => li.localName === 'li').map((li, i) => `${name === 'ol' ? `${i + 1}.` : '-'} ${tidy(inline(li)).replace(/\n/g, ' ')}`);
      if (items.length) blocks.push(items.join('\n'));
    } else if (/^h[1-6]$/.test(name)) {
      const text = tidy(inline(child)).replace(/\n/g, ' ');
      if (text) blocks.push(`${'#'.repeat(Number(name[1]))} ${text}`);
    } else if (name === 'blockquote') {
      const text = toMarkdown(child);
      if (text) blocks.push(text.split('\n').map((line) => `> ${line}`).join('\n'));
    } else if (child.querySelector(':scope > p, :scope > div, :scope > ul, :scope > ol, :scope > h2, :scope > h3')) {
      const text = toMarkdown(child);
      if (text) blocks.push(text);
    } else {
      const text = tidy(inline(child));
      if (text) blocks.push(text);
    }
  }
  flush();
  return blocks.join('\n\n');
}

// Keep the formatting and links in the prefix that fits. Cut between graphemes, including
// when the paste lands inside an existing formatted run.
export function trimRichText(root, max, length) {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4); // SHOW_TEXT
  const ends = [];
  const graphemes = new Intl.Segmenter();
  while (walker.nextNode()) {
    const node = walker.currentNode;
    for (const { segment, index } of graphemes.segment(node.data)) ends.push([node, index + segment.length]);
  }
  const range = doc.createRange();
  range.setStart(root, 0);
  let low = 0;
  let high = ends.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    range.setEnd(...ends[mid - 1]);
    if (length(toMarkdown(range.cloneContents())) <= max) low = mid;
    else high = mid - 1;
  }
  range.setEnd(...(low ? ends[low - 1] : [root, 0]));
  const prefix = range.cloneContents();
  root.replaceChildren(prefix);
  return toMarkdown(root);
}

// Whether a text survives being edited this way. Markdown the conversion cannot write back (code,
// images, nested lists, escaped characters) is edited as Markdown source instead.
export function editableAsRich(value) {
  const html = markdown(value);
  return markdown(toMarkdown(new DOMParser().parseFromString(html, 'text/html').body)) === html;
}

// The address, window and rel of each link in the HTML the Markdown `value` renders, in order. The
// address is as written (Markdown renders "a b.pdf" as "a%20b.pdf").
export function storedLinks(value) {
  const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const written = (href) => { try { return decodeURI(href); } catch { return href; } };
  return [...markdown(value).matchAll(/<a\b([^>]*)>/g)].map(([, attributes]) => Object.fromEntries(
    [...attributes.matchAll(/([a-z-]+)="([^"]*)"/g)].filter(([, name]) => ['href', 'target', 'rel'].includes(name))
      .map(([, name, v]) => [name, name === 'href' ? written(decode(v)) : decode(v)])));
}

// The page shows links as they lead from it (../kontakt/, a file not yet saved); while its text is
// edited, they hold what the content stores (kontakt.html), so they are kept as they were.
export function restoreLinks(element, value) {
  const stored = storedLinks(value);
  const shown = [...element.querySelectorAll('a')];
  if (stored.length !== shown.length) return;
  shown.forEach((a, i) => {
    for (const name of ['href', 'target', 'rel']) {
      if (stored[i][name] === undefined) a.removeAttribute(name); else a.setAttribute(name, stored[i][name]);
    }
  });
}

const setWindow = (a, newWindow) => {
  if (newWindow) { a.setAttribute('target', '_blank'); a.setAttribute('rel', 'noopener'); } else { a.removeAttribute('target'); a.removeAttribute('rel'); }
};

// Opens the link dialog (pickLink(current, { newWindow }) → { href, text, newWindow } | null) for
// the selected text in `doc` and links it, changes or removes its link, or inserts a new link where
// nothing is selected. Returns false when nothing changed.
async function link(doc, pickLink) {
  const selection = doc.getSelection();
  const range = selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  const node = range?.commonAncestorContainer;
  const element = node?.nodeType === 1 ? node : node?.parentElement;
  const editable = element?.closest('[contenteditable="true"]');
  if (!editable) return false;
  const anchor = element.closest('a[href]');
  const picked = await pickLink(anchor?.getAttribute('href') ?? '', { newWindow: anchor?.getAttribute('target') === '_blank' });
  if (!editable.isConnected) return false;
  editable.focus();
  if (picked && anchor?.isConnected) range.selectNodeContents(anchor);
  selection.removeAllRanges();
  selection.addRange(range);
  if (!picked) return false;
  if (!picked.href) { doc.execCommand('unlink'); return true; }
  if (range.collapsed) doc.execCommand('insertHTML', false, `<a href="${escape(picked.href)}"${picked.newWindow ? ' target="_blank" rel="noopener"' : ''}>${escape(picked.text || picked.href)}</a>`);
  else doc.execCommand('createLink', false, picked.href);
  for (const a of editable.querySelectorAll('a[href]')) {
    if (a.getAttribute('href') === picked.href && selection.containsNode(a, true)) setWindow(a, picked.newWindow);
  }
  return true;
}

// A small formatting bar for an editable element in `doc` (the page frame or the editor itself).
export function formatBar(doc, onChange, pickLink) {
  const bar = document.createElement('div');
  bar.className = 've-format';
  const commands = [
    [t('format.bold'), t('format.boldTitle'), () => doc.execCommand('bold'), 've-fmt-bold'],
    [t('format.italic'), t('format.italicTitle'), () => doc.execCommand('italic'), 've-fmt-italic'],
    [t('format.link'), t('format.linkTitle'), () => link(doc, pickLink)],
    [t('format.heading'), t('format.headingTitle'), () => doc.execCommand('formatBlock', false, 'h2')],
    [t('format.subheading'), t('format.subheadingTitle'), () => doc.execCommand('formatBlock', false, 'h3')],
    [t('format.paragraph'), t('format.paragraphTitle'), () => doc.execCommand('formatBlock', false, 'p')],
    [t('format.list'), t('format.listTitle'), () => doc.execCommand('insertUnorderedList')],
    [t('format.numbered'), t('format.numberedTitle'), () => doc.execCommand('insertOrderedList')],
  ];
  for (const [text, label, run, className] of commands) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.title = label;
    if (className) button.className = className;
    // The selection stays in the edited element while the button is pressed.
    button.addEventListener('mousedown', (event) => event.preventDefault());
    button.addEventListener('click', async () => { if ((await run()) !== false) onChange(); });
    bar.append(button);
  }
  return bar;
}
