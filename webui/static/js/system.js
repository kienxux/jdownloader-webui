// System view, captcha + JD dialog handling.
import { html, useState, useEffect, useRef, api, batch, usePoll, Icon, openModal, ModalHead, toast, errToast, confirmBox, size, duration, date, logout } from "./lib.js";

export function System({ authRequired, version }) {
  const [info, setInfo] = useState(null);
  const [extract, setExtract] = useState([]);
  const [upd, setUpd] = useState(null);
  const load = async () => {
    const [ver, rev, up, sys, folder] = await batch([["/jd/version"], ["/jd/getCoreRevision"], ["/jd/uptime"], ["/system/getSystemInfos"],
      ["/config/get", "org.jdownloader.settings.GeneralSettings", null, "DefaultDownloadFolder"]]);
    const [storage, q] = await batch([["/system/getStorageInfos", folder || "/"], ["/extraction/getQueue"]]);
    setInfo({ ver, rev, up, sys: sys || {}, folder, storage: storage || [] }); setExtract(q || []);
  };
  usePoll(load, 5000);
  const run = async (fn, msg) => { try { await fn(); msg && toast(msg, "ok"); } catch (e) { errToast(e); } };
  const checkUpdate = () => run(async () => {
    setUpd("checking");
    await api("/update/runUpdateCheck");
    for (let i = 0; i < 15; i++) { await new Promise(r => setTimeout(r, 2000)); }
    const a = await api("/update/isUpdateAvailable"); setUpd(a ? "available" : "none");
  });
  const s = info?.sys || {};
  return html`<div class="grid2">
    <div class="card"><h3><${Icon} n="info" />JDownloader</h3><div class="body kv">
      <div>Version</div><div>${info ? `build ${info.ver} · core ${info.rev}` : "…"}</div>
      <div>Uptime</div><div>${info ? duration(info.up) : "…"}</div>
      <div>Java</div><div>${s.javaName ? `${s.javaVersionString} (${s.javaVendor})` : "…"}</div>
      <div>Memory</div><div>${s.heapUsed ? `${size(s.heapUsed)} used of ${size(s.heapMax)}` : "…"}</div>
      <div>System</div><div>${s.osString ? `${s.osString} ${s.archString}${s.docker ? " · docker" : ""}` : "…"}</div>
      <div>Started</div><div>${s.startupTimeStamp ? date(s.startupTimeStamp) : "…"}</div>
      <div>Web UI</div><div>${version}</div>
    </div></div>

    <div class="card"><h3><${Icon} n="folder" />Disk space</h3><div class="body">
      ${(info?.storage || []).map(st => {
        const used = st.size - st.free, p = st.size > 0 ? (100 * used) / st.size : 0;
        return html`<div style="margin-bottom:10px"><div class="mono">${st.path}</div>
          <div class="bar ${p > 92 ? "err" : ""}" style="height:10px;margin:6px 0"><i style=${{ width: p.toFixed(1) + "%" }} /></div>
          <div class="small mute">${size(st.free)} free of ${size(st.size)} (${p.toFixed(0)}% used)${st.error ? " · " + st.error : ""}</div></div>`;
      })}
      <div class="small faint">Default download folder: <span class="mono">${info?.folder || "…"}</span></div>
    </div></div>

    <div class="card"><h3><${Icon} n="refresh" />Updates & control</h3><div class="body" style="display:flex;flex-direction:column;gap:10px">
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <button class="btn" disabled=${upd === "checking"} onClick=${checkUpdate}><${Icon} n="search" />${upd === "checking" ? "Checking…" : "Check for updates"}</button>
        ${upd === "available" ? html`<span class="pill warn">update available</span>` : upd === "none" ? html`<span class="pill ok">up to date</span>` : null}
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn" onClick=${async () => { if (await confirmBox("Update & restart", "Install available updates and restart JDownloader? Running downloads are interrupted and resume afterwards.", "Update & restart"))
          run(() => api("/update/restartAndUpdate"), "JDownloader is updating and restarting…"); }}><${Icon} n="download" />Update & restart</button>
        <button class="btn" onClick=${async () => { if (await confirmBox("Restart JDownloader", "Restart JDownloader now? Running downloads are interrupted and resume afterwards.", "Restart"))
          run(() => api("/system/restartJD"), "JDownloader is restarting…"); }}><${Icon} n="power" />Restart JDownloader</button>
        <button class="btn" onClick=${() => run(() => api("/reconnect/doReconnect"), "Reconnect started")}><${Icon} n="wifi" />Reconnect now</button>
      </div>
      ${authRequired ? html`<div><button class="btn" onClick=${() => logout().then(() => location.reload())}><${Icon} n="logout" />Log out</button></div>` : null}
    </div></div>

    <div class="card"><h3><${Icon} n="layers" />Extraction queue</h3><div class="body">
      ${!extract.length ? html`<div class="mute small">No archives are being extracted.</div>`
        : extract.map(a => html`<div class="set" style="padding:8px 0"><div class="k">${a.archiveName}<small>${(a.controllerStatus || "").toLowerCase()}</small></div><div />
          <div>${a.controllerId > 0 ? html`<button class="btn sm danger" onClick=${() => run(() => api("/extraction/cancelExtraction", a.controllerId), "Extraction cancelled")}>Cancel</button>` : null}</div></div>`)}
    </div></div>
  </div>`;
}

