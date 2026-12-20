// GET /api/img?u=<product picture URL>: shows store product pictures on our own origin (CSP img-src 'self').
// Only https pictures on a listed store's domain or a known store CDN path (lib.imageUrlOk), re-checked on
// every redirect; raster image types only (no SVG); 2 MB cap; 6 s timeout; no cookies or user headers sent.

import { imageUrlOk } from '../lib.mjs';
import { problem } from './http.js';

export const MAX_IMG_BYTES = 2 * 1024 * 1024;
const TYPES = /^image\/(jpeg|png|webp|avif|gif)$/;
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';

export async function proxyImage(raw) {
  let u = imageUrlOk(String(raw || '').slice(0, 2048));
  if (!u) return problem(400, 'bad-image-url', "That picture isn't from a listed store.");
  for (let hop = 0; hop < 3; hop++) {
    let r;
    try {
      r = await fetch(u.href, {
        redirect: 'manual',
        signal: AbortSignal.timeout(6000),
        headers: {
          'user-agent': UA,
          accept: 'image/avif,image/webp,image/jpeg,image/png,image/gif',
        },
      });
    } catch {
      return problem(504, 'image-timeout', "The store's picture didn't load.");
    }
    if (r.status >= 300 && r.status < 400) {
      await r.body?.cancel().catch(() => {});
      let next;
      try {
        next = new URL(r.headers.get('location') || '', u).href;
      } catch {
        return problem(502, 'image-redirect', "The store's picture didn't load.");
      }
      u = imageUrlOk(next);
      if (!u) return problem(502, 'image-redirect', "The store's picture didn't load.");
      continue;
    }
    if (!r.ok || !r.body) {
      await r.body?.cancel().catch(() => {});
      return problem(502, 'image-upstream', "The store's picture didn't load.");
    }
    const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!TYPES.test(type)) {
      await r.body.cancel().catch(() => {});
      return problem(415, 'not-an-image', "That link isn't a picture.");
    }
    if (Number(r.headers.get('content-length') || 0) > MAX_IMG_BYTES) {
      await r.body.cancel().catch(() => {});
      return problem(413, 'image-too-big', "The store's picture is too big.");
    }
    const reader = r.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_IMG_BYTES) {
        await reader.cancel().catch(() => {});
        return problem(413, 'image-too-big', "The store's picture is too big.");
      }
      chunks.push(value);
    }
    const out = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.byteLength;
    }
    return new Response(out, {
      headers: { 'content-type': type, 'content-disposition': 'inline' },
    });
  }
  return problem(502, 'image-redirect', "The store's picture didn't load.");
}
