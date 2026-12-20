// Room Stager on Cloudflare Workers: static page (public/) + JSON API. See docs/api.md and docs/deploy.md.

import * as lib from '../lib.mjs';
import { secure, json, problem, hostOk, originOk, readJson, log } from './http.js';
import {
  getAuth,
  sessionView,
  signInWithCode,
  signOut,
  acceptTerms,
  deleteAccount,
} from './auth.js';
import { rateOk, reserve, settle, mayBeBilled, usageView, tooFast } from './limits.js';
import { checkImage, MAX_REFS, MAX_BODY_BYTES } from './images.js';
import { stage, search, detect, Upstream } from './gemini.js';
import { webDetect, VisionError, MAX_CROPS } from './vision.js';
import { checkLink, checkItems, searchSources } from './links.js';
import { proxyImage } from './imgproxy.js';

const MODES = lib.MODES || ['empty'];
const LEGAL = new Set(['terms', 'privacy', 'acceptable-use']);
const SHOP_SUBREQUEST_BUDGET = 40; // free plan allows 50 per request; detect + search use 2
const MAX_CROP_B64 = 400_000; // ~300 KB per item picture (the page sends ~384 px JPEGs, ~30–60 KB)

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const https = url.protocol === 'https:';
    if (!hostOk(request, env)) return secure(problem(421, 'wrong-host', 'Wrong host.'), { https });
    const isApi = url.pathname.startsWith('/api/');
    const started = Date.now();
    let res;
    try {
      res = isApi ? await api(request, env, ctx, url) : await page(request, env, url);
    } catch (e) {
      log('unhandled', { path: url.pathname, err: String(e?.message || e).slice(0, 200) });
      res = problem(
        500,
        'server-error',
        'Something went wrong on our side. Try again in a minute.',
      );
    }
    if (isApi)
      log('api', {
        path: url.pathname,
        method: request.method,
        status: res.status,
        ms: Date.now() - started,
      });
    const cacheable =
      !isApi && res.status === 200 && /\.(js|css|svg|png|jpg|webp|woff2?)$/.test(url.pathname);
    // Store product pictures: cached in the agent's browser only (private), a day.
    const picture = url.pathname === '/api/img' && res.status === 200;
    return secure(res, {
      https,
      cache: picture ? 'private, max-age=86400' : cacheable ? 'public, max-age=300' : 'no-store',
    });
  },

  // Daily housekeeping. No images are stored, so there is nothing image-related to purge.
  async scheduled(_controller, env) {
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
      env.DB.prepare('DELETE FROM signin_attempts WHERE at < ?').bind(now - 86400_000),
      env.DB.prepare(
        "UPDATE usage SET status = 'unknown' WHERE status = 'pending' AND created_at < ?",
      ).bind(now - 3600_000),
    ]);
    log('housekeeping');
  },
};

