// Settings view: curated basic settings, full advanced settings editor, extensions.
import { html, useState, useEffect, useRef, api, fsapi, adapi, Icon, toast, errToast, confirmBox, Switch, size, openModal, ModalHead } from "./lib.js";

/** Fshare asks a "not a robot" sum at login: show it, the user answers, we log in. Resolves with account info or undefined. */
export function fshareCaptchaDialog() {
  return openModal(close => {
    const [mode, setMode] = useState("captcha");   // captcha | otp
    const [img, setImg] = useState(null), [ans, setAns] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(true);
    const ref = useRef();
    const focus = () => setTimeout(() => ref.current && ref.current.focus(), 50);
    const toOtp = msg => { setMode("otp"); setAns(""); setErr(msg || ""); setBusy(false); focus(); };
    const done = async r => { toast("Fshare login OK", "ok"); close(r && !r.error ? r : await fsapi("test").catch(() => undefined)); };
    const load = async () => {
      setBusy(true); setErr("");
      try { const r = await fsapi("captcha");
        if (r.otp) return toOtp();
        if (!r.captcha) return done();
        setMode("captcha"); setImg(r.image); setAns(""); focus(); }
      catch (e) { setErr(e.message); } finally { setBusy(false); }
    };
    useEffect(() => { load(); }, []);
    const submit = async e => {
      e.preventDefault(); setBusy(true); setErr("");
      try {
        const r = mode === "otp" ? await fsapi("otp", { code: ans }) : await fsapi("login", { answer: ans });
        if (r.otp) return toOtp(mode === "otp" ? r.error : "");
        if (r.captcha) { setErr(mode === "otp" ? "Fshare wants a new captcha" : "Wrong answer – here is a new one"); return load(); }
        done(r);
      } catch (x) { setErr(x.message); setBusy(false); }
    };
    return html`<form onSubmit=${submit}><${ModalHead} title=${mode === "otp" ? "Fshare login – code from your e-mail" : "Fshare login – are you human?"} close=${close} />
      <div class="mb">
        ${mode === "otp"
          ? html`<p class="small">Fshare sent a <b>one-time code to your e-mail</b>. Use the code from the <b>newest</b> e-mail – older codes stop working.</p>`
          : html`<p class="small mute">Fshare wants this sum solved before it lets the account log in.</p>
            <div style="text-align:center;margin:10px 0">${img ? html`<img src=${img} alt="captcha" style="background:#fff;border-radius:6px;padding:4px;max-width:100%" />` : "Loading…"}</div>`}
        <div class="field"><label>${mode === "otp" ? "Code from the e-mail" : "Result"}</label>
          <input type="text" inputmode="numeric" autocomplete="one-time-code" ref=${ref} value=${ans} onInput=${e => setAns(e.target.value)} /></div>
        ${err ? html`<div class="bad small">${err}</div>` : null}</div>
      <footer>${mode === "captcha" ? html`<button type="button" class="btn" style="margin-right:auto" disabled=${busy} onClick=${load}><${Icon} n="refresh" />Other one</button>` : null}
        <button type="button" class="btn" onClick=${() => close()}>Cancel</button>
        <button class="btn pri" disabled=${busy || !ans.trim()}>${mode === "otp" ? "Confirm code" : "Log in"}</button></footer></form>`;
  }, { sticky: true });
}

