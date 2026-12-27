"""AllDebrid magnets for JDownloader.

JDownloader cannot download torrents. This module hands magnet links to AllDebrid, waits until
AllDebrid has the files, unlocks them into normal HTTP links and adds those to JDownloader.

Duplicates: a magnet that "updates" is usually a NEW magnet (new info-hash) holding the old files
plus new ones, so the magnet itself is no use as a key. Each FILE is keyed by name + size and
skipped when it is already in JDownloader's lists or was sent before (history file).

API: https://docs.alldebrid.com/ (v4 / v4.1, Bearer api key). Standard library only.
"""
import json
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections import deque

API = "https://api.alldebrid.com"
UA = "jdownloader-webui"
POLL = 10                  # seconds between status checks of magnets AllDebrid is still downloading
MAGNET_RE = re.compile(r"magnet:\?[^\s<>\"']+", re.I)
HISTORY_MAX = 50000
ERROR_CODES = {5: "upload failed", 6: "internal error while unpacking", 7: "not downloaded within 20 min",
               8: "file too big", 9: "internal error", 10: "download took more than 72h",
               11: "deleted on the hoster website", 12: "processing failed", 13: "processing failed",
               14: "error while contacting the tracker", 15: "no peers - files not available"}


class AllDebridError(RuntimeError):
    def __init__(self, msg, code=""):
        super().__init__(msg)
        self.code = code


class AuthError(AllDebridError):
    """Bad / missing api key, blocked IP or banned account - waits for the user."""


def split_magnets(text):
    """-> (unique magnet links, text without them)"""
    mags = [m.rstrip(".,;)") for m in MAGNET_RE.findall(text or "")]
    return list(dict.fromkeys(mags)), MAGNET_RE.sub(" ", text or "")


def magnet_hash(magnet):
    m = re.search(r"xt=urn:btih:([0-9a-zA-Z]+)", magnet or "")
    return m.group(1).lower() if m else ""


def magnet_name(magnet):
    q = urllib.parse.parse_qs(urllib.parse.urlsplit(magnet).query)
    return (q.get("dn") or [""])[0]


def file_key(name, size):
    return "%s|%s" % ((name or "").strip().lower(), int(size or 0))


