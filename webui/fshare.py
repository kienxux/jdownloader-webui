"""Fshare.vn website links for JDownloader.

JDownloader's Fshare plugin only uses api.fshare.vn, and Fshare throttles API-generated
download links to ~50 KB/s while links generated on the website run at full speed. This
module logs in to the Fshare WEBSITE with the user's VIP account (like a browser), turns
fshare.vn/file/... (and folder) links into direct website links and hands those to JD.

All HTTP to www.fshare.vn goes through the `curl` binary with a Firefox User-Agent:
Fshare's WAF answers Python's HTTP stack (and Chrome UAs without Chrome TLS) with 412/500
and then blocks the whole IP for a while. Requests are spaced out; any block pauses all
Fshare traffic for 30 minutes.
"""
import html
import json
import os
import re
import subprocess
import tempfile
import threading
import time
import urllib.parse
from collections import deque

BASE = "https://www.fshare.vn"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0"
MIN_GAP = 2.5          # seconds between two requests to www.fshare.vn
BLOCK_PAUSE = 30 * 60
# debug only: WEBUI_FSHARE_TRACE=true logs login requests/pages to <data>/login_trace.log
TRACE_ENABLED = os.environ.get("WEBUI_FSHARE_TRACE", "").lower() in ("1", "true", "yes")
FILE_RE = re.compile(r"https?://(?:www\.)?fshare\.vn/file/([0-9A-Za-z]+)")
FOLDER_RE = re.compile(r"https?://(?:www\.)?fshare\.vn/folder/([0-9A-Za-z]+)")
DIRECT_RE = re.compile(r"https?://download\d+\.fshare\.vn/(?:dl|vip)/")
URL_RE = re.compile(r"[a-z][a-z0-9+.-]*://[^\s<>\"']+", re.I)


class FshareError(RuntimeError):
    pass


class Blocked(FshareError):
    pass


class LoginRequired(FshareError):
    pass


class CaptchaRequired(LoginRequired):
    """Fshare wants the 'not a robot' sum solved - a human answers it in the web UI."""


class OtpRequired(LoginRequired):
    """Fshare e-mailed a one-time code - a human types it in the web UI."""


