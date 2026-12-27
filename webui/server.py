#!/usr/bin/env python3
"""JDownloader Web UI - backend.

Serves the single-page UI and proxies calls to JDownloader's local HTTP API
(the "deprecated API", http://127.0.0.1:3128 inside the container). Only the
Python standard library is used.

Environment
  JD_API               JDownloader API base URL          (default http://127.0.0.1:3128)
  WEBUI_PORT           port to listen on                 (default 5800)
  WEBUI_PASSWORD       password for the UI login; or
  WEBUI_PASSWORD_FILE  file containing it (e.g. a docker secret)
                       no password set -> no login (only do that behind an auth proxy!)
  WEBUI_SECRET_FILE    where the session signing key is kept (default /jdownloader/cfg/webui.secret)
  WEBUI_SESSION_DAYS   session lifetime in days          (default 30)
"""
import base64
import hashlib
import hmac
import json
import mimetypes
import os
import secrets
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = os.environ.get("WEBUI_VERSION", "dev").lstrip("v")
JD_API = os.environ.get("JD_API", "http://127.0.0.1:3128").rstrip("/")
PORT = int(os.environ.get("WEBUI_PORT", "5800"))
STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
SESSION_DAYS = float(os.environ.get("WEBUI_SESSION_DAYS", "30"))
COOKIE = "jdw_session"

# API calls the UI may never make (host power management, cloud session plumbing).
BLOCKED_PREFIXES = ("/system/shutdownOS", "/system/hibernateOS", "/system/standbyOS",
                    "/my/", "/session/", "/device/", "/log/sendLogFile", "/dev/")


def _read_password():
    pw = os.environ.get("WEBUI_PASSWORD", "")
    f = os.environ.get("WEBUI_PASSWORD_FILE", "")
    if not pw and f:
        try:
            with open(f) as fh:
                pw = fh.read().strip()
        except OSError as e:
            print("WARNING: cannot read WEBUI_PASSWORD_FILE: %s" % e, file=sys.stderr)
    return pw


PASSWORD = _read_password()


def _load_secret():
    path = os.environ.get("WEBUI_SECRET_FILE", "/jdownloader/cfg/webui.secret")
    try:
        with open(path, "rb") as fh:
            key = fh.read()
            if len(key) >= 32:
                return key
    except OSError:
        pass
    key = secrets.token_bytes(32)
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as fh:
            fh.write(key)
        os.chmod(path, 0o600)
    except OSError:
        pass  # sessions then simply do not survive a restart
    return key


SECRET = _load_secret()
# Invalidate all sessions when the password changes.
PW_TAG = hashlib.sha256(SECRET + PASSWORD.encode()).hexdigest()[:16]


def make_token():
    exp = int(time.time() + SESSION_DAYS * 86400)
    body = "%d.%s" % (exp, PW_TAG)
    sig = hmac.new(SECRET, body.encode(), hashlib.sha256).hexdigest()
    return base64.urlsafe_b64encode(("%s.%s" % (body, sig)).encode()).decode()


def check_token(tok):
    try:
        exp, tag, sig = base64.urlsafe_b64decode(tok.encode()).decode().split(".")
        good = hmac.new(SECRET, ("%s.%s" % (exp, tag)).encode(), hashlib.sha256).hexdigest()
        return hmac.compare_digest(sig, good) and tag == PW_TAG and int(exp) > time.time()
    except Exception:
        return False


_fails = {}  # ip -> [count, first_ts]  (simple login brute-force brake)


def jd_call(path, params, timeout=60):
    q = "&".join(urllib.parse.quote(json.dumps(p), safe="") for p in params)
    url = JD_API + path + ("?" + q if q else "")
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return 200, r.read()
    except urllib.error.HTTPError as e:
        body = e.read() or b""
        try:
            j = json.loads(body)
            msg = j.get("type") or j.get("message") or str(j)
        except Exception:
            msg = body.decode("utf-8", "replace")[:300] or ("HTTP %s" % e.code)
        return e.code, json.dumps({"error": msg}).encode()
    except OSError as e:
        return 502, json.dumps({"error": "JDownloader is not reachable (%s). Is it still starting?" % e}).encode()


