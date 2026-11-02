#!/bin/bash
set -e
# Tailscale primary remote: zero open firewall ports, WireGuard E2E.
# 1) Get one-time auth key: https://login.tailscale.com/admin/settings/keys (reusable, ephemeral OK)
# 2) export TAILSCALE_AUTHKEY=tskey-auth-... then run this, or set it as container env.
# Works for: Termius SSH, OpenCode Mobile, code-server/noVNC/ttyd in mobile browser.
if [ -z "$TAILSCALE_AUTHKEY" ] && [ -n "$1" ]; then export TAILSCALE_AUTHKEY="$1"; fi
if [ -z "$TAILSCALE_AUTHKEY" ]; then echo "usage: setup-tailscale.sh <tskey-auth-...>  OR export TAILSCALE_AUTHKEY"; exit 1; fi
mkdir -p /var/lib/tailscale /run/tailscale
pgrep -x tailscaled >/dev/null || (tailscaled --state=/var/lib/tailscale/tailscaled.state --socket=/run/tailscale/tailscaled.sock & sleep 3)
if ! tailscale up --authkey="$TAILSCALE_AUTHKEY" --hostname="${TAILSCALE_HOSTNAME:-gmi-remote-dev}" --accept-routes; then
  echo "[tailscale] kernel TUN failed (common on restricted containers) — retrying in userspace mode..."
  pkill -x tailscaled; sleep 2
  (tailscaled --tun=userspace-networking --state=/var/lib/tailscale/tailscaled.state --socket=/run/tailscale/tailscaled.sock & sleep 3)
  tailscale up --authkey="$TAILSCALE_AUTHKEY" --hostname="${TAILSCALE_HOSTNAME:-gmi-remote-dev}" --accept-routes
fi
echo "--- tailnet IP ---"
tailscale ip -4
echo ""
echo "From phone (Tailscale app ON, same account):"
echo "  Termius SSH : ssh root@\$(tailscale ip -4)  (port 22)"
echo "  opencode    : http://\$(tailscale ip -4):4096  (OpenCode Mobile, user=opencode)"
echo "  code-server : http://\$(tailscale ip -4):8080"
echo "  desktop     : http://\$(tailscale ip -4):6080/vnc.html  (noVNC websockets -> VNC :5901)"
echo "  terminal    : http://\$(tailscale ip -4):7681  (ttyd websocket)"
echo ""
echo "Optional HTTPS inside tailnet (needs MagicDNS + certs): tailscale serve --bg 4096"
