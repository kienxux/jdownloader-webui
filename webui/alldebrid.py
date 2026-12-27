"""AllDebrid magnets for JDownloader.

JDownloader cannot download torrents. This module hands magnet links to AllDebrid, waits until
AllDebrid has the files, unlocks them into normal HTTP links and adds those to JDownloader.

Duplicates: a magnet that "updates" is usually a NEW magnet (new info-hash) holding the old files
plus new ones, so the magnet itself is no use as a key. Each FILE is keyed by name + size and
skipped when it is already in JDownloader's lists or was sent before (history file).

API: https://docs.alldebrid.com/ (v4 / v4.1, Bearer api key). Standard library only.
"""
import html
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


# ------------------------------------------------------------------------------------- watches ---
INFOHASH_RE = re.compile(r"<(?:[\w-]+:)?info_?hash>\s*([0-9a-fA-F]{40}|[A-Za-z2-7]{32})\s*<", re.I)
TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.I | re.S)
WATCH_EVERY = (1, 3, 6, 12, 24)        # hours the UI offers
PAGE_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0"


ITEM_RE = re.compile(r"<(item|entry)\b.*?</\1>", re.I | re.S)
CDATA_RE = re.compile(r"<!\[CDATA\[(.*?)\]\]>", re.S)


def _magnets_in(text, title=""):
    """{hash: magnet} in a piece of (unescaped) text; magnets without a name get `title` as dn."""
    found = {}
    for m in MAGNET_RE.findall(text):
        m = m.rstrip(".,;)")
        h = magnet_hash(m)
        if h and h not in found:
            found[h] = m
    for h in INFOHASH_RE.findall(text):            # RSS feeds that only carry the info hash
        h = h.lower()
        if h not in found:
            found[h] = "magnet:?xt=urn:btih:" + h
    if title:
        for h, m in found.items():
            if not magnet_name(m):
                found[h] = m + "&dn=" + urllib.parse.quote(title)
    return found


def fetch_magnets(url):
    """Magnet links on a web page or RSS/Atom feed -> ({hash: magnet}, page title)."""
    req = urllib.request.Request(url, headers={"User-Agent": PAGE_UA, "Accept": "text/html,application/xhtml+xml,application/rss+xml,*/*"})
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            raw = r.read(8 * 1024 * 1024)
            charset = r.headers.get_content_charset() or "utf-8"
    except urllib.error.HTTPError as e:
        body = e.read(4096).decode("utf-8", "replace")
        if "Just a moment" in body or "challenges.cloudflare.com" in body:
            raise AllDebridError("the site shows a bot check (Cloudflare) to the server, so it cannot be watched automatically")
        raise AllDebridError("page answered HTTP %s" % e.code)
    except OSError as e:
        raise AllDebridError("page not reachable: %s" % e)
    text = raw.decode(charset, "replace")
    found = {}
    for item in ITEM_RE.finditer(text):           # feeds: per item, so the item title names hash-only magnets
        block = CDATA_RE.sub(r"\1", item.group(0))
        t = TITLE_RE.search(block)
        found.update({h: m for h, m in _magnets_in(html.unescape(block), html.unescape(t.group(1)).strip() if t else "").items()
                      if h not in found})
    for h, m in _magnets_in(html.unescape(text)).items():
        found.setdefault(h, m)
    t = TITLE_RE.search(text)
    return found, re.sub(r"\s+", " ", html.unescape(CDATA_RE.sub(r"\1", t.group(1)))).strip()[:200] if t else ""


# rutracker: topic pages sit behind a Cloudflare bot check, but its official Atom feeds do not.
# Each entry = a newly registered/updated torrent with topic id, current magnet and section.
# f/0 (all sections) covers ~10 h, a section feed covers weeks.
RT_TOPIC_RE = re.compile(r"https?://(?:www\.)?rutracker\.(?:org|net|nl|cr)/forum/viewtopic\.php\?(?:[^#]*&)?t=(\d+)", re.I)
RT_FEED = "https://feed.rutracker.cc/atom/f/%s.atom"
_rt_cache = {}                          # forum id -> (time, entries)
_rt_lock = threading.Lock()


