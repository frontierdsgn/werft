// Form submissions: visitors send a form of content/forms/ to the gateway, which keeps each one as a
// file on the repository's branch werft-submissions, away from the site's own history. The files lie
// under .werft/submissions/, which the build never reads; administrators and editors read and delete
// them on the admin's "Einsendungen" page. Deleting rewrites that branch as one new commit without
// history (or deletes it when nothing is left), so a deleted submission is in no branch any more.
//
//   POST /api/werft/forms/<form>     public; form fields (urlencoded, multipart or JSON)
//   GET  /api/werft/submissions      every form with its submissions, newest first
//   POST /api/werft/submissions      { delete: ['<form>/<id>', …] }, one commit
//
// Only a form whose definition has `receive: true` takes submissions; the others (a form that posts
// elsewhere, such as mailto:) answer 404, so nobody can fill the branch through them.
// Fields whose name starts with "_" are not stored. A filled-in "_gotcha" (a field hidden from
// people) marks a bot: it gets the success reply and nothing is stored. "_redirect" sends a plain
// form post on to that path of the page's site; without it the visitor gets a short thank-you page
// in the language of the page the form was on (see TEXTS), which "_lang" may name. The page's
// site is the referer's origin only when that is the gateway's own or the site setting `url`'s;
// otherwise the redirect goes to the site's `url` (else the gateway) and the page has no link back.
// With a Turnstile secret, a submission needs a valid "cf-turnstile-response" (Cloudflare's widget
// adds it to the form). Each form takes at most PER_HOUR submissions an hour.
//
// Forms with store: false send to the team by e-mail. Optional confirmations reserve a day
// and address hash on the same branch, outside the submission files.
import { resolveFormFieldNames } from '../lib/forms.js';
import { editable } from './roles.js';
import { isAddress, MAX_RECIPIENTS } from './mail.js';
import { say as messagesFor, messages } from './messages.js';
import { readBody, readControlBody } from './body.js';

export const SUBMISSIONS_BRANCH = 'werft-submissions';
export const SUBMISSIONS_DIR = '.werft/submissions';
const CONFIRMATIONS_DIR = '.werft/confirmations';
const MAX_FIELDS = 50;
const MAX_CHARS = 20000;
export const MAX_FORM_BYTES = 64 * 1024;
const PER_HOUR = 60;
const DAY = 24 * 3600 * 1000;
const SLUG = /^[a-z0-9][a-z0-9_-]*$/i;
const ID = /^[0-9TZ]+-[0-9a-f]{8}$/;
const TURNSTILE = 'cf-turnstile-response';

const decoder = new TextDecoder();
const encoder = new TextEncoder();
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const escapeHTML = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// A submission's id starts with its time, so ids sort by time: 20260601T120000Z-1a2b3c4d.
const stamp = (time) => new Date(time).toISOString().replace(/[-:]|\.\d+/g, '');
const parse = (bytes) => { try { return JSON.parse(decoder.decode(bytes)); } catch { return null; } };
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const filled = (value) => [value].flat().some((v) => v?.trim());
// A checkbox sends whatever value its markup carries, so only a clear "no" refuses consent.
const consentGiven = (value) => {
  if (typeof value !== 'string') return false;
  return !['', 'false', '0', 'no', 'off', 'nein'].includes(value.trim().toLowerCase());
};
const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