// Fshare account for fast website links (JD's own Fshare plugin only gets throttled API links).
function Fshare() {
  const [s, setS] = useState(null), [pw, setPw] = useState(""), [info, setInfo] = useState(null), [busy, setBusy] = useState(false);
  useEffect(() => { fsapi("settings").then(setS).catch(e => setS({ error: e.message })); }, []);
  if (!s) return html`<div class="card empty">Loading…</div>`;
  if (s.error) return html`<div class="card"><h3>Fshare</h3><div class="set"><div class="k bad">${s.error}</div></div></div>`;
  const save = async () => {
    setBusy(true);
    try { setS(await fsapi("settings", { save: true, email: s.email, password: pw, enabled: s.enabled })); setPw(""); toast("Saved", "ok"); }
    catch (e) { errToast(e); } finally { setBusy(false); }
  };
  const test = async () => {
    setBusy(true); setInfo(null);
    try { let r = await fsapi("test"); if (r.captcha || r.otp) r = (await fshareCaptchaDialog()) || { error: "Login not finished" }; setInfo(r); }
    catch (e) { setInfo({ error: e.message }); } finally { setBusy(false); }
  };
  return html`<div class="card"><h3>Fshare – fast website links</h3>
    <div class="set"><div class="k">How it works<small>Fshare links you add here are turned into download links from the Fshare <b>website</b>
      (full speed) instead of JDownloader's API links (often throttled to ~50 KB/s). "Fast Fshare link" on a download swaps a slow link
      for a website link – that file restarts from 0.</small></div><div /><div /></div>
    <div class="set"><div class="k">Use website links<small>Off = Fshare links go to JDownloader's own plugin as before</small></div>
      <div class="v"><${Switch} checked=${s.enabled} onChange=${on => setS({ ...s, enabled: on })} /></div><div /></div>
    <div class="set"><div class="k">Fshare e-mail</div>
      <div class="v"><input type="text" autocomplete="username" value=${s.email} onInput=${e => setS({ ...s, email: e.target.value })} /></div><div /></div>
    <div class="set"><div class="k">Fshare password<small>${s.hasPassword ? "saved – leave empty to keep it" : "not set"}</small></div>
      <div class="v"><input type="password" autocomplete="new-password" placeholder=${s.hasPassword ? "••••••••" : ""} value=${pw} onInput=${e => setPw(e.target.value)} /></div><div /></div>
    <div class="set"><div class="k">Account
      ${info ? info.error ? html`<small class="bad">${info.error}</small>`
        : html`<small>${info.type || "?"} · valid until ${info.expires || "?"} · today used ${info.quota || "?"}</small>` : html`<small>Test the login and see today's download quota</small>`}</div>
      <div class="v" style="display:flex;gap:8px"><button class="btn pri" disabled=${busy} onClick=${save}>Save</button>
        <button class="btn" disabled=${busy} onClick=${test}><${Icon} n="check" />Test login</button></div><div /></div>
  </div>`;
}

// AllDebrid: magnet links -> AllDebrid -> normal download links -> JDownloader.
function AllDebrid() {
  const [s, setS] = useState(null), [key, setKey] = useState(""), [info, setInfo] = useState(null), [busy, setBusy] = useState(false);
  useEffect(() => { adapi("settings").then(setS).catch(e => setS({ error: e.message })); }, []);
  if (!s) return html`<div class="card empty">Loading…</div>`;
  if (s.error) return html`<div class="card"><h3>AllDebrid</h3><div class="set"><div class="k bad">${s.error}</div></div></div>`;
  const save = async () => {
    setBusy(true);
    try { setS(await adapi("settings", { save: true, apikey: key.trim(), enabled: s.enabled, skipDupes: s.skipDupes })); setKey(""); toast("Saved", "ok"); }
    catch (e) { errToast(e); } finally { setBusy(false); }
  };
  const test = async () => {
    setBusy(true); setInfo(null);
    try { setInfo(await adapi("test")); } catch (e) { setInfo({ error: e.message }); } finally { setBusy(false); }
  };
  const clear = async () => {
    if (!await confirmBox("Clear history", html`<p>Forget the ${s.history} file(s) added from magnets?</p>
      <p class="mute">They are then only skipped while they are still in JDownloader's lists.</p>`, "Clear")) return;
    try { await adapi("clearHistory"); setS({ ...s, history: 0 }); toast("History cleared", "ok"); } catch (e) { errToast(e); }
  };
  return html`<div class="card"><h3>AllDebrid – magnet links</h3>
    <div class="set"><div class="k">How it works<small>JDownloader cannot download torrents. Magnet links you add here go to <b>AllDebrid</b>;
      when AllDebrid has the files, their download links are added to JDownloader automatically (the toolbar shows progress).
      If a magnet gets updated with more files, add the new magnet – only files you do not have yet are added.</small></div><div /><div /></div>
    <div class="set"><div class="k">Use AllDebrid for magnets</div>
      <div class="v"><${Switch} checked=${s.enabled} onChange=${on => setS({ ...s, enabled: on })} /></div><div /></div>
    <div class="set"><div class="k">API key<small>${s.hasKey ? "saved – leave empty to keep it" : html`create one at <a href="https://alldebrid.com/apikeys/" target="_blank" rel="noopener noreferrer">alldebrid.com/apikeys</a>`}</small></div>
      <div class="v"><input type="password" autocomplete="off" placeholder=${s.hasKey ? "••••••••" : ""} value=${key} onInput=${e => setKey(e.target.value)} /></div><div /></div>
    <div class="set"><div class="k">Only new files<small>Default for the Add links dialog: skip files (same name + size) that are already in JDownloader
      or were added from a magnet before</small></div>
      <div class="v"><${Switch} checked=${s.skipDupes} onChange=${on => setS({ ...s, skipDupes: on })} /></div><div /></div>
    <div class="set"><div class="k">Added files history<small>${s.history} file(s) remembered – also skipped after you remove them from JDownloader</small></div>
      <div class="v"><button class="btn" disabled=${!s.history} onClick=${clear}><${Icon} n="trash" />Clear history</button></div><div /></div>
    <div class="set"><div class="k">Account
      ${info ? info.error ? html`<small class="bad">${info.error}</small>`
        : html`<small>${info.username} · ${info.premium ? `premium until ${info.premiumUntil ? new Date(info.premiumUntil).toLocaleDateString() : "?"}` : html`<span class="bad">not premium</span>`}</small>`
        : html`<small>Check the API key</small>`}</div>
      <div class="v" style="display:flex;gap:8px"><button class="btn pri" disabled=${busy} onClick=${save}>Save</button>
        <button class="btn" disabled=${busy || !s.hasKey} onClick=${test}><${Icon} n="check" />Test</button></div><div /></div>
  </div>`;
}

