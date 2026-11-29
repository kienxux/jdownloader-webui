// Package/link tree used by the Downloads and Link grabber views.
import { html, useRef, Icon, size, speed, eta, pct, favicon, prioLabel } from "./lib.js";

const COLS = {
  dl: "24px minmax(200px,1fr) 90px minmax(150px,220px) 90px 80px 32px",
  lg: "24px minmax(200px,1fr) 150px 90px 110px 32px",
};

/** key helpers: selection keys are "p<uuid>" for packages, "l<uuid>" for links */
export const pk = u => "p" + u, lk = u => "l" + u;
export function selectionIds(sel) {
  const linkIds = [], packageIds = [];
  for (const k of sel) (k[0] === "p" ? packageIds : linkIds).push(Number(k.slice(1)));
  return { linkIds, packageIds };
}

function linkState(l, kind) {
  if (kind === "lg") {
    const a = l.availability;
    return { cls: a === "ONLINE" ? "ok" : a === "OFFLINE" ? "bad" : a === "TEMP_UNKNOWN" ? "warn" : "", text: a ? a.replace("_", " ").toLowerCase() : "" };
  }
  const k = l.statusIconKey || "", s = l.status || "";
  if (l.finished) return { cls: "ok", text: s || "Finished" };
  if (/error|false|failed|offline/i.test(k) || /error|fail|offline|not found/i.test(s)) return { cls: "bad", text: s || "Error" };
  if (l.skipped) return { cls: "warn", text: s || "Skipped" };
  if (l.running) return { cls: "", text: s || "Downloading" };
  if (!l.enabled) return { cls: "", text: "Disabled" };
  return { cls: /wait|retry/i.test(s) ? "warn" : "", text: s || (l.bytesLoaded > 0 ? "Paused" : "Queued") };
}

export function Tree({ kind, pkgs, links, sel, setSel, expanded, toggle, onMenu, filter }) {
  const anchor = useRef(null);
  const byPkg = {};
  for (const l of links) (byPkg[l.packageUUID] ||= []).push(l);

  // build visible rows in JD order
  const rows = [];
  for (const p of pkgs) {
    let ls = byPkg[p.uuid] || [];
    if (filter) ls = ls.filter(filter.link);
    const pkgMatch = filter && filter.pkg ? filter.pkg(p) : false;
    if (filter && !ls.length && !pkgMatch) continue;
    if (filter && pkgMatch && !ls.length) ls = byPkg[p.uuid] || [];
    rows.push({ t: "p", o: p, n: ls.length });
    if (expanded.has(p.uuid) || (filter && filter.expand)) for (const l of ls) rows.push({ t: "l", o: l });
  }
  const order = rows.map(r => (r.t === "p" ? pk(r.o.uuid) : lk(r.o.uuid)));

  const click = (e, key) => {
    if (e.target.closest("button,input,a")) return;
    const s = new Set(sel);
    if (e.shiftKey && anchor.current && order.includes(anchor.current)) {
      const [a, b] = [order.indexOf(anchor.current), order.indexOf(key)].sort((x, y) => x - y);
      if (!(e.ctrlKey || e.metaKey)) s.clear();
      for (let i = a; i <= b; i++) s.add(order[i]);
    } else if (e.ctrlKey || e.metaKey) { s.has(key) ? s.delete(key) : s.add(key); anchor.current = key; }
    else { s.clear(); s.add(key); anchor.current = key; }
    setSel(s);
  };
  const check = (key, on) => { const s = new Set(sel); on ? s.add(key) : s.delete(key); anchor.current = key; setSel(s); };
  const ctx = (e, key) => {
    e.preventDefault();
    if (!sel.has(key)) { setSel(new Set([key])); anchor.current = key; }
    onMenu(e.clientX, e.clientY, sel.has(key) ? sel : new Set([key]));
  };
  const more = (e, key) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    const s = sel.has(key) ? sel : new Set([key]);
    if (!sel.has(key)) setSel(s);
    onMenu(r.left - 200, r.bottom + 4, s);
  };
  const allOn = order.length > 0 && order.every(k => sel.has(k));

  return html`<div class="list" style=${{ "--cols": COLS[kind] }}>
    <div class="lhead">
      <input type="checkbox" title="Select all" checked=${allOn} onChange=${e => setSel(e.target.checked ? new Set(order) : new Set())} />
      <div>Name</div>
      ${kind === "dl"
        ? html`<div class="num">Size</div><div>Progress</div><div class="num">Speed</div><div class="num">ETA</div>`
        : html`<div>Host</div><div class="num">Size</div><div>Status</div>`}
      <div />
    </div>
    ${rows.map(r => r.t === "p" ? PkgRow(r, kind, sel, expanded, toggle, click, check, ctx, more)
                                : LinkRow(r.o, kind, sel, click, check, ctx, more))}
  </div>`;
}

