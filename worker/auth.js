// Sign-in with an access code, sessions, terms acceptance and account deletion.
//
// Why access codes (not email magic links): agencies are onboarded by hand, so the operator issues
// each person a 100-bit random code (scripts/admin.mjs). No email service, no third party, nothing
// to phish beyond the code itself. Only a keyed SHA-256 of the code is stored; sessions are random
// 256-bit tokens in a __Host- cookie (HttpOnly, Secure, SameSite=Strict) with only their hash in D1.
// Turnstile + a per-IP attempt limit stop guessing (100-bit codes make guessing hopeless anyway).

import { getCookie, json, problem, log } from './http.js';

export const COOKIE = '__Host-rs_session';
const SESSION_DAYS = 30;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const ATTEMPT_MAX = 10;

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export async function sha256hex(s) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

/** Codes are shown in groups (ABCDE-FGHJK-...); case, spaces and dashes don't matter. */
export const normaliseCode = (code) =>
  String(code || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 64);
export const hashCode = (env, code) => sha256hex(`code:${env.HASH_SECRET}:${normaliseCode(code)}`);
export const hashIp = (env, ip) => sha256hex(`ip:${env.HASH_SECRET}:${ip || 'unknown'}`);
const hashToken = (token) => sha256hex(`session:${token}`);

function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function sessionCookie(token, maxAge) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

/** The signed-in user for this request, or null. One D1 query. */
export async function getAuth(request, env) {
  const token = getCookie(request, COOKIE);
  if (!token || token.length > 100) return null;
  const row = await env.DB.prepare(
    `SELECT u.id AS userId, u.email, a.id AS agencyId, a.name AS agencyName, a.monthly_image_cap AS cap, a.monthly_shop_cap AS shopCap,
            EXISTS (SELECT 1 FROM terms_acceptances t WHERE t.user_id = u.id AND t.terms_version = ?2) AS accepted
       FROM sessions s JOIN users u ON u.id = s.user_id JOIN agencies a ON a.id = u.agency_id
      WHERE s.token_hash = ?1 AND s.expires_at > ?3 AND u.status = 'active' AND a.status = 'active'`,
  )
    .bind(await hashToken(token), String(env.TERMS_VERSION), Date.now())
    .first();
  return row ? { ...row, accepted: Boolean(row.accepted) } : null;
}

export function sessionView(env, auth) {
  const base = {
    methods: ['code'],
    termsVersion: String(env.TERMS_VERSION),
    turnstileSiteKey: env.TURNSTILE_SITE_KEY || null,
  };
  if (!auth) return { ...base, signedIn: false };
  return {
    ...base,
    signedIn: true,
    email: auth.email,
    agency: auth.agencyName,
    accepted: auth.accepted ? String(env.TERMS_VERSION) : null,
  };
}

async function turnstileOk(env, token, ip) {
  if (!env.TURNSTILE_SECRET) {
    log('turnstile_misconfigured');
    return false;
  } // fail closed
  if (typeof token !== 'string' || !token || token.length > 4096) return false;
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET);
  form.append('response', token);
  if (ip) form.append('remoteip', ip);
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(8000),
    });
    const j = await r.json();
    return j.success === true;
  } catch {
    return false;
  }
}

