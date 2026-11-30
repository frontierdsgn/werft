// E-mail for form submissions: the form's recipients get each submission with the visitor as
// reply-to, the visitor gets at most one confirmation a day with the form's own text, and a failed
// e-mail never loses the submission.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createGateway } from '../gateway/core.js';
import { githubStorage } from '../gateway/storage/github.js';
import { memoryMail } from '../gateway/mail.js';
import { hashPassword, serializeUsers } from '../gateway/auth.js';
import { schema } from '../lib/schema.js';
import { fakeGitHub } from './fake-github.js';

const ORIGIN = 'https://site.test';
let gateway, mail, clock, hub;

beforeEach(async () => {
  hub = fakeGitHub();
  hub.seed({
    '.werft/users.json': serializeUsers([{ email: 'admin@example.org', name: 'Ada', role: 'administrator', password: await hashPassword('admin-password', 1000) }]),
    'content/forms/anfrage.json': JSON.stringify({ receive: true, title: 'Anfrage', notify: { to: 'team@example.org, chef@example.org; kein-adresse', confirm: true, confirm_text: 'Danke, wir melden uns.' } }),
    'content/forms/einwilligung.json': JSON.stringify({
      receive: true, notify: { to: 'team@example.org', confirm: true },
      fields: [{ type: 'consent', name: 'einwilligung', required: true }, { type: 'textarea', required: true }],
    }),
    'content/forms/uebersetzt.json': JSON.stringify({ receive: true }),
    'content/en/forms/uebersetzt.json': JSON.stringify({ receive: true, store: false }),
    'content/forms/direkt.json': JSON.stringify({ receive: true, store: false, title: 'Direkt', notify: { to: 'team@example.org', confirm: true } }),
    'content/forms/ohne-empfaenger.json': JSON.stringify({ receive: true, store: false, notify: { confirm: true } }),
    'content/forms/newsletter.json': JSON.stringify({ receive: true, title: 'Newsletter' }),
    'content/forms/termin.json': JSON.stringify({ receive: true, title: 'Termin', notify: { to: 'team@example.org' } }),
    'content/forms/rueckruf.json': JSON.stringify({ receive: true, title: 'Rückruf', notify: { confirm: true } }),
  });
  mail = memoryMail({ from: 'site@example.org' });
  clock = Date.parse('2026-06-01T10:00:00Z');
  gateway = createGateway({
    storage: githubStorage({ owner: hub.owner, repo: hub.repo, token: 't', api: hub.api, fetch: hub.fetch }),
    secret: 'x'.repeat(32), site: { name: 'Salon', contentDir: 'content', languages: ['de', 'en'] }, mail, now: () => clock, tickKey: 'cleanup',
  });
});

const send = (form, fields) => gateway(new Request(`${ORIGIN}/api/werft/forms/${form}`, { method: 'POST', headers: { accept: 'application/json' }, body: new URLSearchParams(fields) }));
async function stored(body) {
  const session = await (await gateway(new Request(`${ORIGIN}/api/werft/session`, { method: 'POST', body: JSON.stringify({ email: 'admin@example.org', password: 'admin-password' }) }))).json();
  const { forms } = await (await gateway(new Request(`${ORIGIN}/api/werft/submissions`, { headers: { authorization: `token ${session.access_token}` }, ...(body && { method: 'POST', body: JSON.stringify(body) }) }))).json();
  return forms.flatMap((f) => f.submissions.map((s) => ({ ...s.fields, id: s.id })));
}

test('requires declared consent and a rendered default field before storing or mailing', async () => {
  const email = ['email', 'vera@example.org'];
  const consent = ['einwilligung', 'on'];
  const message = ['nachricht', 'Bitte melden'];
  for (const fields of [[email, message], [email, consent], [email, message, ['einwilligung', ' ']]]) {
    const response = await send('einwilligung', fields);
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), { message: 'Bitte füllen Sie alle Pflichtfelder aus.' });
  }
  assert.equal(hub.head('werft-submissions'), undefined);
  assert.equal(mail.sent.length, 0);
  assert.equal((await send('einwilligung', [email, consent, message])).status, 201);
  assert.equal((await stored()).length, 1);
  assert.equal(mail.sent.length, 2);
});

test('refuses to promote an invalid mail-only translation when deleting the original', async () => {
  const session = await gateway(new Request(`${ORIGIN}/api/werft/session`, {
    method: 'POST', body: JSON.stringify({ email: 'admin@example.org', password: 'admin-password' }),
  }));
  const { access_token: token } = await session.json();
  const save = (files) => gateway(new Request(`${ORIGIN}/api/werft/api/v1/repos/werft/site/contents`, {
    method: 'POST', headers: { authorization: `token ${token}` }, body: JSON.stringify({ files }),
  }));
  const trees = await gateway(new Request(`${ORIGIN}/api/werft/api/v1/repos/werft/site/git/trees/main`, {
    headers: { authorization: `token ${token}` },
  }));
  const { tree } = await trees.json();
  const shaOf = (p) => tree.find((f) => f.path === p).sha;
  const remove = { operation: 'delete', path: 'content/forms/uebersetzt.json', sha: shaOf('content/forms/uebersetzt.json') };
  const path = 'content/en/forms/uebersetzt.json';
  assert.equal((await save([remove])).status, 422);
  assert.ok(hub.fileAt('main', remove.path));
  assert.equal((await save([remove, {
    operation: 'update', path, sha: shaOf(path),
    content: Buffer.from(JSON.stringify({ receive: true, store: false, notify: { to: 'team@example.org' } })).toString('base64'),
  }])).status, 201);
  assert.equal((await send('uebersetzt', { message: 'Nur an das Team' })).status, 201);
  assert.equal(mail.sent.length, 1);
});