class AllDebrid:
    def __init__(self, data_dir):
        self.dir = data_dir
        self.cfg_file = os.path.join(data_dir, "alldebrid.json")
        self.hist_file = os.path.join(data_dir, "alldebrid_history.json")
        self.map_file = os.path.join(data_dir, "alldebrid_links.json")
        self.flock = threading.Lock()
        self.last_error = ""
        self.auth_ok = None
        self.history = self._load(self.hist_file, {})     # file_key -> {"n", "p", "h", "t"}
        self._map = self._load(self.map_file, {})          # direct url -> alldebrid.com/f/ link

    # ---------------------------------------------------------------- storage ---
    @staticmethod
    def _load(path, default):
        try:
            with open(path) as f:
                return json.load(f)
        except (OSError, ValueError):
            return default

    def _save(self, path, obj):
        tmp = path + ".tmp"
        with open(tmp, "w") as f:
            json.dump(obj, f)
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)

    def cfg(self):
        c = {"apikey": "", "enabled": True, "skipDupes": True}
        c.update(self._load(self.cfg_file, {}))
        return c

    def set_cfg(self, apikey=None, enabled=None, skip_dupes=None):
        c = self.cfg()
        if apikey:
            c["apikey"] = apikey.strip()
            self.auth_ok, self.last_error = None, ""
        if enabled is not None:
            c["enabled"] = bool(enabled)
        if skip_dupes is not None:
            c["skipDupes"] = bool(skip_dupes)
        self._save(self.cfg_file, c)

    def configured(self):
        c = self.cfg()
        return bool(c["enabled"] and c["apikey"])

    def remember_sent(self, files, mhash):
        with self.flock:
            now = int(time.time())
            for f in files:
                self.history[file_key(f["name"], f["size"])] = {"n": f["name"], "p": f["path"], "h": mhash, "t": now}
            if len(self.history) > HISTORY_MAX:
                for k in sorted(self.history, key=lambda k: self.history[k].get("t", 0))[:len(self.history) - HISTORY_MAX]:
                    del self.history[k]
            self._save(self.hist_file, self.history)

    def clear_history(self):
        with self.flock:
            self.history = {}
            self._save(self.hist_file, self.history)

    def remember_link(self, direct, source):
        with self.flock:
            self._map[direct] = source
            if len(self._map) > 20000:
                for k in list(self._map)[:5000]:
                    del self._map[k]
            self._save(self.map_file, self._map)

    def source_for(self, url):
        return self._map.get(url)

    # -------------------------------------------------------------------- api ---
    def api(self, path, fields=None, timeout=60, method="POST"):
        key = self.cfg()["apikey"]
        if not key:
            raise AuthError("AllDebrid API key not set (Settings → AllDebrid)", "AUTH_MISSING_APIKEY")
        data = urllib.parse.urlencode(fields or [], doseq=True).encode() if method == "POST" else None
        req = urllib.request.Request(API + path, data=data, method=method,
                                     headers={"Authorization": "Bearer " + key, "User-Agent": UA,
                                              "Content-Type": "application/x-www-form-urlencoded"})
        for attempt in range(4):
            try:
                with urllib.request.urlopen(req, timeout=timeout) as r:
                    body = r.read()
                break
            except urllib.error.HTTPError as e:
                body = e.read() or b""
                if e.code in (429, 500, 502, 503, 504) and attempt < 3:
                    time.sleep(3 * (attempt + 1))
                    continue
                break
            except OSError as e:
                if attempt < 3:
                    time.sleep(3 * (attempt + 1))
                    continue
                raise AllDebridError("AllDebrid not reachable: %s" % e)
        try:
            j = json.loads(body)
        except ValueError:
            raise AllDebridError("AllDebrid: unexpected answer")
        if j.get("status") != "success":
            err = j.get("error") or {}
            code, msg = err.get("code", ""), "AllDebrid: %s" % (err.get("message") or "error")
            if code.startswith("AUTH_") or code in ("MUST_BE_PREMIUM", "MAGNET_MUST_BE_PREMIUM"):
                self.auth_ok, self.last_error = False, msg
                raise AuthError(msg, code)
            raise AllDebridError(msg, code)
        self.auth_ok = True
        return j.get("data") or {}

    def user(self):
        u = self.api("/v4/user", method="GET").get("user") or {}
        until = int(u.get("premiumUntil") or 0)
        return {"username": u.get("username", ""), "premium": bool(u.get("isPremium")),
                "premiumUntil": until * 1000 if until else 0}

    def upload(self, magnet):
        """-> {"id", "name", "hash", "ready"}"""
        mags = self.api("/v4/magnet/upload", [("magnets[]", magnet)]).get("magnets") or []
        if not mags:
            raise AllDebridError("AllDebrid: no answer for the magnet")
        m = mags[0]
        if m.get("error"):
            raise AllDebridError("AllDebrid: %s" % m["error"].get("message", "magnet rejected"), m["error"].get("code", ""))
        return m

    def status(self, mid):
        mags = self.api("/v4.1/magnet/status", [("id", mid)]).get("magnets")
        if isinstance(mags, list):
            mags = next((m for m in mags if str(m.get("id")) == str(mid)), None)
        if not mags:
            raise AllDebridError("AllDebrid: magnet %s is gone (deleted on AllDebrid?)" % mid, "MAGNET_INVALID_ID")
        return mags

    def files(self, mid):
        """-> [{"path": "sub/dir", "name", "size", "link"}] (flattened folder tree)"""
        mags = self.api("/v4/magnet/files", [("id[]", mid)]).get("magnets") or []
        m = next((x for x in mags if str(x.get("id")) == str(mid)), mags[0] if mags else None)
        if not m or m.get("error"):
            raise AllDebridError("AllDebrid: %s" % ((m or {}).get("error") or {}).get("message", "no file list"))
        out = []

        def walk(nodes, path):
            for n in nodes or []:
                if "e" in n:
                    walk(n["e"], (path + "/" + n.get("n", "")).strip("/"))
                elif n.get("l"):
                    out.append({"path": path, "name": n.get("n", ""), "size": int(n.get("s") or 0), "link": n["l"]})
        walk(m.get("files"), "")
        return out

    def unlock(self, link):
        """alldebrid.com/f/... (or any supported hoster link) -> direct download URL"""
        d = self.api("/v4/link/unlock", [("link", link)])
        if d.get("link"):
            return d["link"]
        if d.get("delayed"):
            for _ in range(60):                      # up to ~5 minutes
                time.sleep(5)
                st = self.api("/v4/link/delayed", [("id", d["delayed"])])
                if st.get("status") == 2 and st.get("link"):
                    return st["link"]
                if st.get("status") == 3:
                    break
        raise AllDebridError("AllDebrid could not generate a download link")


