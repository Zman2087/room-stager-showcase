// Room Stager API client. Every call the page makes goes through here.
// Contract for the backend is in docs/api.md. When an endpoint is missing (404, as on the local
// Node prototype), the auth and usage calls fall back so the page still works locally.

const LOCAL = { signedIn: true, local: true, email: null, agency: "Local prototype", methods: [] };

async function call(path, { method = "GET", body } = {}) {
  let r;
  try {
    r = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError("Can't reach Room Stager. Check your internet connection and try again.", 0);
  }
  let data = {};
  try { data = await r.json(); } catch { /* empty or non-JSON body */ }
  if (!r.ok) throw new ApiError(data.error || plain(r.status), r.status, data);
  return data;
}

export class ApiError extends Error {
  constructor(message, status, data = {}) { super(message); this.status = status; this.data = data; }
}

function plain(status) {
  if (status === 401) return "Please sign in again.";
  if (status === 402) return "You've used all the images in your plan for this month.";
  if (status === 413) return "That photo is too big. Try a smaller one.";
  if (status === 429) return "That's a lot of images in a short time. Wait a minute and try again.";
  if (status >= 500) return "Something went wrong on our side. Try again in a minute.";
  return "That didn't work. Try again.";
}

// { signedIn, email, agency, accepted?: version, methods: ["email"|"code"], turnstileSiteKey? }
export async function getSession() {
  try { return await call("/api/auth/session"); }
  catch (e) { if (e.status === 404) return { ...LOCAL, accepted: localStorage.getItem("rs-accepted") }; throw e; }
}

export const requestLink = (email, turnstile) => call("/api/auth/request", { method: "POST", body: { email, turnstile } });
export const signInWithCode = (code, turnstile) => call("/api/auth/code", { method: "POST", body: { code, turnstile } });
export const signOut = () => call("/api/auth/signout", { method: "POST" });

// Records that the user accepted the agreement. { accepted: version }
// Falls back to this browser only on the local prototype, which has no accounts.
export async function acceptTerms(version) {
  try { return await call("/api/auth/accept", { method: "POST", body: { version } }); }
  catch (e) {
    if (e.status !== 404) throw e;
    localStorage.setItem("rs-accepted", version);
    return { accepted: version, local: true };
  }
}

// { used, limit, period } — falls back to the prototype's per-run counter.
export async function getUsage() {
  try { return await call("/api/usage"); }
  catch (e) {
    if (e.status !== 404) throw e;
    const s = await call("/api/status");
    return { used: s.used, limit: s.max, period: "this session" };
  }
}

// { image, mime, style, room, mode, refs? } -> { image, mime, used?, max? }
export const stage = (req) => call("/api/stage", { method: "POST", body: req });

// { image, mime, style, room } -> { items, checkedAt }
export const shop = (req) => call("/api/shop", { method: "POST", body: req });
export const similar = (req) => call("/api/shop/similar", { method: "POST", body: req });
