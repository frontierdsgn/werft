import { t } from './i18n.js';

const text = (value) => typeof value === 'string' ? value.trim() : '';

export function helpContent(site, theme, modules) {
  const { name, email, phone, url, hours } = site.support ?? {};
  const website = text(url);
  const contact = [
    { label: text(name) },
    { label: text(email), href: text(email) && `mailto:${encodeURIComponent(text(email)).replaceAll('%40', '@')}` },
    { label: text(phone), href: /^[+\d][\d ().-]*$/.test(text(phone)) ? `tel:${text(phone).replace(/[^+\d]/g, '')}` : '' },
    { label: website, href: /^https?:\/\//i.test(website) ? website : '' },
    { label: text(hours) },
  ].filter(({ label }) => label);
  const guide = [
    { title: t('help.editText'), text: t('help.editText.steps') },
    (!modules || (modules.get('page').available && modules.get('page').create)) && { title: t('help.addPage'), text: t('help.addPage.steps') },
    (!modules || [...modules.values()].some((m) => m.post && m.available)) && { title: t('help.addPost'), text: t('help.addPost.steps') },
    (!modules || modules.get('media').available) && { title: t('help.changeImage'), text: t('help.changeImage.steps') },
    { title: t('undo'), text: t('help.undo.steps') },
    { title: t('versions'), text: t('help.versions.steps') },
  ].filter(Boolean);
  for (const entry of Array.isArray(theme.help) ? theme.help : []) {
    const title = text(entry?.title);
    const body = text(entry?.text);
    if (title && body) guide.push({ title, text: body });
  }
  return { contact, guide };
}