test('sends each submission to the form\'s recipients, replies going to the visitor', async () => {
  assert.equal((await send('anfrage', [['name', 'Vera'], ['e-mail', 'vera@example.org'], ['termin', 'Montag'], ['termin', 'Dienstag'], ['nachricht', 'Zeile 1\nZeile 2']])).status, 201);
  const [notice] = mail.sent.filter((m) => m.to.includes('team@example.org'));
  assert.deepEqual(notice.to, ['team@example.org', 'chef@example.org'], 'what is no address is left out');
  assert.equal(notice.replyTo, 'vera@example.org');
  assert.equal(notice.subject, 'Neue Einsendung: Anfrage');
  assert.deepEqual(notice.from, { email: 'site@example.org', name: 'Salon' });
  assert.match(notice.text, /^name: Vera\ne-mail: vera@example\.org\ntermin: Montag, Dienstag\nnachricht: Zeile 1\n {2}Zeile 2$/m);
  await send('newsletter', [['email', 'n@example.org']]);
  assert.deepEqual(mail.sent.filter((m) => m.subject.includes('Newsletter') || m.to.includes('n@example.org')), [], 'a form without recipients or confirmation sends nothing');
  assert.equal((await send('termin', [['email', 't@example.org']])).status, 201);
  assert.deepEqual(mail.sent.filter((m) => m.to.includes('t@example.org')), [], 'no confirmation unless the form asks for it');
  assert.equal(mail.sent.at(-1).subject, 'Neue Einsendung: Termin');
  await send('anfrage', [['name', 'Otto'], ['kontakt', 'otto@example.org']]);
  assert.equal(mail.sent.find((m) => m.text.includes('name: Otto')).replyTo, 'otto@example.org', 'else the first field holding an address');
});

test('confirms to the visitor with the form\'s text only, once a day per address', async () => {
  await send('anfrage', [['email', 'vera@example.org'], ['nachricht', 'Kaufen Sie jetzt!']]);
  const confirmations = () => mail.sent.filter((m) => m.to[0] === 'vera@example.org');
  assert.equal(confirmations().length, 1);
  assert.deepEqual(confirmations()[0], { from: { email: 'site@example.org', name: 'Salon' }, to: ['vera@example.org'], subject: 'Ihre Nachricht an Salon', text: 'Danke, wir melden uns.\n' }, 'nothing the visitor wrote');
  clock += 3600 * 1000;
  await send('anfrage', [['email', 'VERA@example.org'], ['nachricht', 'noch einmal']]);
  assert.equal(confirmations().length + mail.sent.filter((m) => m.to[0] === 'VERA@example.org').length, 1, 'not again within a day, whatever the case');
  assert.equal(mail.sent.filter((m) => m.subject === 'Neue Einsendung: Anfrage').length, 2, 'the team still hears of it');
  await send('rueckruf', [['email', 'vera@example.org']]);
  assert.equal(confirmations().length, 1, 'nor from another form of the site');
  await send('anfrage', [['email', 'otto@example.org']]);
  assert.equal(mail.sent.filter((m) => m.to[0] === 'otto@example.org').length, 1, 'another address is confirmed');
  clock += 24 * 3600 * 1000;
  await send('anfrage', [['email', 'vera@example.org']]);
  assert.equal(confirmations().length, 2, 'again the next day');
  const all = await stored();
  assert.equal(all.length, 5, 'every submission is kept');
  assert.deepEqual((await stored({ delete: all.map((s) => s.id) })), [], 'confirmed ones can be deleted like the others');
});

test('a failed e-mail keeps the submission', async () => {
  mail.failure = new Error('provider down');
  const errors = [];
  const original = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    assert.equal((await send('anfrage', [['email', 'vera@example.org']])).status, 201);
  } finally { console.error = original; }
  assert.deepEqual((await stored()).map((s) => s.email), ['vera@example.org']);
  assert.match(errors.join('\n'), /e-mail not sent: provider down/);
});

test('without an e-mail driver, submissions are kept as before', async () => {
  gateway = createGateway({ storage: githubStorage({ owner: hub.owner, repo: hub.repo, token: 't', api: hub.api, fetch: hub.fetch }), secret: 'x'.repeat(32), site: { contentDir: 'content' } });
  assert.equal((await send('anfrage', [['email', 'vera@example.org']])).status, 201);
  assert.equal(mail.sent.length, 0);
});

