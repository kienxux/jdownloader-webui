// Link grabber view + "Add links" dialog.
import { html, useState, useEffect, useMemo, useRef, api, adapi, MAGNET_RE, batch, usePoll, Icon, openMenu, openModal, ModalHead, toast, errToast,
  confirmBox, promptBox, copyText, size, PRIORITIES } from "./lib.js";
import { Tree, selectionIds } from "./tree.js";

export const WATCH_EVERY = [1, 3, 6, 12, 24];

const LINKQ = { availability: true, bytesTotal: true, comment: true, enabled: true, host: true, password: true,
  priority: true, status: true, url: true, variantName: true, maxResults: -1, startAt: 0 };
const PKGQ = { availableOfflineCount: true, availableOnlineCount: true, availableUnknownCount: true, availableTempUnknownCount: true,
  bytesTotal: true, childCount: true, comment: true, enabled: true, hosts: true, priority: true, saveTo: true, status: true, maxResults: -1, startAt: 0 };

// ------------------------------------------------------------ add links ---
export function addLinksDialog(prefill = "", { watch: watchOn = false } = {}) {
  return openModal(close => {
    const [f, setF] = useState({ links: prefill, packageName: "", destinationFolder: "", extractPassword: "", downloadPassword: "",
      priority: "DEFAULT", autostart: localStorage.getItem("jdw.add.autostart") !== "0", autoExtract: null,
      overwritePackagizerRules: false, deepDecrypt: false });
    const [hist, setHist] = useState([]);
    const [busy, setBusy] = useState(false);
    const [ad, setAd] = useState(null);            // AllDebrid set up? {skipDupes}
    const [useAd, setUseAd] = useState(true), [skipDupes, setSkipDupes] = useState(true);
    useEffect(() => { adapi("settings").then(s => { setAd(s.hasKey && s.enabled); setSkipDupes(s.skipDupes); }).catch(() => setAd(false)); }, []);
    const magnets = [...new Set(f.links.match(MAGNET_RE) || [])];
    // keep watching a page / RSS feed for newer magnets (new episodes) of this release
    const [watch, setWatch] = useState(watchOn), [w, setW] = useState({ url: "", every: 6, filter: "" });
    const fileRef = useRef();
    useEffect(() => { api("/linkgrabberv2/getDownloadFolderHistorySelectionBase").then(h => setHist(h || [])).catch(() => {}); }, []);
    const set = (k, v) => setF(o => ({ ...o, [k]: v }));
    const submit = async e => {
      e.preventDefault();
      if (!f.links.trim()) return toast("Paste at least one link", "err");
      setBusy(true);
      const q = { links: f.links, autostart: f.autostart, priority: f.priority, overwritePackagizerRules: f.overwritePackagizerRules,
        deepDecrypt: f.deepDecrypt };
      for (const k of ["packageName", "destinationFolder", "extractPassword", "downloadPassword"]) if (f[k].trim()) q[k] = f[k].trim();
      if (f.autoExtract !== null) q.autoExtract = f.autoExtract;
      try {
        const msgs = [];
        if (magnets.length) {
          if (!ad || !useAd) { setBusy(false); return toast(ad ? "Turn on AllDebrid for the magnet links – JDownloader cannot download torrents"
            : "Magnet links need AllDebrid (Settings → AllDebrid) – JDownloader cannot download torrents", "err"); }
          const { links, deepDecrypt, ...opts } = q;
          if (watch && !w.url.trim()) { setBusy(false); return toast("Enter the page or RSS feed to watch", "err"); }
          const r = await adapi("add", { magnets, opts, skipDupes, watch: watch ? { ...w, url: w.url.trim() } : undefined });
          msgs.push(`${magnets.length} magnet(s) sent to AllDebrid – files are added when AllDebrid has them`);
          if (r.watch) msgs.push(r.watch.charAt(0).toUpperCase() + r.watch.slice(1));
          q.links = links.replace(MAGNET_RE, " ");
        }
        const rest = !magnets.length || q.links.split(/\s+/).some(x => /^[a-z][a-z0-9+.-]*:\/\//i.test(x));
        if (!rest) { toast(msgs.join(", "), "ok"); }
        else {
          await api("/linkgrabberv2/addLinks", q);
          toast([...msgs, f.autostart ? "Links added – downloads start after the link check" : "Links added to the link grabber"].join(", "), "ok");
        }
        localStorage.setItem("jdw.add.autostart", f.autostart ? "1" : "0");
        close(true);
      } catch (err) { errToast(err); setBusy(false); }
    };
    const uploadContainer = async e => {
      const file = e.target.files[0]; if (!file) return;
      const ext = (file.name.split(".").pop() || "").toUpperCase();
      const b64 = await new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(file); });
      try { await api("/linkgrabberv2/addContainer", ext, b64); toast(`Container ${file.name} added`, "ok"); close(true); }
      catch (err) { errToast(err); }
    };
    const count = f.links.split(/\s+/).filter(x => /^[a-z][a-z0-9+.-]*:\/\//i.test(x)).length + magnets.length;
    return html`<form onSubmit=${submit}>
      <${ModalHead} title="Add links" close=${close} />
      <div class="mb">
        <div class="field"><label>Links ${count ? html`<span class="faint">(${count} found)</span>` : ""}</label>
          <textarea rows="7" autofocus placeholder="https://…  magnet:?xt=…  (one or more links, any text with links works)"
            value=${f.links} onInput=${e => set("links", e.target.value)} /></div>
        <div class="frow">
          <div class="field"><label>Package name</label><input type="text" placeholder="automatic" value=${f.packageName} onInput=${e => set("packageName", e.target.value)} /></div>
          <div class="field"><label>Priority</label><select value=${f.priority} onChange=${e => set("priority", e.target.value)}>
            ${PRIORITIES.map(p => html`<option value=${p}>${p.charAt(0) + p.slice(1).toLowerCase()}</option>`)}</select></div>
        </div>
        <div class="field"><label>Download folder</label>
          <input type="text" list="jdw-folders" placeholder="default folder" value=${f.destinationFolder} onInput=${e => set("destinationFolder", e.target.value)} />
          <datalist id="jdw-folders">${hist.map(h => html`<option value=${h} />`)}</datalist></div>
        <div class="frow">
          <div class="field"><label>Archive password</label><input type="text" value=${f.extractPassword} onInput=${e => set("extractPassword", e.target.value)} /></div>
          <div class="field"><label>Download password</label><input type="text" value=${f.downloadPassword} onInput=${e => set("downloadPassword", e.target.value)} /></div>
        </div>
        <div class="frow">
          ${magnets.length ? ad ? html`<label class="check" title="Magnets are fetched by AllDebrid; its download links are added here when ready">
              <input type="checkbox" checked=${useAd} onChange=${e => setUseAd(e.target.checked)} /><b>AllDebrid: magnets</b> (${magnets.length})</label>
            <label class="check" title="Files (same name + size) that are already in JDownloader or were added from a magnet before are left out">
              <input type="checkbox" checked=${skipDupes} disabled=${!useAd} onChange=${e => setSkipDupes(e.target.checked)} />Only new files from the magnet</label>
            <label class="check" title="Check a page or RSS feed regularly; when it shows a new magnet (e.g. next episode), its new files are downloaded automatically">
              <input type="checkbox" checked=${watch} disabled=${!useAd} onChange=${e => setWatch(e.target.checked)} /><b>Watch for updates</b> (new episodes)</label>`
            : ad === false ? html`<span class="small bad">${magnets.length} magnet link(s): set up AllDebrid in Settings first</span>` : null : null}
          <label class="check"><input type="checkbox" checked=${f.autostart} onChange=${e => set("autostart", e.target.checked)} />Start downloads right away</label>
          <label class="check"><input type="checkbox" checked=${f.autoExtract === true} onChange=${e => set("autoExtract", e.target.checked ? true : null)} />Extract archives automatically</label>
          <label class="check"><input type="checkbox" checked=${f.overwritePackagizerRules} onChange=${e => set("overwritePackagizerRules", e.target.checked)} />Override packagizer rules</label>
          <label class="check"><input type="checkbox" checked=${f.deepDecrypt} onChange=${e => set("deepDecrypt", e.target.checked)} />Deep link analysis</label>
        </div>
        ${magnets.length && ad && useAd && watch ? html`<div class="watchbox">
          <div class="field"><label>Page or RSS feed to watch</label>
            <input type="url" required placeholder="rutracker topic link, or another page / RSS feed that gets the new magnets" value=${w.url}
              onInput=${e => setW({ ...w, url: e.target.value })} />
            <span class="hint">When a new magnet appears there (e.g. next episode), it is sent to AllDebrid and only the new files are
              downloaded, with the options above. rutracker topics are followed through rutracker's official feed. All watches are on the Watches tab.</span></div>
          <div class="frow">
            <div class="field"><label>Check every</label><select value=${w.every} onChange=${e => setW({ ...w, every: Number(e.target.value) })}>
              ${WATCH_EVERY.map(h => html`<option value=${h}>${h} hour${h > 1 ? "s" : ""}</option>`)}</select></div>
            <div class="field"><label>Only magnets whose name contains</label>
              <input type="text" placeholder="optional, e.g. 1080p" value=${w.filter} onInput=${e => setW({ ...w, filter: e.target.value })} /></div>
          </div></div>` : null}
      </div>
      <footer>
        <input type="file" ref=${fileRef} accept=".dlc,.ccf,.rsdf,.metalink,.meta4,.nzb,.torrent" style="display:none" onChange=${uploadContainer} />
        <button type="button" class="btn" style="margin-right:auto" onClick=${() => fileRef.current.click()}><${Icon} n="upload" />Container file…</button>
        <button type="button" class="btn" onClick=${() => close(false)}>Cancel</button>
        <button class="btn pri" disabled=${busy}><${Icon} n="plus" />${busy ? "Adding…" : "Add links"}</button>
      </footer></form>`;
  }, { wide: true, sticky: true });
}