async function page(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return problem(405, 'method-not-allowed', 'Not allowed.');
  if (url.pathname === '/robots.txt')
    return new Response('User-agent: *\nDisallow: /\n', {
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  if (url.pathname === '/healthz') return json({ ok: true });
  const legal = /^\/legal\/([a-z-]+)\/?$/.exec(url.pathname);
  if (legal && LEGAL.has(legal[1])) {
    const r = await env.ASSETS.fetch(new Request(new URL(`/legal/${legal[1]}.html`, url)));
    if (r.status === 200) return r;
    return new Response(
      '<!doctype html><meta charset="utf-8"><title>Not published yet</title><p>This page hasn\'t been published yet.</p>',
      {
        status: 404,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      },
    );
  }
  return env.ASSETS.fetch(request);
}

async function api(request, env, ctx, url) {
  const route = `${request.method} ${url.pathname}`;
  const mutating = request.method !== 'GET' && request.method !== 'HEAD';
  if (mutating && !originOk(request)) return problem(403, 'bad-origin', 'Wrong origin.');

  // Public
  if (route === 'GET /api/auth/session') return json(sessionView(env, await getAuth(request, env)));
  if (route === 'POST /api/auth/code') {
    if (!(await rateOk(env.SIGNIN_LIMITER, request.headers.get('cf-connecting-ip') || 'local')))
      return tooFast();
    const [body, err] = await readJson(request, 8192);
    return err || signInWithCode(request, env, body);
  }
  if (route === 'POST /api/auth/request')
    return problem(
      501,
      'not-available',
      "Email sign-in isn't available. Use the access code you were sent.",
    );
  if (route === 'POST /api/auth/signout') return signOut(request, env);

  // Signed in
  const auth = await getAuth(request, env);
  if (!auth) return problem(401, 'signed-out', 'Please sign in again.');
  if (route === 'GET /api/usage') return json(await usageView(env, auth));
  if (route === 'POST /api/auth/accept') {
    const [body, err] = await readJson(request, 1024);
    return err || acceptTerms(request, env, auth, body);
  }
  if (route === 'DELETE /api/account') {
    const [body, err] = await readJson(request, 1024);
    return err || deleteAccount(env, auth, body);
  }

  // Signed in and current terms accepted
  if (!auth.accepted)
    return problem(403, 'terms-required', 'Please read and accept the terms first.', {
      termsVersion: String(env.TERMS_VERSION),
    });
  if (route === 'POST /api/stage') return stageRoute(request, env, ctx, auth);
  if (route === 'POST /api/shop') return shopRoute(request, env, ctx, auth);
  if (route === 'POST /api/shop/similar') return similarRoute(request, env, ctx, auth);
  if (route === 'GET /api/img') {
    if (!(await rateOk(env.CHECK_LIMITER, `img:${auth.userId}`))) return tooFast();
    return proxyImage(url.searchParams.get('u'));
  }
  if (route === 'POST /api/shop/check') {
    if (!(await rateOk(env.CHECK_LIMITER, auth.userId))) return tooFast();
    const [body, err] = await readJson(request, 4096);
    if (err) return err;
    const r = await checkLink(body.url);
    return json(r.status === 'live' ? r : { status: r.status, ...(r.url ? { url: r.url } : {}) });
  }
  return problem(404, 'not-found', 'Not found.');
}

// lib.validate() does a full base64 regex (~30 ms on a 3 MB photo), which would blow the Workers CPU
// budget, so the Worker checks choices against the same lists and images with checkImage() instead.
function badChoice(body) {
  if (body.style === lib.CUSTOM_STYLE) {
    const c = lib.cleanCustomStyle(body.customStyle);
    if (c.error) return c.error;
    body.customStyle = c.value; // the cleaned text is what the prompt uses
  } else if (typeof body.style !== 'string' || !Object.hasOwn(lib.STYLES, body.style))
    return 'Pick a style.';
  if (!lib.ROOMS.includes(body.room)) return 'Pick a room type.';
  if (body.mode !== undefined && !MODES.includes(body.mode))
    return 'Pick empty room or replace furniture.';
  return null;
}

function upstreamProblem(e) {
  if (e instanceof Upstream) {
    if (e.kind === 'no-image')
      return problem(
        422,
        'no-image',
        "The staging didn't produce a picture this time. Try again, or try a different photo or style.",
      );
    if (e.kind === 'timeout') return problem(504, 'timeout', 'That took too long. Try again.');
    if (e.kind === 'upstream-busy')
      return problem(503, 'busy', 'The image service is busy. Try again in a minute.');
    if (e.kind === 'upstream-rejected')
      return problem(
        422,
        'rejected',
        "The image service couldn't use that photo. Try a different one.",
      );
  }
  return problem(502, 'upstream', 'The image service had a problem. Try again in a minute.');
}

async function stageRoute(request, env, ctx, auth) {
  if (!(await rateOk(env.STAGE_LIMITER, auth.userId))) return tooFast();
  const [body, err] = await readJson(request, MAX_BODY_BYTES);
  if (err) return err;
  const bad = badChoice(body);
  if (bad) return problem(400, 'bad-choice', bad);
  const room = checkImage(body.image, body.mime, 'The room photo');
  if (room.error) return problem(400, 'bad-image', room.error);
  const refs = body.refs === undefined ? [] : body.refs;
  if (!Array.isArray(refs) || refs.length > MAX_REFS)
    return problem(400, 'bad-refs', `Use up to ${MAX_REFS} furniture photos.`);
  for (const [i, r] of refs.entries()) {
    const c = checkImage(r?.image, r?.mime, `Furniture photo ${i + 1}`);
    if (c.error) return problem(400, 'bad-image', c.error);
  }

  const slot = await reserve(env, auth, 'stage', Number(env.STAGE_COST_USD || 0.05), {
    style: body.style,
    room: body.room,
  });
  if (slot.error) return slot.error;
  const mode = body.mode || 'empty';
  const prompt = lib.buildPrompt(body.style, body.room, mode, refs.length, body.customStyle);
  const t0 = Date.now();
  try {
    const out = await stage(
      env,
      prompt,
      { image: body.image, mime: body.mime },
      refs.map((r) => ({ image: r.image, mime: r.mime })),
      lib.nearestAspect(room.width, room.height),
    );
    ctx.waitUntil(settle(env, slot.id, true));
    log('stage_ok', {
      user: auth.userId,
      agency: auth.agencyId,
      style: body.style, // "custom" for a typed style: the text itself is never logged or stored
      ...(body.style === lib.CUSTOM_STYLE ? { customLen: body.customStyle.length } : {}),
      room: body.room,
      mode,
      refs: refs.length,
      ms: Date.now() - t0,
    });
    // Concatenated, not JSON.stringify'd: the image is checked base64 and needs no escaping (saves CPU).
    return new Response(
      `{"mime":${JSON.stringify(out.mime)},"image":"${out.image}","used":${slot.used},"max":${slot.cap}}`,
      {
        headers: { 'content-type': 'application/json; charset=utf-8' },
      },
    );
  } catch (e) {
    ctx.waitUntil(settle(env, slot.id, false, mayBeBilled(e)));
    log('stage_failed', {
      user: auth.userId,
      kind: e?.kind || 'error',
      status: e?.status,
      reason: e?.reason,
      ms: Date.now() - t0,
    });
    return upstreamProblem(e);
  }
}

async function shopRoute(request, env, ctx, auth) {
  if (!(await rateOk(env.SHOP_LIMITER, auth.userId))) return tooFast();
  const [body, err] = await readJson(request, MAX_BODY_BYTES);
  if (err) return err;
  const bad = badChoice(body);
  if (bad) return problem(400, 'bad-choice', bad);
  const img = checkImage(body.image, body.mime, 'The staged photo');
  if (img.error) return problem(400, 'bad-image', img.error);

  // One shop request makes two paid Gemini calls (detect + grounded search): reserve both.
  const shopCost = Number(env.SHOP_COST_USD || 0.15) + Number(env.DETECT_COST_USD || 0.01);
  const slot = await reserve(env, auth, 'shop', shopCost, {
    style: body.style,
    room: body.room,
  });
  if (slot.error) return slot.error;
  const t0 = Date.now();
  const image = { image: body.image, mime: body.mime };
  // 1. Detect every piece with a box (structured output). If that fails or finds nothing, fall back to
  //    the original text-only search so the agent still gets links. Both calls share one ledger row.
  let detected = [];
  let detectBilled = true; // the detect call was answered, or may have been billed
  try {
    detected = lib.parseDetections(
      await detect(env, lib.detectPrompt(body.style, body.room, body.customStyle), image),
    );
  } catch (e) {
    detectBilled = mayBeBilled(e);
    log('shop_detect_failed', { user: auth.userId, kind: e?.kind || 'error', status: e?.status });
  }
  const tDetect = Date.now() - t0;
  // 2. Text search (Google Search grounding), per detected item id when we have items.
  let text, sources;
  try {
    ({ text, sources } = await search(
      env,
      detected.length
        ? lib.itemSearchPrompt(body.style, body.room, detected, body.customStyle)
        : lib.shopPrompt(body.style, body.room, body.customStyle),
      image,
    ));
  } catch (e) {
    if (!detected.length) {
      ctx.waitUntil(settle(env, slot.id, false, detectBilled || mayBeBilled(e)));
      log('shop_failed', {
        user: auth.userId,
        kind: e?.kind || 'error',
        status: e?.status,
        ms: Date.now() - t0,
      });
      return upstreamProblem(e);
    }
    text = ''; // detection worked: show the items (crops + image search) without text links
    sources = new Set();
    log('shop_search_failed', { user: auth.userId, kind: e?.kind || 'error', status: e?.status });
  }
  ctx.waitUntil(settle(env, slot.id, true));
  const budget = { left: SHOP_SUBREQUEST_BUDGET };
  // Where each link came from. Only Google Search results (grounding redirects or groundingChunks URLs)
  // may be shown unverified; anything the model wrote from memory must pass the store-page check.
  const tag = searchSources(text, sources);
  const searched = tag.searched;
  let items;
  if (detected.length) {
    const byId = lib.parseItemMatches(
      searched ? text : '',
      detected.map((d) => d.id),
    );
    const checked = await checkItems(
      detected.map((d) => ({ ...d, matches: (byId.get(d.id) || []).map(tag) })),
      budget,
      { keepEmpty: true, strict: true },
    );
    items = checked.map((it) => ({
      id: it.id,
      piece: it.name,
      category: it.category,
      look: it.description,
      box: it.box,
      matches: shownMatches(it.matches),
    }));
  } else {
    const found = lib
      .parseItems(searched ? text : '')
      .map((it) => ({ ...it, matches: it.matches.map(tag) }));
    items = (await checkItems(found, budget, { strict: true })).map((it) => ({
      piece: it.piece,
      look: it.look,
      matches: shownMatches(it.matches),
    }));
  }
  log('shop_ok', {
    user: auth.userId,
    searched,
    items: items.length,
    detected: detected.length,
    links: items.reduce((n, it) => n + it.matches.length, 0),
    subrequestsLeft: budget.left,
    detectMs: tDetect,
    ms: Date.now() - t0,
  });
  return json({
    items,
    searched,
    imageSearch: detected.length > 0 && env.SHOP_IMAGE_SEARCH === 'on',
    checkedAt: new Date().toISOString(),
  });
}

// verified: we opened the store's product page (name, price and picture are the store's own).
// verified false: Google Search found it but the store blocked our check (no price, labelled on the page).
const shownMatches = (ms) =>
  ms.map((m) => ({
    name: m.name,
    store: m.store,
    url: m.url,
    verified: m.verified === true,
    ...(m.verified && m.price ? { price: m.price } : {}),
    ...(m.verified && m.image ? { image: m.image } : {}),
  }));

// Reverse image search for the crops the page cut from the staged photo (one per detected item).
// Billed per crop in the ledger (kind 'vision', units = crops), reserved atomically like every paid call.
async function similarRoute(request, env, ctx, auth) {
  if (env.SHOP_IMAGE_SEARCH !== 'on') return json({ items: [], unavailable: true });
  if (!(await rateOk(env.SHOP_LIMITER, `similar:${auth.userId}`))) return tooFast();
  const [body, err] = await readJson(request, MAX_CROPS * MAX_CROP_B64 + 4096);
  if (err) return err;
  const crops = body.crops;
  if (!Array.isArray(crops) || crops.length < 1 || crops.length > MAX_CROPS)
    return problem(400, 'bad-crops', `Send 1 to ${MAX_CROPS} item pictures.`);
  const ids = new Set();
  for (const c of crops) {
    if (!Number.isInteger(c?.id) || c.id < 1 || c.id > lib.MAX_DETECT || ids.has(c.id))
      return problem(400, 'bad-crops', 'An item picture was missing its item.');
    ids.add(c.id);
    if (typeof c.image !== 'string' || c.image.length > MAX_CROP_B64)
      return problem(400, 'bad-image', 'An item picture is too big.');
    const chk = checkImage(c.image, c.mime, 'An item picture');
    if (chk.error) return problem(400, 'bad-image', chk.error);
  }
  const n = crops.length;
  const slot = await reserve(env, auth, 'vision', n * Number(env.VISION_COST_USD || 0.0035), {}, n);
  if (slot.error) return slot.error;
  const t0 = Date.now();
  let resp;
  try {
    resp = await webDetect(
      env,
      crops.map((c) => ({ image: c.image, mime: c.mime })),
    );
  } catch (e) {
    ctx.waitUntil(settle(env, slot.id, false, mayBeBilled(e)));
    log('similar_failed', {
      user: auth.userId,
      kind: e?.kind || 'error',
      status: e?.status,
      detail: e instanceof VisionError ? e.detail : undefined,
      ms: Date.now() - t0,
    });
    // The page keeps the text results; image matches are an extra.
    return json({ items: [], unavailable: true });
  }
  ctx.waitUntil(settle(env, slot.id, true));
  const budget = { left: SHOP_SUBREQUEST_BUDGET };
  const checked = await checkItems(
    crops.map((c, i) => ({ id: c.id, matches: lib.parseVision(resp[i]) })),
    budget,
    { html: true, keepEmpty: true, strict: true },
  );
  const items = checked.map((it) => ({ id: it.id, matches: shownMatches(it.matches) }));
  log('similar_ok', {
    user: auth.userId,
    crops: n,
    links: items.reduce((k, it) => k + it.matches.length, 0),
    subrequestsLeft: budget.left,
    ms: Date.now() - t0,
  });
  return json({ items, checkedAt: new Date().toISOString() });
}
