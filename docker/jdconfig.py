#!/usr/bin/env python3
"""Prepare JDownloader's config files before it starts (runs on every container start).

* enables JD's local HTTP API (used by the web UI), by default only on 127.0.0.1
* makes My.JDownloader optional (headless JD otherwise insists on a login)
* optional My.JDownloader login from MYJD_EMAIL / MYJD_PASSWORD (or *_FILE, or docker secrets)
* default download folder for fresh installs
JD stores its settings as JSON with lower-cased keys in cfg/<interface>.json.
"""
import json
import os
import sys

CFG = os.environ.get("JD_CFG_DIR", "/jdownloader/cfg")


def log(msg):
    print("[jdconfig] " + msg, flush=True)


def secret(name):
    """value from env NAME, file in NAME_FILE, or /run/secrets/NAME"""
    v = os.environ.get(name, "")
    if v:
        return v
    for path in (os.environ.get(name + "_FILE", ""), "/run/secrets/" + name):
        if path and os.path.isfile(path):
            with open(path) as fh:
                return fh.read().strip()
    return ""


def update(filename, changes, only_if_missing=()):
    path = os.path.join(CFG, filename)
    data = {}
    if os.path.isfile(path):
        try:
            with open(path) as fh:
                data = json.load(fh)
        except Exception as e:  # corrupt file: keep a copy, start fresh
            log("WARNING: %s unreadable (%s), recreating" % (filename, e))
            os.replace(path, path + ".broken")
    before = dict(data)
    for k, v in changes.items():
        if k in only_if_missing and k in data:
            continue
        data[k] = v
    if data != before:
        tmp = path + ".tmp"
        with open(tmp, "w") as fh:
            json.dump(data, fh)
        os.replace(tmp, path)
        log("updated " + filename)


def main():
    os.makedirs(CFG, exist_ok=True)
    port = int(os.environ.get("JD_API_PORT", "3128"))
    localhost_only = os.environ.get("JD_API_LOCALHOST_ONLY", "true").lower() not in ("0", "false", "no")

    update("org.jdownloader.api.RemoteAPIConfig.json", {
        "deprecatedapienabled": True,
        "deprecatedapiport": port,
        "deprecatedapilocalhostonly": localhost_only,
        "headlessmyjdownloadermandatory": False,
    })

    email, password = secret("MYJD_EMAIL") or secret("JD_EMAIL"), secret("MYJD_PASSWORD") or secret("JD_PASSWORD")
    device = os.environ.get("MYJD_DEVICE_NAME") or os.environ.get("JD_DEVICENAME") or ""
    myjd = {}
    if email and password:
        myjd.update({"email": email, "password": password, "autoconnectenabledv2": True})
        log("My.JDownloader login configured for %s" % email)
    if device:
        myjd["devicename"] = device
    if os.environ.get("MYJD_ENABLED", "").lower() in ("0", "false", "no"):
        myjd["autoconnectenabledv2"] = False
        log("My.JDownloader connection disabled (MYJD_ENABLED=false)")
    if myjd:
        update("org.jdownloader.api.myjdownloader.MyJDownloaderSettings.json", myjd)

    update("org.jdownloader.settings.GeneralSettings.json",
           {"defaultdownloadfolder": os.environ.get("DOWNLOAD_DIR", "/downloads")},
           only_if_missing=("defaultdownloadfolder",))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        log("ERROR: %s" % e)
        sys.exit(1)
