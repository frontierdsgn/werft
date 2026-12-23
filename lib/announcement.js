// A temporary announcement (an event, holidays, a move) near the top of the site, from the site
// setting a theme declares with fields.announcement(). Editors switch it on and off; its texts stay.
import { html, attr } from './html.js';

const filled = (value) => typeof value === 'string' && !!value.trim();

// The chosen one of the theme's templates (fields.announcement({ templates })): the first when nothing
// is chosen or the theme no longer has it, undefined for a theme without templates.
function templateOf(data, theme) {
  const ids = theme.settingsFields?.find((f) => f.name === 'announcement')?.fields?.find((f) => f.name === 'template')?.options.map((o) => o.value) ?? [];
  return ids.includes(data.template) ? data.template : ids[0];
}

// Renders `data` for ctx.announcement(), null while it is off or holds nothing to announce (a date
// or a link alone says nothing). `ctx` is the page's.
export function renderAnnouncement(data, ctx, { class: className, sizes = '(min-width: 40em) 20em, 100vw' } = {}) {
  if (data?.enabled !== true) return null;
  const { heading, date_line: date, text, image, link: more } = data;
  const picture = filled(image?.src) ? ctx.img(image, { alt: filled(image.alt) ? image.alt : '', sizes, loading: 'eager', class: 'werft-announcement-image' }) : null;
  if (!picture && !filled(heading) && !filled(text)) return null;
  const title = filled(heading) ? 'werft-announcement-heading' : null;
  const template = templateOf(data, ctx.theme);
  const out = html`<aside class="${['werft-announcement', className].filter(Boolean).join(' ')}"${attr('data-template', template)}${attr('aria-labelledby', title)}>
    ${picture}
    <div class="werft-announcement-body">
      ${title && html`<h2 class="werft-announcement-heading" id="${title}">${heading}</h2>`}
      ${filled(date) && html`<p class="werft-announcement-date">${date}</p>`}
      ${filled(text) && html`<div class="werft-announcement-text">${ctx.md(text)}</div>`}
      ${filled(more?.url) && html`<p class="werft-announcement-link"><a href="${more.url}"${more.new_window === true && html` target="_blank" rel="noopener"`}>${filled(more.label) ? more.label : more.url}</a></p>`}
    </div>
  </aside>`;
  return { out, template };
}