const GEN = "org.jdownloader.settings.GeneralSettings";
const BASIC = [
  { title: "Downloads", ifc: GEN, keys: ["DefaultDownloadFolder", "MaxSimultaneDownloads", "MaxChunksPerFile", "MaxDownloadsPerHostEnabled",
    "MaxSimultaneDownloadsPerHost", "MaxForcedDownloads", "AutoStartDownloadOption", "IfFileExistsAction", "CleanupAfterDownloadAction",
    "UseAvailableAccounts", "DupeManagerEnabled", "CreateFolderTrigger"] },
  { title: "Speed", ifc: GEN, keys: ["DownloadSpeedLimitEnabled", "DownloadSpeedLimit", "PauseSpeed"] },
  { title: "Disk space", ifc: GEN, keys: ["FreeSpaceCheckEnabled", "ForcedFreeSpaceOnDisk"] },
  { title: "Reconnect", ifc: "jd.controlling.reconnect.ReconnectConfig", keys: ["AutoReconnectEnabled", "MaxReconnectRetryNum", "SecondsBeforeFirstIPCheck"] },
  { title: "My.JDownloader", ifc: "org.jdownloader.api.myjdownloader.MyJDownloaderSettings", keys: ["AutoConnectEnabledV2", "DeviceName"],
    hint: "Turn off auto connect to run without the My.JDownloader cloud (this web UI does not need it)." },
];
const LABELS = {
  DefaultDownloadFolder: "Default download folder", MaxSimultaneDownloads: "Max. simultaneous downloads",
  MaxChunksPerFile: "Max. connections (chunks) per file", MaxDownloadsPerHostEnabled: "Limit downloads per hoster",
  MaxSimultaneDownloadsPerHost: "Max. downloads per hoster", MaxForcedDownloads: "Max. forced downloads",
  AutoStartDownloadOption: "Start downloads when JDownloader starts", IfFileExistsAction: "If the file already exists",
  CleanupAfterDownloadAction: "Remove finished downloads from the list", UseAvailableAccounts: "Use premium accounts",
  DupeManagerEnabled: "Detect duplicate downloads", CreateFolderTrigger: "Create package folder",
  DownloadSpeedLimitEnabled: "Speed limit enabled", DownloadSpeedLimit: "Speed limit (bytes/s)", PauseSpeed: "Speed when paused (bytes/s)",
  FreeSpaceCheckEnabled: "Check free disk space", ForcedFreeSpaceOnDisk: "Keep at least this much free (MB)",
  AutoReconnectEnabled: "Automatic reconnect", MaxReconnectRetryNum: "Max. reconnect retries", SecondsBeforeFirstIPCheck: "Seconds before first IP check",
  AutoConnectEnabledV2: "Connect to My.JDownloader", DeviceName: "Device name",
};
const BYTES_PER_SEC = new Set(["DownloadSpeedLimit", "PauseSpeed"]);