/** POST /api/auth/code { code, turnstile } */
export async function signInWithCode(request, env, body) {
  const ip = request.headers.get('cf-connecting-ip') || '';
  const ipHash = await hashIp(env, ip);
  const now = Date.now();
  const { n } = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM signin_attempts WHERE ip_hash = ? AND at > ?',
  )
    .bind(ipHash, now - ATTEMPT_WINDOW_MS)
    .first();
  if (n >= ATTEMPT_MAX)
    return problem(
      429,
      'too-many-attempts',
      'Too many sign-in attempts. Wait 15 minutes and try again.',
    );
  await env.DB.prepare('INSERT INTO signin_attempts (ip_hash, at) VALUES (?, ?)')
    .bind(ipHash, now)
    .run();

  if (!(await turnstileOk(env, body.turnstile, ip)))
    return problem(403, 'challenge-failed', 'Please complete the check and try again.');
  const code = normaliseCode(body.code);
  if (code.length < 16)
    return problem(401, 'bad-code', "That access code isn't right. Check it and try again.");

  const user = await env.DB.prepare(
    `SELECT u.id FROM users u JOIN agencies a ON a.id = u.agency_id
      WHERE u.code_hash = ? AND u.status = 'active' AND a.status = 'active'`,
  )
    .bind(await hashCode(env, code))
    .first();
  if (!user) {
    log('signin_failed');
    return problem(401, 'bad-code', "That access code isn't right. Check it and try again.");
  }

  const token = newToken();
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
    ).bind(await hashToken(token), user.id, now, now + SESSION_DAYS * 86400_000),
    env.DB.prepare('UPDATE users SET last_signin_at = ? WHERE id = ?').bind(now, user.id),
  ]);
  log('signin', { user: user.id });
  const auth = await getAuth(
    new Request(request.url, { headers: { cookie: `${COOKIE}=${token}` } }),
    env,
  );
  return json({ ok: true, ...sessionView(env, auth) }, 200, {
    'set-cookie': sessionCookie(token, SESSION_DAYS * 86400),
  });
}

/** POST /api/auth/signout */
export async function signOut(request, env) {
  const token = getCookie(request, COOKIE);
  if (token && token.length <= 100)
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?')
      .bind(await hashToken(token))
      .run();
  return json({ ok: true, signedIn: false }, 200, { 'set-cookie': sessionCookie('', 0) });
}

/** POST /api/auth/accept { version } */
export async function acceptTerms(request, env, auth, body) {
  const version = String(env.TERMS_VERSION);
  if (body.version !== version)
    return problem(
      409,
      'terms-changed',
      'The terms have been updated. Reload the page to read the current version.',
      { termsVersion: version },
    );
  if (!auth.accepted) {
    const ipHash = await hashIp(env, request.headers.get('cf-connecting-ip') || '');
    await env.DB.prepare(
      'INSERT INTO terms_acceptances (user_id, agency_id, terms_version, accepted_at, ip_hash) VALUES (?, ?, ?, ?, ?)',
    )
      .bind(auth.userId, auth.agencyId, version, Date.now(), ipHash)
      .run();
    log('terms_accepted', { user: auth.userId, version });
  }
  return json({ accepted: version });
}

/**
 * DELETE /api/account { confirm: true }
 * Removes this person's login, sessions, failed-call rows and usage detail. Kept: billable rows (pending, ok, unknown) (agency, kind, cost, time; no
 * person, style or room) and the terms-acceptance record (person cleared). When the last person of an
 * agency leaves, the agency is marked deleted and its name removed; its billing rows stay for records.
 */
export async function deleteAccount(env, auth, body) {
  if (body.confirm !== true)
    return problem(400, 'confirm-required', 'Confirm that you want to delete your account.');
  const u = auth.userId,
    a = auth.agencyId;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u),
    env.DB.prepare('UPDATE terms_acceptances SET user_id = NULL WHERE user_id = ?').bind(u),
    // Only failed calls that cost nothing are deleted. Billable rows, and failed calls the upstream may have
    // billed (cost kept), are only anonymised so they still count toward the spend caps.
    env.DB.prepare(
      "DELETE FROM usage WHERE user_id = ? AND status = 'error' AND cost_usd = 0",
    ).bind(u),
    env.DB.prepare(
      'UPDATE usage SET user_id = NULL, style = NULL, room = NULL WHERE user_id = ?',
    ).bind(u),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(u),
    env.DB.prepare(
      `UPDATE agencies SET status = 'deleted', name = 'Deleted agency'
        WHERE id = ? AND NOT EXISTS (SELECT 1 FROM users WHERE agency_id = ?)`,
    ).bind(a, a),
  ]);
  log('account_deleted', { user: u, agency: a });
  return json({ ok: true, deleted: true }, 200, { 'set-cookie': sessionCookie('', 0) });
}
