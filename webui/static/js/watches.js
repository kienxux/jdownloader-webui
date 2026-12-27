// Watched releases: pages / feeds checked for new magnets (new episodes).
import { html, useState, adapi, usePoll, Icon, toast, errToast, confirmBox, date } from "./lib.js";
import { addLinksDialog, WATCH_EVERY } from "./linkgrabber.js";

// Pages / RSS feeds watched for new magnets (created with "Watch for updates" in Add links).
export function Watches() {
  const [list, setList] = useState(null), [busy, setBusy] = useState("");
  const load = () => adapi("watches").then(r => setList(r.watches)).catch(e => setList({ error: e.message }));
  usePoll(load, 30000);
  const act = async (id, action, body = {}, msg) => {
    setBusy(id + action);
    try { const r = await adapi(action, { id, ...body }); toast(r.result ? `Checked: ${r.result}` : msg || "Saved", "ok"); }
    catch (e) { errToast(e); } finally { setBusy(""); load(); }
  };
  const remove = async w => {
    if (await confirmBox("Stop watching", html`<p>Stop watching <b>${w.name}</b>?</p><p class="mute">Files already added stay in JDownloader.</p>`, "Stop watching", true))
      act(w.id, "watchRemove", {}, "Watch removed");
  };
  const add = () => addLinksDialog("", { watch: true }).then(load);
  const head = html`<div class="ctl" style="margin-bottom:10px">
    <span class="small mute">Releases checked for new magnets (new episodes) – new files are downloaded automatically</span><span class="spacer" />
    <button class="btn pri" onClick=${add}><${Icon} n="plus" />Watch a release</button></div>`;
  if (!list) return html`${head}<div class="card empty">Loading…</div>`;
  if (list.error) return html`${head}<div class="card"><div class="set"><div class="k bad">${list.error}</div></div></div>`;
  return html`${head}<div class="card"><h3>Watched releases</h3>
    ${!list.length ? html`<div class="set"><div class="k">None yet<small>Click <b>Watch a release</b>, paste the release's current magnet and the rutracker topic link
      (or another page / RSS feed where new magnets appear). You can also tick <b>Watch for updates</b> in Add links.</small></div><div /><div /></div>` : null}
    ${list.map(w => html`<div class="set" key=${w.id}>
      <div class="k">${w.paused ? html`<span class="mute">${w.name}</span>` : w.name}
        <small><a href=${w.url} target="_blank" rel="noopener noreferrer">${w.url}</a>${w.rt ? " · via rutracker feed" : ""}${w.filter ? ` · only "${w.filter}"` : ""}</small>
        <small>${w.paused ? html`<b>paused</b> · ` : ""}last check ${date(w.lastCheck)}: ${w.lastError ? html`<span class="bad">${w.lastError}</span>` : w.lastResult}
          ${w.lastNew ? ` · last new magnet ${date(w.lastNew)}` : ""}${w.opts?.destinationFolder ? ` · folder ${w.opts.destinationFolder}` : ""}</small></div>
      <div class="v" style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
        <select style="width:auto" value=${w.every} title="Check every" onChange=${e => act(w.id, "watchUpdate", { every: Number(e.target.value) })}>
          ${WATCH_EVERY.map(h => html`<option value=${h}>every ${h} h</option>`)}</select>
        <button class="btn sm" disabled=${!!busy} onClick=${() => act(w.id, "watchCheck")}><${Icon} n="refresh" />${busy === w.id + "watchCheck" ? "Checking…" : "Check now"}</button>
        <button class="btn sm" disabled=${!!busy} onClick=${() => act(w.id, "watchUpdate", { paused: !w.paused }, w.paused ? "Watching again" : "Paused")}>
          <${Icon} n=${w.paused ? "play" : "pause"} />${w.paused ? "Resume" : "Pause"}</button>
        <button class="btn sm danger" disabled=${!!busy} onClick=${() => remove(w)} title="Stop watching"><${Icon} n="trash" /></button></div><div /></div>`)}
  </div>`;
}