const pretty = v => { const s = String(v).replace(/_/g, " ").toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); };
function isNumType(t) { return ["INT", "LONG", "SHORT", "BYTE", "FLOAT", "DOUBLE"].includes(t); }

/** One editable setting. e = AdvancedConfigAPIEntry */
export function SettingRow({ e, label, showIfc, onSaved }) {
  const [val, setVal] = useState(e.value);
  const [txt, setTxt] = useState(() => (typeof e.value === "object" && e.value !== null ? JSON.stringify(e.value, null, 1) : ""));
  const [busy, setBusy] = useState(false);
  useEffect(() => { setVal(e.value); if (typeof e.value === "object" && e.value !== null) setTxt(JSON.stringify(e.value, null, 1)); }, [JSON.stringify(e.value)]);
  const t = e.abstractType;
  const save = async v => {
    setBusy(true);
    try { await api("/config/set", e.interfaceName, e.storage || null, e.key, v); setVal(v); toast(`${label || e.key} saved`, "ok"); onSaved && onSaved(); }
    catch (err) { errToast(err); setVal(e.value); }
    setBusy(false);
  };
  const reset = async () => {
    try { await api("/config/reset", e.interfaceName, e.storage || null, e.key); toast(`${label || e.key} reset to default`, "ok"); onSaved && onSaved(); }
    catch (err) { errToast(err); }
  };
  let input;
  if (t === "BOOLEAN") input = html`<${Switch} checked=${val} disabled=${busy} onChange=${v => save(v)} />`;
  else if (t === "ENUM" && e.enumOptions) input = html`<select value=${val} disabled=${busy} onChange=${ev => save(ev.target.value)}>
      ${e.enumOptions.map(([v, l]) => html`<option value=${v}>${l || pretty(v)}</option>`)}</select>`;
  else if (isNumType(t)) {
    const conv = BYTES_PER_SEC.has(e.key);
    input = html`<input type="number" value=${val} disabled=${busy} step=${t === "FLOAT" || t === "DOUBLE" ? "any" : "1"}
      onChange=${ev => { const n = Number(ev.target.value); if (!Number.isNaN(n) && n !== e.value) save(n); }} />
      ${conv ? html`<span class="small mute" style="white-space:nowrap">${val > 0 ? size(val) + "/s" : ""}</span>` : null}`;
  }
  else if (t === "STRING" || (typeof val === "string" && t !== "OBJECT")) input = html`<input type="text" value=${val ?? ""} disabled=${busy}
      onChange=${ev => ev.target.value !== e.value && save(ev.target.value)} />`;
  else input = html`<textarea rows="3" value=${txt} onInput=${ev => setTxt(ev.target.value)} />
      <button class="btn sm" disabled=${busy} onClick=${() => { try { save(JSON.parse(txt)); } catch { toast("Invalid JSON", "err"); } }}>Save</button>`;
  const changed = e.defaultValue !== undefined && JSON.stringify(e.defaultValue) !== JSON.stringify(e.value);
  return html`<div class="set ${changed ? "changed" : ""}">
    <div class="k">${label || e.key}${showIfc ? html` <span class="ifc">${(e.interfaceName || "").split(".").pop()}${e.storage ? " · " + e.storage : ""}</span>` : null}
      ${e.docs ? html`<small>${e.docs}</small>` : null}</div>
    <div class="v">${input}</div>
    <div><button class="btn sm icon" title=${"Reset to default" + (e.defaultValue !== undefined ? ": " + JSON.stringify(e.defaultValue) : "")}
      disabled=${!changed} onClick=${reset}><${Icon} n="refresh" /></button></div>
  </div>`;
}

