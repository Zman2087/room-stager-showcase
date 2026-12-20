// Room Stager prototype server. Internal only: binds to 127.0.0.1 unless HOST is set.
//   node server.mjs            -> http://127.0.0.1:8787
// Key: GEMINI_API_KEY, else ~/.config/room-stager/gemini-api-key. Never logged.
// STAGE_MAX caps paid generations per server run (default 12, about US$0.60).
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { validate, buildPrompt, shopPrompt, parseItems, allowedUrl, isGroundingRedirect, extractPrice } from "./lib.mjs";

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT || 8787);
const MODEL = process.env.STAGE_MODEL || "gemini-nano-banana-3";
const MAX = Number(process.env.STAGE_MAX || 12);
let used = 0;
const SHOP_MODEL = process.env.SHOP_MODEL || "gemini-3.8-flash";
const SHOP_MAX = Number(process.env.SHOP_MAX || 10);
let shops = 0;
const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
// Only answer to our own host names (blocks DNS rebinding). A non-loopback HOST needs STAGE_TOKEN.
const ALLOWED_HOSTS = new Set(
  (LOOPBACK.includes(HOST) ? LOOPBACK : [HOST, ...(process.env.STAGE_HOSTS || "").split(",").filter(Boolean)]).map((h) => `${h}:${PORT}`),
);
const TOKEN = process.env.STAGE_TOKEN || "";
if (!LOOPBACK.includes(HOST) && TOKEN.length < 16) { console.error("Set STAGE_TOKEN (16+ chars) to listen beyond loopback."); process.exit(2); }

function apiKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  const f = join(homedir(), ".config/room-stager/gemini-api-key");
  if (existsSync(f)) return readFileSync(f, "utf8").trim();
  throw new Error("no key");
}

const page = readFileSync(new URL("./public/index.html", import.meta.url));
// Static files the page needs (fixed list, no path handling from the request).
const ASSETS = Object.fromEntries([["app.js", "text/javascript"], ["api.js", "text/javascript"], ["options.js", "text/javascript"], ["image.js", "text/javascript"], ["app.css", "text/css"]]
  .map(([f, t]) => ["/" + f, { body: readFileSync(new URL("./public/" + f, import.meta.url)), type: `${t}; charset=utf-8` }]));
