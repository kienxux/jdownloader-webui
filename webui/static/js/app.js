// App shell: login, top bar with global controls, navigation.
import { html, render, useState, useEffect, api, fsapi, usePoll, Icon, Toasts, ModalHost, MenuHost, openMenu, openModal, ModalHead,
  toast, errToast, promptBox, session, login, setAuthLostHandler, speed, size } from "./lib.js";
import { Downloads } from "./downloads.js";
import { Linkgrabber, addLinksDialog } from "./linkgrabber.js";
import { Accounts } from "./accounts.js";
import { Settings, fshareCaptchaDialog } from "./settings.js";
import { System, usePrompts } from "./system.js";

const VIEWS = [["downloads", "Downloads", "download"], ["linkgrabber", "Link grabber", "link"], ["accounts", "Accounts", "user"],
  ["settings", "Settings", "gear"], ["system", "System", "info"]];

function Login({ onDone }) {
  const [pw, setPw] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  const submit = async e => {
    e.preventDefault(); setBusy(true); setErr("");
    try { await login(pw); onDone(); } catch (x) { setErr(x.message); setBusy(false); }
  };
  return html`<div class="login"><form class="modal" onSubmit=${submit}>
    <header><img src="icon.svg" width="24" height="24" style="margin-right:8px" />JDownloader</header>
    <div class="mb"><div class="field"><label>Password</label><input type="password" autofocus value=${pw} onInput=${e => setPw(e.target.value)} /></div>
      ${err ? html`<div class="bad small">${err}</div>` : null}</div>
    <footer><button class="btn pri" disabled=${busy || !pw}>Log in</button></footer></form></div>`;
}

// Fshare website-link worker: shows progress, last errors; click for the log.
function FshareBadge() {
  const [st, setSt] = useState(null);
  const [seen, setSeen] = useState(() => Number(localStorage.getItem("jdw.fs.seen") || 0));
  usePoll(async () => { try { setSt(await fsapi("status")); } catch { setSt(null); } }, 3000);
  if (!st || !st.configured) return null;
  const errs = st.events.filter(e => e.kind === "error" && e.ts > seen);
  if (st.needsLogin) return html`<button class="btn sm" style="border-color:var(--warn)" title="Fshare needs a login (captcha)"
    onClick=${() => fshareCaptchaDialog()}><${Icon} n="key" />${st.needsOtp ? "Fshare: enter e-mail code" : "Fshare: log in"}${st.queued ? ` (${st.queued} waiting)` : ""}</button>`;
  if (!st.queued && !errs.length && !st.blockedUntil) return null;
  const show = () => {
    const now = Date.now(); setSeen(now); localStorage.setItem("jdw.fs.seen", String(now));
    openModal(close => html`<${ModalHead} title="Fshare website links" close=${close} />
      <div class="mb">${st.queued ? html`<p>Working on <b>${st.current || "…"}</b> – ${st.queued} left</p>` : null}
        ${st.blockedUntil ? html`<p class="bad">Fshare blocked requests – paused until ${new Date(st.blockedUntil).toLocaleTimeString()}</p>` : null}
        ${st.events.slice().reverse().map(e => html`<div class="small ${e.kind === "error" ? "bad" : e.kind === "ok" ? "" : "mute"}">
          ${new Date(e.ts).toLocaleTimeString()} · ${e.msg}</div>`)}</div>`, { wide: true });
  };
  return html`<button class="btn sm" style=${errs.length || st.blockedUntil ? "border-color:var(--bad)" : "border-color:var(--acc)"} onClick=${show}
    title="Fshare website links">${st.queued ? html`<${Icon} n="refresh" />Fshare: ${st.queued} left` : html`<${Icon} n="info" />Fshare: ${errs.length || 1} problem(s)`}</button>`;
}

function Toolbar({ st, refresh }) {
  const t = async (path, msg) => { try { await api(path); msg && toast(msg, "ok"); refresh(); } catch (e) { errToast(e); } };
  const running = st?.state === "RUNNING_STATE" || st?.running;
  const paused = !!st?.pause;
  const limitMenu = e => {
    const r = e.currentTarget.getBoundingClientRect();
    const setLimit = async kb => {
      try {
        await api("/config/set", "org.jdownloader.settings.GeneralSettings", null, "DownloadSpeedLimit", Math.round(kb * 1024));
        await api("/config/set", "org.jdownloader.settings.GeneralSettings", null, "DownloadSpeedLimitEnabled", true);
        toast(`Speed limit ${size(kb * 1024)}/s`, "ok"); refresh();
      } catch (x) { errToast(x); }
    };
    openMenu(r.left, r.bottom + 4, [
      { header: "Speed limit" },
      { label: st?.limit ? "Turn limit off" : "Turn limit on" + (st?.limitspeed ? ` (${size(st.limitspeed)}/s)` : ""), icon: "gauge",
        onClick: () => t("/toolbar/toggleDownloadSpeedLimit") },
      { chips: [512, 1024, 2048, 5120, 10240, 20480, 51200].map(kb => ({ label: size(kb * 1024) + "/s", on: st?.limit && st?.limitspeed === kb * 1024, onClick: () => setLimit(kb) })) },
      { label: "Custom…", icon: "edit", onClick: async () => { const v = await promptBox("Speed limit", "KB/s", st?.limitspeed ? Math.round(st.limitspeed / 1024) : 1024);
        if (v && Number(v) > 0) setLimit(Number(v)); } },
    ]);
  };
  return html`<div class="ctl">
    <div class="seg">
      <button class="btn ${running && !paused ? "on" : ""}" title="Start downloads" onClick=${() => t("/downloadcontroller/start")}><${Icon} n="play" /><span class="hide-sm">Start</span></button>
      <button class="btn ${paused ? "on" : ""}" title="Pause / resume" onClick=${() => t("/toolbar/togglePauseDownloads")}><${Icon} n="pause" /><span class="hide-sm">Pause</span></button>
      <button class="btn" title="Stop downloads" onClick=${() => t("/downloadcontroller/stop")}><${Icon} n="stop" /><span class="hide-sm">Stop</span></button>
    </div>
    <button class="btn ${st?.stopafter ? "on" : ""}" title="Stop after the current downloads" onClick=${() => t("/toolbar/toggleStopAfterCurrentDownload")}><${Icon} n="flag" /><span class="hide-md">Stop after current</span></button>
    <button class="btn ${st?.limit ? "on" : ""}" title="Speed limit" onClick=${limitMenu}><${Icon} n="gauge" /><span class="hide-md">${st?.limit ? size(st.limitspeed) + "/s" : "Speed limit"}</span></button>
    <button class="btn ${st?.premium ? "on" : ""}" title="Use premium accounts" onClick=${() => t("/toolbar/togglePremium")}><${Icon} n="crown" /><span class="hide-md">Premium</span></button>
    <button class="btn ${st?.reconnect ? "on" : ""}" title="Automatic reconnect" onClick=${() => t("/toolbar/toggleAutomaticReconnect")}><${Icon} n="wifi" /><span class="hide-md">Auto reconnect</span></button>
    <span class="spacer" />
    <${FshareBadge} />
    <button class="btn pri" onClick=${() => addLinksDialog()}><${Icon} n="plus" />Add links</button>
  </div>`;
}

