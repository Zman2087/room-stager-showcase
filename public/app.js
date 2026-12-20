// Room Stager page logic. All text from the server or the user is set with textContent, never innerHTML.
import * as api from "./api.js";
import { STYLES, ROOMS, MODES, labelFor, ACCEPT_VERSION, SHOP_AFFILIATE, CUSTOM_STYLE, CUSTOM_STYLE_MAX, cleanCustomStyle } from "./options.js";
import { reencode, burnLabel, safeName, cleanLabel, cropItems, LABEL_KINDS, LABEL_SIZES, LABEL_POSITIONS } from "./image.js";
import { mergeMatches } from "./shop.js";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const MAX_PHOTOS = 20, MAX_REFS = 4;

const state = {
  session: null,
  photos: [],          // { id, name, url, image, mime, status, error, results: [], current }
  selected: null,
  refs: [],            // { id, name, url, image, mime }
  label: cleanLabel(JSON.parse(localStorage.getItem("rs-label") || "{}")),
  busy: false,
  accepted: false,
};
let nextId = 1;

// ---------- small UI helpers ----------
function say(text, bad = false) { $("msg").textContent = text; $("msg").classList.toggle("err", bad); }
function radioGroup(container, name, options, value, onChange) {
  container.replaceChildren();
  if (container.hasAttribute("aria-label")) container.setAttribute("role", "radiogroup"); // inside a <fieldset>, the legend labels it
  for (const [key, o] of Object.entries(options)) {
    const lab = el("label", "opt-radio");
    const input = el("input"); input.type = "radio"; input.name = name; input.value = key; input.checked = key === value;
    input.addEventListener("change", () => onChange(key));
    const span = el("span", null, typeof o === "string" ? o : o.label);
    if (o.hint) span.append(el("small", null, o.hint));
    lab.append(input, span); container.append(lab);
  }
}
const current = () => state.photos.find((p) => p.id === state.selected) || null;
const result = (p) => (p && p.results[p.current]) || null;
const settings = () => {
  const style = document.querySelector('input[name="style"]:checked')?.value || "buyer";
  return {
    mode: document.querySelector('input[name="mode"]:checked')?.value || "empty",
    room: $("room").value,
    style,
    ...(style === CUSTOM_STYLE ? { customStyle: $("customStyle").value } : {}),
  };
};
// What to call a result's style on screen: the preset label, or the agent's own words.
const styleName = (r) => (r.style === CUSTOM_STYLE ? r.customStyle : STYLES[r.style]?.label || r.style);
// Checks a typed style before any request; returns an error message or null.
function customError(s) {
  if (s.style !== CUSTOM_STYLE) return null;
  const c = cleanCustomStyle(s.customStyle);
  if (c.error) return c.error;
  s.customStyle = c.value;
  return null;
}

// ---------- sign-in ----------
async function boot() {
  try { state.session = await api.getSession(); }
  catch (e) { $("signin").hidden = false; $("signinMsg").textContent = e.message; return; }
  if (!state.session.signedIn) return showSignIn();
  showApp();
}

function showSignIn() {
  const m = state.session.methods?.length ? state.session.methods : ["email"];
  $("signin").hidden = false; $("main").hidden = true;
  $("emailForm").hidden = !m.includes("email");
  $("codeForm").hidden = !m.includes("code");
  if (state.session.turnstileSiteKey) loadTurnstile(state.session.turnstileSiteKey);
  ($("emailForm").hidden ? $("code") : $("email")).focus();
}

let turnstileLoaded = false;
function loadTurnstile(siteKey) {
  if (turnstileLoaded) return; turnstileLoaded = true;
  window.onTurnstileReady = () => {
    for (const id of ["turnstileEmail", "turnstileCode"]) if (!$(id).closest("form").hidden) window.turnstile.render("#" + id, { sitekey: siteKey });
  };
  const s = document.createElement("script");
  s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileReady&render=explicit";
  s.async = true; document.head.append(s);
}
const turnstileToken = (form) => form.querySelector('input[name="cf-turnstile-response"]')?.value || "";