class Handler(BaseHTTPRequestHandler):
    server_version = "jdownloader-webui/" + VERSION

    def log_message(self, fmt, *args):
        pass

    # -- helpers ---------------------------------------------------------------
    def _send(self, code, body, ctype="application/json; charset=utf-8", headers=None):
        if isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, code, obj, headers=None):
        self._send(code, json.dumps(obj), headers=headers)

    def _authed(self):
        if not PASSWORD:
            return True
        for part in (self.headers.get("Cookie") or "").split(";"):
            k, _, v = part.strip().partition("=")
            if k == COOKIE and check_token(v):
                return True
        return False

    def _body(self, limit=64 * 1024 * 1024):
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise ValueError("request too large")
        return self.rfile.read(n) if n else b""

    def _client_ip(self):
        return (self.headers.get("X-Forwarded-For") or self.client_address[0]).split(",")[0].strip()

    def _cookie(self, value, max_age):
        secure = "; Secure" if (self.headers.get("X-Forwarded-Proto") == "https") else ""
        return "%s=%s; Path=/; HttpOnly; SameSite=Strict; Max-Age=%d%s" % (COOKIE, value, max_age, secure)

    # -- routes ----------------------------------------------------------------
    def do_GET(self):
        path = urllib.parse.urlsplit(self.path).path
        if path == "/health":
            return self._send(200, "ok", "text/plain")
        if path == "/api/session":
            return self._json(200, {"authRequired": bool(PASSWORD), "authenticated": self._authed(),
                                    "version": VERSION})
        if path == "/api/favicon":
            if not self._authed():
                return self._send(401, "", "text/plain")
            host = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).get("host", [""])[0][:200]
            try:
                url = JD_API + "/content/favicon?" + urllib.parse.quote(json.dumps(host), safe="")
                with urllib.request.urlopen(url, timeout=15) as r:
                    data, ctype = r.read(), r.headers.get("Content-Type", "image/png")
                return self._send(200, data, ctype, {"Cache-Control": "private, max-age=86400"})
            except Exception:
                return self._send(404, "", "text/plain")
        if path == "/":
            path = "/index.html"
        full = os.path.normpath(os.path.join(STATIC, path.lstrip("/")))
        if not full.startswith(STATIC + os.sep) or not os.path.isfile(full):
            return self._send(404, "not found", "text/plain")
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        if full.endswith((".js", ".mjs")):
            ctype = "text/javascript"
        with open(full, "rb") as fh:
            data = fh.read()
        cache = "no-cache" if full.endswith(".html") else "public, max-age=300"
        self._send(200, data, ctype + ("; charset=utf-8" if ctype.startswith("text/") else ""),
                   {"Cache-Control": cache})

    def do_POST(self):
        path = urllib.parse.urlsplit(self.path).path
        # CSRF: browsers cannot send this custom header cross-origin without a CORS preflight.
        if self.headers.get("X-JDW") != "1":
            return self._json(403, {"error": "missing X-JDW header"})
        try:
            raw = self._body()
            req = json.loads(raw or b"{}")
        except Exception:
            return self._json(400, {"error": "bad request"})

        if path == "/api/login":
            ip = self._client_ip()
            cnt, first = _fails.get(ip, [0, time.time()])
            if time.time() - first > 900:
                cnt, first = 0, time.time()
            if cnt >= 10:
                return self._json(429, {"error": "Too many attempts, wait 15 minutes"})
            if PASSWORD and hmac.compare_digest(str(req.get("password", "")).encode(), PASSWORD.encode()):
                _fails.pop(ip, None)
                return self._json(200, {"ok": True}, {"Set-Cookie": self._cookie(make_token(),
                                                                                 int(SESSION_DAYS * 86400))})
            _fails[ip] = [cnt + 1, first]
            time.sleep(1)
            return self._json(401, {"error": "Wrong password"})

        if path == "/api/logout":
            return self._json(200, {"ok": True}, {"Set-Cookie": self._cookie("", 0)})

        if not self._authed():
            return self._json(401, {"error": "login required"})

        if path == "/api/call":
            p, params = req.get("path", ""), req.get("params", [])
            if not isinstance(p, str) or not p.startswith("/") or not isinstance(params, list):
                return self._json(400, {"error": "bad call"})
            if any(p.startswith(b) for b in BLOCKED_PREFIXES):
                return self._json(403, {"error": "this call is not allowed from the web UI"})
            code, body = jd_call(p, params)
            return self._send(code, body)

        if path.startswith("/api/fshare/"):
            return self._fshare(path[len("/api/fshare/"):], req)

        if path.startswith("/api/alldebrid/"):
            return self._alldebrid(path[len("/api/alldebrid/"):], req)

        if path == "/api/batch":
            # several calls in one round trip: [{"path":..,"params":[..]}, ...] -> [{data|error}, ...]
            calls = req.get("calls", [])
            if not isinstance(calls, list) or len(calls) > 40:
                return self._json(400, {"error": "bad batch"})
            out = []
            for c in calls:
                p, params = c.get("path", ""), c.get("params", [])
                if any(p.startswith(b) for b in BLOCKED_PREFIXES) or not p.startswith("/"):
                    out.append({"error": "not allowed"})
                    continue
                code, body = jd_call(p, params)
                try:
                    j = json.loads(body)
                except Exception:
                    j = {"error": body.decode("utf-8", "replace")[:200]}
                out.append(j if code == 200 else {"error": j.get("error", "HTTP %s" % code)})
            return self._json(200, out)

        self._json(404, {"error": "not found"})

    # -- Fshare website links -------------------------------------------------
    def _fshare(self, action, req):
        if FS is None:
            return self._json(503, {"error": "Fshare support needs a writable data folder (WEBUI_DATA_DIR) and curl"})
        if action == "status":
            return self._json(200, FSQ.status())
        if action == "settings":
            c = FS.cfg()
            if req.get("save"):
                FS.set_cfg(email=req.get("email"), password=req.get("password") or None, enabled=req.get("enabled"))
                c = FS.cfg()
            return self._json(200, {"email": c["email"], "hasPassword": bool(c["password"]), "enabled": c["enabled"]})
        if action in ("test", "login", "otp"):
            # login: {answer} = captcha sum; otp: {code} = code Fshare e-mailed
            try:
                if action == "login":
                    FS.login(answer=str(req.get("answer", "")))
                elif action == "otp":
                    FS.submit_otp(req.get("code", ""))
                elif FS.pending_otp:
                    return self._json(200, {"otp": True, "error": "Enter the code Fshare e-mailed you"})
                info = FS.account_info()
                FSQ.wake()                      # links waiting for a login continue now
                return self._json(200, info)
            except fshare.CaptchaRequired as e:
                return self._json(200, {"captcha": True, "error": str(e)})
            except fshare.OtpRequired as e:
                return self._json(200, {"otp": True, "error": str(e)})
            except fshare.FshareError as e:
                return self._json(400, {"error": str(e)})
        if action == "captcha":
            if FS.pending_otp:
                return self._json(200, {"otp": True})
            if not FS.pending:
                try:
                    FS.login()
                    FSQ.wake()
                    return self._json(200, {"captcha": False})
                except fshare.CaptchaRequired:
                    pass
                except fshare.OtpRequired:
                    return self._json(200, {"otp": True})
                except fshare.FshareError as e:
                    return self._json(400, {"error": str(e)})
            data, ctype = FS.captcha_image()
            if not data:
                return self._json(400, {"error": "could not load the captcha"})
            return self._json(200, {"captcha": True, "image": "data:%s;base64,%s" % (
                ctype.split(";")[0], base64.b64encode(data).decode())})
        if not FS.configured():
            return self._json(400, {"error": "Fshare is not set up (Settings → Fshare)"})

        if action == "add":
            # {links: text, opts: {...addLinks fields}} -> fshare links via website, the rest straight to JD
            files, folders, other = fshare.split_links(req.get("links", ""))
            opts = {k: v for k, v in (req.get("opts") or {}).items()
                    if k in ("autostart", "priority", "packageName", "destinationFolder", "extractPassword",
                             "downloadPassword", "autoExtract", "overwritePackagizerRules", "deepDecrypt")}
            if other:
                q = dict(opts, links="\n".join(other))
                code, body = jd_call("/linkgrabberv2/addLinks", [q])
                if code != 200:
                    return self._send(code, body)
            FSQ.submit([{"kind": "folder", "code": c, "opts": opts} for c in folders] +
                       [{"kind": "add", "code": c, "opts": opts} for c in files])
            return self._json(200, {"fshareFiles": len(files), "fshareFolders": len(folders), "other": len(other)})

        if action == "replace":
            # {linkIds: [...]} -> fresh website link for each fshare download (old partial file is dropped)
            ids = [int(x) for x in req.get("linkIds", []) if isinstance(x, int)]
            if not ids:
                return self._json(400, {"error": "no downloads selected"})
            code, body = jd_call("/downloadsV2/queryLinks", [{"url": True, "packageUUID": True, "finished": True,
                                                              "name": True, "maxResults": -1, "startAt": 0}])
            if code != 200:
                return self._send(code, body)
            links = [l for l in json.loads(body).get("data") or [] if l.get("uuid") in ids]
            code, body = jd_call("/downloadsV2/queryPackages", [{"saveTo": True, "maxResults": -1, "startAt": 0,
                                                                 "packageUUIDs": list({l["packageUUID"] for l in links})}])
            pkgs = {p["uuid"]: p for p in (json.loads(body).get("data") or [])} if code == 200 else {}
            jobs, skipped = [], []
            for l in links:
                c = FS.code_for(l.get("url"))
                if not c or l.get("finished"):
                    skipped.append(l.get("name"))
                    continue
                p = pkgs.get(l["packageUUID"], {})
                jobs.append({"kind": "replace", "code": c, "name": l.get("name"), "linkId": l["uuid"],
                             "pkgName": p.get("name"), "saveTo": p.get("saveTo")})
            FSQ.submit(jobs)
            return self._json(200, {"queued": len(jobs), "skipped": skipped})

        return self._json(404, {"error": "not found"})

    # -- AllDebrid magnets ----------------------------------------------------

    def _alldebrid(self, action, req):
        if AD is None:
            return self._json(503, {"error": "AllDebrid support needs a writable data folder (WEBUI_DATA_DIR)"})
        if action == "status":
            return self._json(200, ADQ.status())
        if action == "settings":
            if req.get("save"):
                AD.set_cfg(apikey=req.get("apikey") or None, enabled=req.get("enabled"), skip_dupes=req.get("skipDupes"))
                ADQ.wake()
            c = AD.cfg()
            return self._json(200, {"hasKey": bool(c["apikey"]), "enabled": c["enabled"], "skipDupes": c["skipDupes"],
                                    "history": len(AD.history)})
        if action == "test":
            try:
                info = AD.user()
                ADQ.wake()
                return self._json(200, info)
            except alldebrid.AllDebridError as e:
                return self._json(400, {"error": str(e)})
        if action == "clearHistory":
            AD.clear_history()
            return self._json(200, {"ok": True})
        if action == "cancel":
            return self._json(200, {"ok": ADQ.cancel(str(req.get("id", "")))})
        if not AD.configured():
            return self._json(400, {"error": "AllDebrid is not set up (Settings → AllDebrid)"})

        if action == "add":
            # {magnets: [...], opts: {...addLinks fields}, skipDupes: bool}
            mags, _ = alldebrid.split_magnets("\n".join(str(m) for m in req.get("magnets") or []))
            if not mags:
                return self._json(400, {"error": "no magnet links found"})
            opts = {k: v for k, v in (req.get("opts") or {}).items()
                    if k in ("autostart", "priority", "packageName", "destinationFolder", "extractPassword",
                             "downloadPassword", "autoExtract", "overwritePackagizerRules")}
            skip = req.get("skipDupes")
            ADQ.submit_magnets(mags, opts, AD.cfg()["skipDupes"] if skip is None else bool(skip))
            return self._json(200, {"magnets": len(mags)})

        if action == "replace":
            # {linkIds: [...]} -> fresh AllDebrid link for each download we sent (old partial file is dropped)
            ids = [int(x) for x in req.get("linkIds", []) if isinstance(x, int)]
            if not ids:
                return self._json(400, {"error": "no downloads selected"})
            code, body = jd_call("/downloadsV2/queryLinks", [{"url": True, "packageUUID": True, "finished": True,
                                                              "name": True, "maxResults": -1, "startAt": 0}])
            if code != 200:
                return self._send(code, body)
            links = [l for l in json.loads(body).get("data") or [] if l.get("uuid") in ids]
            code, body = jd_call("/downloadsV2/queryPackages", [{"saveTo": True, "maxResults": -1, "startAt": 0,
                                                                 "packageUUIDs": list({l["packageUUID"] for l in links})}])
            pkgs = {p["uuid"]: p for p in (json.loads(body).get("data") or [])} if code == 200 else {}
            items, skipped = [], []
            for l in links:
                src = AD.source_for(l.get("url"))
                if not src or l.get("finished"):
                    skipped.append(l.get("name"))
                    continue
                p = pkgs.get(l["packageUUID"], {})
                items.append({"source": src, "name": l.get("name"), "linkId": l["uuid"],
                              "pkgName": p.get("name"), "saveTo": p.get("saveTo")})
            ADQ.submit_replace(items)
            return self._json(200, {"queued": len(items), "skipped": skipped})

        return self._json(404, {"error": "not found"})


