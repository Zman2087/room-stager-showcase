// Shop the look helpers shared by the page and the Worker (pure, no DOM, tested in Node).

/** Same product page, written differently: drop the hash, tracking params and a trailing slash. */
export function urlKey(u) {
  let x; try { x = new URL(u); } catch { return String(u); }
  x.hash = "";
  for (const k of [...x.searchParams.keys()]) if (/^(utm_|gclid$|fbclid$|srsltid$)/i.test(k)) x.searchParams.delete(k);
  return (x.hostname.toLowerCase().replace(/^www\./, "") + x.pathname.replace(/\/+$/, "") + x.search).toLowerCase();
}

/** Image matches first, then text matches; deduped by urlKey; each tagged with its source. */
export function mergeMatches(image = [], text = [], max = 5) {
  const seen = new Set(), out = [];
  for (const [src, list] of [["image", image], ["text", text]])
    for (const m of list || []) {
      if (out.length >= max || !m?.url) continue;
      const k = urlKey(m.url);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ ...m, source: src });
    }
  return out;
}
