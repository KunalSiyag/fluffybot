# FluffyBot sandbox: the bot's "computer", launched as a GMI Cloud Agentbox sandbox.
# Xvfb :0 + XFCE (no compositing) + D-Bus session + AT-SPI, Google Chrome with
# CDP on 127.0.0.1:9222, agent-desktop / agent-browser, and a noVNC live view on :6080.
# Build: docker build -t fluffybot-sandbox:dev sandbox/
FROM ubuntu:24.04

ARG DEBIAN_FRONTEND=noninteractive
ARG NODE_MAJOR=22
# Pin together with the server (FluffyBot ../Dockerfile pins agent-browser 0.37.0).
ARG AGENT_BROWSER_VERSION=0.37.0
ARG AGENT_DESKTOP_VERSION=1.0.2

# Skip docs/man/locales in every apt install below.
RUN printf '%s\n' 'path-exclude=/usr/share/doc/*' 'path-include=/usr/share/doc/*/copyright' \
      'path-exclude=/usr/share/man/*' 'path-exclude=/usr/share/info/*' \
      'path-exclude=/usr/share/locale/*' 'path-include=/usr/share/locale/locale.alias' \
      > /etc/dpkg/dpkg.cfg.d/01-fluffybot-excludes

# Desktop, accessibility, pixel-control tools, live view, supervision.
# No dbus-x11: its dbus-launch lets a root client with an empty DBUS_SESSION_BUS_ADDRESS
# (the server's `env -i` wrapper) autolaunch a second bus that hijacks AT_SPI_BUS.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg sudo procps less nano jq unzip xz-utils git \
      supervisor dbus dbus-bin \
      xvfb x11-xserver-utils x11-utils \
      xfce4-session xfwm4 xfce4-panel xfdesktop4 xfce4-settings xfconf thunar mousepad xfce4-terminal \
      adwaita-icon-theme hicolor-icon-theme fonts-dejavu-core fonts-liberation \
      fonts-noto-cjk fonts-noto-color-emoji fonts-indic \
      at-spi2-core libatk-adaptor libatk-bridge2.0-0t64 \
      xdotool xclip scrot imagemagick xdg-utils coreutils \
      x11vnc novnc python3-websockify \
    && rm -rf /var/lib/apt/lists/*

# Google Chrome stable (Ubuntu's chromium is a snap and does not run in containers).
# amd64 only; on other arches the image still builds, without a browser.
RUN arch="$(dpkg --print-architecture)"; \
    if [ "$arch" = amd64 ]; then \
      install -d -m 0755 /etc/apt/keyrings \
      && curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /etc/apt/keyrings/google-chrome.gpg \
      && echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/google-chrome.list \
      && apt-get update && apt-get install -y --no-install-recommends google-chrome-stable \
      && rm -f /etc/apt/sources.list.d/google-chrome.list /etc/cron.daily/google-chrome \
      && rm -rf /var/lib/apt/lists/*; \
    else echo "WARNING: no Google Chrome build for $arch; skipping browser"; fi

# Node 22 LTS + pinned agent-desktop / agent-browser (prebuilt native binaries).
RUN install -d -m 0755 /etc/apt/keyrings \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g --cache /tmp/npm-cache agent-desktop@${AGENT_DESKTOP_VERSION} agent-browser@${AGENT_BROWSER_VERSION} \
    && case "$(dpkg --print-architecture)" in amd64) other=arm64;; arm64) other=x64;; *) other=none;; esac \
    && for d in /usr/lib/node_modules/agent-browser/bin /usr/lib/node_modules/agent-desktop/bin; do \
         rm -f "$d"/*-darwin-* "$d"/*-win32-* "$d"/*-linux-musl-* "$d"/*-linux-"$other" "$d"/*-linux-"$other".sha256; \
       done \
    && /usr/bin/agent-desktop version \
    && agent-browser --version \
    && rm -rf /tmp/npm-cache /root/.npm /tmp/node-compile-cache

# Runtime user bot (uid 1000; the base image's "ubuntu" user is removed to free the uid).
RUN userdel -r ubuntu 2>/dev/null || true \
    && useradd -u 1000 -U -m -d /home/bot -s /bin/bash bot \
    && echo 'bot ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/bot && chmod 0440 /etc/sudoers.d/bot

COPY rootfs/ /
COPY supervisord.conf /etc/fluffybot/supervisord.conf
# Wire every entry point to the desktop session: shells (profile.d, bashrc, BASH_ENV),
# root on the AT-SPI bus, and the CDP/a11y browser wrapper as the default browser.
# Every command and state folder also answers to its dotbox- name, which a Dotbox server and
# a Template made for a Dotbox image call.
RUN set -eu; \
    chmod 0755 /usr/local/bin/fluffybot-* /usr/local/bin/agent-desktop /usr/local/lib/fluffybot/*; \
    for command in /usr/local/bin/fluffybot-*; do ln -s "${command##*/}" "/usr/local/bin/dotbox-${command##*/fluffybot-}"; done; \
    install -d -m 0755 /var/lib/fluffybot /var/log/fluffybot; \
    ln -s fluffybot /var/lib/dotbox; \
    ln -s fluffybot /var/log/dotbox; \
    echo '[ -r /etc/fluffybot/session-env.sh ] && . /etc/fluffybot/session-env.sh' >> /etc/bash.bashrc; \
    echo 'BASH_ENV=/etc/fluffybot/session-env.sh' >> /etc/environment; \
    sed -i 's#</busconfig>#  <policy context="default"><allow user="root"/></policy>\n</busconfig>#' \
      /usr/share/defaults/at-spi2/accessibility.conf; \
    grep -q 'allow user="root"' /usr/share/defaults/at-spi2/accessibility.conf; \
    if [ -f /usr/share/applications/google-chrome.desktop ]; then \
      sed -e 's#^Exec=/usr/bin/google-chrome-stable#Exec=/usr/local/bin/fluffybot-browser#' \
        /usr/share/applications/google-chrome.desktop > /usr/local/share/applications/google-chrome.desktop; \
    fi; \
    for alt in x-www-browser gnome-www-browser; do \
      update-alternatives --install /usr/bin/$alt $alt /usr/local/bin/fluffybot-browser 300; \
      update-alternatives --set $alt /usr/local/bin/fluffybot-browser; \
    done; \
    if [ ! -e /usr/share/novnc/index.html ]; then cp /usr/local/lib/fluffybot/novnc-index.html /usr/share/novnc/index.html; fi; \
    install -d -m 0700 -o bot -g bot /home/bot/.agent-desktop; \
    cp -a /etc/fluffybot/skel/. /home/bot/; \
    chown -R bot:bot /home/bot; \
    chmod 0700 /home/bot/.agent-desktop

ENV LANG=C.UTF-8 \
    TZ=UTC \
    DISPLAY=:0 \
    DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus \
    BASH_ENV=/etc/fluffybot/session-env.sh \
    SCREEN_GEOMETRY=1440x900x24 \
    GTK_MODULES=gail:atk-bridge \
    NO_AT_BRIDGE=0 \
    QT_ACCESSIBILITY=1 \
    QT_LINUX_ACCESSIBILITY_ALWAYS_ON=1 \
    ACCESSIBILITY_ENABLED=1 \
    BROWSER=/usr/local/bin/fluffybot-browser \
    AGENT_BROWSER_EXECUTABLE_PATH=/opt/google/chrome/chrome

WORKDIR /home/bot
EXPOSE 6080

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD /usr/local/bin/fluffybot-health >/dev/null || exit 1

CMD ["/usr/local/bin/fluffybot-entrypoint"]