$("emailForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("email").value.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { $("signinMsg").textContent = "Enter a valid email address."; return; }
  try { await api.requestLink(email, turnstileToken(e.target)); $("signinMsg").textContent = "Check your email for a sign-in link. It works for 15 minutes."; }
  catch (err) { $("signinMsg").textContent = err.message; }
});
$("codeForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const code = $("code").value.trim();
  if (!code) { $("signinMsg").textContent = "Enter your access code."; return; }
  try { await api.signInWithCode(code, turnstileToken(e.target)); location.reload(); }
  catch (err) { $("signinMsg").textContent = err.message; }
});
$("signOut").addEventListener("click", async () => { try { await api.signOut(); } finally { location.reload(); } });

function showApp() {
  $("signin").hidden = true; $("main").hidden = false;
  const s = state.session;
  if (!s.local) {
    $("acct").textContent = s.agency || s.email || ""; $("acct").hidden = !$("acct").textContent;
    $("signOut").hidden = false;
  }
  state.accepted = s.accepted === ACCEPT_VERSION;
  renderAccept();
  buildControls();
  refreshUsage();
  renderAll();
}

// ---------- usage meter ----------
async function refreshUsage() {
  try {
    const u = await api.getUsage();
    if (!u || !u.limit) return;
    const left = Math.max(0, u.limit - u.used);
    $("meter").hidden = false;
    $("meterFill").style.width = Math.min(100, (u.used / u.limit) * 100) + "%";
    $("meterText").textContent = `${left} of ${u.limit} images left${u.period ? " " + u.period : ""}`;
    $("meter").classList.toggle("low", left <= Math.max(2, u.limit * 0.1));
  } catch { /* the meter is optional */ }
}

// ---------- controls ----------
function buildControls() {
  radioGroup($("modeGroup"), "mode", MODES, "empty", () => {});
  const showCustom = (k) => { $("customBox").hidden = k !== CUSTOM_STYLE; if (k === CUSTOM_STYLE) $("customStyle").focus(); };
  radioGroup($("styleGroup"), "style", { ...STYLES, [CUSTOM_STYLE]: { label: "Custom style", hint: "Describe your own" } }, "buyer", showCustom);
  $("customStyle").maxLength = CUSTOM_STYLE_MAX;
  const room = $("room"); room.replaceChildren();
  for (const [k, o] of Object.entries(ROOMS)) { const opt = el("option", null, o.label); opt.value = k; room.append(opt); }
  const mirrorHint = () => { $("mirrorHint").hidden = !/bedroom/.test(room.value); };
  room.addEventListener("change", mirrorHint); mirrorHint();
  radioGroup($("compareGroup"), "compare", { slider: "Slider", side: "Side by side" }, "slider", (v) => { $("stage").dataset.view = v; });
  const setLabel = (k) => (v) => { state.label = cleanLabel({ ...state.label, [k]: v }); localStorage.setItem("rs-label", JSON.stringify(state.label)); relabelAll(); renderLabelSummary(); };
  radioGroup($("labelKind"), "lkind", LABEL_KINDS, state.label.kind, setLabel("kind"));
  radioGroup($("labelSize"), "lsize", LABEL_SIZES, state.label.size, setLabel("size"));
  radioGroup($("labelPos"), "lpos", LABEL_POSITIONS, state.label.pos, setLabel("pos"));
  renderLabelSummary();
}
function renderLabelSummary() {
  $("labelPos").hidden = state.label.kind === "bar";
  $("labelSummary").textContent = `${LABEL_KINDS[state.label.kind].toLowerCase()}, ${state.label.size}`;
}

