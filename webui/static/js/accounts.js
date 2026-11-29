// Premium accounts view.
import { html, useState, useEffect, api, usePoll, Icon, openModal, openMenu, ModalHead, toast, errToast, confirmBox, size, date, favicon, Switch } from "./lib.js";

const Q = { enabled: true, error: true, trafficLeft: true, trafficMax: true, userName: true, valid: true, validUntil: true, maxResults: -1, startAt: 0 };

function accountDialog(acc) {
  return openModal(close => {
    const [hosters, setHosters] = useState([]);
    const [f, setF] = useState({ host: acc?.hostname || "", user: acc?.username || "", pass: "" });
    const [busy, setBusy] = useState(false);
    useEffect(() => { if (!acc) api("/accountsV2/listPremiumHoster").then(h => setHosters((h || []).sort())).catch(errToast); }, []);
    const submit = async e => {
      e.preventDefault(); setBusy(true);
      try {
        if (acc) await api("/accountsV2/setUserNameAndPassword", acc.uuid, f.user, f.pass);
        else await api("/accountsV2/addAccount", f.host.trim(), f.user, f.pass);
        toast(acc ? "Account updated" : "Account added – JDownloader checks it now", "ok"); close(true);
      } catch (err) { errToast(err); setBusy(false); }
    };
    return html`<form onSubmit=${submit} autocomplete="off">
      <${ModalHead} title=${acc ? "Edit account" : "Add premium account"} close=${close} />
      <div class="mb">
        <div class="field"><label>Hoster</label>
          ${acc ? html`<input type="text" value=${f.host} disabled />`
            : html`<input type="text" list="jdw-hosters" required placeholder="e.g. fshare.vn" value=${f.host} onInput=${e => setF({ ...f, host: e.target.value })} />
              <datalist id="jdw-hosters">${hosters.map(h => html`<option value=${h} />`)}</datalist>
              <div class="hint">${hosters.length} hosters support accounts</div>`}</div>
        <div class="field"><label>User name / e-mail</label><input type="text" required value=${f.user} onInput=${e => setF({ ...f, user: e.target.value })} /></div>
        <div class="field"><label>Password ${acc ? html`<span class="faint">(enter the new password)</span>` : ""}</label>
          <input type="password" required autocomplete="new-password" value=${f.pass} onInput=${e => setF({ ...f, pass: e.target.value })} /></div>
      </div>
      <footer><button type="button" class="btn" onClick=${() => close(false)}>Cancel</button><button class="btn pri" disabled=${busy}>${acc ? "Save" : "Add account"}</button></footer>
    </form>`;
  });
}

export function Accounts() {
  const [list, setList] = useState(null);
  const load = async () => setList(await api("/accountsV2/listAccounts", Q));
  usePoll(load, 5000);
  const run = async (fn, msg) => { try { await fn(); msg && toast(msg, "ok"); setTimeout(load, 400); } catch (e) { errToast(e); } };

  const status = a => {
    if (!a.enabled) return html`<span class="pill">disabled</span>`;
    if (a.errorType) return html`<span class="pill bad" title=${a.errorString || ""}>${(a.errorType || "").replace(/_/g, " ").toLowerCase()}</span>`;
    if (a.valid) return html`<span class="pill ok">valid</span>`;
    return html`<span class="pill warn">checking</span>`;
  };
  const traffic = a => a.trafficLeft == null || a.trafficLeft < 0 ? "unlimited" : `${size(a.trafficLeft)}${a.trafficMax > 0 ? " / " + size(a.trafficMax) : ""}`;
  const expires = a => {
    if (!(a.validUntil > 0)) return "–";
    const days = (a.validUntil - Date.now()) / 86400000;
    return html`<span class=${days < 0 ? "bad" : days < 3 ? "warn" : ""}>${date(a.validUntil)}${days >= 0 && days < 3 ? ` (${days < 1 ? Math.max(0, Math.round(days * 24)) + "h" : Math.round(days) + "d"} left)` : ""}</span>`;
  };

  return html`
  <div class="ctl" style="border:1px solid var(--line);border-radius:var(--radius);margin-bottom:10px">
    <button class="btn pri" onClick=${() => accountDialog().then(load)}><${Icon} n="plus" />Add account</button>
    <button class="btn" disabled=${!list?.length} onClick=${() => run(() => api("/accountsV2/refreshAccounts", list.map(a => a.uuid), true), "Refreshing all accounts")}><${Icon} n="refresh" />Refresh all</button>
    <span class="spacer" /><span class="small mute">${list ? list.length + " account(s)" : ""}</span>
  </div>
  ${!list ? html`<div class="list empty">Loading…</div>`
    : !list.length ? html`<div class="list empty"><b>No accounts</b>Add a premium account for faster downloads.</div>`
    : html`<div class="list" style="--cols: 38px minmax(160px,1fr) minmax(160px,1.2fr) 100px 190px 130px 32px">
      <div class="lhead"><div /><div>Hoster</div><div>User</div><div>Status</div><div>Expires</div><div>Traffic left</div><div /></div>
      ${list.map(a => html`<div class="row ${a.enabled ? "" : "dis"}" key=${a.uuid}>
        <div class="c-chk"><${Switch} checked=${a.enabled} onChange=${on => run(() => api(on ? "/accountsV2/enableAccounts" : "/accountsV2/disableAccounts", [a.uuid]))} /></div>
        <div class="c-nm nm"><img class="fav" src=${favicon(a.hostname)} alt="" /><div style="min-width:0"><div class="t">${a.hostname}</div>
          <div class="st" title=${a.errorString || ""}>${a.username}${a.errorString ? " · " + a.errorString : ""}</div></div></div>
        <div class="c-x st" style="font-size:13px;color:var(--txt)">${a.username}</div>
        <div class="c-prog">${status(a)}</div>
        <div class="c-x small">${expires(a)}</div>
        <div class="c-x small">${traffic(a)}</div>
        <div class="c-more"><button class="more" title="Actions" onClick=${e => {
          const r = e.currentTarget.getBoundingClientRect();
          openMenu(r.left - 200, r.bottom + 4, [
            { label: "Refresh / check now", icon: "refresh", onClick: () => run(() => api("/accountsV2/refreshAccounts", [a.uuid], true), "Checking account") },
            { label: "Change user / password…", icon: "edit", onClick: () => accountDialog(a).then(load) },
            { label: a.enabled ? "Disable" : "Enable", icon: a.enabled ? "x" : "check", onClick: () => run(() => api(a.enabled ? "/accountsV2/disableAccounts" : "/accountsV2/enableAccounts", [a.uuid])) },
            "-",
            { label: "Remove account…", icon: "trash", danger: true, onClick: async () => {
              if (await confirmBox("Remove account", `Remove the ${a.hostname} account "${a.username}"?`, "Remove", true))
                run(() => api("/accountsV2/removeAccounts", [a.uuid]), "Account removed"); } },
          ]);
        }}><${Icon} n="more" /></button></div>
      </div>`)}
    </div>`}`;
}