// What visitors read, by language. A text comes from the form in the page's language (`thanks`,
// `notify.confirm_subject`, `notify.confirm_text`), else from here, else from the form in the
// default language, else from here in German.
const TEXTS = {
  de: {
    thanks: 'Vielen Dank, Ihre Nachricht ist angekommen.', back: 'Zurück', post: 'Formulare werden per POST gesendet.',
    missing: 'Dieses Formular gibt es nicht.', long: 'Die Nachricht ist zu lang.', unreadable: 'Das Formular konnte nicht gelesen werden.',
    check: 'Die Sicherheitsprüfung hat nicht geklappt. Bitte die Seite neu laden und noch einmal senden.', empty: 'Das Formular ist leer.',
    required: 'Bitte füllen Sie alle Pflichtfelder aus.',
    busy: 'Gerade kommen sehr viele Nachrichten an. Bitte in einer Stunde noch einmal versuchen.',
    delivery: 'Ihre Nachricht konnte nicht per E-Mail gesendet werden. Bitte versuchen Sie es später noch einmal.',
    retry: 'Erneut senden',
    confirmSubject: (name) => (name ? `Ihre Nachricht an ${name}` : 'Ihre Nachricht ist angekommen'),
    confirmText: (name) => `Vielen Dank, Ihre Nachricht ist angekommen.${name ? `\n\n${name}` : ''}`,
  },
  en: {
    thanks: 'Thank you, your message has arrived.', back: 'Back', post: 'Forms are sent with POST.',
    missing: 'This form does not exist.', long: 'The message is too long.', unreadable: 'The form could not be read.',
    check: 'The security check did not work. Please reload the page and send the form again.', empty: 'The form is empty.',
    required: 'Please fill in all required fields.',
    busy: 'A great many messages are arriving right now. Please try again in an hour.',
    delivery: 'Your message could not be sent by email. Please try again later.',
    retry: 'Send again',
    confirmSubject: (name) => (name ? `Your message to ${name}` : 'Your message has arrived'),
    confirmText: (name) => `Thank you, your message has arrived.${name ? `\n\n${name}` : ''}`,
  },
};
const builtIn = (lang, key) => (TEXTS[lang] ?? TEXTS[lang.split('-')[0].toLowerCase()])?.[key];

// The visitor's address: a field named email (e-mail, mail), else the first field holding one.
function visitorOf(fields) {
  const values = Object.entries(fields).filter(([, v]) => typeof v === 'string').map(([name, v]) => [name, v.trim()]);
  return (values.find(([name, v]) => /^(e-?)?mail$/i.test(name) && isAddress(v)) ?? values.find(([, v]) => isAddress(v)))?.[1] ?? null;
}

// The submission as plain text, one field per line; lines of a longer text are indented.
const listing = (fields) => Object.entries(fields).map(([name, value]) => `${name}: ${[value].flat().join(', ').replace(/\r\n?/g, '\n').replace(/\n/g, '\n  ')}`).join('\n');

// The fields of a submission: repeated names (checkboxes) become lists, files are left out.
async function readFields(request) {
  const type = request.headers.get('content-type') ?? '';
  const fields = Object.create(null);
  if (type.includes('json')) {
    const body = await request.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Expected a JSON object');
    for (const [name, value] of Object.entries(body)) {
      if (Array.isArray(value)) fields[name] = value.filter((item) => typeof item === 'string');
      else if (typeof value === 'boolean' && !(name === '_gotcha' && value === false)) fields[name] = String(value);
      else fields[name] = typeof value === 'string' ? value : '';
    }
    return fields;
  }
  for (const [name, value] of await request.formData()) {
    if (typeof value !== 'string') continue;
    fields[name] = Object.hasOwn(fields, name) ? [fields[name]].flat().concat(value) : value;
  }
  return fields;
}

