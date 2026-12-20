// Cheap image checks for the Workers CPU budget: no full base64 regex, no full decode.
// The browser resizes to <= 2000px JPEG before upload; anything over MAX_EDGE was not resized.

export const MIMES = ['image/jpeg', 'image/png', 'image/webp'];
export const MAX_EDGE = 2600;
export const MAX_REFS = 4;
export const MAX_IMAGE_B64 = 4_200_000; // ~3.1 MB per image
export const MAX_BODY_BYTES = 9_000_000; // room photo + up to 4 refs + fields
const HEAD_B64 = 180_000; // decode at most ~135 KB of the file's start to find its size

/**
 * Check one image string and read its pixel size from the file header.
 * Returns { width, height } or { error } (a message safe to show the user).
 */
export function checkImage(image, mime, label = 'The photo') {
  if (!MIMES.includes(mime)) return { error: `${label} must be a JPG, PNG or WebP.` };
  if (typeof image !== 'string' || image.length < 32)
    return { error: `${label} didn't upload properly.` };
  if (image.length > MAX_IMAGE_B64)
    return { error: `${label} is too big. It should be resized before upload.` };
  // The image is spliced into the upstream JSON by concatenation: it must not contain a quote or backslash.
  // (Native includes() is ~0.2 ms on 3 MB; a full base64 regex is ~30 ms and would blow the CPU budget.)
  if (image.includes('"') || image.includes('\\'))
    return { error: `${label} didn't upload properly.` };
  let head;
  try {
    head = b64Prefix(image, HEAD_B64);
  } catch {
    return { error: `${label} didn't upload properly.` };
  }
  const dims =
    mime === 'image/jpeg' ? jpegSize(head) : mime === 'image/png' ? pngSize(head) : webpSize(head);
  if (!dims) return { error: `${label} isn't a readable ${mime.slice(6).toUpperCase()} file.` };
  if (Math.max(dims.width, dims.height) > MAX_EDGE)
    return {
      error: `${label} is ${dims.width}×${dims.height}px. Upload it through the page so it's resized first.`,
    };
  return dims;
}

function b64Prefix(s, n) {
  let p = s.slice(0, Math.min(n, s.length));
  p = p.slice(0, p.length - (p.length % 4));
  const bin = atob(p);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const u16 = (b, i) => (b[i] << 8) | b[i + 1];
const u32 = (b, i) => ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
const le16 = (b, i) => b[i] | (b[i + 1] << 8);
const le24 = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);

export function pngSize(b) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 24 || sig.some((v, i) => b[i] !== v)) return null;
  if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== 'IHDR') return null;
  const width = u32(b, 16),
    height = u32(b, 20);
  return width && height ? { width, height } : null;
}

export function jpegSize(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) {
      i++;
      continue;
    } // fill byte
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2;
      continue;
    } // no-length markers
    const len = u16(b, i + 2);
    if (len < 2) return null;
    // SOF0-3, 5-7, 9-11, 13-15 carry the frame size
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      const height = u16(b, i + 5),
        width = u16(b, i + 7);
      return width && height ? { width, height } : null;
    }
    if (m === 0xda || m === 0xd9) return null; // scan data before any frame header
    i += 2 + len;
  }
  return null; // frame header not in the first ~135 KB: not a re-encoded upload
}

export function webpSize(b) {
  if (b.length < 30) return null;
  if (
    String.fromCharCode(...b.slice(0, 4)) !== 'RIFF' ||
    String.fromCharCode(...b.slice(8, 12)) !== 'WEBP'
  )
    return null;
  const chunk = String.fromCharCode(...b.slice(12, 16));
  if (chunk === 'VP8 ') return { width: le16(b, 26) & 0x3fff, height: le16(b, 28) & 0x3fff };
  if (chunk === 'VP8L') {
    if (b[20] !== 0x2f) return null;
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') return { width: le24(b, 24) + 1, height: le24(b, 27) + 1 };
  return null;
}