class FshareWeb:
    def __init__(self, data_dir):
        self.dir = data_dir
        self.jar = os.path.join(data_dir, "fshare_cookies.txt")
        self.cfg_file = os.path.join(data_dir, "fshare.json")
        self.map_file = os.path.join(data_dir, "fshare_links.json")
        self.lock = threading.Lock()          # one request at a time
        self.last = 0.0
        self.blocked_until = 0.0
        self.csrf = None
        self.logged_in = None
        self.last_error = ""
        self.quota = ""
        self.pending = None        # {"csrf", "captcha"} while a login captcha waits for the user
        self.pending_otp = None    # {"action", "fields", "code_field"} while an e-mail code is expected
        self.trace = False         # during login: log requests to data/login_trace.log if WEBUI_FSHARE_TRACE (password masked)
        self.last_url = ""
        self._map = self._load(self.map_file, {})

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
        c = {"email": "", "password": "", "enabled": True}
        c.update(self._load(self.cfg_file, {}))
        return c

    def set_cfg(self, email=None, password=None, enabled=None):
        c = self.cfg()
        if email is not None:
            c["email"] = email.strip()
        if password:
            c["password"] = password
        if enabled is not None:
            c["enabled"] = bool(enabled)
        self._save(self.cfg_file, c)
        if email is not None or password:
            self.logged_in, self.csrf, self.blocked_until, self.last_error = None, None, 0.0, ""
            try:
                os.unlink(self.jar)
            except OSError:
                pass

    def configured(self):
        c = self.cfg()
        return bool(c["enabled"] and c["email"] and c["password"])

    def remember(self, direct_url, code):
        """Remember which fshare file a direct link belongs to (for 'new link' later)."""
        self._map[direct_url] = code
        if len(self._map) > 5000:                       # keep the file small
            for k in list(self._map)[:1000]:
                del self._map[k]
        self._save(self.map_file, self._map)

    def code_for(self, url):
        m = FILE_RE.search(url or "")
        return m.group(1) if m else self._map.get(url)

    # ------------------------------------------------------------------- http ---
    def _curl(self, method, url, data=None, headers=None, follow=False):
        if time.time() < self.blocked_until:
            raise Blocked("Fshare blocked us, paused until %s" % time.strftime("%H:%M", time.localtime(self.blocked_until)))
        with self.lock:
            wait = self.last + MIN_GAP - time.time()
            if wait > 0:
                time.sleep(wait)
            hdr = tempfile.NamedTemporaryFile(dir=self.dir, delete=False)
            hdr.close()
            cmd = ["curl", "-sS", "--compressed", "-m", "60", "-A", UA, "-b", self.jar, "-c", self.jar,
                   "-D", hdr.name, "-H", "Accept-Language: vi-VN,vi;q=0.9,en;q=0.8",
                   "-w", "\n%{http_code} %{url_effective}"]
            if follow:
                cmd += ["-L", "--max-redirs", "5"]
            for k, v in (headers or {"Accept": "text/html,application/xhtml+xml,*/*;q=0.8"}).items():
                cmd += ["-H", "%s: %s" % (k, v)]
            for k, v in (data or {}).items():
                cmd += ["--data-urlencode", "%s=%s" % (k, v)]
            cmd.append(url)
            try:
                p = subprocess.run(cmd, capture_output=True, timeout=90)
                with open(hdr.name, "rb") as f:
                    raw_headers = f.read().decode("latin-1")
            finally:
                os.unlink(hdr.name)
                self.last = time.time()
        body, _, tail = p.stdout.decode("utf-8", "replace").rpartition("\n")
        code_s, _, eff = tail.partition(" ")
        code = int(code_s or 0)
        self.last_url = eff or url
        if self.trace and TRACE_ENABLED:
            safe = {k: ("***" if "password" in k.lower() else v) for k, v in (data or {}).items()}
            try:
                with open(os.path.join(self.dir, "login_trace.log"), "a") as f:
                    f.write("\n===== %s %s %s\n  data: %s\n  -> HTTP %s  final URL: %s\n--- headers\n%s\n--- body (%d chars)\n%s\n" % (
                        time.strftime("%H:%M:%S"), method, url, safe, code, eff, raw_headers.strip(), len(body), body[:60000]))
                os.chmod(os.path.join(self.dir, "login_trace.log"), 0o600)
            except OSError:
                pass
        if p.returncode in (7, 35, 56) or code in (403, 412):
            self.blocked_until = time.time() + BLOCK_PAUSE
            self.last_error = "Fshare blocked the connection (curl %s, HTTP %s) - pausing 30 min" % (p.returncode, code)
            raise Blocked(self.last_error)
        if p.returncode:
            raise FshareError("connection problem (curl %s): %s" % (p.returncode, p.stderr.decode()[:160]))
        loc = None
        for m in re.finditer(r"(?im)^location:\s*(\S+)", raw_headers):
            loc = m.group(1)
        return code, body, loc

    @staticmethod
    def _csrf_of(page):
        m = re.search(r'name="_csrf-app" value="([^"]+)"', page) or re.search(r'name="csrf-token" content="([^"]+)"', page)
        return html.unescape(m.group(1)) if m else None

    @staticmethod
    def _is_guest(page):
        return 'href="/site/login"' in page

    # ------------------------------------------------------------------ login ---
    def login(self, answer=None):
        self.trace = True
        c = self.cfg()
        if not (c["email"] and c["password"]):
            raise LoginRequired("Fshare e-mail/password not set (Settings → Fshare)")
        form = {"LoginForm[email]": c["email"], "LoginForm[password]": c["password"], "LoginForm[rememberMe]": "1"}
        if answer is not None and self.pending:
            form.update({"_csrf-app": self.pending["csrf"], "LoginForm[verifyCode]": str(answer).strip()})
        else:
            _, page, _ = self._curl("GET", BASE + "/site/login", follow=True)
            csrf = self._csrf_of(page)
            if not csrf:
                raise FshareError("Fshare login page looks different (no csrf token)")
            form["_csrf-app"] = csrf
        _, page, _ = self._curl("POST", BASE + "/site/login", follow=True, data=form,
                                headers={"Origin": BASE, "Referer": BASE + "/site/login",
                                         "Accept": "text/html,application/xhtml+xml,*/*;q=0.8"})
        self._after_login_step(page, captcha_answered=answer is not None)

    def _really_logged_in(self):
        """Ask the account page itself: 200 = logged in, redirect to /site/login = not."""
        st, page, loc = self._curl("GET", BASE + "/account/profile", follow=False)
        return st == 200 and not self._is_guest(page)

    def _after_login_step(self, page, captcha_answered=False):
        low = page.lower()
        if 'name="loginform[verifycode]"' in low and self._is_guest(page):
            m = re.search(r'["\'](/site/captcha[^"\'<>]+)["\']', page)
            self.pending = {"csrf": self._csrf_of(page) or "", "captcha": html.unescape(m.group(1)) if m else "/site/captchaV3"}
            self.logged_in = False
            raise CaptchaRequired("Wrong captcha answer - try the new one" if captcha_answered
                                  else "Fshare wants a captcha answer before logging in (Settings → Fshare)")
        self.pending = None
        otp = self._find_otp_form(page)
        if otp:
            # a form without action posts back to the page it is on - NOT to /site/login (= a new login + new mail)
            otp["action"] = urllib.parse.urljoin(self.last_url or BASE + "/", otp["action"] or self.last_url or "")
            self.pending_otp = otp
            self.logged_in = False
            self._debug(page)
            raise OtpRequired("Fshare sent a code to your e-mail - enter it to finish the login")
        if "đăng nhập trên nhiều thiết" in page:
            raise LoginRequired("Fshare: account is logged in on too many devices")
        if not self._really_logged_in():
            self.logged_in = False
            self._debug(page)
            raise LoginRequired("Fshare login did not go through - check e-mail/password in Settings → Fshare")
        self.pending_otp = None
        self.trace = False
        self.logged_in, self.csrf, self.last_error = True, None, ""

    def _debug(self, page):
        """Keep the last unexpected login page (private, in the data folder) for troubleshooting."""
        try:
            p = os.path.join(self.dir, "last_login.html")
            with open(p, "w") as f:
                f.write(page)
            os.chmod(p, 0o600)
        except OSError:
            pass

    @staticmethod
    def _find_otp_form(page):
        """A form asking for a one-time code (e-mail / SMS OTP), if the page has one."""
        for m in re.finditer(r"<form\b([^>]*)>(.*?)</form>", page, re.S | re.I):
            attrs, body = m.group(1), m.group(2)
            inputs = re.findall(r"<input\b[^>]*>", body, re.I)
            fields, code_field = {}, None
            for inp in inputs:
                name = re.search(r'name="([^"]+)"', inp)
                if not name:
                    continue
                name = html.unescape(name.group(1))
                typ = (re.search(r'type="([^"]+)"', inp) or [None, "text"])[1].lower()
                val = html.unescape((re.search(r'value="([^"]*)"', inp) or [None, ""])[1])
                if re.search(r"otp|code|token_?verify|xac_?thuc|maxacnhan", name, re.I) and "verifycode" not in name.lower() \
                        and typ not in ("hidden", "submit", "checkbox"):
                    code_field = name
                elif typ in ("hidden",) or (typ == "checkbox" and "checked" in inp.lower()):
                    fields[name] = val
            if code_field:
                action = re.search(r'action="([^"]*)"', attrs)
                return {"action": html.unescape(action.group(1)) if action and action.group(1) else "",
                        "fields": fields, "code_field": code_field}
        return None

    def submit_otp(self, code):
        if not self.pending_otp:
            raise LoginRequired("No Fshare code is expected right now - start with 'Test login'")
        o = self.pending_otp
        data = dict(o["fields"])
        data[o["code_field"]] = str(code).strip()
        self.trace = True
        url = o["action"] if o["action"].startswith("http") else BASE + o["action"]
        _, page, _ = self._curl("POST", url, follow=True, data=data,
                                headers={"Origin": BASE, "Referer": url, "Accept": "text/html,application/xhtml+xml,*/*;q=0.8"})
        page_url = self.last_url or url
        otp = self._find_otp_form(page)
        if otp and not self._really_logged_in():
            otp["action"] = urllib.parse.urljoin(page_url, otp["action"] or page_url)
            self.pending_otp = otp
            raise OtpRequired("Fshare did not accept that code - check the newest e-mail and try again")
        self._after_login_step(page)

    def captcha_image(self):
        """PNG/JPEG bytes of the pending login captcha (fetched with the same session cookies)."""
        pending = self.pending
        if not pending:
            return None, None
        with self.lock:
            out = tempfile.NamedTemporaryFile(dir=self.dir, delete=False)
            out.close()
            try:
                p = subprocess.run(["curl", "-sS", "-m", "30", "-A", UA, "-b", self.jar, "-c", self.jar,
                                    "-H", "Referer: " + BASE + "/site/login", "-o", out.name, "-w", "%{content_type}",
                                    BASE + pending["captcha"]], capture_output=True, timeout=40)
                with open(out.name, "rb") as f:
                    data = f.read()
            finally:
                os.unlink(out.name)
                self.last = time.time()
        return data, p.stdout.decode() or "image/png"

    def account_info(self):
        """Log in if needed and read account type / expiry / daily quota from the profile page."""
        for attempt in (1, 2):
            _, page, _ = self._curl("GET", BASE + "/account/profile", follow=True)
            if not self._is_guest(page):
                break
            self.login()
        self.logged_in = True
        text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", page))
        info = {}
        for key, rx in (("type", r"Loại tài khoản:? ?([A-Za-z]+)"), ("expires", r"Hạn dùng:? ?([0-9/-]+)"),
                        ("quota", r"Dung lượng tải trong ngày: ?([0-9.,]+ ?[KMGT]?B ?/ ?[0-9.,]+ ?[KMGT]?B)")):
            m = re.search(rx, text)
            info[key] = m.group(1) if m else ""
        self.quota = info["quota"]
        return info

    # ---------------------------------------------------------------- resolve ---
    def resolve(self, code, _again=True):
        """fshare file code -> direct website download URL."""
        if self.pending or self.pending_otp:
            raise (OtpRequired if self.pending_otp else CaptchaRequired)("Fshare login is waiting for your answer (toolbar → Fshare: log in)")
        file_url = "%s/file/%s" % (BASE, code)
        if not self.csrf or not self.logged_in:
            _, page, _ = self._curl("GET", file_url, follow=True)
            if self._is_guest(page):
                self.login()
                _, page, _ = self._curl("GET", file_url, follow=True)
            if re.search(r"<title>[^<]*(Không tìm thấy|Not Found|404)", page, re.I) and "linkcode" not in page:
                raise FshareError("file not found on Fshare (deleted?)")
            self.csrf = self._csrf_of(page) or self.csrf
            self.logged_in = not self._is_guest(page)
        for attempt in range(3):
            st, body, _ = self._curl("POST", BASE + "/download/get", data={
                "_csrf-app": self.csrf or "", "linkcode": code, "withFcode5": "0", "fcode": ""},
                headers={"X-Requested-With": "XMLHttpRequest", "Referer": file_url, "Origin": BASE,
                         "Accept": "application/json, text/javascript, */*; q=0.01"})
            try:
                j = json.loads(body)
            except ValueError:
                j = {}
            url = j.get("url") or ""
            if DIRECT_RE.match(url):
                self.last_error = ""
                return url
            msg = str(j.get("msg") or j.get("errors") or "")
            if "Too many download sessions" in msg or "Quá nhiều phiên tải" in msg:
                time.sleep(10)
                continue
            if _again and (st in (400, 401) or not j or "/download/redirect" in url or "login" in msg.lower()):
                # stale csrf / guest session -> fresh login and one more try
                self.csrf, self.logged_in = None, None
                self.login()
                return self.resolve(code, _again=False)
            if "/download/redirect" in url:
                raise FshareError("Fshare only offers a guest link - is the VIP account still active?")
            raise FshareError("Fshare: %s" % (msg or "no download link (HTTP %s)" % st)[:200])
        raise FshareError("Fshare: too many download sessions at the moment")

    def list_folder(self, code):
        """All files in an fshare folder (recursive) -> [(sub_path, name, file_code)]."""
        out, todo = [], [("", code)]
        while todo:
            path, c = todo.pop(0)
            url = "%s/api/v3/files/folder?linkcode=%s&sort=type,name&page=1&per-page=50" % (BASE, c)
            while url:
                _, body, _ = self._curl("GET", url, headers={"Accept": "application/json"})
                try:
                    d = json.loads(body)
                except ValueError:
                    raise FshareError("folder %s: unexpected answer" % c)
                for it in d.get("items") or []:
                    name = it.get("name") or ""
                    if it.get("type") == 0:
                        if not it.get("pwd"):
                            todo.append(((path + "/" + name).lstrip("/"), it["linkcode"]))
                    else:
                        out.append((path, name, it["linkcode"]))
                nxt = (d.get("_links") or {}).get("next")
                url = (BASE + "/api" + nxt) if nxt else None
            if len(out) > 2000:
                raise FshareError("folder has more than 2000 files - add sub folders separately")
        return out


