// Room Stager: request checks and the staging prompt. No network calls here.

import { urlKey } from "./public/shop.js";
import { STYLES as STYLE_OPTIONS, ROOMS as ROOM_OPTIONS, MODES as MODE_OPTIONS, CUSTOM_STYLE, cleanCustomStyle } from "./public/options.js";
export { CUSTOM_STYLE, cleanCustomStyle };

// key -> prompt text (kept as a plain map so validate() and shopPrompt() stay simple)
export const STYLES = Object.fromEntries(Object.entries(STYLE_OPTIONS).map(([k, v]) => [k, v.prompt]));
export const ROOMS = Object.keys(ROOM_OPTIONS);
export const MODES = Object.keys(MODE_OPTIONS);

export const MIMES = ["image/jpeg", "image/png", "image/webp"];
export const MAX_BYTES = 8 * 1024 * 1024;
export const MAX_REFS = 4;
export const MAX_REF_BYTES = 3 * 1024 * 1024;
const B64 = /^[A-Za-z0-9+/]+=*$/;

// Aspect ratios the image model accepts. The upload's own ratio is sent so the result keeps its framing.
export const ASPECTS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];

/** Closest supported aspect ratio to width x height (compared on a log scale), or null if the size is unusable. */
export function nearestAspect(width, height) {
  if (!(width > 0) || !(height > 0)) return null;
  const want = Math.log(width / height);
  let best = null, gap = Infinity;
  for (const a of ASPECTS) {
    const [w, h] = a.split(":").map(Number);
    const d = Math.abs(Math.log(w / h) - want);
    if (d < gap) { gap = d; best = a; }
  }
  return best;
}

export function validate(body) {
  if (!body || typeof body !== "object") return "Send JSON.";
  const { image, mime, style, room } = body;
  if (!MIMES.includes(mime)) return "Use a JPG, PNG or WebP photo.";
  if (typeof image !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(image)) return "The photo didn't upload properly.";
  if (Math.floor((image.length * 3) / 4) > MAX_BYTES) return "That photo is over 8 MB.";
  if (style === CUSTOM_STYLE) {
    const c = cleanCustomStyle(body.customStyle);
    if (c.error) return c.error;
  } else if (!Object.hasOwn(STYLES, style)) return "Pick a style.";
  if (!ROOMS.includes(room)) return "Pick a room type.";
  if (body.mode !== undefined && !MODES.includes(body.mode)) return "Pick empty room or replace furniture.";
  if (body.refs !== undefined) {
    if (!Array.isArray(body.refs) || body.refs.length > MAX_REFS) return `Use up to ${MAX_REFS} furniture photos.`;
    for (const r of body.refs) {
      if (!r || !MIMES.includes(r.mime)) return "Furniture photos must be JPG, PNG or WebP.";
      if (typeof r.image !== "string" || !B64.test(r.image)) return "A furniture photo didn't upload properly.";
      if (Math.floor((r.image.length * 3) / 4) > MAX_REF_BYTES) return "Each furniture photo must be under 3 MB.";
    }
  }
  return null;
}

// Rooms that are outside: no lamps, cords or wall art, whatever the style text says.
export const OUTDOOR_ROOMS = ["alfresco or balcony"];

/** Style text for outdoor rooms: drops clauses about lamps, lighting or artwork. */
export function outdoorStyle(text) {
  return String(text).split(", ").filter((c) => !/\b(lamps?|lighting|lights?|art|artwork)\b/i.test(c)).join(", ");
}

/**
 * The style part of the Change sentence. Presets use their own text; a custom style is checked again
 * (defence in depth) and quoted as data, so the Keep rules that follow it always win.
 */
export function styleClause(style, room, custom) {
  if (style === CUSTOM_STYLE) {
    const c = cleanCustomStyle(custom);
    if (c.error) throw new Error("bad custom style");
    return `. Style: furnish in a "${c.value}" interior style, interpreted as furniture, soft furnishings and decor only, tasteful and suitable for a property listing.`;
  }
  if (!Object.hasOwn(STYLES, style)) throw new Error("bad style");
  return `, furnished in a ${OUTDOOR_ROOMS.includes(room) ? outdoorStyle(STYLES[style]) : STYLES[style]}.`;
}