function renderAccept() {
  $("accept").checked = state.accepted;
  $("accept").disabled = state.accepted;
  $("acceptRow").classList.toggle("done", state.accepted);
  updateGo();
}
$("accept").addEventListener("change", async (e) => {
  if (!e.target.checked) return;
  try { await api.acceptTerms(ACCEPT_VERSION); state.accepted = true; say("Thanks. You can stage photos now."); }
  catch (err) { e.target.checked = false; say(err.message, true); }
  renderAccept();
});

function updateGo() {
  const ready = state.accepted && !state.busy;
  const p = current();
  $("go").disabled = !ready || !p;
  $("goAll").hidden = state.photos.length < 2;
  $("goAll").disabled = !ready;
  $("goAll").textContent = `Stage all ${state.photos.length} photos`;
  $("regen").disabled = $("shopBtn").disabled = state.busy;
}

// ---------- adding photos ----------
async function addPhotos(files) {
  const list = [...files];
  if (!list.length) return;
  const room = MAX_PHOTOS - state.photos.length;
  if (room <= 0) return say(`You can add up to ${MAX_PHOTOS} photos per session.`, true);
  if (list.length > room) say(`Only the first ${room} photos were added (up to ${MAX_PHOTOS} per session).`);
  for (const f of list.slice(0, room)) {
    try {
      const img = await reencode(f, 2000, 0.85);
      const p = { id: nextId++, name: f.name, ...img, status: "idle", error: null, results: [], current: -1 };
      state.photos.push(p);
      if (!state.selected) state.selected = p.id;
    } catch (err) { say(`${f.name}: ${err.message}`, true); }
  }
  if (state.photos.length && !$("msg").classList.contains("err")) say(state.accepted ? "Ready. Choose the room and a style." : "Tick the box below to confirm how you'll use the images.");
  renderAll();
}
$("files").addEventListener("change", (e) => { addPhotos(e.target.files); e.target.value = ""; });
for (const [zone, handler] of [["drop", addPhotos], ["refDrop", addRefs]]) {
  const z = $(zone);
  z.addEventListener("dragover", (e) => { e.preventDefault(); z.classList.add("over"); });
  z.addEventListener("dragleave", () => z.classList.remove("over"));
  z.addEventListener("drop", (e) => { e.preventDefault(); z.classList.remove("over"); handler(e.dataTransfer.files); });
}

// ---------- own furniture ----------
async function addRefs(files) {
  for (const f of [...files]) {
    if (state.refs.length >= MAX_REFS) { say(`Use up to ${MAX_REFS} furniture photos.`, true); break; }
    try { state.refs.push({ id: nextId++, name: f.name, ...(await reencode(f, 1024, 0.85)) }); }
    catch (err) { say(`${f.name}: ${err.message}`, true); }
  }
  renderRefs();
}
$("refFiles").addEventListener("change", (e) => { addRefs(e.target.files); e.target.value = ""; });
function renderRefs() {
  const ul = $("refList"); ul.replaceChildren();
  for (const r of state.refs) {
    const li = el("li"); const img = el("img"); img.src = r.url; img.alt = `Product photo: ${r.name}`;
    const b = el("button", null, "×"); b.type = "button"; b.setAttribute("aria-label", `Remove ${r.name}`);
    b.addEventListener("click", () => { state.refs = state.refs.filter((x) => x.id !== r.id); renderRefs(); });
    li.append(img, b); ul.append(li);
  }
  $("ownBox").querySelector(".opt").textContent = state.refs.length ? `${state.refs.length} added` : "optional";
}

// ---------- staging ----------
let timer = null;
function busy(on, text = "") {
  state.busy = on; $("busy").hidden = !on;
  clearInterval(timer);
  if (on) {
    const t0 = Date.now();
    const tick = () => { $("busyText").textContent = `${text} ${Math.round((Date.now() - t0) / 1000)}s`; };
    tick(); timer = setInterval(tick, 1000);
  }
  updateGo();
}