// localeOf(addresses): the admin language of the first of these addresses that is a user with one.
export function submissions({ storage, branch, site, now, secret, mail, turnstileSecret, allowLogMail, localeOf, fetch: request = (...args) => fetch(...args) }) {
  // A form's definition: in the default language, else in another language of the site (a
  // translated form keeps its name, so its submissions are kept with the original's).
  const formDirs = () => [site.contentDir, ...(site.languages ?? []).slice(1).map((l) => `${site.contentDir}/${l}`)];
  const slugOfForm = (path, dirs) => dirs.map((dir) => path.startsWith(`${dir}/forms/`) && /^([^/]+)\.json$/.exec(path.slice(dir.length + 7))?.[1]).find(Boolean);
  // With the language it is in (null for a site without languages).
  const definitionOf = async (sha, slug) => {
    const languages = site.languages;
    for (const [i, dir] of formDirs().entries()) {
      const bytes = await storage.read(sha, `${dir}/forms/${slug}.json`);
      if (bytes) return { form: parse(bytes) ?? {}, lang: languages?.[i] ?? null };
    }
    return null;
  };
  const readMany = (sha, paths) => (storage.readMany ? storage.readMany(sha, paths) : Promise.all(paths.map((p) => storage.read(sha, p))));
  const recipients = (form) => String(form.notify?.to ?? '').split(/[\s,;]+/).filter(isAddress);
  const canSend = (to) => !!mail && to.length > 0
    && new Set(to.map((address) => address.toLowerCase())).size <= MAX_RECIPIENTS && (mail.kind !== 'log' || allowLogMail);

  async function validSettings(changes, paths, sha) {
    const dirs = formDirs();
    const definitions = new Map(changes.filter(({ path }) => slugOfForm(path, dirs)).map(({ path, data }) => [path, data]));
    const slugs = new Set([...definitions.keys()].map((path) => slugOfForm(path, dirs)));
    const before = new Set(paths);
    for (const slug of slugs) {
      const candidates = dirs.map((dir) => `${dir}/forms/${slug}.json`);
      const effective = candidates.find((path) => definitions.has(path) ? definitions.get(path) !== null : before.has(path));
      if (!effective) continue;
      if (!definitions.has(effective) && effective === candidates.find((path) => before.has(path))) continue;
      const form = parse(definitions.has(effective) ? definitions.get(effective) : await storage.read(sha, effective));
      if (form?.receive === true && form.store === false && !canSend(recipients(form))) return false;
    }
    return true;
  }

  const head = () => storage.head(SUBMISSIONS_BRANCH).then(({ sha }) => sha, (e) => { if (e.status === 404) return null; throw e; });
  const pathsAt = async (sha) => sha ? (await storage.tree(sha)).map((e) => e.path) : [];
  const isSubmission = (p) => p.startsWith(`${SUBMISSIONS_DIR}/`) && p.endsWith('.json');
  const dayOf = (time) => new Date(time).toISOString().slice(0, 10);
  const hourly = new Map();

  // Recheck against the new head on conflict so concurrent requests cannot reserve the same confirmation.
  async function commit(message, plan = () => [], squash = false) {
    for (let attempt = 1; ; attempt++) {
      const parent = await head();
      const paths = await pathsAt(parent);
      const today = dayOf(now());
      const changes = plan(paths);
      const expired = paths.filter((p) => p.startsWith(`${CONFIRMATIONS_DIR}/`) && p.split('/')[2] < today);
      changes.push(...expired.map((path) => ({ path, data: null })));
      if (!changes.length) return;
      const rewrite = squash || expired.length > 0;
      try {
        const removed = new Set(changes.filter((c) => !c.data).map((c) => c.path));
        if (rewrite && removed.size === changes.length && paths.every((p) => removed.has(p))) return await storage.removeBranch(SUBMISSIONS_BRANCH, parent);
        return await storage.commit({ branch: SUBMISSIONS_BRANCH, parent, squash: rewrite, message, author: { name: 'werft', email: 'forms@werft.invalid' }, changes });
      } catch (e) {
        if (e.status !== 409 || attempt === 3) throw e;
      }
    }
  }

  const expire = () => commit('Bestätigungen abgelaufen');

  const refererOf = (request) => { try { return new URL(request.headers.get('referer')); } catch { return null; } };
  // The site's own address (setting `url` of the default language), null without one.
  async function siteURL(main) {
    try {
      const value = parse(await storage.read(main ?? (await storage.head(branch)).sha, `${site.contentDir}/settings/site.json`))?.url;
      return typeof value === 'string' && /^https?:\/\//.test(value) ? new URL(value) : null;
    } catch {
      return null;
    }
  }
  // Where a plain form post goes back to: the referer when it is a page of the site (on the
  // gateway's origin or the site's own address), never another host, which a cross-site form sets.
  async function homeOf(request, url, main) {
    const own = await siteURL(main);
    const referer = refererOf(request);
    const trusted = referer && [url.origin, own?.origin].includes(referer.origin) ? referer : null;
    return { referer: trusted, base: trusted ?? own ?? url };
  }

  // The language of the page the form was on: the field _lang if it names one of the site's
  // languages (a post from another host, such as PHP web space, carries only the origin as
  // referer), else a folder of the referer named after one of them, else the default language. A
  // site without languages has its settings' `lang`. main: the site branch's head, if known.
  async function languageOf(request, fields = {}, main = null) {
    const languages = site.languages ?? [];
    if (languages.length) {
      const named = [fields._lang].flat()[0];
      if (languages.includes(named)) return named;
      const path = refererOf(request)?.pathname.split('/') ?? [];
      return languages.slice(1).find((l) => path.includes(l)) ?? languages[0];
    }
    try {
      const settings = parse(await storage.read(main ?? (await storage.head(branch)).sha, `${site.contentDir}/settings/site.json`));
      return typeof settings?.lang === 'string' && /^[a-z]{2,3}(-[a-z0-9]+)*$/i.test(settings.lang) ? settings.lang : 'de';
    } catch (e) {
      console.error('werft forms: site settings not read:', e.message);
      return 'de';
    }
  }

  // The form's own texts for pick(): [in the page's language, in the form's language]. A
  // translation that still holds the original's text (the editor copies the whole form) has none
  // of its own.
  function ownTexts(local, form, get) {
    const text = (f) => { const t = f && get(f); return typeof t === 'string' && t.trim() ? t : null; };
    const [mine, base] = [text(local), text(form)];
    return [local !== form && mine?.trim() === base?.trim() ? null : mine, base];
  }

  // A text for the visitor and its language (see TEXTS); own: from ownTexts, base: the language
  // of the form's own definition.
  function pick(lang, key, own = [], base = null) {
    const choices = [[own[0], lang], [builtIn(lang, key), lang], [own[1], base ?? site.languages?.[0] ?? lang], [TEXTS.de[key], 'de']];
    const [value, language] = choices.find(([text]) => (typeof text === 'string' ? text.trim() : text));
    return { text: typeof value === 'function' ? value(site.name) : value.trim(), lang: language };
  }

  // A plain form post gets a page, a script (Accept: application/json) gets JSON. lang: the page's.
  // home: from homeOf().
  function reply(request, home, status, lang, { text, lang: textLang }, redirect, retry) {
    if ((request.headers.get('accept') ?? '').includes('application/json')) return json(status < 300 ? { ok: true } : { message: text }, status);
    // The page the form was on, so a form on another host (PHP web space) leads back there.
    const { referer } = home;
    if (status < 300 && redirect) return new Response(null, { status: 303, headers: { location: new URL(redirect, home.base).href } });
    const back = referer ? `<p><a href="${escapeHTML(referer.href)}">${escapeHTML(pick(lang, 'back').text)}</a></p>` : '';
    const main = textLang === lang ? '<main>' : `<main lang="${escapeHTML(textLang)}">`;
    const inputs = retry && Object.entries(retry.fields).flatMap(([name, values]) => [values].flat().map((value) =>
      `<label style="display:block">${escapeHTML(name)}<textarea style="display:block;width:100%" name="${escapeHTML(name)}">
${escapeHTML(value)}</textarea></label>`)).join('');
    const again = retry ? (turnstileSecret ? inputs : `<form method="post" action="${escapeHTML(retry.action)}">${inputs}<input type="hidden" name="_redirect" value="${escapeHTML(redirect ?? '')}"><input type="hidden" name="_lang" value="${escapeHTML(lang)}"><button>${escapeHTML(pick(lang, 'retry').text)}</button></form>`) : '';
    const body = `<!doctype html><html lang="${escapeHTML(lang)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHTML(site.name ?? '')}</title><body style="font:17px/1.5 system-ui,sans-serif;max-width:32em;margin:15vh auto;padding:0 16px">${main}<p>${escapeHTML(text).replace(/\r?\n/g, '<br>')}</p>${again}${back}</main></body></html>`;
    return new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }

  async function hashOf(value) {
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value))));
  }

  async function notifyTeam({ to, title, fields, visitor, store }) {
    const t = messages((await localeOf?.(to)?.catch((e) => { console.error('werft forms: users not read:', e.message); return null; })) ?? site.languages?.[0]);
    const text = t('submissions.text', { title, fields: listing(fields), visitor, store });
    try {
      await mail.send({ to, subject: t('submissions.subject', { title: oneLine(title) }), text, ...(visitor && { replyTo: visitor }), fromName: site.name });
      return true;
    } catch (e) {
      if (store) console.error('werft forms: e-mail not sent:', e.message);
      else console.error('werft forms: team e-mail not sent');
      return false;
    }
  }

  async function confirmVisitor({ form, local, lang, base, visitor }) {
    const own = (key) => ownTexts(local, form, (f) => f.notify?.[key]);
    const subject = oneLine(pick(lang, 'confirmSubject', own('confirm_subject'), base).text);
    const text = pick(lang, 'confirmText', own('confirm_text'), base).text;
    try {
      await mail.send({ to: visitor, subject, text: `${text}\n`, fromName: site.name });
    } catch {
      console.error('werft forms: confirmation e-mail not sent');
    }
  }

  // Cloudflare Turnstile's server-side check of the widget's token.
  async function human(fields, incoming) {
    const token = [fields[TURNSTILE]].flat()[0];
    if (!token) return false;
    const body = new URLSearchParams({ secret: turnstileSecret, response: token });
    const ip = incoming.headers.get('cf-connecting-ip');
    if (ip) body.set('remoteip', ip);
    const response = await request('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
    return response.ok && (await response.json()).success === true;
  }

  async function receive(request, url, slug) {
    let lang, home, fields = {}, main = null;
    // A redirect and a script's { ok: true } show no text, so they need no language.
    const asScript = (request.headers.get('accept') ?? '').includes('application/json');
    const silent = (status, redirect) => status < 300 && (!!redirect || asScript);
    const say = async (status, key, { own, base, redirect, retry } = {}) => {
      if (!asScript) home ??= await homeOf(request, url, main);
      if (silent(status, redirect)) return reply(request, home, status, null, {}, redirect);
      lang ??= await languageOf(request, fields, main);
      return reply(request, home, status, lang, pick(lang, key, own, base), redirect, retry);
    };
    if (request.method !== 'POST') return say(405, 'post');
    if (!SLUG.test(slug)) return say(404, 'missing');
    try {
      const body = await readBody(request, MAX_FORM_BYTES);
      if (body === null) return say(413, 'long');
      fields = await readFields(new Response(body, { headers: request.headers }));
    } catch { return say(400, 'unreadable'); }
    // A path of the site; no second slash or backslash after the first, no spaces or control
    // characters (the URL parser drops tabs and line breaks, which would turn "/\t/x" into "//x"),
    // and not one that resolves to "//…" ("/.//x"), which a server may answer with a
    // protocol-relative redirect of its own.
    const path = typeof fields._redirect === 'string' && /^\/(?![/\\])[^\x00-\x20\x7f\\]*$/.test(fields._redirect) ? fields._redirect : null;
    const redirect = path && !new URL(path, url).pathname.startsWith('//') ? path : null;
    main = (await storage.head(branch)).sha;
    const definition = await definitionOf(main, slug);
    if (definition?.form.receive !== true) return say(404, 'missing');
    if (filled(fields._gotcha)) return say(200, 'thanks', { redirect });
    if (turnstileSecret && !(await human(fields, request))) return say(403, 'check');
    const kept = Object.fromEntries(Object.entries(fields).filter(([name]) => !name.startsWith('_') && name !== TURNSTILE));
    const chars = Object.entries(kept).flat(2).join('').length;
    if (Object.keys(kept).length > MAX_FIELDS || chars > MAX_CHARS) return say(413, 'long');
    const { form, lang: base } = definition;
    let local = form;
    if (formDirs().length > 1) {
      lang = await languageOf(request, fields, main);
      if (lang !== base) {
        local = lang === site.languages[0] ? null : await storage.read(main, `${site.contentDir}/${lang}/forms/${slug}.json`)
          .then(parse, (e) => { console.error('werft forms: translated form not read:', e.message); return null; });
      }
    }
    const declared = Array.isArray(local?.fields) && local.fields.length ? local.fields : form.fields;
    if (Array.isArray(declared)) {
      for (const [field, name] of resolveFormFieldNames(declared)) {
        if (field.required !== true) continue;
        const value = kept[name];
        if (!Object.hasOwn(kept, name) || !(field.type === 'consent' ? consentGiven(value) : filled(value))) {
          return say(422, 'required');
        }
      }
    }
    if (!Object.values(kept).some(filled)) return say(422, 'empty');
    const store = form.store !== false;
    const title = form.title ?? slug;
    const visitor = visitorOf(kept);
    const to = recipients(form);
    const time = now();
    const window = Math.floor(time / (3600 * 1000));
    const count = hourly.get(slug);
    if (!store && count?.window === window && count.total >= PER_HOUR) return say(429, 'busy');

    if (!store) {
      const failed = () => say(502, 'delivery', { redirect, retry: { fields: kept, action: url.pathname } });
      if (!canSend(to)) return failed();
      for (const [name, entry] of hourly) if (entry.window !== window) hourly.delete(name);
      hourly.set(slug, { window, total: (count?.window === window ? count.total : 0) + 1 });
      if (!(await notifyTeam({ to, title, fields: kept, visitor, store }))) return failed();
    }

    let confirm = false, busy = false;
    try {
      const address = mail && form.notify?.confirm && visitor ? visitor.toLowerCase() : null;
      const day = dayOf(time);
      const tag = address && (await hashOf(`confirmation:${address}`)).slice(0, 4);
      const marker = address && `${CONFIRMATIONS_DIR}/${day}/${await hashOf(`confirmation:${day}:${address}`)}`;
      const dayAgo = stamp(time - DAY);
      const received = new Date(time).toISOString();
      await commit(store ? `Einsendung: ${title}` : 'Bestätigung vermerkt', (paths) => {
        const hourAgo = stamp(time - 3600 * 1000);
        busy = store && paths.filter((p) => isSubmission(p) && p.startsWith(`${SUBMISSIONS_DIR}/${slug}/`) &&
          p.split('/').pop().slice(0, hourAgo.length) > hourAgo).length >= PER_HOUR;
        if (busy) return [];
        confirm = !!marker && !paths.includes(marker) && !paths.filter(isSubmission).some((p) => {
          const [at, random] = p.split('/').pop().split('-');
          return at > dayAgo && random?.startsWith(tag);
        });
        if (!store) return confirm ? [{ path: marker, data: new Uint8Array(0) }] : [];
        const random = `${confirm ? tag : ''}${hex(crypto.getRandomValues(new Uint8Array(confirm ? 2 : 4)))}`;
        const data = encoder.encode(`${JSON.stringify({ form: slug, received_at: received, fields: kept }, null, 2)}\n`);
        return [{ path: `${SUBMISSIONS_DIR}/${slug}/${stamp(received)}-${random}.json`, data }];
      });
    } catch (e) {
      if (store) throw e;
      confirm = false;
      console.error('werft forms: confirmation record unavailable');
    }
    if (busy) return say(429, 'busy');
    if (store && mail && to.length) await notifyTeam({ to, title, fields: kept, visitor, store });
    if (confirm) {
      lang ??= await languageOf(request, fields, main);
      await confirmVisitor({ form, local, lang, base, visitor });
    }
    return say(201, 'thanks', { own: ownTexts(local, form, (f) => f.thanks), base, redirect });
  }

  async function api(request, user) {
    const t = messagesFor(request);
    if (!editable(user.role).includes('content')) return json({ message: t('submissions.notAllowed') }, 403);
    if (request.method === 'POST') {
      const body = await new Response(await readControlBody(request)).json().catch(() => null);
      if (!Array.isArray(body?.delete) || !body.delete.length || body.delete.some((ref) => typeof ref !== 'string')) {
        return json({ message: t('submissions.noneChosen') }, 422);
      }
      const wanted = [...new Set(body.delete)];
      const paths = new Set((await pathsAt(await head())).filter(isSubmission));
      for (const ref of wanted) {
        const [slug, id, ...rest] = ref.split('/');
        if (rest.length || !SLUG.test(slug ?? '') || !ID.test(id ?? '') || !paths.has(`${SUBMISSIONS_DIR}/${slug}/${id}.json`)) return json({ message: t('submissions.notFound', { ref }) }, 404);
      }
      await commit(`Einsendung${wanted.length === 1 ? '' : 'en'} gelöscht (${wanted.length})`, () => wanted.map((ref) => ({ path: `${SUBMISSIONS_DIR}/${ref}.json`, data: null })), true);
    }
    // After a deletion too, so the page shows what is left.
    const main = (await storage.head(branch)).sha;
    const tree = (await storage.tree(main)).map((e) => e.path);
    const dirs = formDirs();
    const forms = [...new Set(tree.map((path) => slugOfForm(path, dirs)).filter(Boolean))];
    const at = await head();
    const sent = (await pathsAt(at)).filter(isSubmission);
    // The title in the default language where the form has one.
    const titles = await readMany(main, forms.map((slug) => dirs.map((dir) => `${dir}/forms/${slug}.json`).find((p) => tree.includes(p))));
    const texts = at ? await readMany(at, sent) : [];
    const bySlug = new Map(forms.map((slug, i) => [slug, { slug, title: parse(titles[i])?.title ?? slug, submissions: [] }]));
    sent.forEach((path, i) => {
      const [slug, file] = path.slice(SUBMISSIONS_DIR.length + 1).split('/');
      const entry = parse(texts[i]);
      if (!file || !entry) return;
      if (!bySlug.has(slug)) bySlug.set(slug, { slug, title: slug, submissions: [] });
      bySlug.get(slug).submissions.push({ id: `${slug}/${file.slice(0, -5)}`, received_at: entry.received_at, fields: entry.fields ?? {} });
    });
    for (const form of bySlug.values()) form.submissions.sort((a, b) => (a.received_at < b.received_at ? 1 : -1));
    return json({ forms: [...bySlug.values()] });
  }

  return { receive, api, expire, validSettings };
}