export function buildPrompt(style, room, mode = "empty", refCount = 0, custom = "") {
  const outdoor = OUTDOOR_ROOMS.includes(room);
  const look = styleClause(style, room, custom);
  // Change / Keep structure (the image model's own editing guidance): what to change, then what must stay identical.
  const change = mode === "declutter"
    ? `Change: this room has furniture and belongings in it. First remove every loose item: furniture, rugs, clutter, freestanding TVs and TV units, personal photos, papers and toiletries. Where an item is removed, continue the existing floor, skirting and wall finish behind it exactly as it is elsewhere in the room, with no new fittings. Keep anything fixed to the building, including wall-mounted TVs, curtains, blinds and built-in shelving. Then virtually stage it as a ${room}${look}`
    : `Change: virtually stage this empty room as a ${room}${look}`;
  return [
    "Edit the provided photo.",
    change,
    ROOM_OPTIONS[room]?.note || "",
    refCount > 0
      ? `The first image is the room. The next ${refCount === 1 ? "image is a product photo" : `${refCount} images are product photos`} of real furniture or decor. Place ${refCount === 1 ? "that exact piece" : "those exact pieces"} in the room, matching each one's shape, colour, material and proportions as closely as possible, at true-to-life scale. Fill the rest of the room in the same style so it looks complete.`
      : "",
    outdoor
      ? "Add only loose outdoor furniture, outdoor rugs, cushions, potted plants and outdoor decor, at true-to-life scale for the space, with contact shadows that match the existing light. Nothing goes on walls, railings or ceilings: no artwork, lamps, cords, televisions, set-top boxes, speakers or other electronics."
      : "Add only loose furniture, rugs, cushions, lamps, plants and decor, plus framed artwork hung on walls, at true-to-life scale for the room, with contact shadows that match the existing light. Nothing else goes on walls or ceilings, and add no electronics: no televisions, set-top boxes, speakers, shelving, curtains, mirrors or wall panels.",
    "Place furniture so every doorway, door swing, sliding-door path and walkway stays clear, and so power points and light switches stay visible. Only a bed may stand in front of a power point, and only when the bed has no other sensible place.",
    "Mirrors, glass and shiny floors show a true reflection of this same staged room from this camera position: the furniture they show is the furniture in the room, in the same places.",
    "Books, artwork and decor show no readable words or letters.",
    "Keep the building exactly as photographed: same walls, windows, doors, floor, ceiling, cornices, skirting, light fittings, power points, switches, air conditioners, heaters, fireplaces, built-in robes, cabinetry and window coverings, all in the same places. Every door stays in its frame and every door and sliding door stays open or closed exactly as it is now; never remove, hide or redraw a door. If furniture would block a door, move the furniture, not the door. Every ceiling and wall light stays as it is, with none added. Power points and switches stay the same in number and position, with none added or moved.",
    "Do not repair, hide or paint over any damage, marks, stains or wear; leave them visible. Wall colours, flooring and the view outside stay the same.",
    "Keep the same camera position, lens, perspective and natural light, and the exact framing and aspect ratio of the input photo, with no crop or extension.",
    "Match the original photo seamlessly: photorealistic professional real-estate photography, natural colour, straight verticals. No text, watermarks, logos, people or pets.",
  ].filter(Boolean).join(" ");
}

// ---- Shop the look ----
// Only these Australian stores are searched, linked and fetched (keeps the server from fetching arbitrary URLs).
export const RETAILERS = [
  "ikea.com", "freedom.com.au", "adairs.com.au", "kmart.com.au", "target.com.au", "templeandwebster.com.au",
  "fantasticfurniture.com.au", "amart.com.au", "bunnings.com.au", "myer.com.au", "davidjones.com", "castlery.com",
  "koala.com", "brosa.com.au", "westelm.com.au", "potterybarn.com.au", "zanui.com.au", "mocka.com.au",
  "harveynorman.com.au", "lowpricefurniture.com.au", "officeworks.com.au", "bedbathntable.com.au",
];

export function allowedUrl(u) {
  let x; try { x = new URL(u); } catch { return null; }
  if (x.protocol !== "https:" || x.username || x.password || (x.port && x.port !== "443")) return null;
  const h = x.hostname.toLowerCase();
  return RETAILERS.some((d) => h === d || h.endsWith("." + d)) ? x : null;
}