async function stagePhoto(p, s, refs, progress = "") {
  p.status = "working"; p.error = null; renderGallery();
  if (p.id === state.selected) busy(true, `${progress}Staging… usually 15–40 seconds.`);
  try {
    const res = await api.stage({ image: p.image, mime: p.mime, ...s, ...(refs.length ? { refs: refs.map((r) => ({ image: r.image, mime: r.mime })) } : {}) });
    const raw = `data:${res.mime};base64,${res.image}`;
    const r = { id: nextId++, ...s, refs: refs.length, raw, image: res.image, mime: res.mime, labelled: await burnLabel(raw, labelFor(s.mode), state.label) };
    p.results.push(r); p.current = p.results.length - 1; p.status = "done";
    return true;
  } catch (err) {
    p.status = "error"; p.error = err.message;
    if (err.status === 401) { location.reload(); }
    return err;
  } finally {
    if (p.id === state.selected) busy(false);
    renderAll();
  }
}

$("controls").addEventListener("submit", async (e) => {
  e.preventDefault();
  const p = current(); if (!p || state.busy) return;
  if (!state.accepted) return say("Tick the box to confirm how you'll use the images.", true);
  const s = settings(), bad = customError(s);
  if (bad) { say(bad, true); $("customStyle").focus(); return; }
  const out = await stagePhoto(p, s, state.refs);
  say(out === true ? "Done. Drag the slider to compare." : out.message, out !== true);
  refreshUsage();
});

$("goAll").addEventListener("click", async () => {
  if (state.busy || !state.accepted) return;
  const s = settings(), refs = [...state.refs], todo = [...state.photos];
  const bad = customError(s);
  if (bad) { say(bad, true); $("customStyle").focus(); return; }
  let ok = 0;
  for (let i = 0; i < todo.length; i++) {
    state.selected = todo[i].id; renderAll();
    say(`Staging photo ${i + 1} of ${todo.length}…`);
    const out = await stagePhoto(todo[i], s, refs, `Photo ${i + 1} of ${todo.length}. `);
    if (out === true) ok++;
    else if (out.status === 402 || out.status === 429) { say(out.message, true); break; }
  }
  if (ok === todo.length) say(`Done. All ${ok} photos staged.`);
  else if (!$("msg").classList.contains("err")) say(`${ok} of ${todo.length} staged. Photos with a red dot didn't work; select one to try again.`, true);
  refreshUsage();
});

$("regen").addEventListener("click", async () => {
  const p = current(), r = result(p); if (!p || !r || state.busy) return;
  const out = await stagePhoto(p, { mode: r.mode, room: r.room, style: r.style, ...(r.customStyle ? { customStyle: r.customStyle } : {}) }, r.refs ? state.refs.slice(0, r.refs) : []);
  say(out === true ? "New version ready." : out.message, out !== true);
  refreshUsage();
});

$("removePhoto").addEventListener("click", () => {
  const p = current(); if (!p || state.busy) return;
  const i = state.photos.indexOf(p);
  state.photos.splice(i, 1);
  state.selected = state.photos[Math.min(i, state.photos.length - 1)]?.id ?? null;
  $("shop").hidden = true;
  renderAll();
  say(state.photos.length ? "Photo removed." : "Add a photo to start.");
});

async function relabelAll() {
  for (const p of state.photos) for (const r of p.results) r.labelled = await burnLabel(r.raw, labelFor(r.mode), state.label);
  renderViewer();
}

// ---------- downloads (always the labelled image) ----------
function downloadName(p, r) { return safeName(p.name, `${r.style}-${p.results.indexOf(r) + 1}`); }
$("dlAll").addEventListener("click", async () => {
  const all = state.photos.flatMap((p) => p.results.map((r) => [p, r]));
  if (!all.length) return;
  say(`Downloading ${all.length} image${all.length > 1 ? "s" : ""}. Your browser may ask to allow several downloads.`);
  for (const [p, r] of all) {
    const a = el("a"); a.href = r.labelled; a.download = downloadName(p, r); document.body.append(a); a.click(); a.remove();
    await new Promise((ok) => setTimeout(ok, 350));
  }
});