function Shell({ sess }) {
  const [view, setView] = useState(() => (location.hash.slice(1) || localStorage.getItem("jdw.view") || "downloads"));
  const [st, setSt] = useState(null);
  const [lgCount, setLgCount] = useState(0);
  const [down, setDown] = useState(false);
  const prompts = usePrompts();
  const loadStatus = async () => {
    try { setSt(await api("/toolbar/getStatus")); setDown(false); } catch (e) { setDown(e.message); }
  };
  usePoll(loadStatus, 2000);
  usePoll(async () => setLgCount(((await api("/linkgrabberv2/queryLinks", { maxResults: -1, startAt: 0 })) || []).length), 6000);
  const go = v => { setView(v); localStorage.setItem("jdw.view", v); history.replaceState(null, "", "#" + v); };
  useEffect(() => {
    // paste links anywhere (outside of input fields) -> Add links dialog
    const onPaste = e => {
      if (e.target.closest && e.target.closest("input,textarea,[contenteditable]")) return;
      const text = (e.clipboardData || window.clipboardData).getData("text");
      if (text && /[a-z][a-z0-9+.-]*:\/\//i.test(text)) { e.preventDefault(); addLinksDialog(text); }
    };
    window.addEventListener("paste", onPaste); return () => window.removeEventListener("paste", onPaste);
  }, []);
  useEffect(() => { document.title = st && st.speed > 0 ? `${speed(st.speed)} · JDownloader` : "JDownloader"; }, [st?.speed]);

  return html`
    <div class="top">
      <div class="brand"><img src="icon.svg" alt="" /><span>JDownloader</span></div>
      <nav class="nav">${VIEWS.map(([k, label, icon]) => html`<button class=${view === k ? "on" : ""} onClick=${() => go(k)} title=${label}>
        <span class="hide-sm">${label}</span><span class="show-sm"><${Icon} n=${icon} /></span>
        ${k === "linkgrabber" && lgCount ? html`<span class="badge">${lgCount}</span>` : null}</button>`)}</nav>
      <span class="spacer" />
      ${prompts.count ? html`<button class="btn sm" style="border-color:var(--warn)" title="Captchas / questions waiting" onClick=${prompts.reopen}>
        <${Icon} n="bell" /><span class="badge warn">${prompts.count}</span></button>` : null}
      <div class="speedo"><b>${down ? "offline" : speed(st?.speed) || "0 B/s"}</b>
        <span>${down ? "JDownloader not reachable" : st ? (st.state || "").replace("_STATE", "").toLowerCase() + (st.pause ? " · paused" : "") : "…"}</span></div>
    </div>
    <${Toolbar} st=${st} refresh=${loadStatus} />
    ${down ? html`<div class="ctl" style="background:color-mix(in srgb,var(--bad) 12%,var(--panel));color:var(--bad)">${down}</div>` : null}
    <main>
      ${view === "downloads" ? html`<${Downloads} onAddLinks=${() => addLinksDialog()} />`
        : view === "linkgrabber" ? html`<${Linkgrabber} onCount=${setLgCount} />`
        : view === "accounts" ? html`<${Accounts} />`
        : view === "settings" ? html`<${Settings} />`
        : html`<${System} authRequired=${sess.authRequired} version=${sess.version} />`}
    </main>`;
}

function App() {
  const [sess, setSess] = useState(null);
  const check = () => session().then(setSess).catch(() => setSess({ error: true }));
  useEffect(() => { check(); setAuthLostHandler(() => setSess(s => ({ ...s, authenticated: false }))); }, []);
  let body;
  if (!sess) body = html`<div class="boot">Loading…</div>`;
  else if (sess.error) body = html`<div class="boot">Cannot reach the web UI backend.</div>`;
  else if (sess.authRequired && !sess.authenticated) body = html`<${Login} onDone=${check} />`;
  else body = html`<${Shell} sess=${sess} />`;
  return html`${body}<${ModalHost} /><${MenuHost} /><${Toasts} />`;
}

render(html`<${App} />`, document.getElementById("app"));