// Google Search grounding returns its own redirect links; we follow those once to reach the real store page.
export function isGroundingRedirect(u) {
  let x; try { x = new URL(u); } catch { return false; }
  return x.protocol === "https:" && x.hostname === "vertexaisearch.cloud.google.com" && x.pathname.startsWith("/grounding-api-redirect/") && !x.port;
}

/** The style as plain words for the shop prompts. A custom style is checked again and quoted as data. */
export function lookText(style, custom = "") {
  if (style === CUSTOM_STYLE) {
    const c = cleanCustomStyle(custom);
    if (c.error) throw new Error("bad custom style");
    return `"${c.value}" interior style`;
  }
  if (!Object.hasOwn(STYLES, style)) throw new Error("bad style");
  return STYLES[style];
}

export function shopPrompt(style, room, custom = "") {
  const look = lookText(style, custom);
  return [
    `This is a virtually staged ${room} in a ${look}.`,
    "List the main furniture and decor pieces you can see (up to 8: sofa, chairs, tables, rug, lamps, artwork, storage, large plants or planters).",
    "For each piece, use Google Search to find up to 3 similar products currently sold online by these Australian stores only: " + RETAILERS.join(", ") + ".",
    "Use the real product page URL from the search results. Never guess or build a URL. Skip a piece rather than invent a product.",
    'Reply with JSON only, no prose: {"items":[{"piece":"sofa","look":"3-seat, oatmeal linen, slim timber legs","matches":[{"name":"exact product name","store":"Freedom","url":"https://..."}]}]}',
  ].join(" ");
}

const clean = (v, n) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);

export function parseItems(text) {
  const m = String(text || "").match(/\{[\s\S]*\}/);
  if (!m) return [];
  let j; try { j = JSON.parse(m[0]); } catch { return []; }
  if (!Array.isArray(j.items)) return [];
  return j.items.slice(0, 8).map((it) => ({
    piece: clean(it?.piece, 60),
    look: clean(it?.look, 160),
    matches: (Array.isArray(it?.matches) ? it.matches : [])
      .map((mm) => ({ name: clean(mm?.name, 140).replace(/^buy\s+/i, "").replace(/\s+online$/i, ""), store: clean(mm?.store, 60), url: isGroundingRedirect(mm?.url) ? new URL(mm.url).href : allowedUrl(mm?.url)?.href }))
      .filter((mm) => mm.url && mm.name).slice(0, 3),
  })).filter((it) => it.piece);
}

// Read a price from the product page itself: JSON-LD Product offers first, then common meta tags.
export function extractPrice(html) {
  const s = String(html || "");
  for (const [, block] of s.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data; try { data = JSON.parse(block.trim()); } catch { continue; }
    const stack = [data];
    while (stack.length) {
      const n = stack.pop();
      if (!n || typeof n !== "object") continue;
      if (Array.isArray(n)) { stack.push(...n); continue; }
      const t = [].concat(n["@type"] || []);
      if (t.includes("Product") && n.offers) {
        for (const o of [].concat(n.offers)) {
          const amt = Number(o?.price ?? o?.lowPrice ?? o?.priceSpecification?.price);
          if (amt > 0) return { amount: amt, currency: clean(o?.priceCurrency || "AUD", 3) || "AUD" };
        }
      }
      for (const v of Object.values(n)) if (v && typeof v === "object") stack.push(v);
    }
  }
  const meta = /<meta[^>]+(?:property|name|itemprop)=["'](?:product:price:amount|og:price:amount|price)["'][^>]*content=["']([\d.,]+)["']/i.exec(s)
    || /<meta[^>]+content=["']([\d.,]+)["'][^>]*(?:property|name|itemprop)=["'](?:product:price:amount|og:price:amount|price)["']/i.exec(s);
  if (meta) { const amt = Number(meta[1].replace(/,/g, "")); if (amt > 0) return { amount: amt, currency: "AUD" }; }
  return null;
}

// ---- Shop the look, per item ----
// Step 1: one structured-output call lists every movable piece with a box (Gemini's box_2d:
// [ymin, xmin, ymax, xmax], each 0–1000 of the image height/width). Step 2: the browser crops each
// box and the Worker runs a reverse image search (Cloud Vision WEB_DETECTION) per crop; the text search
// is asked for the same items by id. Results are always "similar", never claimed to be exact.

export const MAX_DETECT = 10;
export const ITEM_CATEGORIES = [
  "sofa", "chair", "table", "rug", "lamp", "bed", "bedding", "bedside table", "storage", "art",
  "mirror", "plant", "cushion", "throw", "decor", "outdoor furniture", "other",
];

// JSON schema for generationConfig.responseJsonSchema. Kept small: Gemini rejects deep or huge schemas.
export const DETECT_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      maxItems: MAX_DETECT,
      items: {
        type: "object",
        properties: {
          name: { type: "string", description: "short plain name, e.g. 3-seat sofa" },
          category: { type: "string", enum: ITEM_CATEGORIES },
          description: { type: "string", description: "colour, material and shape, under 20 words" },
          box_2d: { type: "array", items: { type: "integer" }, minItems: 4, maxItems: 4, description: "[ymin, xmin, ymax, xmax], 0-1000" },
        },
        required: ["name", "category", "description", "box_2d"],
      },
    },
  },
  required: ["items"],
};