DATA_DIR = os.environ.get("WEBUI_DATA_DIR", "/jdownloader/cfg/webui")
FS = FSQ = None
try:
    import shutil
    import fshare
    os.makedirs(DATA_DIR, exist_ok=True)
    if shutil.which("curl") and os.access(DATA_DIR, os.W_OK):
        FS = fshare.FshareWeb(DATA_DIR)
        FSQ = fshare.FshareQueue(FS, lambda p, params: jd_call(p, params))
    else:
        print("Fshare website links disabled: needs curl and a writable %s" % DATA_DIR, flush=True)
except Exception as e:  # never let the optional feature break the UI
    print("Fshare website links disabled: %s" % e, flush=True)


AD = ADQ = None
try:
    import alldebrid
    os.makedirs(DATA_DIR, exist_ok=True)
    if os.access(DATA_DIR, os.W_OK):
        AD = alldebrid.AllDebrid(DATA_DIR)
        ADQ = alldebrid.AllDebridQueue(AD, lambda p, params: jd_call(p, params))
    else:
        print("AllDebrid magnets disabled: needs a writable %s" % DATA_DIR, flush=True)
except Exception as e:  # never let the optional feature break the UI
    print("AllDebrid magnets disabled: %s" % e, flush=True)


def main():
    if not PASSWORD:
        print("WARNING: no WEBUI_PASSWORD set - the web UI is open to anyone who can reach port %d. "
              "Only do this behind an authenticating reverse proxy." % PORT, flush=True)
    print("JDownloader Web UI %s listening on :%d (JD API %s)" % (VERSION, PORT, JD_API), flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()


if __name__ == "__main__":
    main()
