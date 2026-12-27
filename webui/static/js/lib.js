// Shared helpers: API client, formatting, icons, toasts, modal dialogs, context menu.
import { html, render, useState, useEffect, useRef, useMemo, useCallback } from "../vendor/htm-preact-standalone.mjs";
export { html, render, useState, useEffect, useRef, useMemo, useCallback };

// ------------------------------------------------------------------ API ---
export class ApiError extends Error {}
let onAuthLost = () => {};
export function setAuthLostHandler(fn) { onAuthLost = fn; }

async function post(url, body) {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-JDW": "1" },
    body: JSON.stringify(body), credentials: "same-origin" });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && url !== "/api/login") { onAuthLost(); throw new ApiError("login required"); }
  if (!r.ok) throw new ApiError(j.error || ("HTTP " + r.status));
  return j;
}
/** Call a JDownloader API method, e.g. api("/downloadsV2/setEnabled", true, [1,2], []) */
export async function api(path, ...params) { return (await post("/api/call", { path, params })).data; }
/** Several calls in one round trip. Returns array of data (or undefined for failed calls). */
export async function batch(calls) {
  const res = await post("/api/batch", { calls: calls.map(([path, ...params]) => ({ path, params })) });
  return res.map(r => r && "data" in r ? r.data : undefined);
}
/** Fshare website-link helper endpoints: status | settings | test | add | replace */
export const fsapi = (action, body = {}) => post("/api/fshare/" + action, body);
/** AllDebrid magnet endpoints: status | settings | test | add | replace | cancel | clearHistory */
export const adapi = (action, body = {}) => post("/api/alldebrid/" + action, body);
export const MAGNET_RE = /magnet:\?[^\s<>"']+/gi;
export const login = pw => post("/api/login", { password: pw });
export const logout = () => post("/api/logout", {});
export const session = () => fetch("/api/session", { credentials: "same-origin" }).then(r => r.json());

// ----------------------------------------------------------- formatting ---
export function size(b) {
  if (b == null || b < 0) return "–";
  if (b === 0) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB", "PB"]; let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return (i >= 3 ? b.toFixed(2) : i >= 1 ? b.toFixed(1) : b.toFixed(0)) + " " + u[i];
}
export const speed = b => (b > 0 ? size(b) + "/s" : "");
export function eta(s) {
  if (!(s > 0)) return "";
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), sec = Math.floor(s % 60);
  if (d) return `${d}d ${h}h`; if (h) return `${h}h ${m}m`; if (m) return `${m}m ${sec}s`; return `${sec}s`;
}
export function date(ms) {
  if (!(ms > 0)) return "–";
  return new Date(ms).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
export function duration(ms) { return eta(Math.floor(ms / 1000)) || "0s"; }
export const pct = (a, b) => (b > 0 ? Math.min(100, (100 * a) / b) : 0);
export const favicon = host => (host ? `/api/favicon?host=${encodeURIComponent(host)}` : "");

// --------------------------------------------------------------- icons ---
const P = {
  play: "M7 4.5v15l12-7.5z", pause: "M7 4h4v16H7zM13 4h4v16h-4z", stop: "M6 6h12v12H6z",
  plus: "M12 5v14M5 12h14", more: "M5 12h.01M12 12h.01M19 12h.01", chev: "M9 6l6 6-6 6",
  x: "M6 6l12 12M18 6L6 18", refresh: "M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5", trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
  check: "M5 12l5 5 9-10", search: "M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM20 20l-4-4", gauge: "M12 14l4-5M4 18a9 9 0 1 1 16 0",
  crown: "M3 8l4 4 5-7 5 7 4-4-2 11H5z", wifi: "M2 9a15 15 0 0 1 20 0M5 13a10 10 0 0 1 14 0M8.5 16.5a5 5 0 0 1 7 0M12 20h.01",
  flag: "M5 21V4h11l-2 4 2 4H5", folder: "M3 6h6l2 2h10v11H3z", key: "M15 7a4 4 0 1 1-3.9 5H3v3h3v-3", link: "M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1",
  bell: "M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4", user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  info: "M12 8h.01M11 12h1v5h1M12 22a10 10 0 1 1 0-20 10 10 0 0 1 0 20z", download: "M12 4v12m0 0-5-5m5 5 5-5M5 20h14",
  upload: "M12 20V8m0 0-5 5m5-5 5 5M5 4h14", copy: "M9 9h11v11H9zM5 15H4V4h11v1", edit: "M4 20h4L19 9l-4-4L4 16zM14 6l4 4",
  power: "M12 3v9M6.3 6.3a8 8 0 1 0 11.4 0", logout: "M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10", eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  layers: "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5", broom: "M14 4l6 6M4 20l6-1 8-8-5-5-8 8z", sun: "M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4",
};
export const Icon = ({ n, cls = "ico" }) => html`<svg class=${cls} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d=${P[n] || ""} fill=${n === "play" || n === "pause" || n === "stop" ? "currentColor" : "none"} stroke=${n === "play" || n === "pause" || n === "stop" ? "none" : "currentColor"} /></svg>`;

// -------------------------------------------------------------- toasts ---
let pushToast = null;
export function toast(msg, kind = "") { if (pushToast) pushToast(msg, kind); }
export function errToast(e) { toast(e && e.message ? e.message : String(e), "err"); }
export function Toasts() {
  const [list, setList] = useState([]);
  useEffect(() => {
    pushToast = (msg, kind) => {
      const id = Math.random();
      setList(l => [...l.slice(-4), { id, msg, kind }]);
      setTimeout(() => setList(l => l.filter(t => t.id !== id)), kind === "err" ? 6000 : 3000);
    };
  }, []);
  return html`<div class="toasts">${list.map(t => html`<div class="toast ${t.kind}" key=${t.id}>${t.msg}</div>`)}</div>`;
}

// ------------------------------------------------------------- modals ---
let pushModal = null;
/** Show a modal; render(close) returns content. Resolves with the value passed to close(). */
export function openModal(renderFn, opts = {}) {
  return new Promise(resolve => pushModal({ renderFn, opts, resolve }));
}
export function ModalHost() {
  const [stack, setStack] = useState([]);
  useEffect(() => { pushModal = m => setStack(s => [...s, { ...m, id: Math.random() }]); }, []);
  useEffect(() => {
    const onKey = e => { if (e.key === "Escape" && stack.length) close(stack[stack.length - 1], undefined); };
    window.addEventListener("keydown", onKey); return () => window.removeEventListener("keydown", onKey);
  });
  const close = (m, v) => { setStack(s => s.filter(x => x !== m)); m.resolve(v); };
  return stack.map(m => html`<div class="overlay" key=${m.id} onMouseDown=${e => { if (e.target === e.currentTarget && !m.opts.sticky) close(m, undefined); }}>
    <div class="modal ${m.opts.wide ? "wide" : ""}" role="dialog"><${ModalBody} key=${m.id} fn=${m.renderFn} close=${v => close(m, v)} /></div></div>`);
}
// Each dialog is its own component: hooks in a render function get fresh state every time the dialog opens
// (called directly from ModalHost they would share ModalHost's hook slots and keep stale state between openings).
const ModalBody = ({ fn, close }) => fn(close);
export const ModalHead = ({ title, close }) => html`<header>${title}<button class="btn icon x" title="Close" onClick=${() => close()}><${Icon} n="x" /></button></header>`;

export function confirmBox(title, message, okLabel = "OK", danger = false) {
  return openModal(close => html`<${ModalHead} title=${title} close=${close} />
    <div class="mb">${message}</div>
    <footer><button class="btn" onClick=${() => close(false)}>Cancel</button>
      <button class="btn ${danger ? "danger" : "pri"}" onClick=${() => close(true)} autofocus>${okLabel}</button></footer>`);
}
export function promptBox(title, label, value = "", okLabel = "Save", hint = "") {
  return openModal(close => {
    const ref = useRef();
    useEffect(() => { ref.current && (ref.current.focus(), ref.current.select()); }, []);
    const submit = e => { e.preventDefault(); close(ref.current.value); };
    return html`<form onSubmit=${submit}><${ModalHead} title=${title} close=${close} />
      <div class="mb"><div class="field"><label>${label}</label><input type="text" ref=${ref} value=${value} />
      ${hint && html`<div class="hint">${hint}</div>`}</div></div>
      <footer><button type="button" class="btn" onClick=${() => close(undefined)}>Cancel</button><button class="btn pri">${okLabel}</button></footer></form>`;
  });
}

// --------------------------------------------------------- context menu ---
let pushMenu = null;
/** items: [{label, icon, onClick, danger, disabled} | "-" | {header} | {chips:[{label,onClick}]}] */
export function openMenu(x, y, items) { pushMenu && pushMenu({ x, y, items }); }
export function MenuHost() {
  const [m, setM] = useState(null);
  const ref = useRef();
  useEffect(() => { pushMenu = setM; }, []);
  useEffect(() => {
    if (!m) return;
    const off = e => { if (!ref.current || !ref.current.contains(e.target)) setM(null); };
    const key = e => e.key === "Escape" && setM(null);
    setTimeout(() => { window.addEventListener("mousedown", off); window.addEventListener("touchstart", off); }, 0);
    window.addEventListener("keydown", key); window.addEventListener("resize", () => setM(null), { once: true });
    return () => { window.removeEventListener("mousedown", off); window.removeEventListener("touchstart", off); window.removeEventListener("keydown", key); };
  }, [m]);
  useEffect(() => {  // keep inside the viewport
    if (!m || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    let x = m.x, y = m.y;
    if (x + r.width > innerWidth - 8) x = Math.max(8, innerWidth - r.width - 8);
    if (y + r.height > innerHeight - 8) y = Math.max(8, innerHeight - r.height - 8);
    ref.current.style.left = x + "px"; ref.current.style.top = y + "px";
  }, [m]);
  if (!m) return null;
  const run = it => { setM(null); it.onClick && it.onClick(); };
  return html`<div class="menu" ref=${ref} style=${{ left: m.x + "px", top: m.y + "px" }} role="menu">
    ${m.items.filter(Boolean).map((it, i) => it === "-" ? html`<hr key=${i} />`
      : it.header ? html`<div class="mh" key=${i}>${it.header}</div>`
      : it.chips ? html`<div class="chips" key=${i}>${it.chips.map(c => html`<button class="btn sm ${c.on ? "on" : ""}" onClick=${() => run(c)}>${c.label}</button>`)}</div>`
      : html`<button key=${i} class="mi ${it.danger ? "danger" : ""}" disabled=${it.disabled} onClick=${() => run(it)}>
          ${it.icon ? html`<${Icon} n=${it.icon} />` : html`<span style="width:16px" />`}${it.label}</button>`)}
  </div>`;
}

// ------------------------------------------------------------- misc ---
export const Switch = ({ checked, onChange, disabled }) => html`<label class="switch"><input type="checkbox" checked=${!!checked} disabled=${disabled}
  onChange=${e => onChange(e.target.checked)} /><span /></label>`;

export function usePoll(fn, ms, deps = []) {
  useEffect(() => {
    let alive = true, t;
    const tick = async () => {
      if (!alive) return;
      if (document.visibilityState === "visible") { try { await fn(); } catch (e) { /* shown by caller */ } }
      if (alive) t = setTimeout(tick, ms);
    };
    tick();
    return () => { alive = false; clearTimeout(t); };
  }, deps);
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast("Copied to clipboard", "ok"); }
  catch {
    const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); toast("Copied to clipboard", "ok"); } catch { toast("Copy failed", "err"); }
    ta.remove();
  }
}
export const PRIORITIES = ["HIGHEST", "HIGHER", "HIGH", "DEFAULT", "LOW", "LOWER", "LOWEST"];
export const prioLabel = p => (p && p !== "DEFAULT" ? p.charAt(0) + p.slice(1).toLowerCase() : "");