export function detectPrompt(style, room, custom = "") {
  return [
    `This is a virtually staged ${room} in a ${lookText(style, custom)}.`,
    `List every movable furniture and decor piece a buyer could purchase (up to ${MAX_DETECT}, largest first): sofa, chairs, tables, rug, lamps, bed frame, bedding, bedside tables, artwork, mirrors, plants, cushions, throws, outdoor furniture and similar.`,
    "Skip anything built in or fixed to the building: windows, doors, walls, floors, ceilings, light fittings, curtains, blinds, kitchen cabinetry, air conditioners.",
    "Group identical pieces (a pair of matching bedside lamps is one item; box the clearest one).",
    "For each piece give a short name, a category, a visual description (colour, material, shape) and a tight bounding box box_2d as [ymin, xmin, ymax, xmax] normalised to 0-1000.",
  ].join(" ");
}

const strip = (v, n) => clean(String(v ?? "").replace(/<[^>]*>/g, ""), n);

/** Validate a box_2d. Returns [ymin, xmin, ymax, xmax] as integers in 0..1000, or null. */
export function parseBox(b) {
  if (!Array.isArray(b) || b.length !== 4) return null;
  const n = b.map(Number);
  if (!n.every((v) => Number.isFinite(v))) return null;
  const [y0, x0, y1, x1] = n.map((v) => Math.round(Math.min(1000, Math.max(0, v))));
  if (y1 - y0 < 15 || x1 - x0 < 15) return null; // under 1.5% of the frame: too small to search or a degenerate box
  return [y0, x0, y1, x1];
}

/** Parse and validate the detection reply. Invalid items are dropped; ids are 1..n in order. */
export function parseDetections(text) {
  let j; try { j = JSON.parse(String(text || "").replace(/^\s*```(?:json)?|```\s*$/g, "")); } catch { return []; }
  if (!j || !Array.isArray(j.items)) return [];
  const out = [];
  for (const it of j.items) {
    if (out.length >= MAX_DETECT) break;
    const name = strip(it?.name, 60), box = parseBox(it?.box_2d);
    if (!name || !box) continue;
    out.push({
      id: out.length + 1,
      name,
      category: ITEM_CATEGORIES.includes(it?.category) ? it.category : "other",
      description: strip(it?.description, 160),
      box,
    });
  }
  return out;
}

/** Text search for already-detected items, answered per item id. */
export function itemSearchPrompt(style, room, items, custom = "") {
  const list = items.map((it) => `${it.id}. ${it.name}: ${it.description}`).join("\n");
  return [
    `This is a virtually staged ${room} in a ${lookText(style, custom)}. These pieces were found in it:\n${list}\n`,
    "For each piece, use Google Search to find up to 3 similar products currently sold online by these Australian stores only: " + RETAILERS.join(", ") + ".",
    "Use the real product page URL from the search results. Never guess or build a URL. Leave matches empty rather than invent a product.",
    'Reply with JSON only, no prose: {"items":[{"id":1,"matches":[{"name":"exact product name","store":"Freedom","url":"https://..."}]}]}',
  ].join(" ");
}

