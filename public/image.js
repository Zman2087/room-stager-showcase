// Image helpers. The geometry functions are pure (tested in Node); the canvas ones run in the browser.

export const LABEL_KINDS = { badge: "Corner badge", bar: "Bottom bar" };
export const LABEL_SIZES = { small: "Small", large: "Large" };
export const LABEL_POSITIONS = { "bottom-left": "Bottom left", "bottom-right": "Bottom right", "top-left": "Top left", "top-right": "Top right" };
export const DEFAULT_LABEL = { kind: "badge", size: "small", pos: "bottom-left" };

// Scale to fit `max` on the long edge. Never scales up.
export function fitSize(w, h, max) {
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

// Unknown options fall back to the defaults, so a label is always drawn.
export function cleanLabel(o = {}) {
  return {
    kind: Object.hasOwn(LABEL_KINDS, o.kind) ? o.kind : DEFAULT_LABEL.kind,
    size: Object.hasOwn(LABEL_SIZES, o.size) ? o.size : DEFAULT_LABEL.size,
    pos: Object.hasOwn(LABEL_POSITIONS, o.pos) ? o.pos : DEFAULT_LABEL.pos,
  };
}

// Where to draw the label on a w×h image. textWidth(fontPx) measures the text.
// Font is never smaller than 14px or 1.8% of the width (small) / 3% (large), so it stays readable.
export function labelBox(w, h, opts, textWidth) {
  const o = cleanLabel(opts);
  const font = Math.max(14, Math.round(w * (o.size === "large" ? 0.03 : 0.018)));
  const pad = Math.round(font * 0.7);
  if (o.kind === "bar") {
    const bh = Math.round(font * 2.2);
    return { kind: "bar", font, x: 0, y: h - bh, w, h: bh, textX: Math.round((w - textWidth(font)) / 2), textY: h - bh / 2, radius: 0 };
  }
  const bw = Math.round(textWidth(font) + pad * 2), bh = Math.round(font + pad * 1.4), m = pad;
  const x = o.pos.endsWith("right") ? w - bw - m : m;
  const y = o.pos.startsWith("top") ? m : h - bh - m;
  return { kind: "badge", font, x, y, w: bw, h: bh, textX: x + pad, textY: y + bh / 2, radius: bh / 2 };
}

export function safeName(name, suffix) {
  const base = String(name || "photo").replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/[^A-Za-z0-9-_]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "photo";
  return `${base}-${suffix}.jpg`.toLowerCase();
}

// Pixel rectangle for a Gemini box_2d ([ymin, xmin, ymax, xmax], 0–1000) on a w×h image, padded by
// `pad` of the box size on each side (context helps reverse image search), clamped inside the image,
// at least 1×1. Returns integers safe for drawImage / Array slicing.
export function cropRect(box, w, h, pad = 0.08) {
  const W = Math.max(1, Math.floor(Number(w) || 0)), H = Math.max(1, Math.floor(Number(h) || 0));
  const n = Array.isArray(box) && box.length === 4 ? box.map((v) => Math.min(1000, Math.max(0, Number(v) || 0))) : [0, 0, 1000, 1000];
  const [y0, x0] = [Math.min(n[0], n[2]), Math.min(n[1], n[3])], [y1, x1] = [Math.max(n[0], n[2]), Math.max(n[1], n[3])];
  const p = Math.min(0.5, Math.max(0, Number(pad) || 0));
  const bx0 = (x0 / 1000) * W, bx1 = (x1 / 1000) * W, by0 = (y0 / 1000) * H, by1 = (y1 / 1000) * H;
  const px = (bx1 - bx0) * p, py = (by1 - by0) * p;
  const left = Math.max(0, Math.floor(bx0 - px)), top = Math.max(0, Math.floor(by0 - py));
  const right = Math.min(W, Math.ceil(bx1 + px)), bottom = Math.min(H, Math.ceil(by1 + py));
  const x = Math.min(left, W - 1), y = Math.min(top, H - 1);
  return { x, y, w: Math.max(1, right - x), h: Math.max(1, bottom - y) };
}

// ---- browser only ----

const OK_TYPES = ["image/jpeg", "image/png", "image/webp"];

async function decode(file) {
  if (typeof createImageBitmap === "function") {
    try { return await createImageBitmap(file, { imageOrientation: "from-image" }); } catch { /* fall back */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode(); return img;
  } finally { URL.revokeObjectURL(url); }
}

// ALWAYS re-encodes through a canvas, even when the photo is already small. Drawing to a canvas and
// exporting a new JPEG drops all EXIF metadata, including GPS location and camera serial numbers.
export async function reencode(file, max = 2000, quality = 0.85) {
  if (!OK_TYPES.includes(file.type)) {
    throw new Error(/heic|heif/i.test(file.type + file.name)
      ? "iPhone HEIC photos aren't supported yet. Export it as a JPG and try again."
      : "Use a JPG, PNG or WebP photo.");
  }
  if (file.size > 30 * 1024 * 1024) throw new Error("That photo is over 30 MB. Try a smaller one.");
  let src;
  try { src = await decode(file); } catch { throw new Error("That photo couldn't be opened. Try another one."); }
  const { w, h } = fitSize(src.width, src.height, max);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d");
  x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); // flatten transparent PNGs onto white
  x.drawImage(src, 0, 0, w, h);
  if (src.close) src.close();
  const url = c.toDataURL("image/jpeg", quality);
  return { mime: "image/jpeg", image: url.slice(url.indexOf(",") + 1), url, w, h };
}

function loadImage(src) {
  return new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = src; });
}

// Burns the label into the pixels. The result is the only version the page shows or downloads.
export async function burnLabel(src, text, opts) {
  const img = await loadImage(src);
  const c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight;
  const x = c.getContext("2d");
  x.drawImage(img, 0, 0);
  const fontOf = (px) => `600 ${px}px "Inter Tight", system-ui, sans-serif`;
  const box = labelBox(c.width, c.height, opts, (px) => { x.font = fontOf(px); return x.measureText(text).width; });
  x.fillStyle = box.kind === "bar" ? "rgba(20,22,26,.72)" : "rgba(20,22,26,.62)";
  x.beginPath();
  if (x.roundRect) x.roundRect(box.x, box.y, box.w, box.h, box.radius); else x.rect(box.x, box.y, box.w, box.h);
  x.fill();
  x.font = fontOf(box.font); x.fillStyle = "#f5f5f7"; x.textBaseline = "middle";
  x.fillText(text, box.textX, box.textY);
  return c.toDataURL("image/jpeg", 0.9);
}

// Crop each box from the staged image (base64) and return small JPEGs for image search plus a canvas
// thumbnail for the page. Nothing is uploaded anywhere but our own API; nothing is stored.
export async function cropItems(b64, mime, boxes, max = 384, quality = 0.82) {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
  try {
    const out = [];
    for (const box of boxes) {
      const r = cropRect(box, bmp.width, bmp.height);
      const { w, h } = fitSize(r.w, r.h, max);
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").drawImage(bmp, r.x, r.y, r.w, r.h, 0, 0, w, h);
      const url = c.toDataURL("image/jpeg", quality);
      out.push({ canvas: c, image: url.slice(url.indexOf(",") + 1), mime: "image/jpeg" });
    }
    return out;
  } finally { bmp.close?.(); }
}
