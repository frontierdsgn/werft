// The werft gateway: the server half of the admin. It signs editors in with werft's own users and
// roles, serves the site's files to the editor and stores every change as a git commit through a
// storage driver (local git, GitHub). Its file API follows the shape of Gitea's REST API. It only
// uses the Fetch API (Request/Response) and Web Crypto, so the same code runs on Node, Cloudflare
// and Deno.
//
//   /api/werft/session                    POST: sign-in with e-mail and password → tokens (throttled,
//                                         see throttle.js), or with two-factor sign-in a ticket, then
//                                         { ticket, code }; DELETE: sign-out, { everywhere } for all
//                                         of one's sessions
//   /api/werft/me/two-factor              set up, renew recovery codes, switch off (see totp.js)
//   /api/werft/login/oauth/access_token   renews tokens (refresh-token grant)
//   /api/werft/password/forgot, …/reset   "Passwort vergessen?": a link by e-mail, then a new password
//   /api/werft/previews                   preview links of a page or post: list, create, revoke
//   /api/werft/revisions                  changes to a live page or post kept for later (see revisions.js)
//   /api/werft/preview/<token>            public: the page as saved, for someone without an account
//
// A session is an access token (12 hours, sent as "Authorization: token …") and a refresh token
// (30 days) in an HttpOnly cookie, so scripts on the site cannot read it. Both carry the session's
// id. Ended sessions are listed in .werft/sessions.json on the branch werft-sessions, away from the
// site's history: a sign-out adds its id, "everywhere" (by the user or an administrator) the time
// before which a user's sessions count as ended. Renewing a session reads the list; other requests
// use a copy at most SESSIONS_CHECK old. The same file lists the preview links until they expire or
// are revoked.
//   /api/werft/me, /api/werft/users       current user, POST: own name and password; user
//                                         management (administrators)
//   /api/werft/tick                       publish scheduled entries that are due
//   /api/werft/live?commit=<sha>          whether a save (else the branch head) is online (see live.js)
//   /api/werft/forms/<form>               form submissions from visitors (see submissions.js)
//   /api/werft/submissions                read and delete them (administrators and editors)
//   /api/werft/api/v1/repos/<o>/<r>/...   files, commits and saves (git/trees, file-contents, raw,
//                                         contents, commits)
import { USERS_FILE, DEFAULT_ITERATIONS, base64url, hashPassword, verifyPassword, signToken, readToken, stampOf, parseUsers, serializeUsers, findUser, publicUser } from './auth.js';
import { ROLES, denial, classify, editable, isFixedPage, statuses } from './roles.js';
import { submissions } from './submissions.js';
import { previewTarget, renderPreview } from './preview.js';
import { contentRules } from './validate.js';
import { revisions, MAX_REVISION_BYTES } from './revisions.js';
import { throttle, addressKey } from './throttle.js';
import { newSecret, stepOf, otpauthURL, sealSecret, openSecret, newRecoveryCodes, recoveryHash } from './totp.js';
import { loadContent, scheduleEvents, siteLanguages, postTypesOf, taxonomiesOf } from '../lib/content.js';
import { matchesMediaType, mediaMaxBytes, mediaType, MAX_SAVE_BYTES } from '../lib/media.js';
import { fixedPageBlocks, menuFields, siteFields } from '../lib/schema.js';
import { MESSAGES, say, messages, localeOf } from './messages.js';
import { liveStatus } from './live.js';
import { isAddress } from './mail.js';
import { readBody, readControlBody } from './body.js';
import { validPath } from './paths.js';

const PREFIX = '/api/werft';
const ACCESS_TTL = 12 * 3600;
const REFRESH_TTL = 30 * 24 * 3600;
const DEVICE_TTL = 365 * 24 * 3600;
export const SESSIONS_BRANCH = 'werft-sessions';
const SESSIONS_FILE = '.werft/sessions.json';
const ALERTS_FILE = '.werft/alerts.json';
const SESSIONS_CHECK = 60 * 1000;
const MAX_ALERTS = 50;
const COOKIE = 'werft_refresh';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers } });
const error = (status, message) => json({ message }, status);
const methodNotAllowed = (request, allow) => json({ message: say(request)('method.notAllowed') }, 405, { allow });
async function jsonObject(bytes) {
  const body = await new Response(bytes).json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw Object.assign(new Error('Die Anfrage muss ein gültiges JSON-Objekt enthalten.'), { status: 400 });
  }
  return body;
}

const controlJson = async (request) => jsonObject(await readControlBody(request));

function checkPasswordLength(body, t) {
  const passwords = [body.password, body.current_password].filter((value) => value !== undefined);
  if (passwords.some((value) => typeof value !== 'string')) {
    throw Object.assign(new Error(t('password.tooShort')), { status: 422 });
  }
  if (passwords.some((value) => encoder.encode(value).length > 1024)) {
    throw Object.assign(new Error(t('password.tooLong')), { status: 422 });
  }
}

function decodePath(value) {
  try { return decodeURIComponent(value); } catch {
    throw Object.assign(new Error('Die Adresse ist ungültig.'), { status: 400 });
  }
}

function queryInteger(query, name, fallback, min) {
  const raw = query.get(name);
  const value = Number(raw ?? fallback);
  if (!Number.isSafeInteger(value) || value < min || raw?.trim() === '') {
    throw Object.assign(new Error(`„${name}“ muss eine ganze Zahl ab ${min} sein.`), { status: 400 });
  }
  return value;
}

const toBase64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const fromBase64 = (text) => {
  if (typeof text !== 'string') return null;
  let binary;
  try { binary = atob(text); } catch { return null; }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

async function sha256(text) {
  return base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text))));
}

// The gateway's view of a site (werft.config.js and its theme).
// `settingsFields` and `menuFields` say which site settings and menus editors may change, `fixedPages`
// which fields of a page's sections when its frame is the administrators'.
export const gatewaySite = (site, theme) => ({ twoFactor: site.twoFactor, name: site.name, contentDir: site.contentDir ?? site.content ?? 'content', postTypes: postTypesOf(theme).map((t) => t.name), taxonomies: taxonomiesOf(theme).map((t) => t.name), mediaDirs: site.mediaDirs ?? [], mediaMaxBytes: site.mediaMaxBytes, languages: siteLanguages(site), base: site.base, admin: site.admin, settingsFields: siteFields(theme), menuFields: menuFields(theme), fixedPages: fixedPageBlocks(theme) });

// options: { storage, secret, branch, site: { name, contentDir, postTypes (or one postType), taxonomies?, mediaDirs, languages? },
//   onCommit?(commit), onTick?({ due, head }) (due: the slugs, head: the branch's commit), tickKey?, maxFiles? (per save), now?(),
//   turnstileSecret? (forms need Cloudflare Turnstile), fetch? (for Turnstile),
//   mail? (an e-mail driver from mail.js; without it the gateway sends no e-mail),
//   alertTo? (additional e-mail addresses for not-live alerts, e.g. from WERFT_ALERT_TO),
//   throttleStore? (failed sign-ins shared between processes, see throttle.js),
//   render? ({ site, theme }: the site's configuration and theme, for preview links),
//   lastBuild?(url) (when the live build was made), live?(url) (its _werft/build.json),
//   progress?({ commit, date, included }) (what the host knows of a build under way; see live.js),
//   confirmLive? (the live build counts only once its run passed: a later upload, see live.js) }
// The returned handler takes the request and { address?, origin?, waitUntil? }: the client's address
// and the admin's origin as the host knows them (never from the request's Host header), and the
// host's way to finish work after the response (Cloudflare's waitUntil).

