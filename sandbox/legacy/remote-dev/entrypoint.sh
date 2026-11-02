#!/bin/bash
set -e
# GMI remote-dev entrypoint: configures auth from env, then runs supervisord (24/7).
# Env (all optional except passwords you want to change):
#   SSH_PASSWORD, SSH_PUBLIC_KEY,
#   PASSWORD (code-server), OPENCODE_SERVER_PASSWORD, OPENCODE_SERVER_USERNAME,
#   VNC_PASSWORD,
#   TAILSCALE_AUTHKEY (if set, auto `tailscale up`)
#   WORKSPACE (default /workspace; auto-moves to /data/workspace if a data disk is mounted)
#   ENABLE_DESKTOP=0 (skip VNC+noVNC, saves ~500MB RAM on the 4GB box)

# --- SSH ---
mkdir -p /var/run/sshd /root/.ssh
chmod 700 /root/.ssh
if [ -n "$SSH_PUBLIC_KEY" ]; then
  echo "$SSH_PUBLIC_KEY" >> /root/.ssh/authorized_keys
  chmod 600 /root/.ssh/authorized_keys
fi
if [ -n "$SSH_PASSWORD" ]; then
  echo "root:${SSH_PASSWORD}" | chpasswd
fi
sed -i 's/#*PermitRootLogin.*/PermitRootLogin yes/' /etc/ssh/sshd_config
sed -i 's/#*PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config
echo "ClientAliveInterval 60" >> /etc/ssh/sshd_config
echo "ClientAliveCountMax 5" >> /etc/ssh/sshd_config

# --- code-server password (env PASSWORD is read natively) ---
if [ -n "$PASSWORD" ]; then
  export PASSWORD="$PASSWORD"
else
  export PASSWORD="${PASSWORD:-changeme-code-server}"
  echo "[entrypoint] WARNING: code-server PASSWORD not set, using default. Set PASSWORD env."
fi

# --- opencode auth ---
export OPENCODE_SERVER_USERNAME="${OPENCODE_SERVER_USERNAME:-opencode}"
if [ -n "$OPENCODE_SERVER_PASSWORD" ]; then
  export OPENCODE_SERVER_PASSWORD="$OPENCODE_SERVER_PASSWORD"
else
  export OPENCODE_SERVER_PASSWORD="changeme-opencode"
  echo "[entrypoint] WARNING: OPENCODE_SERVER_PASSWORD not set, using default."
fi

# --- VNC password (:5901 localhost-only + noVNC :6080) ---
mkdir -p /root/.vnc
if [ -z "$VNC_PASSWORD" ]; then
  VNC_PASSWORD="$(tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 12)"
  echo "[entrypoint] VNC_PASSWORD not set — generated: $VNC_PASSWORD"
fi
x11vnc -storepasswd "$VNC_PASSWORD" /root/.vnc/passwd >/dev/null
chmod 600 /root/.vnc/passwd

# --- workspace (prefer the 30GB data disk when GMI mounts one) ---
WORKSPACE="${WORKSPACE:-/workspace}"
for d in /data /mnt/data /storage /mnt/storage; do
  if [ -d "$d" ] && [ "$WORKSPACE" = "/workspace" ]; then WORKSPACE="$d/workspace"; break; fi
done
export WORKSPACE
mkdir -p "$WORKSPACE"
cd "$WORKSPACE"
if [ ! -e "$WORKSPACE/.git" ] && [ -n "$GIT_REPO" ]; then
  echo "[entrypoint] cloning GIT_REPO..."
  git clone "$GIT_REPO" "$WORKSPACE/tmpclone" && mv "$WORKSPACE/tmpclone"/* "$WORKSPACE/" 2>/dev/null || true
fi

# --- Tailscale (optional autostart; needs --cap-add NET_ADMIN / /dev/net/tun on GMI) ---
if [ -n "$TAILSCALE_AUTHKEY" ]; then
  echo "[entrypoint] starting tailscaled + tailscale up..."
  mkdir -p /var/lib/tailscale /run/tailscale
  (tailscaled --state=/var/lib/tailscale/tailscaled.state --socket=/run/tailscale/tailscaled.sock &)
  sleep 3
  tailscale up --authkey="$TAILSCALE_AUTHKEY" --hostname="${TAILSCALE_HOSTNAME:-gmi-remote-dev}" --accept-routes || {
    echo "[entrypoint] kernel TUN failed — retrying userspace networking..."
    pkill -x tailscaled; sleep 2
    (tailscaled --tun=userspace-networking --state=/var/lib/tailscale/tailscaled.state --socket=/run/tailscale/tailscaled.sock &)
    sleep 3
    tailscale up --authkey="$TAILSCALE_AUTHKEY" --hostname="${TAILSCALE_HOSTNAME:-gmi-remote-dev}" --accept-routes || echo "[entrypoint] tailscale up failed."
  }
  tailscale ip -4 || true
else
  echo "[entrypoint] TAILSCALE_AUTHKEY not set — run /usr/local/bin/remote-scripts/setup-tailscale.sh later."
fi

echo "[entrypoint] services: ssh:22 code-server:8080 opencode:4096 ttyd:7681 novnc:6080 vnc:5901"

# --- RAM toggles for the 2CPU/4GB box (x4660.large) ---
SUP_CONF=/etc/supervisor/conf.d/supervisord.conf
disable_prog() { # $1 = program name
  python3 - "$SUP_CONF" "$1" <<'EOF'
import sys
path, prog = sys.argv[1], sys.argv[2]
txt = open(path).read()
old = "[program:%s]" % prog
new = "[program:%s]\nautostart=false\nautorestart=false" % prog
assert old in txt, prog
open(path, "w").write(txt.replace(old, new, 1))
EOF
  echo "[entrypoint] disabled $1 (env toggle)"
}
if [ "${ENABLE_DESKTOP:-1}" = "0" ]; then disable_prog vnc; disable_prog novnc; fi

exec /usr/bin/supervisord -c /etc/supervisor/conf.d/supervisord.conf
