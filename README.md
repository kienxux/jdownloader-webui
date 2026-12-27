# jdownloader-webui

**Headless JDownloader 2 with its own web interface – in one container.**
No VNC desktop, no My.JDownloader cloud account required. Open `http://your-server:5800` and manage
downloads from any browser, desktop or phone.

This is the real JDownloader 2, downloaded from jdownloader.org and kept up to date by its own
updater, so **every JDownloader hoster and decrypter plugin works** (premium accounts, captchas,
link containers, archive extraction, …). The web UI is a frontend for all of them.

## Features

- **Downloads** – packages and files with progress, speed, ETA and status; search and filters
  (running, not finished, failed, finished, disabled); multi-select (click, Ctrl/⌘, Shift, checkboxes);
  right-click / ⋯ menu:
  force start, enable/disable, **New link** (restart with a fresh link and keep the downloaded data),
  resume, unskip, online check, priority, rename, move to new package, change folder, download password,
  comment, stop mark, copy links, reset, remove, delete files. Clean-up of finished/failed/offline/disabled/duplicate entries.
- **Link grabber** – add links (package name, folder with history, archive & download password, priority,
  auto-start, auto-extract, deep analysis) or container files (DLC, CCF, RSDF, …); start, move to the
  download list, remove offline, rename, split by hoster, …
  Paste links anywhere on the page (Ctrl+V) to open the dialog.
- **Toolbar** – start / pause / stop, stop after current downloads, speed limit (presets or custom),
  premium on/off, automatic reconnect, live total speed.
- **Accounts** – premium accounts with status, expiry and traffic; add, edit, enable/disable, refresh, remove.
- **Captchas & JDownloader dialogs** – shown in the browser and answered there (important for a headless JD).
- **Settings** – the common settings on one page plus a searchable editor for **every** JDownloader
  setting (advanced settings), extensions on/off.
