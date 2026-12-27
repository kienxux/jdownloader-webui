// Downloads view.
import { html, useState, useMemo, api, fsapi, adapi, batch, usePoll, Icon, openMenu, toast, errToast, confirmBox, promptBox,
  copyText, size, speed, PRIORITIES } from "./lib.js";
import { Tree, selectionIds } from "./tree.js";

const LINKQ = { addedDate: true, bytesLoaded: true, bytesTotal: true, comment: true, enabled: true, eta: true,
  extractionStatus: true, finished: true, finishedDate: true, host: true, password: true, priority: true,
  running: true, skipped: true, speed: true, status: true, url: true, maxResults: -1, startAt: 0 };
const PKGQ = { bytesLoaded: true, bytesTotal: true, childCount: true, comment: true, enabled: true, eta: true,
  finished: true, hosts: true, priority: true, running: true, saveTo: true, speed: true, status: true, maxResults: -1, startAt: 0 };

const FILTERS = {
  all: ["All", () => true],
  running: ["Running", l => l.running],
  unfinished: ["Not finished", l => !l.finished],
  failed: ["Failed / skipped", l => !l.finished && (l.skipped || /error|fail|offline|not found/i.test((l.status || "") + (l.statusIconKey || "")))],
  finished: ["Finished", l => l.finished],
  disabled: ["Disabled", l => l.enabled === false],
};