def rt_feed(forum):
    """Entries of a rutracker Atom feed -> [{"topic", "magnet", "title", "forum"}] (cached 10 min)."""
    with _rt_lock:
        hit = _rt_cache.get(forum)
        if hit and time.time() - hit[0] < 600:
            return hit[1]
    req = urllib.request.Request(RT_FEED % forum, headers={"User-Agent": PAGE_UA})
    try:
        with urllib.request.urlopen(req, timeout=40) as r:
            text = r.read(8 * 1024 * 1024).decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        raise AllDebridError("rutracker feed answered HTTP %s" % e.code)
    except OSError as e:
        raise AllDebridError("rutracker feed not reachable: %s" % e)
    out = []
    for e in re.findall(r"<entry>(.*?)</entry>", text, re.S):
        topic = re.search(r"viewtopic\.php\?t=(\d+)", e)
        mag = re.search(r'href="(magnet:[^"]+)"', e)
        if not (topic and mag):
            continue
        title = re.search(r"<title>(.*?)</title>", e, re.S)
        cat = re.search(r'<category term="f-(\d+)"', e)
        out.append({"topic": topic.group(1), "magnet": html.unescape(mag.group(1)),
                    "title": html.unescape(CDATA_RE.sub(r"\1", title.group(1))).strip() if title else "",
                    "forum": cat.group(1) if cat else None})
    with _rt_lock:
        _rt_cache[forum] = (time.time(), out)
    return out


def rt_magnets(topic, forum=None):
    """Current magnet(s) of a rutracker topic from the feeds -> ({hash: magnet}, forum id or None)."""
    found, seen_forum = {}, forum
    for f in ([forum] if forum else []) + ["0"]:
        for e in rt_feed(f):
            if e["topic"] == topic:
                m = e["magnet"]
                if not magnet_name(m) and e["title"]:
                    m += "&dn=" + urllib.parse.quote(e["title"])
                found.setdefault(magnet_hash(m), m)
                seen_forum = seen_forum or e["forum"]
    return found, seen_forum