class FshareQueue:
    """Background worker: resolves fshare links one by one and adds them to JD."""

    def __init__(self, fs, jd_call):
        self.fs, self.jd_call = fs, jd_call
        self.q = deque()
        self.cv = threading.Condition()
        self.current = ""
        self.done = 0
        self.events = deque(maxlen=50)       # [{ts, kind, msg}]
        threading.Thread(target=self._run, daemon=True).start()

    def _event(self, kind, msg):
        self.events.append({"ts": int(time.time() * 1000), "kind": kind, "msg": msg})
        print("fshare %s: %s" % (kind, msg), flush=True)

    def status(self):
        return {"queued": len(self.q) + (1 if self.current else 0), "current": self.current, "done": self.done,
                "configured": self.fs.configured(), "loggedIn": self.fs.logged_in, "quota": self.fs.quota,
                "blockedUntil": int(self.fs.blocked_until * 1000) if self.fs.blocked_until > time.time() else 0,
                "lastError": self.fs.last_error, "needsLogin": bool(self.fs.pending or self.fs.pending_otp) or self.fs.logged_in is False,
                "needsOtp": bool(self.fs.pending_otp),
                "events": list(self.events)[-15:]}

    def wake(self):
        with self.cv:
            self.cv.notify_all()

    def submit(self, jobs):
        with self.cv:
            self.q.extend(jobs)
            self.cv.notify()

    # job: {"kind": "add", "code", "name", "opts"} | {"kind": "folder", "code", "opts"}
    #      {"kind": "replace", "code", "name", "linkId", "pkgName", "saveTo"}
    def _run(self):
        while True:
            with self.cv:
                while not self.q:
                    self.cv.wait()
                job = self.q.popleft()
                self.current = job.get("name") or job["code"]
            try:
                self._do(job)
            except Blocked as e:
                self._event("error", str(e))
                with self.cv:                       # keep the job, retry after the pause
                    self.q.appendleft(job)
                time.sleep(max(5, self.fs.blocked_until - time.time()))
            except LoginRequired as e:
                # captcha / wrong password: keep the job and wait until the user logs in (Settings → Fshare)
                self._event("error", "%s - %d link(s) waiting" % (e, len(self.q) + 1))
                with self.cv:
                    self.q.appendleft(job)
                    self.current = ""
                    self.cv.wait_for(lambda: self.fs.logged_in, timeout=3600)
            except Exception as e:
                self.fs.last_error = str(e)
                self._event("error", "%s: %s" % (job.get("name") or job["code"], e))
            finally:
                self.current = ""

    def _jd(self, path, *params):
        code, body = self.jd_call(path, list(params))
        if code != 200:
            raise FshareError("JDownloader: %s" % body.decode("utf-8", "replace")[:200])
        return json.loads(body).get("data")

    def _do(self, job):
        if job["kind"] == "folder":
            files = self.fs.list_folder(job["code"])
            base = job["opts"].get("destinationFolder") or ""
            for sub, name, code in files:
                opts = dict(job["opts"])
                if sub and base:
                    opts["destinationFolder"] = base.rstrip("/") + "/" + sub
                self.q.append({"kind": "add", "code": code, "name": name, "opts": opts})
            self._event("info", "folder %s: %d file(s) queued" % (job["code"], len(files)))
            return
        url = self.fs.resolve(job["code"])
        self.fs.remember(url, job["code"])
        if job["kind"] == "add":
            q = {k: v for k, v in job["opts"].items() if v not in (None, "")}
            q["links"] = url
            self._jd("/linkgrabberv2/addLinks", q)
            self._event("ok", "added (website link): %s" % (job.get("name") or urllib.parse.unquote(url.rsplit("/", 1)[-1])))
        else:   # replace: drop the old (slow) link incl. its partial file, add the fast one in its place
            self._jd("/downloadsV2/cleanup", [job["linkId"]], [], "DELETE_ALL", "REMOVE_LINKS_AND_DELETE_FILES", "SELECTED")
            q = {"links": url, "autostart": True, "overwritePackagizerRules": True}
            if job.get("pkgName"):
                q["packageName"] = job["pkgName"]
            if job.get("saveTo"):
                q["destinationFolder"] = job["saveTo"]
            self._jd("/linkgrabberv2/addLinks", q)
            self._event("ok", "new website link: %s" % job.get("name"))
        self.done += 1


def split_links(text):
    """-> (fshare_file_codes, fshare_folder_codes, other_links)"""
    files, folders, other = [], [], []
    for u in URL_RE.findall(text or ""):
        u = u.rstrip(".,;)")
        m = FILE_RE.match(u)
        if m:
            files.append(m.group(1))
            continue
        m = FOLDER_RE.match(u)
        if m:
            folders.append(m.group(1))
            continue
        other.append(u)
    return list(dict.fromkeys(files)), list(dict.fromkeys(folders)), list(dict.fromkeys(other))