function Basic() {
  const [groups, setGroups] = useState(null);
  const load = async () => {
    const out = [];
    for (const g of BASIC) {
      try {
        const all = await api("/config/query", { configInterface: g.ifc, values: true, defaultValues: true, description: true, enumInfo: true });
        const by = Object.fromEntries((all || []).map(e => [e.key, e]));
        out.push({ ...g, entries: g.keys.map(k => by[k]).filter(Boolean) });
      } catch { /* interface not available in this JD version */ }
    }
    setGroups(out);
  };
  useEffect(() => { load(); }, []);
  if (!groups) return html`<div class="card empty">Loading…</div>`;
  return groups.filter(g => g.entries.length).map(g => html`<div class="card" key=${g.title}><h3>${g.title}</h3>
    ${g.hint ? html`<div class="small mute" style="padding:10px 14px 0">${g.hint}</div>` : null}
    ${g.entries.map(e => html`<${SettingRow} key=${e.key} e=${e} label=${LABELS[e.key]} onSaved=${load} />`)}</div>`);
}

function Advanced() {
  const [q, setQ] = useState("");
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const search = async ev => {
    ev && ev.preventDefault();
    const s = q.trim();
    if (s.length < 2) return toast("Type at least 2 characters", "err");
    setBusy(true);
    try {
      const pat = ".*" + s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ".*";
      const r = await api("/config/query", { pattern: "(?i)" + pat, values: true, defaultValues: true, description: true, enumInfo: true, includeExtensions: true });
      setRes(r || []);
    } catch (e) { errToast(e); }
    setBusy(false);
  };
  return html`<div class="card"><h3>Advanced settings</h3>
    <form class="ctl" onSubmit=${search} style="border-bottom:1px solid var(--line)">
      <input type="search" class="search" style="flex:1;max-width:420px" placeholder="Search setting name, e.g. speed, folder, fshare, reconnect"
        value=${q} onInput=${e => setQ(e.target.value)} />
      <button class="btn pri" disabled=${busy}><${Icon} n="search" />Search</button>
      <span class="small mute">Changes are saved immediately. Highlighted rows differ from the default.</span>
    </form>
    ${res === null ? html`<div class="empty"><b>Every JDownloader setting</b>Search by name to view and edit it.</div>`
      : !res.length ? html`<div class="empty">Nothing found for “${q}”.</div>`
      : html`${res.length > 200 ? html`<div class="small warn" style="padding:8px 14px">${res.length} results – showing the first 200, refine your search.</div>` : null}
        ${res.slice(0, 200).map(e => html`<${SettingRow} key=${e.interfaceName + e.storage + e.key} e=${e} showIfc onSaved=${search} />`)}`}
  </div>`;
}

function Extensions() {
  const [list, setList] = useState(null);
  const load = async () => setList(await api("/extensions/list", { configInterface: true, description: true, enabled: true, iconKey: true, installed: true, name: true }));
  useEffect(() => { load().catch(errToast); }, []);
  const toggle = async (x, on) => {
    try {
      if (!x.installed) { await api("/extensions/install", x.id); toast(`Installing ${x.name} – JDownloader may need a restart`, "ok"); }
      else { await api("/extensions/setEnabled", x.id, on); toast(`${x.name} ${on ? "enabled" : "disabled"}`, "ok"); }
      setTimeout(load, 500);
    } catch (e) { errToast(e); }
  };
  if (!list) return html`<div class="card empty">Loading…</div>`;
  return html`<div class="card"><h3>Extensions</h3>${list.map(x => html`<div class="set" key=${x.id}>
    <div class="k">${x.name}<small>${x.description || ""}</small></div>
    <div class="v">${x.installed ? html`<${Switch} checked=${x.enabled} onChange=${on => toggle(x, on)} />` : html`<button class="btn sm" onClick=${() => toggle(x, true)}>Install</button>`}</div><div /></div>`)}</div>`;
}

export function Settings() {
  const [tab, setTab] = useState(localStorage.getItem("jdw.set.tab") || "basic");
  const go = t => { setTab(t); localStorage.setItem("jdw.set.tab", t); };
  return html`<div class="tabs2">
      ${[["basic", "Basic"], ["fshare", "Fshare"], ["alldebrid", "AllDebrid"], ["advanced", "Advanced"], ["ext", "Extensions"]].map(([k, l]) =>
        html`<button class="btn ${tab === k ? "on" : ""}" onClick=${() => go(k)}>${l}</button>`)}
    </div>
    ${tab === "basic" ? html`<${Basic} />` : tab === "fshare" ? html`<${Fshare} />` : tab === "alldebrid" ? html`<${AllDebrid} />` : tab === "advanced" ? html`<${Advanced} />` : html`<${Extensions} />`}`;
}