class WatchList:
    """Pages / RSS feeds that get a new magnet when a release is updated (new episode).

    Every few hours each page is read; magnets that were not there before go through the normal
    AllDebrid pipeline with "only new files", so an updated season pack only adds the new episode.
    """

    def __init__(self, queue):
        self.q, self.ad = queue, queue.ad
        self.file = os.path.join(self.ad.dir, "alldebrid_watches.json")
        self.lock = threading.Lock()
        self.watches = self.ad._load(self.file, [])
        threading.Thread(target=self._run, daemon=True).start()

    def _persist(self):
        with self.lock:
            self.ad._save(self.file, self.watches)

    def get(self, wid):
        return next((w for w in self.watches if w["id"] == wid), None)

    def list(self):
        keys = ("id", "url", "name", "every", "filter", "paused", "lastCheck", "lastResult", "lastError", "lastNew", "created", "opts",
                "rt", "rtForum")
        return [dict({k: w.get(k) for k in keys}, seen=len(w.get("seen") or [])) for w in self.watches]

    def add(self, url, opts, every=6, flt="", magnets=()):
        """Create a watch. What the page shows now counts as known; the magnets being added now are
        sent by the caller. -> (watch, info message)"""
        url = (url or "").strip()
        if not re.match(r"https?://", url, re.I):
            raise AllDebridError("enter the web address (http/https) of the page or RSS feed to watch")
        mine = {magnet_hash(m) for m in magnets}
        rt = RT_TOPIC_RE.match(url)
        if rt:
            # rutracker topic: watched through the official feeds (the page itself is behind a bot check)
            found, forum = rt_magnets(rt.group(1))
            title = ""
        else:
            forum = None
            found, title = fetch_magnets(url)
            if not found:
                raise AllDebridError("no magnet links found on that page - is it the right page, or does it need a login?")
        names = [magnet_name(m) for m in magnets if magnet_name(m)]
        w = {"id": uuid.uuid4().hex[:10], "url": url, "name": (names[0] if names else "") or title or url,
             "every": every if every in WATCH_EVERY else 6, "filter": (flt or "").strip(), "paused": False,
             "opts": opts, "seen": list(found) + [h for h in mine if h not in found], "created": int(time.time() * 1000),
             "lastCheck": int(time.time() * 1000), "lastResult": "%d magnet(s) on the page" % len(found), "lastError": "", "lastNew": 0}
        if rt:
            feed_name = next((magnet_name(m) for m in found.values() if magnet_name(m)), "")
            w.update(rt=rt.group(1), rtForum=forum, lastResult="watching the rutracker feed for topic %s" % rt.group(1),
                     name=feed_name or (names[0] if names else "") or "rutracker topic %s" % rt.group(1))
            info = "watching rutracker topic %s for new magnets (via rutracker's feed)" % rt.group(1)
        else:
            info = "watching: %d magnet(s) on the page now" % len(found)
        if rt and mine and found and not (mine & set(found)):
            self.q.submit_magnets(list(found.values()), opts, True)
            info += " - the topic already has a newer magnet than yours, it is added as well"
        elif rt:
            pass
        elif mine and not (mine & set(found)) and len(found) == 1:
            # the page already shows a newer magnet than the one pasted -> take it too (only new files are added)
            self.q.submit_magnets(list(found.values()), opts, True)
            info += " - the page has a newer magnet than yours, it is added as well"
        elif mine and not (mine & set(found)):
            info += " - your magnet is not among them, check that this is the right page"
        with self.lock:
            self.watches.append(w)
        self._persist()
        self.q._event("info", "watch added: %s (%s)" % (w["name"], info))
        return w, info

    def update(self, wid, paused=None, every=None, flt=None):
        w = self.get(wid)
        if not w:
            raise AllDebridError("watch not found")
        if paused is not None:
            w["paused"] = bool(paused)
        if every in WATCH_EVERY:
            w["every"] = every
        if flt is not None:
            w["filter"] = flt.strip()
        self._persist()
        return w

    def remove(self, wid):
        with self.lock:
            n = len(self.watches)
            self.watches = [w for w in self.watches if w["id"] != wid]
        self._persist()
        return n != len(self.watches)

    def _matches(self, w, magnet):
        words = (w.get("filter") or "").lower().split()
        if not words:
            return True
        name = (magnet_name(magnet) or "").lower()
        return all(x in name for x in words)

    def check(self, wid):
        """Read the page now; new magnets go to AllDebrid. -> result text"""
        w = self.get(wid)
        if not w:
            raise AllDebridError("watch not found")
        w["lastCheck"] = int(time.time() * 1000)
        try:
            if w.get("rt"):
                found, forum = rt_magnets(w["rt"], w.get("rtForum"))
                w["rtForum"] = forum
                if w["name"].startswith("rutracker topic "):
                    w["name"] = next((magnet_name(m) for m in found.values() if magnet_name(m)), w["name"])
            else:
                found, _ = fetch_magnets(w["url"])
        except AllDebridError as e:
            w["lastError"] = str(e)
            self._persist()
            self.q._event("error", "watch %s: %s" % (w["name"], e))
            raise
        seen = set(w.get("seen") or [])
        new = {h: m for h, m in found.items() if h not in seen}
        wanted = [m for m in new.values() if self._matches(w, m)]
        w["seen"] = (list(w.get("seen") or []) + list(new))[-1000:]
        w["lastError"] = ""
        if wanted:
            self.q.submit_magnets(wanted, w.get("opts") or {}, True)
            w["lastNew"] = w["lastCheck"]
            w["lastResult"] = "%d new magnet(s) sent to AllDebrid" % len(wanted)
            self.q._event("ok", "watch %s: %s" % (w["name"], w["lastResult"]))
        else:
            w["lastResult"] = "no update" if not new else "%d new magnet(s), none match the filter" % len(new)
        self._persist()
        return w["lastResult"]

    def _run(self):
        while True:
            time.sleep(60)
            if not self.ad.configured():
                continue
            now = time.time() * 1000
            for w in list(self.watches):
                every = w.get("every") or 6
                if w.get("rt") and not w.get("rtForum"):
                    every = min(every, 2)        # until the section is known only the ~10 h all-sections feed helps
                if w.get("paused") or now - (w.get("lastCheck") or 0) < every * 3600 * 1000:
                    continue
                try:
                    self.check(w["id"])
                except Exception:
                    pass                               # recorded on the watch and in the log