- **System** – version, uptime, memory, disk space, extraction queue, update check, update & restart, restart, reconnect.
- Light / dark theme (follows your system), responsive layout for phones.
- **Fshare.vn fast links (optional extra)** – see [below](#fshare-fast-links-optional).
- **Magnet links via AllDebrid (optional extra)** – paste a magnet, get the files in JDownloader; only new
  files when a magnet is updated – see [below](#magnet-links-via-alldebrid-optional).
- Optional password login (or put it behind your own auth proxy). JDownloader's API stays inside the container.

## Quick start

```bash
mkdir jdownloader && cd jdownloader
echo 'choose-a-password' > webui_password.txt
curl -O https://raw.githubusercontent.com/kienxux/jdownloader-webui/main/compose.example.yaml
mv compose.example.yaml compose.yaml
docker compose up -d
```

Open **http://SERVER:5800** and log in. On the first start JDownloader is downloaded and updates
itself once (about a minute).

## Configuration

| Variable | Default | Description |
|---|---|---|
| `WEBUI_PASSWORD` / `WEBUI_PASSWORD_FILE` | – | Password for the web UI. **Without it the UI has no login** – only do that behind an authenticating reverse proxy (Authelia, Authentik, …). |
| `WEBUI_PORT` | `5800` | Port of the web UI inside the container. |
| `WEBUI_SESSION_DAYS` | `30` | How long a login stays valid. |
| `DOWNLOAD_DIR` | `/downloads` | Default download folder for a **new** installation. |
| `JAVA_OPTIONS` | `-Xms64m -Xmx1g` | Java options for JDownloader. |
| `UMASK` | `0002` | umask for created files. |
| `MYJD_EMAIL`, `MYJD_PASSWORD` (or `*_FILE`) | – | Optional: also connect to My.JDownloader. |
| `MYJD_DEVICE_NAME` | – | Optional My.JDownloader device name. |
| `MYJD_ENABLED` | – | `false` disconnects from My.JDownloader. |
| `WEBUI_DATA_DIR` | `/jdownloader/cfg/webui` | Where the web UI keeps its own state (Fshare login, cookies, AllDebrid key, link maps, history). |
| `WEBUI_FSHARE_TRACE` | `false` | Debug only: log Fshare login requests and pages to `WEBUI_DATA_DIR/login_trace.log`. |
| `JD_API_LOCALHOST_ONLY` | `true` | Keep JDownloader's own API on 127.0.0.1 (recommended). |

Run the container with `user: "UID:GID"` so downloaded files belong to you.

### Volumes

| Path | Content |
|---|---|
| `/jdownloader/cfg` | JDownloader settings, download list, accounts (keep this!) |
| `/downloads` | downloads |

### Migrating from another JDownloader container

Mount your existing JDownloader `cfg` folder to `/jdownloader/cfg` and your download folder at the
**same path** as before (download paths are stored in the list), e.g. `- /mnt/data:/Downloads`.
Accounts, settings and the download list are kept.

### Behind a reverse proxy

Any HTTP reverse proxy works; no WebSocket is needed. Example Traefik labels:

```yaml
labels:
  traefik.enable: "true"
  traefik.http.routers.jd.rule: Host(`jd.example.com`)
  traefik.http.routers.jd.middlewares: authelia@docker
  traefik.http.services.jd.loadbalancer.server.port: "5800"
```

## Fshare fast links (optional)

JDownloader's own Fshare plugin keeps working as usual. Its links come from Fshare's API, which
Fshare throttles heavily; links generated on the Fshare website run at full speed for VIP accounts.
If you enter your Fshare VIP login under **Settings → Fshare**, the UI logs in to the website and turns
`fshare.vn/file/…` and `fshare.vn/folder/…` links into fast direct links before handing them to JDownloader.

- Fshare asks for a small math captcha and an e-mailed one-time code at login. Both are shown in the
  web UI and answered by you; nothing is solved automatically.
- For a download that is already running slowly, use **Fast Fshare link** in its menu (the partial file is
  restarted, progress is not kept).
- Credentials and cookies are stored in `WEBUI_DATA_DIR` with mode 600. Without a login the feature is inactive.

## Magnet links via AllDebrid (optional)

JDownloader cannot download torrents. Enter your AllDebrid API key under **Settings → AllDebrid**
(create one at [alldebrid.com/apikeys](https://alldebrid.com/apikeys/)) and paste magnet links into **Add links**
like any other link:

1. the magnet is sent to AllDebrid (cached torrents are ready at once, others are downloaded by AllDebrid first –
   the toolbar shows progress, and waiting magnets survive a container restart),
2. when AllDebrid has the files, they are unlocked into normal download links,
3. those links are added to JDownloader (package = torrent name; with a download folder set, the torrent's
   sub folders are kept).

**Updated magnets / no duplicates.** A magnet that gets updated (e.g. a season pack with a new episode) is a new
magnet containing the old files too. With **Only new files** (default on), each file is compared by
**name + size** with JDownloader's download list, the link grabber and a history of files already sent from
magnets – only the new ones are added. The history keeps files skipped even after you remove them from
JDownloader; clear it under Settings → AllDebrid.

- AllDebrid download links expire after a while. If a queued download fails because of that, use
  **Fresh AllDebrid link** in its menu (the file restarts from 0).
- The API key, history and job list are stored in `WEBUI_DATA_DIR` with mode 600.

## How it works

```
browser ──HTTP──> web UI (Python, port 5800) ──HTTP──> JDownloader local API (127.0.0.1:3128)
```

The container starts JDownloader headless with its local HTTP API enabled on `127.0.0.1` only. A tiny
Python backend (standard library only) serves the UI, checks the login and forwards API calls.
Calls that would power off the host are blocked. The UI is plain ES modules with Preact + htm – no build step.
JDownloader restarts itself after updates; the entrypoint follows that and shuts JD down cleanly on `docker stop`.

## Build

```bash
docker build -t jdownloader-webui .                        # amd64 / arm64
docker build --build-arg WITH_FFMPEG=true -t jdownloader-webui .   # with ffmpeg (some video sites need it)
```

## License

MIT. JDownloader itself is not part of this repository; it is downloaded from jdownloader.org at
container start and is subject to its own license.
