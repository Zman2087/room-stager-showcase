// Upstream calls to the Gemini API. The upstream JSON is built by string concatenation so the
// multi-megabyte image strings are never re-serialised (CPU budget). Images were checked by
// checkImage(): no quotes or backslashes, so they cannot break out of their JSON string.

import { MIMES } from './images.js';
import { DETECT_SCHEMA, groundingUrls, ASPECTS } from '../lib.mjs';

const API = 'https://generativelanguage.googleapis.com/v1beta/models';

export class Upstream extends Error {
  constructor(kind, status) {
    super(kind);
    this.kind = kind;
    this.status = status;
  }
}

function imagePart(mime, data) {
  if (!MIMES.includes(mime)) throw new Error('mime not allowed'); // defence in depth: mime is spliced too
  return `{"inline_data":{"mime_type":"${mime}","data":"${data}"}}`;
}

export function stageBody(prompt, image, refs = [], aspect = null) {
  if (aspect !== null && !ASPECTS.includes(aspect)) throw new Error('aspect not allowed'); // spliced too
  const parts = [
    `{"text":${JSON.stringify(prompt)}}`,
    imagePart(image.mime, image.image),
    ...refs.map((r) => imagePart(r.mime, r.image)),
  ];
  return `{"contents":[{"role":"user","parts":[${parts.join(',')}]}],"generationConfig":{"responseModalities":["TEXT","IMAGE"],"imageConfig":{"imageSize":"2K"${aspect ? `,"aspectRatio":"${aspect}"` : ''}}}}`;
}

export function shopBody(prompt, image) {
  return `{"contents":[{"role":"user","parts":[{"text":${JSON.stringify(prompt)}},${imagePart(image.mime, image.image)}]}],"tools":[{"google_search":{}}]}`;
}

// Structured output (JSON schema), no tools: one call lists every movable piece with a box.
export function detectBody(prompt, image) {
  return `{"contents":[{"role":"user","parts":[{"text":${JSON.stringify(prompt)}},${imagePart(image.mime, image.image)}]}],"generationConfig":{"responseMimeType":"application/json","responseJsonSchema":${JSON.stringify(DETECT_SCHEMA)}}}`;
}

async function post(env, model, body, timeoutMs) {
  if (!/^[a-z0-9.-]+$/i.test(model)) throw new Error('bad model id');
  let r;
  try {
    r = await fetch(`${API}/${model}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': env.GEMINI_API_KEY, 'content-type': 'application/json' },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new Upstream(e?.name === 'TimeoutError' ? 'timeout' : 'network', 0);
  }
  if (!r.ok) {
    await r.body?.cancel().catch(() => {});
    throw new Upstream(
      r.status === 429
        ? 'upstream-busy'
        : r.status === 400
          ? 'upstream-rejected'
          : 'upstream-error',
      r.status,
    );
  }
  try {
    return await r.json();
  } catch {
    throw new Upstream('upstream-bad-json', r.status);
  }
}

/** Returns { image, mime } or throws Upstream. */
export async function stage(env, prompt, image, refs, aspect = null) {
  const j = await post(
    env,
    env.STAGE_MODEL || 'gemini-nano-banana-3',
    stageBody(prompt, image, refs, aspect),
    150_000,
  );
  const cand = j.candidates?.[0];
  const part = (cand?.content?.parts || []).find((p) => p.inlineData || p.inline_data);
  const d = part && (part.inlineData || part.inline_data);
  const mime = d?.mimeType || d?.mime_type || 'image/png';
  if (
    !d?.data ||
    typeof d.data !== 'string' ||
    !MIMES.includes(mime) ||
    d.data.includes('"') ||
    d.data.includes('\\')
  ) {
    const e = new Upstream('no-image', 200);
    e.reason = String(cand?.finishReason || j.promptFeedback?.blockReason || 'none').slice(0, 40);
    throw e;
  }
  return { image: d.data, mime };
}

/**
 * Returns { text, sources } or throws Upstream. sources = the URLs Google Search grounding returned
 * (groundingChunks); empty means the model answered without searching, so its links are from memory.
 */
export async function search(env, prompt, image) {
  const j = await post(env, env.SHOP_MODEL || 'gemini-3.8-flash', shopBody(prompt, image), 150_000);
  const cand = j.candidates?.[0];
  const text = (cand?.content?.parts || [])
    .map((p) => (typeof p.text === 'string' && !p.thought ? p.text : ''))
    .join('')
    .slice(0, 200_000);
  return { text, sources: groundingUrls(cand?.groundingMetadata || j.groundingMetadata) };
}

/** Returns the model's JSON text for detectBody (validated by lib.parseDetections) or throws Upstream. */
export async function detect(env, prompt, image) {
  const j = await post(
    env,
    env.SHOP_MODEL || 'gemini-3.8-flash',
    detectBody(prompt, image),
    60_000,
  );
  return (j.candidates?.[0]?.content?.parts || [])
    .map((p) => (typeof p.text === 'string' && !p.thought ? p.text : ''))
    .join('')
    .slice(0, 100_000);
}
