# JDownloader 2 (headless) + a full web UI in one container. No VNC, no My.JDownloader needed.
FROM alpine:3.22

ARG VERSION=dev
LABEL org.opencontainers.image.title="jdownloader-webui" \
      org.opencontainers.image.description="Headless JDownloader 2 with a built-in web interface" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.licenses="MIT"

# Java for JDownloader, Python (stdlib only) for the web UI, tini as init.
# ffmpeg is optional (needed for some video sites): build with --build-arg WITH_FFMPEG=true
ARG WITH_FFMPEG=false
RUN apk add --no-cache openjdk21-jre-headless python3 tini curl unzip ca-certificates tzdata procps \
 && if [ "$WITH_FFMPEG" = "true" ]; then apk add --no-cache ffmpeg; fi \
 && mkdir -p /jdownloader/cfg /downloads \
 && chmod 0777 /jdownloader /jdownloader/cfg /downloads

COPY webui/ /webui/
COPY docker/jdconfig.py /webui/jdconfig.py
COPY docker/entrypoint.sh /entrypoint.sh
RUN chmod 0755 /entrypoint.sh && chmod -R a+rX /webui && find /webui -name '__pycache__' -prune -exec rm -rf {} +

ENV WEBUI_PORT=5800 \
    WEBUI_VERSION="${VERSION}" \
    DOWNLOAD_DIR=/downloads \
    JAVA_OPTIONS="-Xms64m -Xmx1g" \
    UMASK=0002 \
    PYTHONDONTWRITEBYTECODE=1

WORKDIR /jdownloader
VOLUME ["/jdownloader/cfg", "/downloads"]
EXPOSE 5800

HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD curl -fs "http://127.0.0.1:${WEBUI_PORT}/health" || exit 1

ENTRYPOINT ["/sbin/tini", "--", "/entrypoint.sh"]
