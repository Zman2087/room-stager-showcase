// Shop the look: open one product link ourselves and read its price from the store's own page.
// Same rules as the prototype: Google grounding redirect followed once, then every hop must be an
// https URL on the retailer allowlist (lib.mjs allowedUrl), max 4 hops, 8 s per fetch, 1 MB read, within a shared subrequest budget.

import {
  allowedUrl,
  isGroundingRedirect,
  extractPrice,
  pageFacts,
  sameProduct,
  shopPageUrl,
  imageUrlOk,
} from '../lib.mjs';

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36';
const MAX_HTML = 1_000_000;

/**
 * budget.left = subrequests this call may still make (Workers free plan: 50 per request in total).
 * opts.html: the page must be served as HTML (image-search hits can be image files on a store's CDN).
 */
export async function checkLink(input, budget = { left: 6 }, opts = {}) {
  let url = String(input || '').slice(0, 2048);
  if (isGroundingRedirect(url)) {
    if (budget.left-- <= 0) return { status: 'unchecked' };
    try {
      const g = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
      await g.body?.cancel().catch(() => {});
      url = new URL(g.headers.get('location') || '', url).href;
    } catch {
      return { status: 'gone' };
    }
  }
  let u = allowedUrl(url);
  if (!u) return { status: 'gone' };
  for (let hop = 0; hop < 4; hop++) {
    if (budget.left-- <= 0) return { status: 'unchecked', url: u.href };
    let r;
    try {
      r = await fetch(u.href, {
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
        headers: { 'user-agent': UA, 'accept-language': 'en-AU', accept: 'text/html' },
      });
    } catch {
      return { status: 'unchecked', url: u.href };
    }
    if (r.status >= 300 && r.status < 400) {
      await r.body?.cancel().catch(() => {});
      let next;
      try {
        next = new URL(r.headers.get('location') || '', u).href;
      } catch {
        return { status: 'gone' };
      }
      u = allowedUrl(next);
      if (!u) return { status: 'gone' };
      continue;
    }
    if (r.status === 404 || r.status === 410) {
      await r.body?.cancel().catch(() => {});
      return { status: 'gone' };
    }
    if (!r.ok || !r.body) {
      await r.body?.cancel().catch(() => {});
      return { status: 'unchecked', url: u.href };
    }
    if (opts.html && !/text\/html|application\/xhtml/i.test(r.headers.get('content-type') || '')) {
      await r.body?.cancel().catch(() => {});
      return { status: 'gone' };
    }
    // A product that's gone often redirects to the store's home page: that's not a match.
    if (u.pathname === '/' || u.pathname === '') {
      await r.body?.cancel().catch(() => {});
      return { status: 'gone' };
    }
    const html = await readText(r.body, MAX_HTML);
    const f = pageFacts(html);
    if (f.challenge) return { status: 'unchecked', url: u.href }; // a bot wall: can't read it, can't judge it
    const img = f.image ? imageUrlOk(f.image, u.href) : null;
    return {
      status: 'live',
      url: u.href,
      price: extractPrice(html),
      title: f.title,
      product: f.isProduct,
      ...(img ? { image: img.href } : {}),
    };
  }
  return { status: 'gone' };
}

async function readText(body, max) {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let out = '',
    size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    out += dec.decode(value, { stream: true });
    if (size >= max) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return out + dec.decode();
}

/**
 * Check every match of every item with a shared subrequest budget. Dead or off-list links are dropped,
 * unchecked grounding redirects are dropped (they expire), direct store links that couldn't be checked stay
 * without a price. Items left with no matches are dropped unless opts.keepEmpty (detected items keep
 * their crop). opts.html is passed to checkLink. opts.strict keeps only links we can stand behind:
 *  - verified: we opened the store page and it is a product page whose own name matches the claim
 *    (the page's name, picture and price are used), or
 *  - m.src === 'grounding' (the URL came from Google Search) and the store blocked our check: kept
 *    with verified: false and no price. Model-memory links, home pages and listings are dropped.
 */
export async function checkItems(items, budget, opts = {}) {
  const jobs = [];
  // First match of every piece first, so the budget covers each piece before second picks.
  for (let rank = 0; rank < 3; rank++)
    for (const it of items) if (it.matches[rank]) jobs.push(it.matches[rank]);
  for (let i = 0; i < jobs.length; i += 6) {
    await Promise.all(
      jobs.slice(i, i + 6).map(async (m) => {
        const r = budget.left > 0 ? await checkLink(m.url, budget, opts) : { status: 'unchecked' };
        m.status = r.status;
        if (r.url) m.url = r.url;
        if (r.price) m.price = r.price;
        if (opts.strict) {
          m.keep = false;
          if (r.status === 'live') {
            // The store's own page decides what the link is: a listing or a different product is dropped,
            // and the name shown is the page's product name, not the search's description of it.
            if (r.product && !(m.name && r.title && !sameProduct(m.name, r.title))) {
              m.keep = true;
              m.verified = true;
              if (r.title) m.name = r.title;
              if (r.image) m.image = r.image;
            }
          } else if (m.src === 'grounding' && r.status === 'unchecked' && r.url) {
            // Google Search found it but the store blocked our check: shown, labelled, no price.
            const x = shopPageUrl(r.url);
            if (x && x.pathname.replace(/\/+$/, '') !== '') {
              m.keep = true;
              m.verified = false;
              delete m.price;
            }
          }
          if (!m.keep) m.status = 'gone';
        }
        if (!m.name && r.title) m.name = r.title;
      }),
    );
  }
  const out = items.map((it) => ({
    ...it,
    matches: it.matches.filter(
      (m) => m.status !== 'gone' && m.name && allowedUrl(m.url) && (!opts.strict || m.keep),
    ),
  }));
  return opts.keepEmpty ? out : out.filter((it) => it.matches.length);
}

/**
 * Did the search really run, and which URLs came from it? Searched = Google returned grounding chunks,
 * or the reply links through Google's grounding redirect (seen live with gemini-3.8-flash: redirects in
 * the text but no groundingMetadata). A made-up redirect can't resolve to a store, so it can't sneak in.
 * Returns a tagger: match -> match with src 'grounding' | 'memory'.
 */
export function searchSources(text, sources = new Set()) {
  const norm = new Set();
  for (const u of sources) {
    try {
      norm.add(new URL(u).href);
    } catch {
      /* skip */
    }
  }
  const redirects = /https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\//.test(
    String(text || ''),
  );
  const tag = (m) => {
    let href = '';
    try {
      href = new URL(m.url).href;
    } catch {
      /* not a URL */
    }
    return { ...m, src: isGroundingRedirect(href) || norm.has(href) ? 'grounding' : 'memory' };
  };
  tag.searched = norm.size > 0 || redirects;
  return tag;
}