/** Matches from itemSearchPrompt's reply, keyed by item id (only ids we asked about). */
export function parseItemMatches(text, ids) {
  const want = new Set(ids);
  const out = new Map();
  for (const it of parseItems(String(text || "").replace(/"id"\s*:\s*"?(\d+)"?/g, '"piece":"$1"'))) {
    const id = Number(it.piece);
    if (want.has(id) && !out.has(id)) out.set(id, it.matches);
  }
  return out;
}

// Global stores with one domain for many countries: only their Australian section counts.
const AU_PATH = { "ikea.com": /^\/au\//, "castlery.com": /^\/au\//, "koala.com": /^\/en-au\//i };
const IMAGE_EXT = /\.(?:jpe?g|png|webp|gif|avif|svg|bmp|tiff?)$/i;

/** allowedUrl() plus: an Australian section for global stores, and not a bare image file. */
export function shopPageUrl(u) {
  const x = allowedUrl(u);
  if (!x || IMAGE_EXT.test(x.pathname)) return null;
  const h = x.hostname.toLowerCase();
  for (const [d, re] of Object.entries(AU_PATH)) if ((h === d || h.endsWith("." + d)) && !re.test(x.pathname)) return null;
  return x;
}

export const STORE_NAMES = {
  "ikea.com": "IKEA", "freedom.com.au": "Freedom", "adairs.com.au": "Adairs", "kmart.com.au": "Kmart", "target.com.au": "Target",
  "templeandwebster.com.au": "Temple & Webster", "fantasticfurniture.com.au": "Fantastic Furniture", "amart.com.au": "Amart",
  "bunnings.com.au": "Bunnings", "myer.com.au": "Myer", "davidjones.com": "David Jones", "castlery.com": "Castlery",
  "koala.com": "Koala", "brosa.com.au": "Brosa", "westelm.com.au": "West Elm", "potterybarn.com.au": "Pottery Barn",
  "zanui.com.au": "Zanui", "mocka.com.au": "Mocka", "harveynorman.com.au": "Harvey Norman",
  "lowpricefurniture.com.au": "Low Price Furniture", "officeworks.com.au": "Officeworks", "bedbathntable.com.au": "Bed Bath N' Table",
};
export function storeName(u) {
  const x = allowedUrl(u); if (!x) return "";
  const h = x.hostname.toLowerCase();
  const d = RETAILERS.find((r) => h === r || h.endsWith("." + r));
  return STORE_NAMES[d] || d || "";
}

/**
 * One Vision WEB_DETECTION response -> candidate store pages, best first, deduped, max `max`.
 * pagesWithMatchingImages are product pages (with a title); visuallySimilarImages are image URLs,
 * kept only when the URL is itself an allowed page (rare). Everything must pass shopPageUrl().
 */
export function parseVision(resp, max = 3) {
  const w = resp?.webDetection || {};
  const raw = [
    ...(Array.isArray(w.pagesWithMatchingImages) ? w.pagesWithMatchingImages : []).map((p) => ({ url: p?.url, title: p?.pageTitle })),
    ...(Array.isArray(w.visuallySimilarImages) ? w.visuallySimilarImages : []).map((p) => ({ url: p?.url, title: "" })),
  ];
  const seen = new Set(), out = [];
  for (const r of raw) {
    if (out.length >= max) break;
    const x = shopPageUrl(typeof r.url === "string" ? r.url.slice(0, 2048) : "");
    if (!x) continue;
    const k = urlKey(x.href);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ name: strip(r.title, 140).replace(/^buy\s+/i, "").replace(/\s+online$/i, ""), store: storeName(x.href), url: x.href });
  }
  return out;
}