// ------------------------------------------------------------- captcha ---
function captchaDialog(job) {
  return openModal(close => {
    const [img, setImg] = useState(null);
    const [val, setVal] = useState("");
    const ref = useRef();
    useEffect(() => { api("/captcha/get", job.id).then(setImg).catch(e => setImg("error:" + e.message)); }, []);
    useEffect(() => { ref.current && ref.current.focus(); }, [img]);
    const solve = async e => { e.preventDefault(); try { await api("/captcha/solve", job.id, val); toast("Captcha sent", "ok"); close(true); } catch (err) { errToast(err); } };
    const skip = async type => { try { await api("/captcha/skip", job.id, type); close(true); } catch (err) { errToast(err); } };
    const isImage = img && typeof img === "string" && img.startsWith("data:image");
    return html`<form onSubmit=${solve}><${ModalHead} title=${"Captcha · " + (job.hoster || "")} close=${close} />
      <div class="mb">
        ${job.explain ? html`<div class="small mute">${job.explain}</div>` : null}
        ${isImage ? html`<img class="captcha-img" src=${img} alt="captcha" />`
          : img && String(img).startsWith("error:") ? html`<div class="bad small">${img.slice(6)}</div>`
          : img ? html`<div class="small mute">This captcha type (${job.type || job.challengeType}) cannot be shown here. Skip it or solve it with a captcha service in the JDownloader settings.</div>`
          : html`<div class="mute">Loading captcha…</div>`}
        ${isImage ? html`<input type="text" ref=${ref} placeholder="Enter the characters" value=${val} onInput=${e => setVal(e.target.value)} />` : null}
        <div class="small faint">Times out ${job.timeout > 0 ? "in " + Math.round(((job.created || Date.now()) + job.timeout - Date.now()) / 1000) + " s" : "soon"}</div>
      </div>
      <footer>
        <button type="button" class="btn" style="margin-right:auto" onClick=${() => skip("BLOCK_HOSTER")}>Skip all from ${job.hoster || "hoster"}</button>
        <button type="button" class="btn" onClick=${() => skip("SINGLE")}>Skip</button>
        ${isImage ? html`<button class="btn pri" disabled=${!val}>Solve</button>` : null}
      </footer></form>`;
  }, { sticky: true });
}

// ------------------------------------------------------------- dialogs ---
function jdDialog(id) {
  return openModal(close => {
    const [d, setD] = useState(null);
    useEffect(() => { api("/dialogs/get", id, false, true).then(setD).catch(e => setD({ error: e.message })); }, []);
    const answer = async reason => { try { await api("/dialogs/answer", id, { closereason: reason }); close(true); } catch (e) { errToast(e); close(false); } };
    const p = d?.properties || {};
    return html`<${ModalHead} title=${p.title || "JDownloader"} close=${() => close(false)} />
      <div class="mb">${!d ? "Loading…" : d.error ? html`<span class="bad">${d.error}</span>`
        : html`<div style="white-space:pre-wrap">${p.message || p.text || ""}</div>
          ${Object.entries(p).filter(([k]) => !["title", "message", "text"].includes(k)).length
            ? html`<details><summary class="small mute">Details</summary><pre class="mono small" style="white-space:pre-wrap">${JSON.stringify(p, null, 1)}</pre></details>` : null}`}</div>
      <footer><button class="btn" onClick=${() => answer("CANCEL")}>${p.cancel || "Cancel"}</button>
        <button class="btn pri" onClick=${() => answer("OK")}>${p.ok || "OK"}</button></footer>`;
  }, { sticky: true });
}

/** Polls captchas + dialogs. New ones pop up once; dismissed ones stay reachable via the bell. */
export function usePrompts() {
  const [pending, setPending] = useState({ captchas: [], dialogs: [] });
  const open = useRef(new Set()), seen = useRef(new Set());
  const show = (k, fn) => { if (open.current.has(k)) return; open.current.add(k); seen.current.add(k); fn().finally(() => open.current.delete(k)); };
  usePoll(async () => {
    const [captchas, dialogs] = await batch([["/captcha/list"], ["/dialogs/list"]]);
    const c = captchas || [], d = (dialogs || []).map(x => x.id ?? x);
    setPending({ captchas: c, dialogs: d });
    for (const job of c) if (!seen.current.has("c" + job.id)) show("c" + job.id, () => captchaDialog(job));
    for (const id of d) if (!seen.current.has("d" + id)) show("d" + id, () => jdDialog(id));
  }, 4000);
  const reopen = () => {
    for (const job of pending.captchas) show("c" + job.id, () => captchaDialog(job));
    for (const id of pending.dialogs) show("d" + id, () => jdDialog(id));
  };
  return { ...pending, count: pending.captchas.length + pending.dialogs.length, reopen };
}