function PkgRow(r, kind, sel, expanded, toggle, click, check, ctx, more) {
  const p = r.o, key = pk(p.uuid), open = expanded.has(p.uuid);
  const done = kind === "dl" && p.finished, pc = pct(p.bytesLoaded, p.bytesTotal);
  const hosts = (p.hosts || []).slice(0, 3);
  const sub = kind === "dl"
    ? `${p.childCount ?? r.n} file${(p.childCount ?? r.n) === 1 ? "" : "s"}${p.saveTo ? " · " + p.saveTo : ""}`
    : `${p.childCount ?? r.n} file${(p.childCount ?? r.n) === 1 ? "" : "s"}${p.saveTo ? " · " + p.saveTo : ""}`;
  return html`<div key=${key} class="row pkg ${sel.has(key) ? "sel" : ""} ${p.enabled === false ? "dis" : ""}"
      onClick=${e => click(e, key)} onDblClick=${() => toggle(p.uuid)} onContextMenu=${e => ctx(e, key)}>
    <div class="c-chk"><input type="checkbox" checked=${sel.has(key)} onChange=${e => check(key, e.target.checked)} /></div>
    <div class="c-nm nm">
      <button class="chev ${open ? "open" : ""}" onClick=${() => toggle(p.uuid)} title=${open ? "Collapse" : "Expand"}><${Icon} n="chev" /></button>
      ${hosts.length ? html`<img class="fav" src=${favicon(hosts[0])} alt="" loading="lazy" />` : null}
      <div style="min-width:0"><div class="t" title=${p.name}>${p.name}</div>
        <div class="st" title=${sub}>${sub}${prioLabel(p.priority) ? " · " + prioLabel(p.priority) : ""}${p.status ? " · " + p.status : ""}</div></div>
    </div>
    ${kind === "dl" ? html`
      <div class="c-x num">${size(p.bytesTotal)}</div>
      <div class="c-prog prog"><div class="bar ${done ? "done" : ""}"><i style=${{ width: pc.toFixed(1) + "%" }} /></div>
        <small>${size(p.bytesLoaded)} / ${size(p.bytesTotal)} · ${pc.toFixed(1)}%${p.speed > 0 ? " · " + speed(p.speed) : ""}</small></div>
      <div class="c-x num">${speed(p.speed)}</div>
      <div class="c-x num mute">${eta(p.eta)}</div>`
    : html`
      <div class="c-x st">${(p.hosts || []).join(", ")}</div>
      <div class="c-x num">${size(p.bytesTotal)}</div>
      <div class="c-x st">${p.offlineCount ? html`<span class="pill bad">${p.offlineCount} offline</span>` : p.onlineCount ? html`<span class="pill ok">${p.onlineCount} online</span>` : ""}</div>`}
    <div class="c-more"><button class="more" title="Actions" onClick=${e => more(e, key)}><${Icon} n="more" /></button></div>
  </div>`;
}

function LinkRow(l, kind, sel, click, check, ctx, more) {
  const key = lk(l.uuid), st = linkState(l, kind), pc = pct(l.bytesLoaded, l.bytesTotal);
  return html`<div key=${key} class="row child ${sel.has(key) ? "sel" : ""} ${l.enabled === false ? "dis" : ""}"
      onClick=${e => click(e, key)} onContextMenu=${e => ctx(e, key)}>
    <div class="c-chk"><input type="checkbox" checked=${sel.has(key)} onChange=${e => check(key, e.target.checked)} /></div>
    <div class="c-nm nm">
      ${l.host ? html`<img class="fav" src=${favicon(l.host)} alt="" loading="lazy" title=${l.host} />` : null}
      <div style="min-width:0"><div class="t" title=${l.name}>${l.name}</div>
        <div class="st ${st.cls}" title=${st.text}>${st.text}${prioLabel(l.priority) ? " · " + prioLabel(l.priority) : ""}${l.comment ? " · " + l.comment : ""}</div></div>
    </div>
    ${kind === "dl" ? html`
      <div class="c-x num">${size(l.bytesTotal)}</div>
      <div class="c-prog prog"><div class="bar ${l.finished ? "done" : st.cls === "bad" ? "err" : ""}"><i style=${{ width: pc.toFixed(1) + "%" }} /></div>
        <small>${size(l.bytesLoaded)} / ${size(l.bytesTotal)} · ${pc.toFixed(1)}%${l.speed > 0 ? " · " + speed(l.speed) : ""}${l.eta > 0 ? " · " + eta(l.eta) : ""}</small></div>
      <div class="c-x num">${speed(l.speed)}</div>
      <div class="c-x num mute">${eta(l.eta)}</div>`
    : html`
      <div class="c-x st">${l.host}</div>
      <div class="c-x num">${size(l.bytesTotal)}</div>
      <div class="c-x"><span class="pill ${st.cls}">${st.text || "–"}</span></div>`}
    <div class="c-more"><button class="more" title="Actions" onClick=${e => more(e, key)}><${Icon} n="more" /></button></div>
  </div>`;
}