const ENT = { amp: "&", quot: '"', "#39": "'", apos: "'", lt: "<", gt: ">", nbsp: " " };
/** The product page's own title (og:title, then <title>), plain text, for image matches with no title. */
export function pageTitle(html) {
  const s = String(html || "").slice(0, 300_000);
  const m = /<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']{1,300})["']/i.exec(s)
    || /<meta[^>]+content=["']([^"']{1,300})["'][^>]*property=["']og:title["']/i.exec(s)
    || /<title[^>]*>([^<]{1,300})<\/title>/i.exec(s);
  if (!m) return "";
  return strip(m[1].replace(/&(amp|quot|#39|apos|lt|gt|nbsp);/g, (_, e) => ENT[e]), 140)
    .replace(/\s*[|–-]\s*(IKEA|Freedom|Adairs|Kmart|Target|Temple & Webster|Amart|Myer|David Jones|Castlery|Koala|Brosa|West Elm|Pottery Barn|Zanui|Mocka|Harvey Norman|Bunnings)[^|]*$/i, "")
    .replace(/^buy\s+/i, "").replace(/\s+online$/i, "");
}

/**
 * What a store page says about itself. A page counts as a product page only with product evidence
 * (og:type product, or a JSON-LD Product with a name) and not a listing (og:type product.group).
 * Bot walls ("Just a moment...") can't be judged either way.
 */
export function pageFacts(html) {
  const s = String(html || "");
  const ogType = ((/<meta[^>]+property=["']og:type["'][^>]*content=["']([^"']{1,40})["']/i.exec(s)
    || /<meta[^>]+content=["']([^"']{1,40})["'][^>]*property=["']og:type["']/i.exec(s) || [])[1] || "").toLowerCase();
  let productName = "", productImage = "";
  for (const [, block] of s.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data; try { data = JSON.parse(block.trim()); } catch { continue; }
    const stack = [data];
    while (stack.length && !productName) {
      const n = stack.pop();
      if (!n || typeof n !== "object") continue;
      if (Array.isArray(n)) { stack.push(...n); continue; }
      if ([].concat(n["@type"] || []).includes("Product") && typeof n.name === "string") { productName = strip(n.name, 140); productImage = String(ldImage(n.image) || "").slice(0, 2048); }
      else for (const v of Object.values(n)) if (v && typeof v === "object") stack.push(v);
    }
    if (productName) break;
  }
  const challenge = /<title[^>]*>\s*(just a moment|attention required|access denied|pardon our interruption)/i.test(s);
  const isProduct = !challenge && ogType !== "product.group" && (ogType === "product" || !!productName);
  return { title: productName || pageTitle(s), ogType, isProduct, challenge, image: productImage || ogImage(s) };
}

function ogImage(s) {
  const m = /<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]*content=["']([^"']{1,2048})["']/i.exec(s)
    || /<meta[^>]+content=["']([^"']{1,2048})["'][^>]*property=["']og:image["']/i.exec(s);
  return m ? m[1].replace(/&amp;/g, "&").trim() : "";
}
const ldImage = (v) => typeof v === "string" ? v : Array.isArray(v) ? ldImage(v[0]) : v && typeof v === "object" ? ldImage(v.url || v.contentUrl) : "";

// Product pictures are fetched through the Worker (/api/img), only from a store's own domain (and its
// subdomains) or a CDN path known to belong to a listed store. Add CDNs here only after seeing them.
export const IMAGE_CDNS = [
  { host: "res.cloudinary.com", path: /^\/castlery\// },
];
/** A product picture URL we will fetch: https, no credentials or odd port, a listed store's host or CDN, not SVG. */
export function imageUrlOk(u, base) {
  let x; try { x = new URL(u, base); } catch { return null; }
  if (x.protocol !== "https:" || x.username || x.password || (x.port && x.port !== "443")) return null;
  if (/\.svgz?$/i.test(x.pathname)) return null;
  const h = x.hostname.toLowerCase();
  if (RETAILERS.some((d) => h === d || h.endsWith("." + d))) return x;
  return IMAGE_CDNS.some((c) => h === c.host && c.path.test(x.pathname)) ? x : null;
}

/** URLs Google Search grounding actually returned (groundingChunks[].web.uri). Empty = no search happened. */
export function groundingUrls(meta) {
  const out = new Set();
  for (const c of Array.isArray(meta?.groundingChunks) ? meta.groundingChunks : []) {
    const u = c?.web?.uri;
    if (typeof u === "string" && u.length <= 2048) out.add(u);
  }
  return out;
}

const STOP = new Set(["and", "the", "with", "for", "set", "cm", "mm", "seater", "piece", "buy", "online", "natural"]);
const words = (t) => new Set(String(t || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w)));
/** Does the page's own title plausibly name the product the search claimed? (≥2 shared words, or all of a short name.) */
export function sameProduct(claimed, pageName) {
  const a = words(claimed), b = words(pageName);
  if (!a.size || !b.size) return false;
  let shared = 0; for (const w of a) if (b.has(w)) shared++;
  return shared >= Math.min(2, a.size, b.size);
}