// ---------------------------------------------------------- linkgrabber ---
export function Linkgrabber({ onCount }) {
  const [data, setData] = useState({ pkgs: [], links: [], loaded: false, collecting: false });
  const [sel, setSel] = useState(new Set());
  const [expanded, setExpanded] = useState(new Set());
  const [q, setQ] = useState("");

  const load = async () => {
    const [pkgs, links, collecting] = await batch([["/linkgrabberv2/queryPackages", PKGQ], ["/linkgrabberv2/queryLinks", LINKQ],
      ["/linkgrabberv2/isCollecting"]]);
    if (pkgs && links) {
      for (const p of pkgs) { p.offlineCount = p.availableOfflineCount; p.onlineCount = p.availableOnlineCount; }
      setData({ pkgs, links, loaded: true, collecting: !!collecting }); onCount && onCount(links.length);
    }
  };
  usePoll(load, 2000);
  const refresh = () => setTimeout(load, 300);
  const toggle = u => setExpanded(s => { const n = new Set(s); n.has(u) ? n.delete(u) : n.add(u); return n; });

  const filter = useMemo(() => {
    const ql = q.trim().toLowerCase();
    if (!ql) return null;
    return { link: l => (l.name || "").toLowerCase().includes(ql) || (l.host || "").includes(ql),
      pkg: p => (p.name || "").toLowerCase().includes(ql), expand: true };
  }, [q]);

  const run = async (fn, msg) => { try { await fn(); if (msg) toast(msg, "ok"); refresh(); } catch (e) { errToast(e); } };
  const ids = s => selectionIds(s);
  const linkOf = u => data.links.find(l => l.uuid === u), pkgOf = u => data.pkgs.find(p => p.uuid === u);
  const allIds = () => ({ linkIds: data.links.map(l => l.uuid), packageIds: data.pkgs.map(p => p.uuid) });

  const actions = {
    start: (s, go = true) => run(async () => {
      const { linkIds, packageIds } = s ? ids(s) : allIds();
      await api("/linkgrabberv2/moveToDownloadlist", linkIds, packageIds);
      if (go) await api("/downloadcontroller/start");
      setSel(new Set());
    }, go ? "Moved to downloads and started" : "Moved to download list"),
    enable: (s, on) => run(() => api("/linkgrabberv2/setEnabled", on, ids(s).linkIds, ids(s).packageIds)),
    check: s => run(() => api("/linkgrabberv2/startOnlineStatusCheck", ids(s).linkIds, ids(s).packageIds), "Online check started"),
    prio: (s, p) => run(() => api("/linkgrabberv2/setPriority", p, ids(s).linkIds, ids(s).packageIds)),
    rename: async s => {
      const { linkIds, packageIds } = ids(s);
      if (packageIds.length === 1 && !linkIds.length) {
        const n = await promptBox("Rename package", "New name", pkgOf(packageIds[0])?.name || "");
        if (n) run(() => api("/linkgrabberv2/renamePackage", packageIds[0], n));
      } else if (linkIds.length === 1) {
        const n = await promptBox("Rename file", "New file name", linkOf(linkIds[0])?.name || "");
        if (n) run(() => api("/linkgrabberv2/renameLink", linkIds[0], n));
      }
    },
    newPkg: async s => {
      const { linkIds, packageIds } = ids(s);
      const n = await promptBox("Move to new package", "Package name", (linkOf(linkIds[0]) || pkgOf(packageIds[0]))?.name || "");
      if (n) run(() => api("/linkgrabberv2/movetoNewPackage", linkIds, packageIds, n, null));
    },
    folder: async s => {
      const { linkIds, packageIds } = ids(s);
      const pids = new Set(packageIds); linkIds.forEach(i => { const l = linkOf(i); l && pids.add(l.packageUUID); });
      const d = await promptBox("Download folder", "Folder", pkgOf([...pids][0])?.saveTo || "");
      if (d) run(() => api("/linkgrabberv2/setDownloadDirectory", d, [...pids]), "Folder set");
    },
    password: async s => {
      const p = await promptBox("Download password", "Password", "");
      if (p != null) run(() => api("/linkgrabberv2/setDownloadPassword", ids(s).linkIds, ids(s).packageIds, p), "Password set");
    },
    split: s => run(() => api("/linkgrabberv2/splitPackageByHoster", ids(s).linkIds, ids(s).packageIds), "Split by hoster"),
    copy: async s => { try { const r = await api("/linkgrabberv2/getDownloadUrls", ids(s).linkIds, ids(s).packageIds, ["ORIGIN", "CONTENT"]);
      copyText(Object.keys(r || {}).join("\n")); } catch (e) { errToast(e); } },
    remove: s => run(async () => { await api("/linkgrabberv2/removeLinks", ids(s).linkIds, ids(s).packageIds); setSel(new Set()); }, "Removed"),
    removeOffline: () => run(() => api("/linkgrabberv2/cleanup", [], [], "DELETE_OFFLINE", "REMOVE_LINKS_ONLY", "ALL"), "Offline links removed"),
    clear: async () => { if (await confirmBox("Clear link grabber", "Remove all links from the link grabber?", "Clear", true))
      run(async () => { await api("/linkgrabberv2/clearList"); setSel(new Set()); }, "Cleared"); },
    abort: () => run(() => api("/linkgrabberv2/abort"), "Link collecting aborted"),
  };

  const menu = (x, y, s) => {
    const { linkIds, packageIds } = ids(s);
    const single = linkIds.length + packageIds.length === 1;
    openMenu(x, y, [
      { header: `${s.size} selected` },
      { label: "Start downloads", icon: "play", onClick: () => actions.start(s, true) },
      { label: "Add to download list (don't start)", icon: "download", onClick: () => actions.start(s, false) },
      { label: "Enable", icon: "check", onClick: () => actions.enable(s, true) },
      { label: "Disable", icon: "x", onClick: () => actions.enable(s, false) },
      { label: "Check online status", icon: "wifi", onClick: () => actions.check(s) },
      "-", { header: "Priority" },
      { chips: PRIORITIES.map(p => ({ label: p.charAt(0) + p.slice(1).toLowerCase(), onClick: () => actions.prio(s, p) })) },
      "-",
      { label: "Rename…", icon: "edit", disabled: !single, onClick: () => actions.rename(s) },
      { label: "Move to new package…", icon: "layers", onClick: () => actions.newPkg(s) },
      { label: "Set download folder…", icon: "folder", onClick: () => actions.folder(s) },
      { label: "Set download password…", icon: "key", onClick: () => actions.password(s) },
      { label: "Split package by hoster", icon: "layers", onClick: () => actions.split(s) },
      { label: "Copy links", icon: "copy", onClick: () => actions.copy(s) },
      "-",
      { label: "Remove", icon: "trash", danger: true, onClick: () => actions.remove(s) },
    ]);
  };

  const valid = new Set([...data.pkgs.map(p => "p" + p.uuid), ...data.links.map(l => "l" + l.uuid)]);
  const active = new Set([...sel].filter(k => valid.has(k)));
  const offline = data.links.filter(l => l.availability === "OFFLINE").length;
  const checking = data.links.filter(l => l.availability === "UNKNOWN").length;
  const total = data.pkgs.reduce((a, p) => a + (p.bytesTotal || 0), 0);

  return html`
  <div class="ctl" style="border:1px solid var(--line);border-radius:var(--radius);margin-bottom:10px">
    <button class="btn pri" onClick=${() => addLinksDialog().then(refresh)}><${Icon} n="plus" />Add links</button>
    <button class="btn" disabled=${!data.links.length} onClick=${() => actions.start(null, true)}><${Icon} n="play" />Start all</button>
    <input type="search" class="search" placeholder="Search…" value=${q} onInput=${e => setQ(e.target.value)} />
    <button class="btn sm" disabled=${!offline} onClick=${actions.removeOffline}>Remove offline${offline ? ` (${offline})` : ""}</button>
    <button class="btn sm danger" disabled=${!data.links.length} onClick=${actions.clear}>Clear list</button>
    ${data.collecting ? html`<span class="pill warn">collecting links…</span><button class="btn sm" onClick=${actions.abort}>Abort</button>` : null}
    <span class="spacer" />
    <span class="small mute hide-md">${data.pkgs.length} packages · ${data.links.length} links · ${size(total)}${checking ? ` · checking ${checking}…` : ""}</span>
  </div>
  ${active.size ? html`<div class="ctl selbar" style="border:1px solid var(--acc);border-radius:var(--radius);margin-bottom:10px;background:var(--acc-soft)">
    <b class="small">${active.size} selected</b>
    <button class="btn sm pri" onClick=${() => actions.start(active, true)}><${Icon} n="play" />Start downloads</button>
    <button class="btn sm" onClick=${() => actions.start(active, false)}>To download list</button>
    <button class="btn sm" onClick=${e => { const r = e.currentTarget.getBoundingClientRect(); menu(r.left, r.bottom + 4, active); }}><${Icon} n="more" />More</button>
    <button class="btn sm danger" onClick=${() => actions.remove(active)}><${Icon} n="trash" />Remove</button>
    <span class="spacer" /><button class="btn sm" onClick=${() => setSel(new Set())}>Clear selection</button>
  </div>` : null}
  ${!data.loaded ? html`<div class="list empty">Loading…</div>`
    : !data.pkgs.length ? html`<div class="list empty"><b>Link grabber is empty</b>Added links appear here while they are checked.<br /><br />
        <button class="btn pri" onClick=${() => addLinksDialog().then(refresh)}><${Icon} n="plus" />Add links</button></div>`
    : html`<${Tree} kind="lg" pkgs=${data.pkgs} links=${data.links} sel=${active} setSel=${setSel} expanded=${expanded}
        toggle=${toggle} onMenu=${menu} filter=${filter} />`}`;
}
