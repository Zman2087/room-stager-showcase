import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import worker from '../../worker/index.js';
import { hashCode } from '../../worker/auth.js';

export const BASE = 'http://localhost:8787';

/** Call the Worker directly (same isolate, so vi.spyOn(globalThis, "fetch") mocks its upstream calls). */
export async function call(
  path,
  { method = 'GET', body, cookie, origin = BASE, headers = {}, host } = {},
) {
  const h = { ...headers };
  if (body !== undefined) h['content-type'] = h['content-type'] || 'application/json';
  if (cookie) h.cookie = cookie;
  if (origin && method !== 'GET') h.origin = origin;
  if (host) h.host = host;
  const req = new Request(BASE + path, {
    method,
    headers: h,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const ctx = createExecutionContext();
  const res = await worker.fetch(req, env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

let seq = 0;
/** Create an agency and a user; returns { code, agencyId, userId }. */
export async function seed({ cap = 200, agencyStatus = 'active' } = {}) {
  seq++;
  const code = `ABCDE-FGHJK-MNPQR-ST${String(seq).padStart(3, '0')}`.replace(/0/g, 'W');
  const now = Date.now();
  const a = await env.DB.prepare(
    'INSERT INTO agencies (name, status, monthly_image_cap, created_at) VALUES (?, ?, ?, ?) RETURNING id',
  )
    .bind(`Agency ${seq}`, agencyStatus, cap, now)
    .first();
  const u = await env.DB.prepare(
    'INSERT INTO users (agency_id, email, code_hash, created_at) VALUES (?, ?, ?, ?) RETURNING id',
  )
    .bind(a.id, `agent${seq}@example.com`, await hashCode(env, code), now)
    .first();
  return { code, agencyId: a.id, userId: u.id };
}

/** Sign in (Turnstile mocked by the caller) and return the session cookie. */
let ip = 0;
export async function signIn(code) {
  ip++;
  const headers = { 'cf-connecting-ip': `198.51.100.${ip % 250}` }; // fresh IP so the throttle doesn't trip across tests
  const res = await call('/api/auth/code', {
    method: 'POST',
    headers,
    body: { code, turnstile: 'tok' },
  });
  const set = res.headers.get('set-cookie') || '';
  return { res, cookie: set.split(';')[0] };
}

export async function acceptCurrent(cookie) {
  return call('/api/auth/accept', { method: 'POST', cookie, body: { version: env.TERMS_VERSION } });
}

const b64 = (bytes) => btoa(String.fromCharCode(...bytes));

/** A minimal JPEG header (SOI, APP0, SOF0) of the given size, padded so it passes the length check. */
export function jpeg(width, height) {
  const app0 = [
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01,
    0x00, 0x00,
  ];
  const sof = [
    0xff,
    0xc0,
    0x00,
    0x11,
    0x08,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    0x03,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1,
  ];
  return b64([0xff, 0xd8, ...app0, ...sof, ...new Array(60).fill(0)]);
}

export function png(width, height) {
  const be = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  return b64([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    0,
    0,
    0,
    13,
    0x49,
    0x48,
    0x44,
    0x52,
    ...be(width),
    ...be(height),
    8,
    2,
    0,
    0,
    0,
    ...new Array(40).fill(0),
  ]);
}

/** Route mocked upstream fetches by URL. handlers: [[test(url, init), () => Response]] */
export function upstream(handlers) {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input.url;
    for (const [match, respond] of handlers) if (match(url, init)) return respond(url, init);
    throw new Error(`unexpected fetch ${url}`);
  };
}

export const turnstilePass = [
  (u) => u.startsWith('https://challenges.cloudflare.com/'),
  () => Response.json({ success: true }),
];
export const turnstileFail = [
  (u) => u.startsWith('https://challenges.cloudflare.com/'),
  () => Response.json({ success: false }),
];