const sec = {
  "content-security-policy": "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex",
  "cache-control": "no-store",
};
const json = (res, code, obj) => { res.writeHead(code, { ...sec, "content-type": "application/json" }); res.end(JSON.stringify(obj)); };

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(new Error("too big")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function stage({ image, mime, style, room, mode, refs = [], customStyle }) {
  const body = {
    contents: [{ role: "user", parts: [{ text: buildPrompt(style, room, mode, refs.length, customStyle) }, { inline_data: { mime_type: mime, data: image } }, ...refs.map((r) => ({ inline_data: { mime_type: r.mime, data: r.image } }))] }],
    generationConfig: { responseModalities: ["TEXT", "IMAGE"], imageConfig: { imageSize: "2K" } },
  };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: "POST", headers: { "x-goog-api-key": apiKey(), "content-type": "application/json" }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  if (!r.ok) { console.error("image API", r.status); throw new Error("upstream"); }
  const j = await r.json();
  const part = (j.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData || p.inline_data);
  if (!part) throw new Error("no image");
  const d = part.inlineData || part.inline_data;
  return { image: d.data, mime: d.mimeType || d.mime_type || "image/png" };
}

// Open a product page ourselves (allowlisted stores only, every redirect re-checked) and read its price.
async function checkLink(url) {
  if (isGroundingRedirect(url)) {
    try {
      const g = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8000) });
      url = g.headers.get("location") || "";
    } catch { return { status: "gone" }; }
  }
  let u = allowedUrl(url);
  if (!u) return { status: "gone" };
  for (let hop = 0; u && hop < 4; hop++) {
    let r;
    try {
      r = await fetch(u, { redirect: "manual", signal: AbortSignal.timeout(8000),
        headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36", "accept-language": "en-AU" } });
    } catch { return { status: "unchecked", url: u.href }; }
    if (r.status >= 300 && r.status < 400) { u = allowedUrl(new URL(r.headers.get("location") || "", u).href); continue; }
    if (r.status === 404 || r.status === 410) return { status: "gone" };
    if (!r.ok) return { status: "unchecked", url: u.href };
    const reader = r.body.getReader(); let html = "", size = 0;
    while (size < 3_000_000) { const { done, value } = await reader.read(); if (done) break; size += value.length; html += new TextDecoder().decode(value); }
    reader.cancel().catch(() => {});
    return { status: "live", url: u.href, price: extractPrice(html) };
  }
  return { status: "gone" };
}

async function shopTheLook({ image, mime, style, room, customStyle }) {
  const body = {
    contents: [{ role: "user", parts: [{ text: shopPrompt(style, room, customStyle) }, { inline_data: { mime_type: mime, data: image } }] }],
    tools: [{ google_search: {} }],
  };
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${SHOP_MODEL}:generateContent`, {
    method: "POST", headers: { "x-goog-api-key": apiKey(), "content-type": "application/json" }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(150_000),
  });
  if (!r.ok) { console.error("search API", r.status); throw new Error("upstream"); }
  const j = await r.json();
  const text = (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
  const items = parseItems(text);
  const jobs = items.flatMap((it) => it.matches.map((m) => async () => Object.assign(m, await checkLink(m.url))));
  for (let i = 0; i < jobs.length; i += 6) await Promise.all(jobs.slice(i, i + 6).map((f) => f()));
  for (const it of items) it.matches = it.matches.filter((m) => m.status !== "gone" && allowedUrl(m.url));
  return { items: items.filter((it) => it.matches.length), checkedAt: new Date().toISOString() };
}

createServer(async (req, res) => {
  try {
    if (!ALLOWED_HOSTS.has(String(req.headers.host || ""))) return json(res, 421, { error: "Wrong host." });
    if (TOKEN) {
      const auth = String(req.headers.authorization || "");
      const fromCookie = /(?:^|;\s*)stage_token=([^;]+)/.exec(String(req.headers.cookie || ""))?.[1];
      if (auth !== `Bearer ${TOKEN}` && fromCookie !== TOKEN) return json(res, 401, { error: "Not signed in." });
    }
    if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
      res.writeHead(200, { ...sec, "content-type": "text/html; charset=utf-8" }); return res.end(page);
    }
    if (req.method === "GET" && Object.hasOwn(ASSETS, req.url)) {
      res.writeHead(200, { ...sec, "content-type": ASSETS[req.url].type }); return res.end(ASSETS[req.url].body);
    }
    if (req.method === "GET" && req.url === "/api/status") return json(res, 200, { used, max: MAX });
    if (req.method === "POST" && req.url === "/api/stage") {
      if (req.headers.origin !== `http://${req.headers.host}`) return json(res, 403, { error: "Wrong origin." });
      if (!String(req.headers["content-type"] || "").startsWith("application/json")) return json(res, 415, { error: "Send JSON." });
      let body;
      try { body = JSON.parse(await readBody(req, 12 * 1024 * 1024)); } catch { return json(res, 400, { error: "That photo is too big or didn't upload." }); }
      const err = validate(body);
      if (err) return json(res, 400, { error: err });
      if (used >= MAX) return json(res, 429, { error: `Spend cap reached (${MAX} images this run). Restart with a higher STAGE_MAX on purpose.` });
      used++;
      console.log(`stage #${used}/${MAX}: ${body.room}, ${body.style}, ${body.mode || "empty"}, ${(body.refs || []).length} refs`);
      try { return json(res, 200, { ...(await stage(body)), used, max: MAX }); }
      catch { return json(res, 502, { error: "Staging failed. Try again or try another photo." }); }
    }
    if (req.method === "POST" && req.url === "/api/shop") {
      if (req.headers.origin !== `http://${req.headers.host}`) return json(res, 403, { error: "Wrong origin." });
      if (!String(req.headers["content-type"] || "").startsWith("application/json")) return json(res, 415, { error: "Send JSON." });
      let body;
      try { body = JSON.parse(await readBody(req, 12 * 1024 * 1024)); } catch { return json(res, 400, { error: "That image is too big." }); }
      const err = validate(body);
      if (err) return json(res, 400, { error: err });
      if (shops >= SHOP_MAX) return json(res, 429, { error: `Search cap reached (${SHOP_MAX} this run).` });
      shops++;
      console.log(`shop #${shops}/${SHOP_MAX}: ${body.room}, ${body.style}`);
      try { return json(res, 200, await shopTheLook(body)); }
      catch { return json(res, 502, { error: "Couldn't find products this time. Try again." }); }
    }
    json(res, 404, { error: "Not found" });
  } catch {
    json(res, 500, { error: "Something went wrong." });
  }
}).listen(PORT, HOST, () => console.log(`Room Stager on http://${HOST}:${PORT} (cap ${MAX} images)`));