// ---------- shop the look ----------
const money = (p) => new Intl.NumberFormat("en-AU", { style: "currency", currency: /^[A-Z]{3}$/.test(p.currency || "") ? p.currency : "AUD" }).format(p.amount);
$("shopDisclosure").textContent = SHOP_AFFILIATE ? "Ad: some of these links earn us a commission if you buy." : "We don't earn from these links.";
$("shopBtn").addEventListener("click", async () => {
  const p = current(), r = result(p); if (!r || state.busy) return;
  busy(true, "Finding similar items… about a minute.");
  say("Finding similar items from Australian stores…");
  try {
    const j = await api.shop({ image: r.image, mime: r.mime, style: r.style, room: r.room, ...(r.customStyle ? { customStyle: r.customStyle } : {}) });
    const items = j.items || [];
    // Crop each detected piece in the browser (the Worker has no image decoder and a tight CPU budget).
    const boxed = items.filter((it) => Array.isArray(it.box));
    let crops = [];
    if (boxed.length) { try { crops = await cropItems(r.image, r.mime, boxed.map((it) => it.box)); } catch { crops = []; } }
    boxed.forEach((it, i) => { if (crops[i]) it.crop = crops[i]; });
    renderShop({ ...j, items });
    $("shop").hidden = false; $("shop").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
    if (j.imageSearch && crops.length) {
      say("Matching each piece by picture…");
      try {
        const s = await api.similar({ crops: boxed.filter((it) => it.crop).map((it) => ({ id: it.id, image: it.crop.image, mime: it.crop.mime })) });
        const byId = new Map((s.items || []).map((x) => [x.id, x.matches || []]));
        for (const it of items) if (byId.has(it.id)) it.matches = mergeMatches(byId.get(it.id), it.matches, 5);
        renderShop({ ...j, items, checkedAt: s.checkedAt || j.checkedAt });
      } catch { /* picture matching is an extra; the text results stay */ }
    }
    const found = items.filter((it) => (it.matches || []).length).length;
    const n = `Found ${items.length} piece${items.length === 1 ? "" : "s"}`;
    say(j.searched === false ? `${n}. The store search didn't run, so there are no checked links yet.` : `${n}, ${found} with checked links.`);
  } catch (err) { say(err.message, true); }
  finally { busy(false); }
});
function renderShop(j) {
  const list = $("shopList"); list.replaceChildren();
  let total = 0, priced = 0;
  const items = j.items || [];
  for (const it of items) {
    const box = el("div", "piece");
    const head = el("div", "piece-head");
    if (it.crop?.canvas) { const c = it.crop.canvas; c.className = "crop"; c.setAttribute("role", "img"); c.setAttribute("aria-label", `${it.piece} in the staged photo`); head.append(c); }
    const words = el("div"); words.append(el("h3", null, it.piece), el("p", "look", it.look)); head.append(words);
    box.append(head);
    let shown = 0;
    (it.matches || []).forEach((m) => {
      let href; try { href = new URL(m.url); } catch { return; }
      if (href.protocol !== "https:") return;
      const row = el("div", "match"), left = el("span", "match-text");
      if (m.verified && typeof m.image === "string" && m.image.startsWith("https://")) {
        // Through our own proxy: the page's CSP only allows pictures from this site.
        const img = el("img", "pimg"); img.alt = ""; img.loading = "lazy"; img.decoding = "async";
        img.src = "/api/img?u=" + encodeURIComponent(m.image);
        img.addEventListener("error", () => img.remove(), { once: true });
        row.append(img);
      }
      const a = el("a", null, m.name); a.href = href.href; a.target = "_blank"; a.rel = "noopener noreferrer";
      left.append(el("span", "sim", "Similar item"), document.createTextNode(" "), a, document.createTextNode(" "), el("span", "store", m.store));
      if (!m.verified) left.append(el("span", "unver", "Found by Google search · check price on site"));
      const ok = m.verified && m.price && Number(m.price.amount) > 0;
      row.append(left, ok ? el("span", "price", money(m.price)) : el("span", "price na", m.verified ? "See price on site" : ""));
      box.append(row);
      if (shown === 0 && ok) { total += Number(m.price.amount); priced++; }
      shown++;
    });
    if (!shown) box.append(el("p", "hint", "No checked match yet."));
    list.append(box);
  }
  if (!items.length) list.append(el("p", "hint", "No matching items this time. Try again."));
  if (j.searched === false) list.append(el("p", "hint", "The store search didn't run this time, so there are no checked links yet. Try again in a minute."));
  else if (priced) list.append(el("p", "total", `About ${money({ amount: total })} for the first pick of ${priced} piece${priced > 1 ? "s" : ""} with a listed price.`));
  if (j.checkedAt) list.append(el("p", "hint", `Prices checked ${new Date(j.checkedAt).toLocaleString("en-AU")}. Items are similar, not the exact pieces in the picture.`));
}