class AllDebridQueue:
    """Background worker: magnet -> AllDebrid -> wait until ready -> new files -> JDownloader.

    Jobs are kept on disk, so magnets AllDebrid is still downloading survive a restart.
    """

    def __init__(self, ad, jd_call):
        self.ad, self.jd_call = ad, jd_call
        self.jobs_file = os.path.join(ad.dir, "alldebrid_jobs.json")
        self.jobs = self.ad._load(self.jobs_file, [])
        for j in self.jobs:                          # interrupted mid-way -> do that step again
            if j["state"] == "sending":
                j["state"] = "waiting"
        self.cv = threading.Condition()
        self.events = deque(maxlen=60)
        self.done = 0
        threading.Thread(target=self._run, daemon=True).start()

    def _event(self, kind, msg):
        self.events.append({"ts": int(time.time() * 1000), "kind": kind, "msg": msg})
        print("alldebrid %s: %s" % (kind, msg), flush=True)

    def _persist(self):
        self.ad._save(self.jobs_file, self.jobs)

    def status(self):
        with self.cv:
            jobs = [{k: j.get(k) for k in ("id", "name", "state", "progress", "detail")} for j in self.jobs]
        return {"configured": self.ad.configured(), "authOk": self.ad.auth_ok, "lastError": self.ad.last_error,
                "jobs": jobs, "done": self.done, "history": len(self.ad.history), "events": list(self.events)[-20:]}

    def wake(self):
        with self.cv:
            self.cv.notify_all()

    def submit_magnets(self, magnets, opts, skip_dupes):
        with self.cv:
            for m in magnets:
                self.jobs.append({"id": uuid.uuid4().hex[:12], "kind": "magnet", "magnet": m, "opts": opts,
                                  "skip": bool(skip_dupes), "name": magnet_name(m) or magnet_hash(m) or "magnet",
                                  "state": "new", "progress": 0, "detail": "queued", "added": int(time.time())})
            self._persist()
            self.cv.notify_all()

    def submit_replace(self, items):
        with self.cv:
            for it in items:
                self.jobs.append(dict(it, id=uuid.uuid4().hex[:12], kind="replace", state="new", progress=0, detail="queued"))
            self._persist()
            self.cv.notify_all()

    def cancel(self, job_id):
        with self.cv:
            n = len(self.jobs)
            self.jobs = [j for j in self.jobs if j["id"] != job_id]
            self._persist()
            return n != len(self.jobs)

    # ------------------------------------------------------------------ worker ---
    def _run(self):
        while True:
            with self.cv:
                while not self.jobs or not self.ad.configured():
                    self.cv.wait(timeout=60)
                jobs = list(self.jobs)
            busy_waiting = False
            for job in jobs:
                with self.cv:
                    if job not in self.jobs:         # cancelled meanwhile
                        continue
                try:
                    finished = self._step(job)
                except AuthError as e:
                    self._event("error", "%s - %d job(s) waiting" % (e, len(self.jobs)))
                    with self.cv:
                        self.cv.wait(timeout=300)    # until settings change (wake) or 5 min
                    break
                except Exception as e:
                    finished = True
                    self.ad.last_error = str(e)
                    self._event("error", "%s: %s" % (job.get("name"), e))
                with self.cv:
                    if finished and job in self.jobs:
                        self.jobs.remove(job)
                    self._persist()
                if not finished:
                    busy_waiting = True
            if busy_waiting:
                with self.cv:
                    self.cv.wait(timeout=POLL)

    def _step(self, job):
        """Advance a job by one step. True = job finished (done or failed)."""
        if job["kind"] == "replace":
            self._replace(job)
            return True
        if job["state"] == "new":
            m = self.ad.upload(job["magnet"])
            job.update(adId=m.get("id"), hash=m.get("hash") or magnet_hash(job["magnet"]),
                       state="waiting", detail="AllDebrid is fetching the torrent")
            if m.get("name") and m["name"] != "noname":
                job["name"] = m["name"]
            self._event("info", "%s: sent to AllDebrid%s" % (job["name"], " (cached, ready)" if m.get("ready") else ""))
        if job["state"] == "waiting":
            st = self.ad.status(job["adId"])
            code = int(st.get("statusCode") or 0)
            if st.get("filename"):
                job["name"] = st["filename"]
            if code >= 5:
                raise AllDebridError("AllDebrid: %s" % ERROR_CODES.get(code, st.get("status") or "error %s" % code))
            if code != 4:
                size, got = st.get("size") or 0, st.get("downloaded") or 0
                job["progress"] = round(100.0 * got / size, 1) if size else 0
                job["detail"] = "%s%s" % (st.get("status") or "processing",
                                          " · %d seeders" % st["seeders"] if st.get("seeders") is not None and code == 1 else "")
                return False
            job.update(state="sending", progress=100, detail="unlocking links")
            self._persist()
        if job["state"] == "sending":
            self._send(job)
            return True
        return True

    def _jd(self, path, *params):
        code, body = self.jd_call(path, list(params))
        if code != 200:
            raise AllDebridError("JDownloader: %s" % body.decode("utf-8", "replace")[:200])
        return json.loads(body).get("data")

    def _add(self, q):
        """addLinks; with autostart, move the links to the download list and start them ourselves.

        JDownloader's own auto-confirm for 'autostart' links is not dependable (and is off when the
        global Linkgrabber auto-confirm is off), so magnet files would sit in the link grabber.
        Links are found again by URL (JD's jobUUIDs filter does not match addLinks job ids).
        """
        self._jd("/linkgrabberv2/addLinks", q)
        if not q.get("autostart"):
            return
        urls = set(q["links"].split("\n"))
        links, deadline = [], time.time() + 90
        while time.time() < deadline:
            time.sleep(3)
            links = [l for l in self._jd("/linkgrabberv2/queryLinks", {"url": True, "availability": True,
                                                                       "maxResults": -1, "startAt": 0}) or []
                     if l.get("url") in urls]
            if len(links) >= len(urls) and all(l.get("availability") not in (None, "UNKNOWN") for l in links):
                break
            if not links and time.time() > deadline - 60:
                return                          # not in the grabber after 30 s: JD confirmed them itself
        if links:
            self._jd("/linkgrabberv2/moveToDownloadlist", [l["uuid"] for l in links], [])
            self._jd("/downloadcontroller/start")

    def _in_jd(self):
        """name|size keys of everything in JD, plus bare names of links whose size is not known yet."""
        keys, names = set(), set()
        for path in ("/downloadsV2/queryLinks", "/linkgrabberv2/queryLinks"):
            for l in self._jd(path, {"name": True, "bytesTotal": True, "maxResults": -1, "startAt": 0}) or []:
                n = (l.get("name") or "").strip().lower()
                if (l.get("bytesTotal") or 0) > 0:
                    keys.add(file_key(n, l["bytesTotal"]))
                else:
                    names.add(n)
        return keys, names

    def _send(self, job):
        files = self.ad.files(job["adId"])
        if not files:
            raise AllDebridError("AllDebrid lists no files for this magnet")
        new, skipped = files, []
        if job.get("skip"):
            keys, names = self._in_jd()
            new = []
            for f in files:
                k = file_key(f["name"], f["size"])
                if k in self.ad.history or k in keys or f["name"].strip().lower() in names:
                    skipped.append(f)
                else:
                    new.append(f)
        if not new:
            self._event("ok", "%s: nothing new (%d file(s) already added before)" % (job["name"], len(files)))
            self.done += 1
            return
        opts = {k: v for k, v in (job.get("opts") or {}).items() if v not in (None, "")}
        base = opts.get("destinationFolder") or ""
        opts.setdefault("packageName", job["name"])
        groups, failed = {}, []
        for i, f in enumerate(new):
            job["detail"] = "unlocking %d/%d" % (i + 1, len(new))
            try:
                url = self.ad.unlock(f["link"])
            except AuthError:
                raise
            except AllDebridError as e:
                failed.append("%s (%s)" % (f["name"], e))
                continue
            self.ad.remember_link(url, f["link"])
            groups.setdefault(f["path"], []).append((f, url))
        for sub, items in groups.items():
            q = dict(opts, links="\n".join(u for _, u in items))
            if sub and base:
                q["destinationFolder"] = base.rstrip("/") + "/" + sub
            self._add(q)
            self.ad.remember_sent([f for f, _ in items], job.get("hash", ""))
        sent = sum(len(v) for v in groups.values())
        msg = "%s: %d new file(s) added" % (job["name"], sent)
        if skipped:
            msg += ", %d skipped (already had them)" % len(skipped)
        self._event("ok", msg)
        for fl in failed:
            self._event("error", "%s: could not unlock %s" % (job["name"], fl))
        self.done += 1

    def _replace(self, job):
        """Fresh AllDebrid link for a download (expired link). The old partial file is dropped."""
        url = self.ad.unlock(job["source"])
        self.ad.remember_link(url, job["source"])
        self._jd("/downloadsV2/cleanup", [job["linkId"]], [], "DELETE_ALL", "REMOVE_LINKS_AND_DELETE_FILES", "SELECTED")
        q = {"links": url, "autostart": True, "overwritePackagizerRules": True}
        if job.get("pkgName"):
            q["packageName"] = job["pkgName"]
        if job.get("saveTo"):
            q["destinationFolder"] = job["saveTo"]
        self._add(q)
        self._event("ok", "fresh AllDebrid link: %s" % job.get("name"))
        self.done += 1