export function createGateway(options) {
  const { storage, secret, branch = 'main', site, onCommit, onTick, mail = null } = options;
  const now = options.now ?? (() => Date.now());
  const extraAlerts = [options.alertTo ?? []].flat().flatMap((v) => String(v).split(/[\s,;]+/)).filter(isAddress);
  if (!secret || secret.length < 32) throw new Error('WERFT_SECRET must be set to at least 32 characters.');

  // Users are read from the branch head; cached per head commit.
  let usersCache = { sha: null, users: [] };
  async function loadUsers(sha) {
    sha ??= (await storage.head(branch)).sha;
    if (usersCache.sha !== sha) {
      const bytes = await storage.read(sha, USERS_FILE);
      usersCache = { sha, users: parseUsers(bytes && decoder.decode(bytes)) };
    }
    return usersCache;
  }

  // ---- Sessions ----
  let sessionsCache = { sha: undefined, at: -Infinity, ended: {}, users: {}, previews: {} };
  async function loadSessions(fresh = false) {
    if (!fresh && now() - sessionsCache.at < SESSIONS_CHECK) return sessionsCache;
    const sha = await storage.head(SESSIONS_BRANCH).then((h) => h.sha, (e) => { if (e.status === 404) return null; throw e; });
    if (sha === sessionsCache.sha) return Object.assign(sessionsCache, { at: now() });
    const bytes = sha && await storage.read(sha, SESSIONS_FILE);
    const data = bytes ? JSON.parse(decoder.decode(bytes)) : {};
    sessionsCache = { sha, at: now(), ended: data.ended ?? {}, users: data.users ?? {}, previews: data.previews ?? {} };
    return sessionsCache;
  }

  // Records ended sessions on the newest list, again when another sign-out came first. Entries of
  // tokens that have expired anyway are dropped.
  async function endSessions(user, change, message) {
    for (let attempt = 1; ; attempt++) {
      const { sha, ended, users, previews } = await loadSessions(true);
      const t = now();
      const next = {
        ended: Object.fromEntries(Object.entries(ended).filter(([, exp]) => exp * 1000 > t)),
        users: Object.fromEntries(Object.entries(users).filter(([, at]) => at > t - DEVICE_TTL * 1000)),
        previews: Object.fromEntries(Object.entries(previews).filter(([, link]) => link.exp * 1000 > t)),
      };
      if (change(next) === false) return false;
      try {
        const result = await storage.commit({ branch: SESSIONS_BRANCH, parent: sha, message, author: { name: user.name ?? user.email, email: user.email }, changes: [{ path: SESSIONS_FILE, data: encoder.encode(`${JSON.stringify(next, null, 2)}\n`) }] });
        sessionsCache = { sha: result.sha, at: now(), ...next };
        return true;
      } catch (e) {
        if (e.status !== 409 || attempt === 3) throw e;
      }
    }
  }

  // Revocation also covers sessions issued after a previous sign-out in the same millisecond.
  function revokeUserSessions(sessions, email) {
    const key = email.toLowerCase();
    sessions.users[key] = Math.max(now(), (sessions.users[key] ?? -1) + 1);
  }

  // ---- Alerts ----
  // Kept in .werft/alerts.json on werft-sessions, separate from sessionsCache and .werft/sessions.json
  // so alert reads and writes never touch authentication state.
  let alertsCache = { sha: undefined, alerts: {} };
  const keepAlerts = (alerts) => Object.fromEntries(Object.entries(alerts ?? {}).sort((a, b) => b[1] - a[1]).slice(0, MAX_ALERTS));
  async function loadAlerts() {
    const sha = await storage.head(SESSIONS_BRANCH).then((h) => h.sha, (e) => { if (e.status === 404) return null; throw e; });
    if (sha === alertsCache.sha) return alertsCache;
    const bytes = sha && await storage.read(sha, ALERTS_FILE);
    const data = bytes ? JSON.parse(decoder.decode(bytes)) : {};
    alertsCache = { sha, alerts: data.alerts ?? {} };
    return alertsCache;
  }

  // Records a stopped commit on werft-sessions before sending its alert, so two concurrent ticks
  // or isolates cannot both send. Returns true only for the caller whose commit won.
  async function claimAlert(key, current) {
    if (alertsCache.alerts[key]) return false;
    for (let attempt = 1; ; attempt++) {
      const { sha, alerts } = attempt === 1 && current ? current : await loadAlerts();
      if (alerts[key]) return false;
      const next = { alerts: keepAlerts({ ...alerts, [key]: now() }) };
      try {
        const result = await storage.commit({
          branch: SESSIONS_BRANCH, parent: sha,
          message: `Hinweis vermerkt: ${key.slice(0, 12)}`,
          author: { name: 'werft', email: 'werft@werft.invalid' },
          changes: [{ path: ALERTS_FILE, data: encoder.encode(`${JSON.stringify(next, null, 2)}\n`) }],
        });
        alertsCache = { sha: result.sha, alerts: next.alerts };
        return true;
      } catch (e) {
        if (e.status !== 409 || attempt === 5) throw e;
      }
    }
  }

  const sessionEnded = (sessions, payload) => !!sessions.ended[payload.sid] || (payload.iat ?? 0) <= (sessions.users[payload.sub.toLowerCase()] ?? -1);

  // The refresh token's cookie; Secure where the request came over HTTPS (not on `werft dev`), also
  // through a reverse proxy that says so (a client that claims it only affects its own cookie).
  const secure = (request) => new URL(request.url).protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
  const cookie = (request, value, maxAge) => `${COOKIE}=${value}; Path=${PREFIX}/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${secure(request) ? '; Secure' : ''}`;
  const cookieToken = (request) => (request.headers.get('cookie') ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

  // The tokens of a new session, or of a renewed one: same sid, and iat stays the time the session
  // began, so a renewal racing "everywhere" cannot carry a session past it.
  async function issuedAt(user) {
    const { users } = await loadSessions(true);
    return Math.max(now(), (users[user.email.toLowerCase()] ?? -1) + 1);
  }

  async function issueTokens(request, user, sid = base64url.encode(crypto.getRandomValues(new Uint8Array(12))), iat) {
    iat ??= await issuedAt(user);
    const stamp = await stampOf(user);
    const t = Math.floor(now() / 1000);
    const common = { sub: user.email, stamp, sid, iat };
    const refresh = await signToken(secret, { typ: 'refresh', ...common, exp: t + REFRESH_TTL });
    return {
      body: { access_token: await signToken(secret, { typ: 'access', ...common, exp: t + ACCESS_TTL }), token_type: 'bearer', expires_in: ACCESS_TTL },
      headers: { 'set-cookie': cookie(request, refresh, REFRESH_TTL) },
    };
  }

  async function userFromToken(token, typ = 'access') {
    const payload = await readToken(secret, token, now());
    if (payload?.typ !== typ || (typ === 'device' && !Number.isSafeInteger(payload.iat))) return null;
    const user = findUser((await loadUsers()).users, payload.sub);
    if (!user || (await stampOf(user)) !== payload.stamp) return null;
    return sessionEnded(await loadSessions(typ === 'refresh'), payload) ? null : { ...user, payload };
  }

  async function authenticate(request) {
    const header = request.headers.get('authorization') ?? '';
    const token = header.replace(/^(token|bearer)\s+/i, '');
    return token ? userFromToken(token) : null;
  }

  const attempts = throttle({ secret, now, store: options.throttleStore });
  // what: tooMany.signIns, tooMany.attempts or tooMany.requests (gateway/messages.js).
  const tooMany = (t, wait, what = 'tooMany.signIns') => json({ message: t(what, { minutes: Math.ceil(wait / 60000) }) }, 429, { 'retry-after': String(Math.ceil(wait / 1000)) });

  // A recognized browser shares the address limit and has a device bucket independent of the account.
  async function session(request, body, address) {
    if (body.ticket !== undefined) return secondFactor(request, body, address);
    const t = say(request);
    checkPasswordLength(body, t);
    const email = String(body.email ?? '').trim().toLowerCase();
    const recognized = typeof body.device === 'string' && await userFromToken(body.device, 'device');
    const deviceId = recognized?.payload?.sub === email ? recognized.payload.id : null;
    const client = addressKey(address);
    const keys = [deviceId ? ['device', deviceId] : ['account', email], ...(client ? [['address', client]] : [])];
    const attempt = await attempts.attempt(keys);
    if (attempt.wait) return tooMany(t, attempt.wait);
    let user;
    try { user = await signIn(email, body.password); } catch (e) { attempt.cancel(); throw e; }
    if (!user) { await attempt.failed(); return error(401, t('signIn.wrong')); }
    await attempt.succeeded();
    // With two-factor sign-in the password only earns a ticket for five minutes; the code earns the session.
    if (user.totp) return factorTicket(user, deviceId);
    return started(request, user, deviceId);
  }

  // ---- Two-factor sign-in (totp.js) ----
  // The roles the site requires it of (werft.config.js `twoFactor`: true for administrators, or a
  // list of roles); until they set it up, their sessions reach only "Mein Konto".
  const mustUseTwoFactor = (user) => !user.totp && (site.twoFactor === true ? ['administrator'] : [site.twoFactor ?? []].flat()).includes(user.role);

  // The second step of a sign-in: the ticket and a code from the app, or a recovery code, which is
  // then used up. Codes are throttled like passwords; a code used once does not work
  // again in this process.
  async function factorTicket(user, device) {
    const sid = `mfa:${crypto.randomUUID()}`;
    const ticket = await signToken(secret, {
      typ: 'mfa', sid, sub: user.email, stamp: await stampOf(user), device: device ?? undefined,
      exp: Math.floor(now() / 1000) + 300,
    });
    return json({ second_factor: true, ticket });
  }

  const usedSteps = new Map();
  async function secondFactor(request, body, address) {
    const t = say(request);
    const ticket = await readToken(secret, body.ticket, now()).catch(() => null);
    // The admin goes back to the password on this code.
    const again = () => json({ message: t('signIn.again'), code: 'signin_again' }, 401);
    if (ticket?.typ !== 'mfa' || !ticket.sid || (await loadSessions(true)).ended[ticket.sid]) return again();
    const { users, sha: parent } = await loadUsers();
    const user = findUser(users, ticket.sub);
    if (!user?.totp || (await stampOf(user)) !== ticket.stamp) return again();
    const email = user.email.toLowerCase();
    const client = addressKey(address);
    const keys = [['totp', ticket.device ? `${email}:${ticket.device}` : email], ...(client ? [['address', client]] : [])];
    const attempt = await attempts.attempt(keys);
    if (attempt.wait) return tooMany(t, attempt.wait, 'tooMany.attempts');
    const code = String(body.code ?? '').trim();
    let ok = false;
    try {
      if (/^\d{6}$/.test(code.replace(/\s/g, ''))) {
        const totpSecret = await openSecret(secret, user.totp);
        const step = totpSecret && await stepOf(totpSecret, code, now());
        ok = step != null && step > (usedSteps.get(email) ?? -1);
        if (ok) usedSteps.set(email, step);
      } else {
        const hash = await recoveryHash(secret, email, code);
        if ((user.recovery ?? []).includes(hash)) {
          await saveUsers(user, users.map((u) => (u === user ? { ...u, recovery: u.recovery.filter((h) => h !== hash) } : u)), `Wiederherstellungscode verwendet: ${user.email}`, parent);
          ok = true;
        }
      }
    } catch (e) {
      attempt.cancel();
      if (e.status === 409) return error(409, t('conflict.retry'));
      throw e;
    }
    if (!ok) { await attempt.failed(); return error(401, t('twoFactor.wrongCode')); }
    try {
      const consumed = await endSessions(user, (next) => {
        if (next.ended[ticket.sid]) return false;
        next.ended[ticket.sid] = ticket.exp;
      }, 'Zwei-Faktor-Anmeldung bestätigt');
      if (!consumed) { attempt.cancel(); return again(); }
    } catch (e) {
      attempt.cancel();
      throw e;
    }
    await attempt.succeeded();
    return started(request, user, ticket.device ?? null);
  }

  // "Zwei-Faktor-Anmeldung" in "Mein Konto": start (a new secret, sealed into a ticket for ten
  // minutes), enable (with a code from the app and the current password; returns the recovery
  // codes once), recovery (new codes), disable (not where the site requires it). Each change but
  // new codes ends the user's other sessions; this one goes on with new tokens.
  async function twoFactorApi(request, user) {
    const t = say(request);
    const body = await controlJson(request);
    checkPasswordLength(body, t);
    const { users, sha: parent } = await loadUsers();
    const existing = findUser(users, user.email);
    if (!existing || (await stampOf(existing)) !== user.payload.stamp) return error(401, t('signIn.required'));
    if (body.action === 'start') {
      if (existing.totp) return error(422, t('twoFactor.already'));
      const totpSecret = newSecret();
      const pending = await signToken(secret, { typ: 'totp-setup', sub: existing.email, secret: await sealSecret(secret, totpSecret), exp: Math.floor(now() / 1000) + 600 });
      return json({ secret: totpSecret, url: otpauthURL({ issuer: site.name ?? 'werft', account: existing.email, secret: totpSecret }), pending });
    }
    if (!['enable', 'disable', 'recovery'].includes(body.action)) return error(422, t('unknownAction'));
    if (body.action === 'disable' && mustUseTwoFactor({ ...existing, totp: null })) return error(422, t('twoFactor.mandatory'));
    if (body.action !== 'enable' && !existing.totp) return error(422, t('twoFactor.notSetUp'));
    if (body.action === 'enable' && existing.totp) return error(422, t('twoFactor.already'));
    const attempt = await attempts.attempt([user.payload.sid ? ['session', user.payload.sid] : ['account', user.email.toLowerCase()]]);
    if (attempt.wait) return tooMany(t, attempt.wait, 'tooMany.attempts');
    if (!(await verifyPassword(String(body.current_password ?? ''), existing.password))) { await attempt.failed(); return error(422, t('password.wrongCurrent')); }
    let updated, codes = null;
    if (body.action === 'enable') {
      const pending = await readToken(secret, body.pending, now()).catch(() => null);
      const totpSecret = pending?.typ === 'totp-setup' && pending.sub === existing.email ? await openSecret(secret, pending.secret) : null;
      if (!totpSecret) { attempt.cancel(); return error(410, t('twoFactor.expired')); }
      const step = await stepOf(totpSecret, body.code, now());
      if (step == null) { await attempt.failed(); return error(422, t('twoFactor.wrongSetupCode')); }
      usedSteps.set(existing.email.toLowerCase(), step);
      codes = newRecoveryCodes();
      updated = { ...existing, totp: pending.secret, recovery: await Promise.all(codes.map((c) => recoveryHash(secret, existing.email, c))) };
    } else if (body.action === 'recovery') {
      codes = newRecoveryCodes();
      updated = { ...existing, recovery: await Promise.all(codes.map((c) => recoveryHash(secret, existing.email, c))) };
    } else {
      const { totp, recovery, ...rest } = existing;
      updated = rest;
    }
    await attempt.succeeded();
    try {
      await saveUsers(user, users.map((u) => (u === existing ? updated : u)), `Zwei-Faktor-Anmeldung ${{ enable: 'eingerichtet', disable: 'ausgeschaltet', recovery: 'mit neuen Wiederherstellungscodes' }[body.action]}: ${existing.email}`, parent);
    } catch (e) {
      if (e.status === 409) return error(409, t('conflict.reload'));
      throw e;
    }
    const result = { ...publicUser(updated), ...(codes && { recovery_codes: codes }) };
    if (body.action === 'recovery') return json(result);
    const { body: tokens, headers } = await issueTokens(request, updated);
    return json({ ...result, ...tokens }, 200, headers);
  }

  // A signed-in session, with the device token of this browser for the account.
  async function started(request, user, deviceId) {
    const email = user.email.toLowerCase();
    const id = deviceId ?? base64url.encode(crypto.getRandomValues(new Uint8Array(12)));
    const iat = await issuedAt(user);
    const deviceToken = await signToken(secret, { typ: 'device', sub: email, id, iat, stamp: await stampOf(user), exp: Math.floor(now() / 1000) + DEVICE_TTL });
    const { body: tokens, headers } = await issueTokens(request, user, undefined, iat);
    return json({ ...tokens, device: deviceToken, user: publicUser(user) }, 200, headers);
  }

  async function signIn(email, password) {
    const { users } = await loadUsers();
    const user = findUser(users, email);
    // Hash anyway when the user is unknown, as often as the first user's hash, so timing does not
    // reveal which e-mails exist.
    const first = Number(String(users[0]?.password ?? '').split('$')[1]);
    const iterations = first > 0 ? first : DEFAULT_ITERATIONS;
    const ok = await verifyPassword(password ?? '', user?.password ?? `pbkdf2-sha256$${iterations}$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`);
    return ok && user ? user : null;
  }

  // Renews the tokens of a session (OAuth 2 refresh-token grant), with the token from the cookie or,
  // as werft 0.5 kept it, from the body.
  async function accessToken(request) {
    const type = request.headers.get('content-type') ?? '';
    const bytes = await readControlBody(request);
    const body = type.includes('json') ? await jsonObject(bytes) : Object.fromEntries(new URLSearchParams(decoder.decode(bytes)));
    if (body.grant_type !== 'refresh_token') return json({ error: 'unsupported_grant_type' }, 400);
    const user = await userFromToken(cookieToken(request) || body.refresh_token, 'refresh');
    if (!user) return json({ error: 'invalid_grant' }, 400, { 'set-cookie': cookie(request, '', 0) });
    const { body: tokens, headers } = await issueTokens(request, user, user.payload.sid, user.payload.iat ?? 0);
    return json(tokens, 200, headers);
  }

  // Ends the session of the access token or the refresh cookie, or all sessions of its user.
  async function signOut(request) {
    const t = say(request);
    const user = (await authenticate(request)) ?? (await userFromToken(cookieToken(request), 'refresh'));
    const everywhere = (await new Response(await readControlBody(request)).json().catch(() => null))?.everywhere === true;
    // The cookie goes in any case; a failure says so, and the open page can try again with its
    // access token.
    const clear = { 'set-cookie': cookie(request, '', 0) };
    if (user && (everywhere || user.payload.sid)) {
      try {
        await endSessions(user, (next) => {
          if (everywhere) revokeUserSessions(next, user.email);
          else next.ended[user.payload.sid] = Math.floor(now() / 1000) + REFRESH_TTL;
        }, everywhere ? `Überall abgemeldet: ${user.email}` : `Abgemeldet: ${user.email}`);
      } catch (e) {
        console.error('werft gateway: sign-out:', e);
        return json({ message: t('signOut.failed') }, 503, clear);
      }
    }
    return json({ ok: true }, 200, clear);
  }

  // ---- Files ----
  async function resolveRef(ref) {
    if (!ref || ref === branch) return (await storage.head(branch)).sha;
    if (/^[0-9a-f]{40,64}$/.test(ref)) return ref;
    throw Object.assign(new Error(`Unknown ref ${ref}`), { status: 404 });
  }

  // A path the editor sees: a valid one (paths.js) outside the private files.
  const visible = (path) => validPath(path) && classify(path, site) !== 'private';
  const invalidPath = (t, path) => error(422, t('path.invalid', { path: String(path) }));

  async function treeAt(sha) {
    return (await storage.tree(sha)).filter((e) => visible(e.path));
  }

  const readMany = (sha, paths) => (storage.readMany ? storage.readMany(sha, paths) : Promise.all(paths.map((p) => storage.read(sha, p))));

  const rules = contentRules(options.render);
  // Names the files someone else changed, so the editor can offer to put both versions together.
  const conflict = (t, paths) => json({ message: t('conflict.save'), conflicts: paths }, 409);

  // Someone else's save can move the branch between the checks and the commit. Then everything is
  // checked again on the new commit: a change to other files goes through, one to the same file is
  // a conflict. Where a save is limited to `maxFiles` files because each costs requests to the
  // storage, only a small one has enough left for further attempts.
  async function changeFiles(t, user, body) {
    const attempts = options.maxFiles && body.files?.length > options.maxFiles / 6 ? 1 : 3;
    for (let attempt = 1; ; attempt++) {
      const response = await changeOnce(t, user, body, attempt === attempts);
      if (response) return response;
    }
  }

  // null: the branch moved, try again (never on the last attempt).
  async function changeOnce(t, user, body, last) {
    const maxMedia = mediaMaxBytes(site);
    if ((body.branch ?? branch) !== branch || body.new_branch) return error(422, `Only the ${branch} branch can be changed.`);
    if (!Array.isArray(body.files)) return error(422, '„files“ muss eine Liste sein.');
    if (options.maxFiles && body.files.length > options.maxFiles) {
      return error(413, t('save.tooMany', { count: options.maxFiles }));
    }
    const head = await storage.head(branch);
    const tree = await storage.tree(head.sha);
    const files = tree.filter((f) => visible(f.path));
    const blobOf = (p) => files.find((f) => f.path === p);
    const occupied = new Set(tree.map((f) => f.path));
    const folders = new Set();
    function parents(path) {
      return path.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'));
    }
    for (const path of occupied) for (const parent of parents(path)) folders.add(parent);
    const changes = [];
    const conflicts = [];
    const touched = new Set();
    for (const file of body.files) {
      const path = file?.path;
      if (!validPath(path)) return invalidPath(t, path);
      if (!['create', 'update', 'delete'].includes(file.operation)) return error(422, 'Unbekannte Dateiaktion.');
      if (!visible(path)) return error(403, t('denied.private'));
      const media = file.operation !== 'delete' && classify(path, site) === 'media';
      const content = file.content;
      if (file.operation !== 'delete' && typeof content !== 'string') return error(422, t('save.invalidContent', { path }));
      const tooLarge = () => error(413, t('save.mediaTooLarge', { path, bytes: maxMedia }));
      if (media && content.length > 4 * Math.ceil(maxMedia / 3)) return tooLarge();
      const data = file.operation === 'delete' ? null : fromBase64(content);
      if (file.operation !== 'delete' && data === null) return error(422, t('save.invalidContent', { path }));
      if (media && data.byteLength > maxMedia) return tooLarge();
      if (file.from_path !== undefined && file.operation !== 'update') return error(422, t('unknownAction'));
      const source = file.from_path === undefined ? path : file.from_path;
      if (!validPath(source)) return invalidPath(t, source);
      if (!visible(source)) return error(403, t('denied.private'));
      // Each path once per save, so no change can slip past the checks of another.
      for (const p of new Set([source, path])) { if (touched.has(p)) return error(422, `${p} appears twice.`); touched.add(p); }
      const existing = blobOf(source);
      if (file.operation !== 'create') {
        if (!existing && !file.sha) return error(404, `${source} does not exist.`);
        if (file.sha && file.sha !== existing?.sha) { conflicts.push(source); continue; }
      }
      // A new file, or a renamed one, must not replace a file that is already there.
      if ((file.operation === 'create' || source !== path) && blobOf(path)) return error(422, `${path} already exists.`);
      // Who added a post and whether it was published only matter to authors and contributors, and
      // each costs a storage request.
      const ownPostsOnly = ['author', 'contributor'].includes(user.role) && file.operation !== 'create' && classify(source, site) === 'post';
      const creator = ownPostsOnly ? await storage.creator(branch, source) : null;
      const old = ownPostsOnly && user.role === 'contributor' ? decoder.decode(await storage.read(head.sha, source)) : '';
      const wasPublished = !!old && (() => { try { return (JSON.parse(old).status ?? 'published') === 'published'; } catch { return true; } })();
      // An editor may change only some keys of the site settings and menus: the check compares
      // the file before and after.
      const settings = user.role === 'editor' && [source, path].some((p) => ['settings', 'structure'].includes(classify(p, site)));
      // Renaming into or out of the settings is the administrators'.
      if (settings && source !== path) return error(403, t('denied.adminsOnly'));
      const fixed = user.role === 'editor' && [source, path].some((p) => isFixedPage(p, site));
      const before = (settings || fixed) && existing ? decoder.decode(await storage.read(head.sha, source)) : undefined;
      for (const [p, operation] of source !== path ? [[source, 'delete'], [path, 'create']] : [[path, file.operation]]) {
        const text = (user.role === 'contributor' || settings || fixed) && data && !media ? decoder.decode(data) : undefined;
        const reason = denial(user, { operation, path: p, text, before, creator, wasPublished }, site);
        if (reason) return error(403, typeof reason === 'string' ? t(reason) : t(reason.key, reason));
      }
      // The media library queues deletions by path alone.
      if (existing && !file.sha && (file.operation !== 'delete' || classify(source, site) !== 'media')) {
        conflicts.push(source);
        continue;
      }
      if (data && path.startsWith(`${site.contentDir ?? 'content'}/`) && path.endsWith('.json')) {
        const broken = await rules(path, decoder.decode(data), async () => (existing ? decoder.decode(await storage.read(head.sha, source)) : ''));
        if (broken) return error(422, broken.json ? t('save.invalidJson', { path }) : t('save.rule', { path, field: broken.field }));
      }
      if (data) {
        const dirs = parents(path);
        if (folders.has(path) || dirs.some((dir) => occupied.has(dir))) {
          return error(422, `Datei und Ordner haben bei „${path}“ denselben Namen.`);
        }
        occupied.add(path);
        for (const dir of dirs) folders.add(dir);
      }
      if (media && !matchesMediaType(data, mediaType(path))) return error(422, t('save.mediaType', { path }));
      if (source !== path) changes.push({ path: source, data: null });
      changes.push({ path, data });
    }
    if (conflicts.length) return conflict(t, conflicts);
    if (!await forms.validSettings(changes, files.map((f) => f.path), head.sha)) return error(422, t('submissions.mailRequired'));
    if (!changes.length) return error(422, 'No changes.');
    const requestedMessage = body.message === undefined ? 'Update content' : body.message;
    if (typeof requestedMessage !== 'string' || !requestedMessage.trim() || /[\u0000-\u001f\u007f-\u009f]/.test(requestedMessage)) {
      return error(422, t('save.invalidMessage'));
    }
    const message = requestedMessage.slice(0, 2000);
    let result;
    try {
      result = await storage.commit({ branch, parent: head.sha, message, author: { name: user.name ?? user.email, email: user.email }, changes });
    } catch (e) {
      if (e.status === 409) return last ? conflict(t, []) : null;
      if (e.invalidPath) return invalidPath(t, e.invalidPath);
      throw e;
    }
    await onCommit?.({ ...result, message, author: user.email, paths: changes.map((c) => c.path) });
    return json({
      commit: { sha: result.sha, created: result.date, message, parents: [{ sha: head.sha }] },
      files: body.files.map((f) => (f.operation === 'delete' ? null : { path: f.path, sha: result.blobs[f.path] ?? '', type: 'file' })),
    }, 201);
  }

  const giteaCommit = (c) => ({
    sha: c.sha, created: c.date,
    commit: { message: c.message, author: { name: c.author.name, email: c.author.email, date: c.date } },
  });

  async function gitea(request, url, user, rest) {
    const method = request.method;
    const match = rest.match(/^\/repos\/[^/]+\/[^/]+(\/.*)$/);
    if (!match) return error(404, 'Not found');
    const sub = match[1];
    const q = url.searchParams;
    if (sub === '/commits' || sub.startsWith('/git/trees/') || sub.startsWith('/raw/')) {
      const raw = sub.startsWith('/raw/');
      if (method !== 'GET' && !(raw && method === 'HEAD')) return methodNotAllowed(request, raw ? 'GET, HEAD' : 'GET');
    }
    if (sub.startsWith('/git/trees/')) {
      const sha = await resolveRef(decodePath(sub.slice(11)));
      const page = queryInteger(q, 'page', 1, 1);
      const entries = await treeAt(sha);
      const tree = page > 1 ? [] : entries.map(({ path, mode, sha: s, size }) => ({ path, mode, type: 'blob', sha: s, size }));
      return json({ sha, tree, truncated: false, page, total_count: tree.length });
    }
    if (sub === '/file-contents' && method === 'POST') {
      const t = say(request);
      const { files: paths = [] } = await controlJson(request);
      if (!Array.isArray(paths) || paths.length > 200 || new Set(paths).size !== paths.length) return error(422, t('files.invalidList'));
      const invalid = paths.findIndex((p) => !validPath(p));
      if (invalid >= 0) return invalidPath(t, paths[invalid]);
      const ownPostsOnly = q.get('permissions') === 'edit' && ['author', 'contributor'].includes(user.role);
      if (ownPostsOnly && paths.filter((p) => classify(p, site) === 'post').length > 8) {
        return error(422, t('files.editPermissionsLimit'));
      }
      const sha = await resolveRef(q.get('ref'));
      const files = await treeAt(sha);
      const entries = paths.map((p) => files.find((f) => f.path === p) ?? null);
      const contents = await readMany(sha, entries.filter(Boolean).map((e) => e.path));
      return json(await Promise.all(entries.map(async (entry) => {
        if (!entry) return null;
        const bytes = contents.shift();
        let permissions = {};
        if (ownPostsOnly && classify(entry.path, site) === 'post') {
          const text = decoder.decode(bytes);
          const wasPublished = user.role === 'contributor' && (() => {
            try { return (JSON.parse(text).status ?? 'published') === 'published'; } catch { return true; }
          })();
          const creator = wasPublished ? null : await storage.creator(branch, entry.path);
          permissions = { canEdit: !denial(user, { operation: 'update', path: entry.path, text, creator, wasPublished }, site) };
        }
        return { name: entry.path.split('/').pop(), path: entry.path, sha: entry.sha, type: 'file', size: entry.size, encoding: 'base64', content: toBase64(bytes), ...permissions };
      })));
    }
    if (sub.startsWith('/raw/')) {
      const path = decodePath(sub.slice(5));
      if (!validPath(path)) return invalidPath(say(request), path);
      const bytes = visible(path) && await storage.read(await resolveRef(q.get('ref')), path);
      if (method === 'HEAD') return new Response(null, bytes ? { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } } : { status: 404 });
      return bytes ? new Response(bytes, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } }) : error(404, 'Not found');
    }
    if (sub === '/contents' && method === 'POST') {
      const t = say(request);
      const body = await readBody(request, MAX_SAVE_BYTES);
      if (body === null) return error(413, t('save.bodyTooLarge'));
      return changeFiles(t, user, await jsonObject(body));
    }
    if (sub === '/commits') {
      const path = q.get('path') ?? '';
      if (path && !validPath(path)) return invalidPath(say(request), path);
      if (path && !visible(path)) return json([]);
      const limit = Math.min(queryInteger(q, 'limit', 30, 0), 100);
      if (!limit) return json([]);
      return json((await storage.log({ branch, path, limit, skipPrivate: true })).map(giteaCommit));
    }
    return error(404, 'Not found');
  }

  // ---- werft's own API ----
  // parent: the commit the users were read from, so a concurrent change fails instead of being undone.
  async function saveUsers(admin, users, message, parent) {
    const result = await storage.commit({ branch, parent, message, author: { name: admin.name ?? admin.email, email: admin.email }, changes: [{ path: USERS_FILE, data: encoder.encode(serializeUsers(users)) }] });
    usersCache = { sha: null, users: [] };
    return result;
  }

  // "Mein Konto": every user changes their own name, the admin's language for them (`locale`, one
  // of gateway/messages.js; null: the browser's) and, with the current password, their own
  // password; nothing else and nobody else's. Checking the current password counts like a sign-in
  // attempt. A new password ends the user's other sessions (see stampOf); this one goes on with new
  // tokens.
  const singleLine = (text) => typeof text === 'string' && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text);
  const validEmail = (email) => singleLine(email) && isAddress(email.trim());
  const nameError = (name) => {
    if (name === undefined) return null;
    if (!singleLine(name) || !name.trim()) return 'account.nameMissing';
    return name.trim().length > 100 ? 'account.nameTooLong' : null;
  };

  async function account(request, user) {
    const t = say(request);
    const body = await controlJson(request);
    checkPasswordLength(body, t);
    const other = body.email !== undefined && String(body.email).trim().toLowerCase() !== user.email.toLowerCase();
    if (other || Object.keys(body).some((k) => !['email', 'name', 'locale', 'password', 'current_password'].includes(k))) return error(403, t('account.onlyOwn'));
    const invalidName = nameError(body.name);
    if (invalidName) return error(422, t(invalidName));
    if (body.locale !== undefined && body.locale !== null && !(typeof body.locale === 'string' && Object.hasOwn(MESSAGES, body.locale))) return error(422, t('account.localeUnknown'));
    if (body.password !== undefined && (typeof body.password !== 'string' || body.password.length < 10)) return error(422, t('password.tooShort'));
    // The entry as it is now, and the commit it was read from: a change in between (an administrator
    // setting a new password) fails with 409 instead of being undone, and a session the change has
    // ended may not change anything.
    const { users, sha: parent } = await loadUsers();
    const existing = findUser(users, user.email);
    if (!existing || (await stampOf(existing)) !== user.payload.stamp) return error(401, t('signIn.required'));
    const name = body.name?.trim() ?? existing.name;
    let { password } = existing;
    if (body.password !== undefined) {
      // Guesses count against this session (an older one without an id: the account), so guessing
      // elsewhere does not keep the owner from changing the password.
      const attempt = await attempts.attempt([user.payload.sid ? ['session', user.payload.sid] : ['account', user.email.toLowerCase()]]);
      if (attempt.wait) return tooMany(t, attempt.wait, 'tooMany.attempts');
      if (!(await verifyPassword(String(body.current_password ?? ''), existing.password))) { await attempt.failed(); return error(422, t('password.wrongCurrent')); }
      await attempt.succeeded();
      password = await hashPassword(body.password, options.iterations);
    }
    const locale = body.locale === undefined ? existing.locale : body.locale ?? undefined;
    if (name === existing.name && password === existing.password && locale === existing.locale) return json(publicUser(existing));
    const updated = { ...existing, name, password, locale };
    if (!locale) delete updated.locale;
    try {
      await saveUsers(user, users.map((u) => (u === existing ? updated : u)), `Konto geändert: ${user.email}`, parent);
    } catch (e) {
      if (e.status === 409) return error(409, t('conflict.reload'));
      throw e;
    }
    if (password === existing.password) return json(publicUser(updated));
    const { body: tokens, headers } = await issueTokens(request, updated);
    return json({ ...publicUser(updated), ...tokens }, 200, headers);
  }

  // "Passwort vergessen?": a link to the admin with a token that is signed, lasts RESET_TTL and is
  // tied to the password hash (its stamp), so it no longer works once a password was set with it
  // or otherwise. The reply is the same whether the address has an account or not, and the e-mail
  // goes out after it (waitUntil), so its timing does not tell either. Requests count against the
  // address entered and the client's address, like sign-ins.
  const RESET_TTL = 3600;

  // The admin's address, at the root of the host whatever the site's base (the build puts it at
  // <output>/<admin>/): on the origin the host vouches for, else on that of the site's own address
  // (the site setting `url`), else none.
  async function adminLink(origin, sha) {
    if (site.admin === false) return null;
    const dir = `/${site.admin ?? 'admin'}/`;
    if (origin) return `${origin}${dir}`;
    const bytes = await storage.read(sha ?? (await storage.head(branch)).sha, `${site.contentDir}/settings/site.json`);
    try {
      const url = JSON.parse(decoder.decode(bytes)).url;
      return /^https?:\/\//.test(url ?? '') ? new URL(dir, url).href : null;
    } catch { return null; }
  }

  async function forgotPassword(request, body, { address, origin, waitUntil }) {
    const t = say(request);
    if (!validEmail(body.email)) return error(422, t('email.invalid'));
    if (!mail) return error(503, t('reset.noMail'));
    const email = body.email.trim().toLowerCase();
    const attempt = await attempts.attempt([['reset', email], ...(addressKey(address) ? [['address', addressKey(address)]] : [])]);
    if (attempt.wait) return tooMany(t, attempt.wait, 'tooMany.requests');
    await attempt.failed();
    // The same reads with and without an account.
    const [{ users }, link] = await Promise.all([loadUsers(), adminLink(origin)]);
    const user = findUser(users, email);
    if (user && link) {
      // Even the token is made after the reply.
      const sending = (async () => {
        const token = await signToken(secret, { typ: 'reset', sub: user.email, stamp: await stampOf(user), exp: Math.floor(now() / 1000) + RESET_TTL });
        // In the user's language for the admin, else the one the request asked for.
        const tm = user.locale ? messages(user.locale) : t;
        await mail.send({
          to: user.email, fromName: site.name,
          subject: tm('reset.subject', { site: site.name }),
          text: tm('reset.text', { name: user.name, site: site.name, link: `${link}#passwort=${token}` }),
        });
      })().catch((e) => console.error('werft gateway: reset e-mail:', e.message));
      if (waitUntil) waitUntil(sending);
    } else if (user) {
      console.error('werft gateway: no address for a reset link; set the site setting url.');
    }
    return json({ message: t('reset.sent') });
  }

  async function resetPassword(request, body) {
    const t = say(request);
    checkPasswordLength(body, t);
    const payload = await readToken(secret, body.token, now()).catch(() => null);
    const { users, sha: parent } = await loadUsers();
    const user = payload?.typ === 'reset' && findUser(users, payload.sub);
    if (!user || (await stampOf(user)) !== payload.stamp) return error(410, t('reset.expired'));
    if (typeof body.password !== 'string' || body.password.length < 10) return error(422, t('password.tooShort'));
    const updated = { ...user, password: await hashPassword(body.password, options.iterations) };
    try {
      await saveUsers(user, users.map((u) => (u === user ? updated : u)), `Neues Passwort: ${user.email}`, parent);
    } catch (e) {
      if (e.status === 409) return error(409, t('conflict.retry'));
      throw e;
    }
    await attempts.clear('account', user.email.toLowerCase());
    // With two-factor sign-in the link sets the password only; the code still earns the session.
    if (updated.totp) return factorTicket(updated);
    const { body: tokens, headers } = await issueTokens(request, updated);
    return json({ ...tokens, user: publicUser(updated) }, 200, headers);
  }

  // ---- Preview links ----
  // A link to one page or post as saved, for people without an account: signed, expiring after 1
  // to 30 days, and listed in the sessions file until it expires or is revoked; a view checks the
  // list as it is now. Whoever may change the entry may share and revoke its links.
  const PREVIEW_DAYS = [1, 7, 30];
  const previewURL = async (id, link) => `${PREFIX}/preview/${await signToken(secret, { typ: 'preview', id, path: link.path, exp: link.exp })}`;

  // The key of the reason the user may not, or null. `data`: what the entry is to become, for a change kept for later.
  async function mayChange(user, path, data) {
    if (!previewTarget(path, site)) return 'preview.onlyEntries';
    const head = await storage.head(branch);
    const bytes = await storage.read(head.sha, path);
    if (!bytes) return 'preview.noEntry';
    const text = decoder.decode(bytes);
    const ownPostsOnly = ['author', 'contributor'].includes(user.role);
    const creator = ownPostsOnly ? await storage.creator(branch, path) : null;
    const next = user.role === 'editor' && data !== undefined ? JSON.stringify(data) : text;
    return denial(user, { operation: 'update', path, text: next, before: text, creator }, site);
  }

  async function previewsApi(request, url, user) {
    const t = say(request);
    const body = request.method === 'POST' ? await controlJson(request) : {};
    const path = body.path === undefined ? url.searchParams.get('path') : body.path;
    if (!validPath(path)) return invalidPath(t, path);
    if (!options.render) return error(501, t('preview.unavailable'));
    const reason = await mayChange(user, path);
    if (reason) return error(403, t(reason));
    const list = async () => Promise.all(Object.entries((await loadSessions(true)).previews)
      .filter(([, link]) => link.path === path && link.exp * 1000 > now())
      .map(async ([id, link]) => ({ id, url: await previewURL(id, link), expires_at: new Date(link.exp * 1000).toISOString(), by: link.by })));
    if (request.method !== 'POST') return json({ previews: await list() });
    if (body.revoke !== undefined) {
      const id = String(body.revoke);
      if ((await loadSessions(true)).previews[id]?.path !== path) return error(404, t('preview.noLink'));
      await endSessions(user, (next) => { delete next.previews[id]; }, `Vorschau-Link widerrufen: ${path}`);
    } else {
      const days = PREVIEW_DAYS.includes(Number(body.days)) ? Number(body.days) : 7;
      const id = base64url.encode(crypto.getRandomValues(new Uint8Array(12)));
      const link = { path, exp: Math.floor(now() / 1000) + days * 24 * 3600, by: user.email };
      await endSessions(user, (next) => { next.previews[id] = link; }, `Vorschau-Link: ${path}`);
    }
    return json({ previews: await list() });
  }

  const later = revisions({ storage, branch: SESSIONS_BRANCH, content: branch, site, now, mayChange });
  async function revisionsApi(request, user) {
    const t = say(request);
    if (request.method === 'GET') return json({ revisions: await later.list(user) });
    if (request.method !== 'POST') return methodNotAllowed(request, 'GET, POST');
    const body = await readBody(request, MAX_REVISION_BYTES);
    if (body === null) return error(413, t('body.tooLarge'));
    try {
      return json(await later.change(user, await jsonObject(body)));
    } catch (e) {
      if (e.conflicts) return conflict(t, e.conflicts);
      if (e.refused) return error(e.refused.status, t(e.refused.key, e.refused.values));
      if (e.status === 409) return error(409, t('conflict.retry'));
      throw e;
    }
  }

  // The page for a preview link; anything that does not work, the same "no longer valid" page.
  async function showPreview(request, encoded) {
    // In the language the visitor's browser asks for.
    const lang = localeOf(request.headers.get('accept-language'));
    const t = messages(lang);
    const notice = (text) => `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>${t('preview.title')}</title><body style="font:17px/1.5 system-ui,sans-serif;max-width:32em;margin:15vh auto;padding:0 16px"><p lang="${lang}">${text}</p>`;
    const gone = () => new Response(notice(t('preview.gone')), { status: 410, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' } });
    let html;
    try {
      const payload = await readToken(secret, decodeURIComponent(encoded), now()).catch(() => null);
      const link = payload?.typ === 'preview' && (await loadSessions(true)).previews[payload.id];
      const target = link && link.path === payload.path && link.exp * 1000 > now() && options.render && previewTarget(link.path, site);
      if (!target) return gone();
      const head = await storage.head(branch);
      const tree = await treeAt(head.sha);
      const files = tree.filter((f) => f.path.startsWith(`${site.contentDir}/`));
      // Which media exist, for ctx.exists() (no sizes: like the editor's preview).
      const media = Object.fromEntries(tree.filter((f) => (site.mediaDirs ?? []).some((d) => f.path.startsWith(`${d}/`))).map((f) => [f.path, {}]));
      html = await renderPreview({
        site: options.render.site, theme: options.render.theme, target, files, media, now: new Date(now()),
        read: async (paths) => (await readMany(head.sha, paths)).map((b) => b && decoder.decode(b)),
      });
    } catch (e) {
      console.error('werft gateway: preview:', e);
      // The repository could not be read: try again later; anything else (a theme that fails): gone.
      if (e.github || e.status >= 500) return new Response(notice(t('preview.down')), { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'retry-after': '60' } });
      return gone();
    }
    if (html == null) return gone();
    // The page runs in a sandbox with an origin of its own: whatever the entry's markup contains
    // cannot act on the admin's origin (its refresh cookie, its API). No referrer, so the token does
    // not travel to the hosts of the page's images or fonts.
    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer', 'content-security-policy': 'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms' } });
  }

  async function usersApi(request, user) {
    const t = say(request);
    if (!['GET', 'POST'].includes(request.method)) return methodNotAllowed(request, 'GET, POST');
    if (user.role !== 'administrator') return error(403, t('users.adminsOnly'));
    const { users, sha: parent } = await loadUsers();
    if (request.method === 'GET') return json({ users: users.map(publicUser), roles: ROLES });
    const body = await controlJson(request);
    checkPasswordLength(body, t);
    if (body.action !== undefined && !['signout', 'delete', 'two-factor-off'].includes(body.action)) return error(422, t('unknownAction'));
    if (!singleLine(body.email) || !body.email.trim()) return error(422, t('email.invalid'));
    const invalidName = nameError(body.name);
    if (invalidName) return error(422, t(invalidName));
    const email = body.email.trim();
    const existing = findUser(users, email);
    if (!existing && body.action === undefined && !isAddress(email)) return error(422, t('email.invalid'));
    let next;
    if (body.action === 'signout') {
      if (!existing) return error(404, t('users.unknown'));
      try {
        await endSessions(user, (sessions) => revokeUserSessions(sessions, existing.email), `Überall abgemeldet: ${existing.email}`);
      } catch (e) {
        if (e.status === 409) return error(409, t('users.busy'));
        throw e;
      }
      return json({ users: users.map(publicUser) });
    }
    if (body.action === 'delete') {
      if (!existing) return error(404, t('users.unknown'));
      if (existing.email === user.email) return error(422, t('users.notSelf'));
      next = users.filter((u) => u !== existing);
    } else if (body.action === 'two-factor-off') {
      // For someone who lost their phone and their recovery codes; ends their sessions. One's own goes
      // off in "Mein Konto", with the password.
      if (!existing?.totp) return error(404, t('users.noTwoFactor'));
      if (existing.email === user.email) return error(422, t('users.ownTwoFactor'));
      const { totp, recovery, ...rest } = existing;
      next = users.map((u) => (u === existing ? rest : u));
    } else {
      if (body.role !== undefined && (typeof body.role !== 'string' || !Object.hasOwn(ROLES, body.role))) return error(422, t('users.unknownRole'));
      if (!existing && body.password === undefined) return error(422, t('users.passwordMissing'));
      if (body.password !== undefined && (typeof body.password !== 'string' || body.password.length < 10)) return error(422, t('password.tooShort'));
      if (existing?.email === user.email && body.role !== undefined && body.role !== 'administrator') return error(422, t('users.keepAdmin'));
      const updated = { ...existing, email: existing?.email ?? email, name: body.name?.trim() ?? existing?.name ?? email, role: body.role ?? existing?.role ?? 'contributor' };
      if (body.password !== undefined) updated.password = await hashPassword(body.password, options.iterations);
      next = existing ? users.map((u) => (u === existing ? updated : u)) : [...users, updated];
    }
    try {
      await saveUsers(user, next, `Benutzer ${body.action === 'delete' ? 'gelöscht' : body.action === 'two-factor-off' ? 'ohne Zwei-Faktor-Anmeldung' : existing ? 'geändert' : 'angelegt'}: ${email}`, parent);
    } catch (e) {
      if (e.status === 409) return error(409, t('conflict.reload'));
      throw e;
    }
    return json({ users: next.map(publicUser) });
  }

  // Due entries already handed to the host for a rebuild, so repeated calls (every admin page load)
  // do not start one build after another while the first runs. A rebuild that did not happen is
  // asked for again after RETRY_TICK.
  let ticked = { key: '', at: 0 };
  const RETRY_TICK = 15 * 60 * 1000;

  const ALERT_REASONS = { check: 'alert.check', deploy: 'alert.deploy', build: 'alert.build' };
  const scheduledAlertKey = (commit, build, dueEvents) => `scheduled:${commit}:${build?.built_at ?? ''}:${dueEvents.map((e) => `${e.slug}:${e.kind}:${e.at}`).sort().join(',')}`;

  async function alertRecipients(sha) {
    const { users } = await loadUsers(sha);
    const admins = users.filter((u) => u.role === 'administrator' && isAddress(u.email));
    const seen = new Set();
    const to = [...admins.map((u) => u.email), ...extraAlerts].filter((a) => !seen.has(a.toLowerCase()) && seen.add(a.toLowerCase())).slice(0, 20);
    const locale = to.map((a) => findUser(users, a)?.locale).find(Boolean) ?? site.languages?.[0];
    return { to, locale };
  }

  // Sends one e-mail per stopped commit (or stopped scheduled rebuild) to the site's administrators
  // and any WERFT_ALERT_TO addresses, after claiming the key on werft-sessions.
  async function reportStopped({ key, reason, due, origin, head }) {
    if (!mail || !key || alertsCache.alerts[key]) return;
    let step = 'claim';
    try {
      const current = await loadAlerts();
      if (current.alerts[key]) return;
      const { to, locale } = await alertRecipients(head.sha);
      if (!to.length) return;
      if (!(await claimAlert(key, current))) return;
      step = 'send';
      const t = messages(locale);
      const link = await adminLink(origin, head.sha).catch(() => null);
      const details = [reason?.job, reason?.step].filter(Boolean).join(' · ') || null;
      await mail.send({
        to, fromName: site.name,
        subject: t('alert.subject', { site: site.name }),
        text: t('alert.text', { site: site.name, reason: t(ALERT_REASONS[reason?.kind] ?? 'alert.other'), due, link, details, url: reason?.url ?? null }),
      });
    } catch (e) {
      // Log driver, operation and status only: raw provider replies can echo a rejected mailbox.
      const status = e?.status ?? e?.github ?? e?.code ?? 'error';
      console.error(`werft gateway: alert ${step} (${step === 'send' ? mail.kind : storage.kind}): ${status}`);
    }
  }

  async function checkLive({ save = null, head, build, url, due = false, since = null }) {
    let stopped = null;
    const progress = options.progress && (async (p) => {
      try {
        const result = await options.progress(p);
        if (result?.state === 'stopped' && (p.included || p.commit === head.sha)) stopped = p.commit;
        return result;
      } catch (e) {
        console.error('werft gateway: live:', e.message);
        return null;
      }
    });
    const contains = async (a, b) => !!storage.contains && storage.contains(a, b);
    const status = await liveStatus({ save, head, live: build, reread: () => options.live?.(url), contains, progress, confirm: !!options.confirmLive, due, since });
    return { status, commit: stopped ?? head.sha };
  }

  // Publishes and hides scheduled entries, patterns and sections by asking the host to rebuild once
  // a publish or unpublish date has passed since the last build. Signed-in users and holders of
  // options.tickKey may call it.
  async function tick(request, url, origin) {
    await forms.expire().catch(() => console.error('werft forms: expired confirmations not removed'));
    const t = say(request);
    const head = await storage.head(branch);
    const files = (await treeAt(head.sha)).filter((f) => f.path.startsWith(`${site.contentDir}/`));
    const texts = new Map((await readMany(head.sha, files.map((f) => f.path))).map((b, i) => [files[i].path, b && decoder.decode(b)]));
    const store = {
      list: async (dir) => files.filter((f) => f.path.startsWith(`${dir}/`)).map((f) => f.path.slice(dir.length + 1)),
      readText: async (p) => { if (texts.get(p) == null) throw Object.assign(new Error(p), { status: 404 }); return texts.get(p); },
    };
    const content = await loadContent({ site: { contentDir: site.contentDir, languages: site.languages }, theme: { postTypes: (site.postTypes ?? (site.postType ? [site.postType] : [])).map((name) => ({ name })) }, store });
    const events = scheduleEvents(content);
    const build = options.live ? await options.live(url) : null;
    const lastBuild = options.live ? build?.built_at ?? null : (await options.lastBuild?.(url)) ?? null;
    const builtAt = lastBuild ? Date.parse(lastBuild) : NaN;
    const dueEvents = events.filter((e) => e.at <= now() && (Number.isNaN(builtAt) || e.at > builtAt));
    const due = [...new Set(dueEvents.map((e) => e.slug))];
    const earliest = (kind) => events.filter((e) => e.kind === kind && e.at > now()).sort((a, b) => a.at - b.at)[0]?.iso ?? null;
    const next = earliest('publish');
    const nextUnpublish = earliest('unpublish');
    const key = JSON.stringify([lastBuild, dueEvents.map((e) => [e.slug, e.kind, e.at])]);
    const pending = due.length > 0 && ticked.key === key && now() - ticked.at < RETRY_TICK;
    // onTick returns false when the host cannot rebuild on request; when it fails, the answer says why
    // (e.g. a missing permission), and the next call tries again.
    let rebuilt = false, problem = null;
    try {
      rebuilt = due.length > 0 && !pending && !!onTick && (await onTick({ due, head: head.sha })) !== false;
    } catch (e) {
      console.error('werft gateway: tick:', e.message);
      // A storage driver's plain refusal names its reason as a key of gateway/messages.js.
      problem = e.plain ? t('tick.problem', { reason: t(e.reason.key, e.reason.values) }) : t('tick.failed');
    }
    if (rebuilt) ticked = { key, at: now() };
    if (mail && options.progress) {
      const afterBuild = rebuilt && options.live ? await options.live(url) : build;
      const afterBuiltAt = afterBuild?.built_at ? Date.parse(afterBuild.built_at) : builtAt;
      const stillDueEvents = events.filter((e) => e.at <= now() && (Number.isNaN(afterBuiltAt) || e.at > afterBuiltAt));
      const scheduled = stillDueEvents.length > 0 && afterBuild?.commit === head.sha;
      if (scheduled || afterBuild?.commit !== head.sha || options.confirmLive) {
        const since = scheduled ? new Date(Math.max(...stillDueEvents.map((e) => e.at))).toISOString() : null;
        const { status, commit } = await checkLive({ head, build: afterBuild, url, due: scheduled, since });
        if (status.state === 'stopped') {
          const alertDue = scheduled ? [...new Set(stillDueEvents.map((e) => e.slug))] : undefined;
          const alertId = scheduled ? scheduledAlertKey(commit, status.live, stillDueEvents) : commit;
          await reportStopped({ key: alertId, reason: status.reason, due: alertDue, origin, head });
        }
      }
    }
    return json({ rebuilt, pending, due, next_publish: next, next_unpublish: nextUnpublish, last_build: lastBuild ?? null, ...(problem && { error: problem, message: problem }) }, problem ? 502 : 200);
  }

  // Whether a save is online. A host that cannot tell what is under way answers without it.
  async function live(url, origin) {
    const save = url.searchParams.get('commit');
    const [head, build] = await Promise.all([storage.head(branch), options.live?.(url) ?? null]);
    const { status, commit } = await checkLive({ save: /^[0-9a-f]{40,64}$/.test(save ?? '') ? save : null, head, build, url });
    if (status.state === 'stopped') await reportStopped({ key: commit, reason: status.reason, origin, head });
    return json(status);
  }

  const forms = submissions({
    storage, branch, site, now, secret, mail, allowLogMail: options.allowLogMail, turnstileSecret: options.turnstileSecret, fetch: options.fetch,
    localeOf: async (addresses) => { const { users } = await loadUsers(); return addresses.map((a) => findUser(users, a)?.locale).find(Boolean); },
  });

  return async function handle(request, { address, origin, waitUntil } = {}) {
    const url = new URL(request.url);
    if (url.pathname !== PREFIX && !url.pathname.startsWith(`${PREFIX}/`)) return null;
    const path = url.pathname.slice(PREFIX.length);
    try {
      if (path === '/login/oauth/access_token' && request.method === 'POST') return await accessToken(request);
      if (path === '/session' && request.method === 'POST') return await session(request, await controlJson(request), address);
      if (path === '/session' && request.method === 'DELETE') return await signOut(request);
      if (path.startsWith('/preview/') && request.method === 'GET') return await showPreview(request, path.slice(9));
      if (path === '/password/forgot' && request.method === 'POST') return await forgotPassword(request, await controlJson(request), { address, origin, waitUntil });
      if (path === '/password/reset' && request.method === 'POST') return await resetPassword(request, await controlJson(request));
      if (path === '/tick' && options.tickKey && url.searchParams.get('key')
        && (await sha256(url.searchParams.get('key'))) === (await sha256(options.tickKey))) return await tick(request, url, origin);
      if (path.startsWith('/forms/')) return await forms.receive(request, url, decodePath(path.slice(7)));
      if (['/status', '/live'].includes(path) && request.method !== 'GET') return methodNotAllowed(request, 'GET');
      if (path === '/status') return json({ ok: true, storage: storage.kind, branch, has_users: (await loadUsers()).users.length > 0, mail: !!mail });
      const user = await authenticate(request);
      if (!user) return error(401, say(request)('signIn.required'));
      if (path === '/me/two-factor' && request.method === 'POST') return await twoFactorApi(request, user);
      if (mustUseTwoFactor(user) && path !== '/me') return json({ message: say(request)('twoFactor.setUpFirst'), code: 'two_factor_setup' }, 403);
      if (path === '/tick') return await tick(request, url, origin);
      if (path === '/live') return await live(url, origin);
      if (path === '/me' && request.method === 'POST') return await account(request, user);
      if (path === '/me') return json({ ...publicUser(user), two_factor_required: mustUseTwoFactor(user), two_factor_mandatory: mustUseTwoFactor({ ...user, totp: null }), recovery_left: user.totp ? (user.recovery ?? []).length : null, editable: editable(user.role), statuses: statuses(user.role), roles: ROLES });
      if (path === '/users') return await usersApi(request, user);
      if (path === '/previews') return await previewsApi(request, url, user);
      if (path === '/revisions') return await revisionsApi(request, user);
      if (path === '/submissions') return await forms.api(request, user);
      if (path.startsWith('/api/v1/')) return await gitea(request, url, user, path.slice(7));
      return error(404, 'Not found');
    } catch (e) {
      if (e.status && e.status < 500) return error(e.status, e.message);
      console.error('werft gateway:', e);
      return error(500, say(request)('internal'));
    }
  };
}
