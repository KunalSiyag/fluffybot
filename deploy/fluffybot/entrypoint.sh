#!/bin/sh
# Security: root does one thing here, giving a platform-mounted /data (a GMI data disk arrives owned by root) to
# fluffy; this script then runs again as fluffy, and so does everything it starts.
set -eu
if [ "$(id -u)" = 0 ]; then
  if [ -d /data ] && [ "$(stat -c %u /data)" != "$(id -u fluffy)" ]; then
    chown fluffy:fluffy /data
  fi
  exec setpriv --reuid=fluffy --regid=fluffy --init-groups -- "$0" "$@"
fi

data="${FLUFFYBOT_DATA_DIR:-${DOTBOX_DATA_DIR:-${OMB_DATA_DIR:-${HOME:-/data}/.fluffybot}}}"

move_leaving_link() {
  if [ -d "$1" ] && [ ! -L "$1" ] && [ ! -e "$2" ] && [ ! -L "$2" ]; then
    mv -T -- "$1" "$2"
    ln -s -- "$(basename -- "$2")" "$1"
    echo "[fluffybot] moved $1 to $2" >&2
  fi
}

case "$data" in
  */.fluffybot)
    for old in .openmausbot .opengrokbot; do
      if [ -d "${data%/*}/$old" ] && [ ! -L "${data%/*}/$old" ]; then
        move_leaving_link "${data%/*}/$old" "$data"
        break
      fi
    done
    ;;
esac
move_leaving_link "$data/dotbox" "$data/fluffybot"
exec "$@"
