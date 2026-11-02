# GMI Cloud — 24/7 Remote Dev Template (Container Instance)
# Base: Ubuntu 22.04 (matches GMI default OS). Small + fast pull.
# If you need CUDA for AI training, swap FROM to:
#   FROM nvidia/cuda:12.4.1-devel-ubuntu22.04
FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive \
    TZ=UTC \
    LANG=C.UTF-8 \
    WORKSPACE=/workspace

# ---------- skip docs/man in every apt install below (saves ~150MB) ----------
RUN mkdir -p /etc/dpkg/dpkg.cfg.d \
    && printf 'path-exclude=/usr/share/doc/*\npath-exclude=/usr/share/man/*\npath-exclude=/usr/share/info/*\n' > /etc/dpkg/dpkg.cfg.d/01-excludes

# ---------- base OS (lean: minimal XFCE set, minimal python for websockify only) ----------
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl wget git git-lfs jq unzip zip \
    openssh-server sudo vim nano tmux mosh htop ncdu tree \
    python3 \
    build-essential pkg-config \
    xfce4-session xfwm4 xfce4-panel xfdesktop4 xfce4-terminal thunar adwaita-icon-theme \
    xvfb x11vnc \
    novnc websockify \
    supervisor \
    net-tools iproute2 iputils-ping dnsutils \
    gnupg lsb-release \
    && rm -rf /var/lib/apt/lists/*

# ---------- Node 20 LTS + JS tooling (heavy CLIs via npx on demand, not baked in) ----------
RUN mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg \
    && echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_20.x nodistro main" > /etc/apt/sources.list.d/nodesource.list \
    && apt-get update && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/* \
    && npm i -g pnpm yarn typescript ts-node
# vercel / expo / eas run via npx when needed: npx vercel, npx expo, npx eas-cli

# ---------- code-server (VS Code in browser, :8080) ----------
RUN curl -fsSL https://code-server.dev/install.sh | sh \
    && code-server --version

# ---------- opencode (agent + serve :4096) ----------
RUN curl -fsSL https://opencode.ai/install | bash \
    && (export PATH="$HOME/.opencode/bin:$PATH"; command -v opencode >/dev/null && cp "$(command -v opencode)" /usr/local/bin/opencode || cp "$HOME/.opencode/bin/opencode" /usr/local/bin/opencode) \
    && opencode --version || echo "opencode installed (version check skipped)"

# ---------- ttyd (websocket terminal :7681, Termius fallback in browser) ----------
RUN TTYD_VER=1.7.7 \
    && wget -qO /usr/local/bin/ttyd "https://github.com/tsl0922/ttyd/releases/download/${TTYD_VER}/ttyd.x86_64" \
    && chmod +x /usr/local/bin/ttyd

# ---------- Tailscale + cloudflared (tunnels, started on demand) ----------
RUN curl -fsSL https://pkgs.tailscale.com/stable/ubuntu/jammy.noarmor.gpg > /usr/share/keyrings/tailscale-archive-keyring.gpg \
    && curl -fsSL https://pkgs.tailscale.com/stable/ubuntu/jammy.tailscale-keyring.list > /etc/apt/sources.list.d/tailscale.list \
    && apt-get update && apt-get install -y --no-install-recommends tailscale \
    && rm -rf /var/lib/apt/lists/* \
    && wget -qO /usr/local/bin/cloudflared "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64" \
    && chmod +x /usr/local/bin/cloudflared

# ---------- GitHub CLI ----------
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update && apt-get install -y --no-install-recommends gh \
    && rm -rf /var/lib/apt/lists/*

# ---------- users / dirs ----------
RUN mkdir -p /workspace /var/run/sshd /root/.vnc /root/.config/code-server \
    && echo 'root:devpass' | chpasswd || true

COPY supervisord.conf /etc/supervisor/conf.d/supervisord.conf
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
COPY scripts/ /usr/local/bin/remote-scripts/
RUN chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/remote-scripts/*.sh

EXPOSE 22 8080 4096 7681 6080 5901 3000 5173 8081 19000 19001 19002

HEALTHCHECK --interval=60s --timeout=10s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/healthz || curl -fsS http://127.0.0.1:8080/ || exit 1

CMD ["/usr/local/bin/entrypoint.sh"]
