#!/bin/sh
# Security: root does one thing here, giving a platform-mounted /data (a GMI data disk arrives owned by root) to
# maus; the launcher and everything it starts run as maus.
set -eu
if [ "$(id -u)" = 0 ]; then
  if [ -d /data ] && [ "$(stat -c %u /data)" != "$(id -u maus)" ]; then
    chown maus:maus /data
  fi
  exec setpriv --reuid=maus --regid=maus --init-groups -- "$@"
fi
exec "$@"
