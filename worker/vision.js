// Reverse image search for item crops: Google Cloud Vision images:annotate, WEB_DETECTION.
// The key never leaves the Worker. Crops were checked by checkImage() (base64, no quotes or backslashes),
// so the body is built by concatenation like worker/gemini.js. Nothing is stored.

import { MIMES } from './images.js';

const API = 'https://vision.googleapis.com/v1/images:annotate';
export const MAX_CROPS = 10; // Vision takes up to 16 images per request

export class VisionError extends Error {
  constructor(kind, status, detail = '') {
    super(kind);
    this.kind = kind; // 'vision-off' (401/403: API not enabled or key not allowed), 'timeout', 'network', 'upstream-error'
    this.status = status;
    this.detail = detail; // Google's error message, key removed, for logs only
  }
}

export function visionBody(crops, maxResults = 15) {
  const reqs = crops.map((c) => {
    if (!MIMES.includes(c.mime)) throw new Error('mime not allowed');
    return `{"image":{"content":"${c.image}"},"features":[{"type":"WEB_DETECTION","maxResults":${Number(maxResults) | 0}}]}`;
  });
  return `{"requests":[${reqs.join(',')}]}`;
}

/** Returns Vision's responses[] (one per crop, same order) or throws VisionError. */
export async function webDetect(env, crops) {
  const key = env.VISION_API_KEY || env.GEMINI_API_KEY;
  let r;
  try {
    r = await fetch(API, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
      body: visionBody(crops),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw new VisionError(e?.name === 'TimeoutError' ? 'timeout' : 'network', 0);
  }
  if (!r.ok) {
    let detail = '';
    try {
      detail = String((await r.json())?.error?.message || '');
    } catch {
      /* not JSON */
    }
    detail = detail.split(key).join('[key]').slice(0, 300);
    throw new VisionError(
      r.status === 401 || r.status === 403 ? 'vision-off' : 'upstream-error',
      r.status,
      detail,
    );
  }
  let j;
  try {
    j = await r.json();
  } catch {
    throw new VisionError('upstream-error', r.status);
  }
  const out = Array.isArray(j?.responses) ? j.responses : [];
  // A per-image error (e.g. PERMISSION_DENIED inside a 200) means the same as a 403 for that image.
  const off = out.find((x) => x?.error && [7, 16].includes(x.error.code));
  if (off)
    throw new VisionError(
      'vision-off',
      403,
      String(off.error.message || '')
        .split(key)
        .join('[key]')
        .slice(0, 300),
    );
  return crops.map((_, i) => out[i] || {});
}