export function Downloads({ onAddLinks }) {
  const [data, setData] = useState({ pkgs: [], links: [], loaded: false });
  const [sel, setSel] = useState(new Set());
  const [expanded, setExpanded] = useState(() => new Set(JSON.parse(localStorage.getItem("jdw.dl.open") || "[]")));
  const [q, setQ] = useState("");
  const [mode, setMode] = useState(localStorage.getItem("jdw.dl.filter") || "all");

  const load = async () => {
    const [pkgs, links] = await batch([["/downloadsV2/queryPackages", PKGQ], ["/downloadsV2/queryLinks", LINKQ]]);
    if (pkgs && links) setData({ pkgs, links, loaded: true });
  };
  usePoll(load, 2000);
  const refresh = () => setTimeout(load, 300);

  const toggle = u => setExpanded(s => {
    const n = new Set(s); n.has(u) ? n.delete(u) : n.add(u);
    localStorage.setItem("jdw.dl.open", JSON.stringify([...n])); return n;
  });
  const setAllOpen = on => { const n = on ? new Set(data.pkgs.map(p => p.uuid)) : new Set(); localStorage.setItem("jdw.dl.open", JSON.stringify([...n])); setExpanded(n); };

  const filter = useMemo(() => {
    const ql = q.trim().toLowerCase(), f = FILTERS[mode][1];
    if (!ql && mode === "all") return null;
    return {
      link: l => f(l) && (!ql || (l.name || "").toLowerCase().includes(ql) || (l.host || "").includes(ql)),
      pkg: p => !!ql && mode === "all" && (p.name || "").toLowerCase().includes(ql),
      expand: !!ql || mode !== "all",
    };
  }, [q, mode]);

  // ---- actions -----------------------------------------------------------
  const run = async (fn, msg) => { try { await fn(); if (msg) toast(msg, "ok"); refresh(); } catch (e) { errToast(e); } };
  const ids = s => selectionIds(s);
  const pkgOf = uuid => data.pkgs.find(p => p.uuid === uuid);
  const linkOf = uuid => data.links.find(l => l.uuid === uuid);

  const actions = {
    force: s => run(() => api("/downloadsV2/forceDownload", ids(s).linkIds, ids(s).packageIds), "Force started"),
    enable: (s, on) => run(() => api("/downloadsV2/setEnabled", on, ids(s).linkIds, ids(s).packageIds), on ? "Enabled" : "Disabled"),
    newLink: s => run(async () => {
      const { linkIds, packageIds } = ids(s);
      await api("/downloadsV2/setEnabled", false, linkIds, packageIds);
      await new Promise(r => setTimeout(r, 1200));
      await api("/downloadsV2/setEnabled", true, linkIds, packageIds);
    }, "Restarted with a new link – downloaded data is kept"),
    fastLink: async s => {
      const { linkIds, packageIds } = ids(s);
      const pk = new Set(packageIds);
      const isFs = l => /fshare\.vn\/file\/|\/\/download\d+\.fshare\.vn\//i.test(l.url || "");
      const chosen = data.links.filter(l => (linkIds.includes(l.uuid) || pk.has(l.packageUUID)) && !l.finished && isFs(l));
      if (!chosen.length) return toast("No unfinished Fshare downloads selected", "err");
      const lost = chosen.reduce((a, l) => a + (l.bytesLoaded || 0), 0);
      if (!await confirmBox("Fast Fshare link", html`<p>Get a fresh <b>website</b> link (full speed) for ${chosen.length} Fshare download(s)?</p>
        <p class="bad">These files <b>restart from 0</b> – the ${size(lost)} downloaded so far are deleted (JDownloader cannot move progress to a new link).</p>
        <p class="mute">Links are fetched one by one, a few seconds each.</p>`, "Get fast links")) return;
      run(async () => { const r = await fsapi("replace", { linkIds: chosen.map(l => l.uuid) });
        if (r.skipped?.length) toast(`${r.skipped.length} skipped (not an Fshare link we know)`, "err"); },
        "Fetching fast Fshare links…");
    },
    adLink: async s => {
      const { linkIds, packageIds } = ids(s);
      const pk = new Set(packageIds);
      const chosen = data.links.filter(l => (linkIds.includes(l.uuid) || pk.has(l.packageUUID)) && !l.finished);
      if (!chosen.length) return toast("No unfinished downloads selected", "err");
      const lost = chosen.reduce((a, l) => a + (l.bytesLoaded || 0), 0);
      if (!await confirmBox("Fresh AllDebrid link", html`<p>Unlock a new AllDebrid link for ${chosen.length} download(s) that came from a magnet (use it when the old link expired)?</p>
        <p class="bad">These files <b>restart from 0</b> – the ${size(lost)} downloaded so far are deleted.</p>`, "Get fresh links")) return;
      run(async () => { const r = await adapi("replace", { linkIds: chosen.map(l => l.uuid) });
        if (r.skipped?.length) toast(`${r.skipped.length} skipped (not added from a magnet)`, "err"); },
        "Fetching fresh AllDebrid links…");
    },
    resume: s => run(() => api("/downloadsV2/resumeLinks", ids(s).linkIds, ids(s).packageIds), "Resumed"),
    unskip: s => run(() => api("/downloadsV2/unskip", ids(s).packageIds, ids(s).linkIds, null), "Unskipped"),
    check: s => run(() => api("/downloadsV2/startOnlineStatusCheck", ids(s).linkIds, ids(s).packageIds), "Online check started"),
    prio: (s, p) => run(() => api("/downloadsV2/setPriority", p, ids(s).linkIds, ids(s).packageIds), "Priority: " + p.toLowerCase()),
    rename: async s => {
      const { linkIds, packageIds } = ids(s);
      if (packageIds.length === 1 && !linkIds.length) {
        const p = pkgOf(packageIds[0]); const n = await promptBox("Rename package", "New name", p?.name || "");
        if (n) run(() => api("/downloadsV2/renamePackage", packageIds[0], n), "Renamed");
      } else if (linkIds.length === 1) {
        const l = linkOf(linkIds[0]); const n = await promptBox("Rename file", "New file name", l?.name || "");
        if (n) run(() => api("/downloadsV2/renameLink", linkIds[0], n), "Renamed");
      }
    },
    newPkg: async s => {
      const { linkIds, packageIds } = ids(s);
      const first = linkOf(linkIds[0]) || pkgOf(packageIds[0]);
      const n = await promptBox("Move to new package", "Package name", first?.name?.replace(/\.[^.]+$/, "") || "");
      if (n) run(() => api("/downloadsV2/movetoNewPackage", linkIds, packageIds, n, null), "Moved");
    },
    folder: async s => {
      const { linkIds, packageIds } = ids(s);
      const pids = new Set(packageIds);
      linkIds.forEach(id => { const l = linkOf(id); l && pids.add(l.packageUUID); });
      const cur = pkgOf([...pids][0])?.saveTo || "";
      const d = await promptBox("Change download folder", "Folder", cur, "Save", "Applies to the whole package(s). Files already downloaded are moved by JDownloader.");
      if (d) run(() => api("/downloadsV2/setDownloadDirectory", d, [...pids]), "Folder changed");
    },
    password: async s => {
      const p = await promptBox("Download password", "Password for the hoster / file", "");
      if (p != null) run(() => api("/downloadsV2/setDownloadPassword", ids(s).linkIds, ids(s).packageIds, p), "Password set");
    },
    comment: async s => {
      const c = await promptBox("Comment", "Comment", "");
      if (c != null) run(() => api("/downloadsV2/setComment", ids(s).linkIds, ids(s).packageIds, true, c), "Comment set");
    },
    stopMark: s => { const { linkIds, packageIds } = ids(s);
      run(() => api("/downloadsV2/setStopMark", linkIds[0] ?? -1, linkIds.length ? -1 : packageIds[0]), "Stop mark set – JD stops after this"); },
    removeStopMark: () => run(() => api("/downloadsV2/removeStopMark"), "Stop mark removed"),
    copy: async s => {
      try { const r = await api("/downloadsV2/getDownloadUrls", ids(s).linkIds, ids(s).packageIds, ["ORIGIN", "CONTENT"]);
        copyText(Object.keys(r || {}).join("\n")); } catch (e) { errToast(e); }
    },
    reset: async s => {
      if (await confirmBox("Reset downloads", html`<p>Reset ${s.size} selected item(s)?</p><p class="bad"><b>Downloaded data is deleted</b> and the files start again from 0.</p><p class="mute">To only get a new link and keep the data, use <b>New link</b>.</p>`, "Reset", true))
        run(() => api("/downloadsV2/resetLinks", ids(s).linkIds, ids(s).packageIds), "Reset");
    },
    remove: async s => {
      if (await confirmBox("Remove from list", html`<p>Remove ${s.size} selected item(s) from the download list?</p><p class="mute">Files on disk are kept.</p>`, "Remove"))
        run(async () => { await api("/downloadsV2/removeLinks", ids(s).linkIds, ids(s).packageIds); setSel(new Set()); }, "Removed");
    },
    del: async s => {
      if (await confirmBox("Delete files", html`<p>Remove ${s.size} selected item(s) <b class="bad">and delete their files from disk</b>?</p>`, "Delete files", true))
        run(async () => { await api("/downloadsV2/cleanup", ids(s).linkIds, ids(s).packageIds, "DELETE_ALL", "REMOVE_LINKS_AND_DELETE_FILES", "SELECTED"); setSel(new Set()); }, "Deleted");
    },
  };

  const menu = (x, y, s) => {
    const { linkIds, packageIds } = ids(s);
    const single = linkIds.length + packageIds.length === 1;
    openMenu(x, y, [
      { header: `${s.size} selected` },
      { label: "Start now (force)", icon: "play", onClick: () => actions.force(s) },
      { label: "New link (keep downloaded data)", icon: "refresh", onClick: () => actions.newLink(s) },
      { label: "Fast Fshare link (website, restarts file)", icon: "gauge", onClick: () => actions.fastLink(s) },
      { label: "Fresh AllDebrid link (magnet, restarts file)", icon: "link", onClick: () => actions.adLink(s) },
      { label: "Enable", icon: "check", onClick: () => actions.enable(s, true) },
      { label: "Disable", icon: "x", onClick: () => actions.enable(s, false) },
      { label: "Resume", icon: "play", onClick: () => actions.resume(s) },
      { label: "Unskip", icon: "flag", onClick: () => actions.unskip(s) },
      { label: "Check online status", icon: "wifi", onClick: () => actions.check(s) },
      "-", { header: "Priority" },
      { chips: PRIORITIES.map(p => ({ label: p.charAt(0) + p.slice(1).toLowerCase(), onClick: () => actions.prio(s, p) })) },
      "-",
      { label: "Rename…", icon: "edit", disabled: !single, onClick: () => actions.rename(s) },
      { label: "Move to new package…", icon: "layers", onClick: () => actions.newPkg(s) },
      { label: "Change download folder…", icon: "folder", onClick: () => actions.folder(s) },
      { label: "Set download password…", icon: "key", onClick: () => actions.password(s) },
      { label: "Set comment…", icon: "edit", onClick: () => actions.comment(s) },
      { label: "Stop after this", icon: "flag", disabled: !single, onClick: () => actions.stopMark(s) },
      { label: "Copy links", icon: "copy", onClick: () => actions.copy(s) },
      "-",
      { label: "Reset (delete data, start over)…", icon: "refresh", danger: true, onClick: () => actions.reset(s) },
      { label: "Remove from list…", icon: "x", onClick: () => actions.remove(s) },
      { label: "Delete files…", icon: "trash", danger: true, onClick: () => actions.del(s) },
    ]);
  };

  const cleanupMenu = e => {
    const r = e.currentTarget.getBoundingClientRect();
    const c = (action, label) => ({ label, onClick: async () => {
      if (await confirmBox("Clean up", html`<p>${label}?</p><p class="mute">Only the list entries are removed, files on disk stay.</p>`, "Clean up"))
        run(() => api("/downloadsV2/cleanup", [], [], action, "REMOVE_LINKS_ONLY", "ALL"), "Cleaned up");
    } });
    openMenu(r.left, r.bottom + 4, [
      { header: "Remove from list" },
      c("DELETE_FINISHED", "Remove all finished downloads"),
      c("DELETE_FAILED", "Remove all failed downloads"),
      c("DELETE_OFFLINE", "Remove all offline downloads"),
      c("DELETE_DISABLED", "Remove all disabled downloads"),
      c("DELETE_DUPE", "Remove duplicates"),
      "-", { label: "Remove stop mark", icon: "flag", onClick: actions.removeStopMark },
    ]);
  };

  const s = sel;
  const valid = new Set([...data.pkgs.map(p => "p" + p.uuid), ...data.links.map(l => "l" + l.uuid)]);
  const active = new Set([...s].filter(k => valid.has(k)));
  const left = data.links.filter(l => !l.finished).length;
  const totalLeft = data.links.filter(l => !l.finished).reduce((a, l) => a + Math.max(0, (l.bytesTotal || 0) - (l.bytesLoaded || 0)), 0);

  return html`
  <div class="ctl" style="border:1px solid var(--line);border-radius:var(--radius);margin-bottom:10px">
    <input type="search" class="search" placeholder="Search files…" value=${q} onInput=${e => setQ(e.target.value)} />
    <select value=${mode} onChange=${e => { setMode(e.target.value); localStorage.setItem("jdw.dl.filter", e.target.value); }}>
      ${Object.entries(FILTERS).map(([k, [label]]) => html`<option value=${k}>${label}</option>`)}
    </select>
    <div class="seg hide-sm"><button class="btn sm" onClick=${() => setAllOpen(true)}>Expand all</button><button class="btn sm" onClick=${() => setAllOpen(false)}>Collapse all</button></div>
    <button class="btn sm" onClick=${cleanupMenu}><${Icon} n="broom" />Clean up</button>
    <span class="spacer" />
    <span class="small mute hide-md">${data.pkgs.length} packages · ${data.links.length} files · ${left} left (${size(totalLeft)})</span>
  </div>
  ${active.size ? html`<div class="ctl selbar" style="border:1px solid var(--acc);border-radius:var(--radius);margin-bottom:10px;background:var(--acc-soft)">
    <b class="small">${active.size} selected</b>
    <button class="btn sm" onClick=${() => actions.force(active)}><${Icon} n="play" />Start</button>
    <button class="btn sm" onClick=${() => actions.newLink(active)} title="Disable + enable: keeps the downloaded part and fetches a new link"><${Icon} n="refresh" />New link</button>
    <button class="btn sm" onClick=${() => actions.fastLink(active)} title="Fshare: replace with a full-speed website link (file restarts from 0)"><${Icon} n="gauge" />Fast Fshare link</button>
    <button class="btn sm" onClick=${() => actions.enable(active, true)}>Enable</button>
    <button class="btn sm" onClick=${() => actions.enable(active, false)}>Disable</button>
    <button class="btn sm" onClick=${e => { const r = e.currentTarget.getBoundingClientRect(); menu(r.left, r.bottom + 4, active); }}><${Icon} n="more" />More</button>
    <button class="btn sm danger" onClick=${() => actions.remove(active)}><${Icon} n="x" />Remove</button>
    <span class="spacer" /><button class="btn sm" onClick=${() => setSel(new Set())}>Clear selection</button>
  </div>` : null}
  ${!data.loaded ? html`<div class="list empty">Loading…</div>`
    : !data.pkgs.length ? html`<div class="list empty"><b>No downloads</b>Add links to get started.<br /><br />
        <button class="btn pri" onClick=${onAddLinks}><${Icon} n="plus" />Add links</button></div>`
    : html`<${Tree} kind="dl" pkgs=${data.pkgs} links=${data.links} sel=${active} setSel=${setSel} expanded=${expanded}
        toggle=${toggle} onMenu=${menu} filter=${filter} />`}`;
}
