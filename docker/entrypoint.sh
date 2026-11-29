#!/bin/sh
# JDownloader + web UI container entrypoint.
set -u

JD_DIR=/jdownloader
JD_JAR=JDownloader.jar
JD_URL=https://installer.jdownloader.org/JDownloader.jar
WEBUI_PORT=${WEBUI_PORT:-5800}

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') [entrypoint] $*"; }

cd "$JD_DIR" || exit 1
umask "${UMASK:-0002}"
log "starting as uid $(id -u) gid $(id -g)"

# --- 1. JDownloader itself (downloaded on first start, then it updates itself) -----------
if [ ! -f "$JD_JAR" ] || ! unzip -tq "$JD_JAR" >/dev/null 2>&1; then
    log "downloading JDownloader from $JD_URL"
    rm -rf "$JD_JAR" Core.jar tmp update
    n=0
    until curl -fsSL --retry 3 -o "$JD_JAR.part" "$JD_URL" && unzip -tq "$JD_JAR.part" >/dev/null 2>&1; do
        n=$((n + 1)); [ $n -ge 5 ] && { log "ERROR: could not download JDownloader"; exit 1; }
        log "download failed, retrying in 10 s"; sleep 10
    done
    mv "$JD_JAR.part" "$JD_JAR"
fi
mkdir -p cfg logs

# --- 2. config: local API for the web UI, My.JDownloader optional ----------------------
python3 /webui/jdconfig.py || exit 1

# --- 3. web UI (restarted if it ever dies) ----------------------------------------------
(
    while true; do
        python3 -u /webui/server.py
        log "web UI exited (code $?), restarting in 3 s"; sleep 3
    done
) &
WEBUI_LOOP=$!

# --- 4. JDownloader --------------------------------------------------------------------
STOPPING=0
JD_PID=""
start_jd() {
    rm -f JDownloader.pid
    # shellcheck disable=SC2086
    java ${JAVA_OPTIONS:-} -Djava.awt.headless=true -jar "$JD_JAR" >>logs/jd-stdout.log 2>&1 &
    JD_PID=$!
    log "JDownloader started (pid $JD_PID)"
}
shutdown() {
    STOPPING=1
    log "stopping JDownloader…"
    [ -n "$JD_PID" ] && kill -TERM "$JD_PID" 2>/dev/null
    i=0
    while [ -n "$JD_PID" ] && kill -0 "$JD_PID" 2>/dev/null && [ $i -lt 90 ]; do sleep 1; i=$((i + 1)); done
    [ -n "$JD_PID" ] && kill -0 "$JD_PID" 2>/dev/null && { log "JDownloader did not stop in 90 s, killing"; kill -KILL "$JD_PID"; }
    kill "$WEBUI_LOOP" 2>/dev/null
    pkill -f /webui/server.py 2>/dev/null
    log "stopped"
    exit 0
}
trap shutdown TERM INT HUP

start_jd
while true; do
    while kill -0 "$JD_PID" 2>/dev/null; do sleep 2; done
    [ "$STOPPING" = 1 ] && break
    # JD restarts itself after updates / "restart" from the UI: a new java process writes a new pid file
    new=""
    i=0
    while [ $i -lt 60 ]; do
        if [ -f JDownloader.pid ]; then
            new=$(cat JDownloader.pid 2>/dev/null)
            if [ -n "$new" ] && [ "$new" != "$JD_PID" ] && kill -0 "$new" 2>/dev/null; then break; fi
        fi
        new=""; sleep 1; i=$((i + 1))
    done
    if [ -n "$new" ]; then
        JD_PID=$new; log "JDownloader restarted itself (pid $JD_PID)"
    else
        log "JDownloader exited – starting it again"
        start_jd
    fi
done