test('email-only forms deliver to the team and reserve one confirmation without retaining the submission', async () => {
  const submit = (email) => send('direkt', [['email', email], ['nachricht', 'Vertrauliche Nachricht']]);
  const replies = await Promise.all([submit('vera@example.org'), submit('VERA@example.org')]);
  assert.deepEqual(replies.map((r) => r.status), [201, 201]);
  const team = mail.sent.filter((m) => m.to.includes('team@example.org'));
  assert.equal(team.length, 2);
  assert.match(team[0].text, /Vertrauliche Nachricht/);
  assert.doesNotMatch(team[0].text, /Einsendungen stehen/);
  const confirmations = () => mail.sent.filter((m) => m.to[0].toLowerCase() === 'vera@example.org');
  assert.equal(confirmations().length, 1);
  assert.doesNotMatch(confirmations()[0].text, /Vertrauliche Nachricht/);
  assert.deepEqual([...hub.history('werft-submissions')], ['']);
  const storage = githubStorage({ owner: hub.owner, repo: hub.repo, token: 't', api: hub.api, fetch: hub.fetch });
  const [marker] = await storage.tree(hub.head('werft-submissions'));
  assert.match(marker.path, /^\.werft\/confirmations\/2026-06-01\/[0-9a-f]{64}$/);
  assert.deepEqual(await stored(), []);

  await send('anfrage', [['email', 'vera@example.org']]);
  assert.equal(confirmations().length, 1);
  const [ordinary] = await stored();
  await stored({ delete: [ordinary.id] });
  assert.equal(hub.fileAt('werft-submissions', marker.path), '', 'deleting the last stored submission keeps the active marker');
  clock += 24 * 3600 * 1000;
  const response = await gateway(new Request(`${ORIGIN}/api/werft/tick?key=cleanup`));
  assert.equal(response.status, 200);
  assert.equal(hub.head('werft-submissions'), undefined);
  assert.equal((await submit('vera@example.org')).status, 201);
  assert.equal(confirmations().length, 2);
});

test('email-only forms report team delivery failures and keep the text on the retry page', async () => {
  mail.failure = new Error('provider down');
  const response = await gateway(new Request(`${ORIGIN}/api/werft/forms/direkt`, {
    method: 'POST',
    body: new URLSearchParams({ email: 'vera@example.org', nachricht: '</textarea><script>alert(1)</script>', _redirect: '/danke/' }),
  }));
  assert.equal(response.status, 502);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const page = await response.text();
  assert.match(page, /Ihre Nachricht konnte nicht per E-Mail gesendet werden/);
  assert.match(page, /&lt;\/textarea&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(page, /Erneut senden/);
  assert.doesNotMatch(page, /<script>|provider down/);
  assert.equal((await send('ohne-empfaenger', [['email', 'vera@example.org']])).status, 502);
  assert.equal(mail.sent.length, 0);
  assert.equal(hub.head('werft-submissions'), undefined);
});

test('saving an email-only form requires team delivery and sending without confirmations writes no branch', async () => {
  const response = await gateway(new Request(`${ORIGIN}/api/werft/session`, {
    method: 'POST', body: JSON.stringify({ email: 'admin@example.org', password: 'admin-password' }),
  }));
  const { access_token: token } = await response.json();
  const save = (notify) => gateway(new Request(`${ORIGIN}/api/werft/api/v1/repos/werft/site/contents`, {
    method: 'POST', headers: { authorization: `token ${token}` },
    body: JSON.stringify({ files: [{
      operation: 'create', path: 'content/forms/team.json',
      content: Buffer.from(JSON.stringify({ receive: true, store: false, notify })).toString('base64'),
    }] }),
  }));
  assert.equal((await save({ confirm: true })).status, 422);
  assert.equal((await save({ to: 'team@example.org' })).status, 201);
  assert.equal((await send('team', [['nachricht', 'Nur an das Team']])).status, 201);
  assert.deepEqual(mail.sent.map((message) => message.to), [['team@example.org']]);
  assert.equal(hub.head('werft-submissions'), undefined);
});

test('the editor offers taking submissions and the e-mail settings with every form', () => {
  const forms = schema({ site: { name: 'S' }, theme: { blocks: {}, formFields: [{ name: 'title', label: 'Titel', widget: 'string' }] } }).collections.find((c) => c.name === 'forms');
  assert.deepEqual(forms.fields.map((f) => f.name), ['title', 'fields', 'button', 'redirect', 'receive', 'store', 'thanks', 'notify']);
  assert.deepEqual(forms.fields.find((f) => f.name === 'notify').fields.map((f) => f.name), ['to', 'confirm', 'confirm_subject', 'confirm_text']);
  const translated = schema({ site: { name: 'S', languages: ['de', 'en'] }, theme: { blocks: {}, formFields: [{ name: 'title', label: 'Titel', widget: 'string' }] }, lang: 'en' }).collections.find((c) => c.name === 'forms');
  assert.deepEqual(translated.fields.map((f) => f.name), ['title', 'fields', 'button', 'redirect', 'receive', 'store', 'thanks', 'notify']);
  assert.deepEqual(translated.fields.find((f) => f.name === 'notify').fields.map((f) => f.name), ['confirm_subject', 'confirm_text'], 'who gets e-mail is set in the default language');
});
