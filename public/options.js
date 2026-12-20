// Room Stager options: the one list of styles, rooms and modes, shared by the page and the server.
// Style "prompt" text goes into the image prompt, so keep it to furniture, materials and colour.

export const STYLES = {
  buyer: { label: "Buyer-friendly", hint: "Neutral and broad appeal", prompt: "neutral, buyer-friendly style that suits most buyers: warm white, oatmeal and soft grey textiles, light timber, simple modern furniture, a few green plants, nothing bold or personal" },
  coastal: { label: "Coastal", hint: "Light timber, linen, soft blue", prompt: "relaxed Sydney coastal style: light timber, linen, white and soft blue, rattan, indoor plants" },
  hamptons: { label: "Hamptons", hint: "Crisp white, navy, timber", prompt: "Hamptons style: crisp white slipcovered sofa, navy and white stripes, weathered oak, rattan accents, brass lamps, fresh hydrangeas" },
  contemporary: { label: "Contemporary Australian", hint: "Warm, natural, relaxed", prompt: "contemporary Australian style: warm timber, natural stone, terracotta and olive accents, low linen sofa, woven textures, native plants" },
  modern: { label: "Modern", hint: "Warm neutrals, black accents", prompt: "clean contemporary style: low-profile furniture, warm neutrals, matte black accents, one statement floor lamp" },
  scandi: { label: "Scandi", hint: "Pale oak, simple shapes", prompt: "Scandinavian style: pale oak, white and grey textiles, simple shapes, wool throws, uncluttered" },
  japandi: { label: "Japandi", hint: "Calm, low, natural", prompt: "Japandi style: low timber furniture, natural linen, muted beige and charcoal, a paper or rattan floor or table lamp, one sculptural plant, very uncluttered" },
  minimal: { label: "Minimal", hint: "Few pieces, lots of space", prompt: "minimal style: only a few essential pieces in white, stone and light timber, clean lines, lots of open floor, no clutter" },
  midcentury: { label: "Mid-century", hint: "Walnut, curves, mustard", prompt: "mid-century modern style: walnut timber, tapered legs, curved sofa, mustard and teal accents, a globe table or floor lamp, abstract art" },
  industrial: { label: "Industrial", hint: "Leather, steel, dark timber", prompt: "industrial style: cognac leather, black steel frames, dark recycled timber, concrete-look accents, an Edison-style floor or table lamp" },
  boho: { label: "Boho", hint: "Layered, warm, plants", prompt: "relaxed boho style: layered rugs, rattan and cane, terracotta and cream textiles, macramé, lots of indoor plants" },
  luxury: { label: "Luxury", hint: "Velvet, marble, brass", prompt: "luxury style: deep velvet sofa, marble and brass details, layered rugs, large artwork, designer floor and table lamps" },
  family: { label: "Family", hint: "Durable, soft, lived-in", prompt: "family-friendly style: durable fabric sofa, round-edged coffee table, soft rug, storage baskets, warm and lived-in" },
};

// ---- Custom style: the agent types their own (e.g. "gothic", "French provincial") ----
// Checked the same way in the browser and on the server. The text goes into the prompt as quoted data,
// before the Keep rules, so the rules always win; these checks stop wording that tries to change them.
export const CUSTOM_STYLE = "custom";
export const CUSTOM_STYLE_MIN = 2;
export const CUSTOM_STYLE_MAX = 80;
// Whole words (any case, plural "s" or "es" too) that try to change the rules, the building, add text,
// people or unsafe content, or point at a link. Keep this list here: tests cover it.
export const CUSTOM_STYLE_BANNED = [
  "ignore", "instead", "remove", "delete", "replace", "override", "disregard", "forget", "skip", "bypass",
  "prompt", "rule", "instruction", "system",
  "wall", "wallpaper", "mural", "window", "door", "floor", "ceiling", "roof", "paint", "renovate", "demolish",
  "text", "word", "letter", "writing", "caption", "sign", "signage", "slogan", "watermark", "logo", "brand",
  "people", "person", "man", "woman", "child", "children", "kid", "face", "pet",
  "nude", "naked", "sex", "sexy", "erotic", "blood", "gore", "weapon", "gun", "drug",
  "http", "https", "www", "url", "com", "net", "org",
];

function bannedWord(v) {
  for (const t of v.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (!t) continue;
    const hit = CUSTOM_STYLE_BANNED.find((w) => t === w || t === w + "s" || t === w + "es");
    if (hit) return hit;
  }
  return null;
}

/** Tidy and check a typed style. Returns { value } or { error } (a message safe to show). */
export function cleanCustomStyle(raw) {
  if (typeof raw !== "string" || raw.length > 400) return { error: `Describe the style in ${CUSTOM_STYLE_MAX} characters or fewer.` };
  const v = raw.normalize("NFC").replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, " ").trim();
  if (v.length < CUSTOM_STYLE_MIN) return { error: 'Describe the style in a few words, for example "French provincial".' };
  if (v.length > CUSTOM_STYLE_MAX) return { error: `Describe the style in ${CUSTOM_STYLE_MAX} characters or fewer.` };
  if (!/^[\p{L}\p{M}\p{N} ,'&/-]+$/u.test(v)) return { error: "Use only letters, numbers, spaces and , - ' & / in the style." };
  const hit = bannedWord(v);
  if (hit) return { error: `Describe furniture and decor only. The word "${hit}" can't be used in a style.` };
  return { value: v };
}

// key -> extra instructions for that room type
export const ROOMS = {
  "living room": { label: "Living room", note: "Face the sofa toward the room's focal point, such as the window, view or fireplace, and keep doorways clear." },
  "open-plan living and dining": { label: "Open-plan living and dining", note: "Furnish both the living and the dining zones. Leave the kitchen, its walkways and the island or benchtops clear, except for a few small styling items." },
  "dining room": { label: "Dining room", note: "" },
  "bedroom": { label: "Bedroom", note: "Use a double or queen bed sized to the room, against a solid wall, with clear space to open any wardrobe doors and to reach the window." },
  "master bedroom": { label: "Main bedroom", note: "Use a queen or king bed sized to the room, with bedside tables. Keep wardrobe doors and the window clear." },
  "kids bedroom": { label: "Kids bedroom", note: "Use a single bed and age-neutral decor." },
  "home office": { label: "Home office", note: "" },
  "study nook": { label: "Study nook", note: "Use a compact desk and chair that fit the nook." },
  "kitchen": { label: "Kitchen (styling only)", note: "Style the kitchen only with loose items: bar stools, a fruit bowl, a vase, a plant, a few small appliances or a cookbook. Do not change cabinetry, benchtops, splashback, tapware, appliances or layout." },
  "alfresco or balcony": { label: "Alfresco or balcony", note: "Use outdoor furniture, outdoor rugs and potted plants only, with no indoor lamps, cords or power leads. Keep railings, paving, walls, roofing and the view exactly as they are." },
};

export const MODES = {
  empty: { label: "Empty room", hint: "Add furniture to an empty room" },
  declutter: { label: "Replace furniture", hint: "Remove what's there, then stage" },
};

export function labelFor(mode) {
  return mode === "declutter" ? "Virtually staged · existing furniture removed" : "Virtually staged";
}

// Version of the user agreement shown on the acceptance tick box. Bump it when the wording changes.
export const ACCEPT_VERSION = "2026-12-18";

// Shop the look: set true only if affiliate links are added; the page then shows an "Ad:" line.
export const SHOP_AFFILIATE = false;