// ---------- rendering ----------
function renderAll() { renderGallery(); renderViewer(); updateGo(); }

function renderGallery() {
  const ul = $("gallery"); ul.replaceChildren();
  state.photos.forEach((p, i) => {
    const li = el("li"), b = el("button"); b.type = "button";
    b.setAttribute("aria-current", String(p.id === state.selected));
    const statusText = { idle: "not staged yet", working: "staging", done: "staged", error: "didn't work" }[p.status];
    b.setAttribute("aria-label", `Photo ${i + 1}, ${p.name}, ${statusText}`);
    const img = el("img"); img.src = (result(p)?.labelled) || p.url; img.alt = "";
    const dot = el("span", "dot"); dot.dataset.s = p.status;
    b.append(img, dot);
    b.addEventListener("click", () => { state.selected = p.id; $("shop").hidden = true; renderAll(); });
    li.append(b); ul.append(li);
  });
}

function renderViewer() {
  const p = current(), r = result(p);
  $("empty").hidden = !!p;
  document.querySelector(".pane.before").hidden = !p;
  document.querySelector(".pane.after").hidden = !r;
  $("slider").hidden = $("handle").hidden = !r || $("stage").dataset.view !== "slider";
  $("actions").hidden = !r;
  if (!p) { $("caption").textContent = ""; $("variants").replaceChildren(); return; }
  $("beforeImg").src = p.url; $("beforeImg").alt = `Original photo: ${p.name}`;
  if (r) {
    $("afterImg").src = r.labelled;
    $("afterImg").alt = `${ROOMS[r.room]?.label || r.room} virtually staged in ${styleName(r)} style`;
    $("dl").href = r.labelled; $("dl").download = downloadName(p, r);
    $("caption").textContent = `${styleName(r)} · ${ROOMS[r.room]?.label}${r.mode === "declutter" ? " · furniture replaced" : ""}${r.refs ? ` · ${r.refs} own piece${r.refs > 1 ? "s" : ""}` : ""}`;
  } else {
    $("caption").textContent = p.status === "error" ? p.error : "Not staged yet";
  }
  const vu = $("variants"); vu.replaceChildren();
  if (p.results.length > 1) {
    p.results.forEach((x, i) => {
      const li = el("li"), b = el("button"); b.type = "button";
      b.setAttribute("aria-current", String(i === p.current));
      const img = el("img"); img.src = x.labelled; img.alt = "";
      b.append(img, document.createTextNode(`${i + 1}. ${styleName(x)}`));
      b.addEventListener("click", () => { p.current = i; $("shop").hidden = true; renderViewer(); });
      li.append(b); vu.append(li);
    });
  }
}

// compare slider: the range input covers the stage, so it works with a mouse, touch and the keyboard
$("slider").addEventListener("input", (e) => $("stage").style.setProperty("--x", e.target.value + "%"));
document.addEventListener("change", (e) => { if (e.target.name === "compare") renderViewer(); });

boot();
