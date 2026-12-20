// HTTP helpers: security headers, problem+json errors, host/origin checks, capped body reads, logging.

export const CSP = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com",
  'frame-src https://challenges.cloudflare.com',
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  'font-src https://fonts.gstatic.com',
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** Add the standard security headers to a response (copying it so its headers are mutable). */
export function secure(res, { https = true, cache = 'no-store' } = {}) {
  const out = new Response(res.body, res);
  const h = out.headers;
  h.set('content-security-policy', CSP);
  h.set('x-content-type-options', 'nosniff');
  h.set('referrer-policy', 'no-referrer');
  // Constant value, not user input (semgrep's express rule misreads it).
  h.set('x-frame-options', 'DENY'); // nosemgrep
  h.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  h.set('cross-origin-opener-policy', 'same-origin');
  h.set('x-robots-tag', 'noindex, nofollow');
  if (cache) h.set('cache-control', cache);
  if (https) h.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
  return out;
}

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

/**
 * RFC 9457 problem+json. `error` repeats `detail` for the page's API client, which reads `error`.
 * `detail` is always safe to show to the user.
 */
export function problem(status, type, detail, extra = {}) {
  return new Response(
    JSON.stringify({
      type: `https://room-stager/problems/${type}`,
      title: type,
      status,
      detail,
      error: detail,
      ...extra,
    }),
    {
      status,
      headers: { 'content-type': 'application/problem+json; charset=utf-8' },
    },
  );
}

export function allowedHosts(env) {
  return new Set(
    String(env.ALLOWED_HOSTS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
}

/** Blocks DNS rebinding: only answer to our own host names. */
export function hostOk(request, env) {
  const host = String(request.headers.get('host') || new URL(request.url).host).toLowerCase();
  return allowedHosts(env).has(host);
}

/** CSRF: state-changing requests must come from our own origin. */
export function originOk(request) {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  const u = new URL(request.url);
  return origin === `${u.protocol}//${u.host}`;
}

export class TooLarge extends Error {}

/** Read the body as text, refusing more than `max` bytes (checked before and while reading). */
export async function readCapped(request, max) {
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > max) throw new TooLarge();
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new TooLarge();
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** Parse a capped JSON body. Returns [value, errorResponse]. */
export async function readJson(request, max) {
  if (
    !String(request.headers.get('content-type') || '')
      .toLowerCase()
      .startsWith('application/json')
  ) {
    return [null, problem(415, 'unsupported-media-type', 'Send JSON.')];
  }
  let text;
  try {
    text = await readCapped(request, max);
  } catch (e) {
    if (e instanceof TooLarge)
      return [null, problem(413, 'too-large', 'That upload is too big. Try smaller photos.')];
    return [null, problem(400, 'bad-request', "The upload didn't come through. Try again.")];
  }
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v))
      return [null, problem(400, 'bad-request', 'Send a JSON object.')];
    return [v, null];
  } catch {
    return [null, problem(400, 'bad-request', "That request wasn't valid JSON.")];
  }
}

/** Structured log line. Never pass images, emails, codes, tokens, IPs or keys. */
export function log(evt, fields = {}) {
  console.log(JSON.stringify({ t: new Date().toISOString(), evt, ...fields }));
}

export function getCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}
