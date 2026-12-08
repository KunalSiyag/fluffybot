#!/bin/sh
# Security: root does two things here. It gives a platform-mounted /data (a GMI data disk arrives owned by root) to
# fluffy. And in an image that carries the box helper and the bots' own user (the fluffybot target), it sets the files
# up so that user reaches only what bots may (server/bot-box/user-box.ts) and starts the helper, the one process that
# stays root, which starts each bot engine as that user. It does both before anything else runs, so no bot process can
# race the changes. This script then runs again as fluffy, and so does everything it starts.
set -eu

data="${FLUFFYBOT_DATA_DIR:-${DOTBOX_DATA_DIR:-${OMB_DATA_DIR:-${HOME:-/data}/.fluffybot}}}"
helper=/usr/local/lib/fluffybot/user-helper.mjs
helper_socket=/run/fluffybot-box/helper.sock
bots=fluffybots

move_leaving_link() {
  if [ -d "$1" ] && [ ! -L "$1" ] && [ ! -e "$2" ] && [ ! -L "$2" ]; then
    mv -T -- "$1" "$2"
    ln -s -- "$(basename -- "$2")" "$1"
    echo "[fluffybot] moved $1 to $2" >&2
  fi
}

adopt_legacy_data() {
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
}

box_wanted() {
  case "${FLUFFYBOT_BOT_BOX:-}" in
    0|off|OFF|Off|false|no) return 1 ;;
  esac
  [ -f "$helper" ] && id "$bots" >/dev/null 2>&1
}

# Every path here is one root made or one find lists without following links, and no other process runs yet.
share_with_bots() {
  find "$1" -xdev ! -type l -exec chgrp "$bots" {} + -exec chmod g+rwX,o-rwx {} +
  find "$1" -xdev -type d -exec chmod g+s {} +
}

set_up_bot_box() {
  home="$(getent passwd fluffy | cut -d: -f6)"
  mkdir -p "$data"
  chown fluffy "$data"
  # HOME is shared with the bots, as the bubblewrap box binds it: engines keep their sign-ins there. Sticky, so neither
  # side can rename or remove the other's entries (the data folder above all).
  if [ "$home" != "$data" ] && [ -d "$home" ]; then
    find "$home" -xdev -mindepth 1 -path "$data" -prune -o ! -type l -exec chgrp "$bots" {} + -exec chmod g+rwX,o-rwx {} +
    find "$home" -xdev -mindepth 1 -path "$data" -prune -o -type d -exec chmod g+s {} +
    chgrp "$bots" "$home"
    chmod 3770 "$home"
  fi
  # The data folder: the bots' group may pass through it, nothing more, and nothing in it is theirs but what follows.
  find "$data" -xdev -mindepth 1 \( -path "$data/workspaces" -o -path "$data/task-workspaces" \) -prune -o ! -type l -exec chgrp fluffy {} + -exec chmod o-rwx {} +
  find "$data" -xdev -mindepth 1 \( -path "$data/workspaces" -o -path "$data/task-workspaces" \) -prune -o -type d -exec chmod g-s {} +
  chgrp "$bots" "$data"
  chmod 00710 "$data"
  for shared in workspaces task-workspaces; do
    mkdir -p "$data/$shared"
    chown fluffy "$data/$shared"
    share_with_bots "$data/$shared"
  done
  # Engine code: the server seals what it installs for the bots to run and never change (sealEngineCode).
  mkdir -p "$data/tools"
  chown fluffy "$data/tools"
  chgrp "$bots" "$data/tools"
  chmod 00750 "$data/tools"

  mkdir -p "${helper_socket%/*}"
  chown root:root "${helper_socket%/*}"
  chmod 0755 "${helper_socket%/*}"
  (
    while :; do
      env -i PATH=/usr/local/bin:/usr/bin:/bin node "$helper" --socket="$helper_socket" \
        --server-uid="$(id -u fluffy)" --server-gid="$(id -g fluffy)" --bot-uid="$(id -u "$bots")" --bot-gid="$(id -g "$bots")" \
        --root="$home" --root="$data" --root="${TMPDIR:-/tmp}" </dev/null || true
      sleep 1
    done
  ) &
  waited=0
  until [ -S "$helper_socket" ] || [ "$waited" -ge 100 ]; do sleep 0.1; waited=$((waited + 1)); done
  export FLUFFYBOT_BOX_HELPER="$helper_socket" FLUFFYBOT_BOX_GID="$(id -g "$bots")"
  umask 007
}

if [ "$(id -u)" = 0 ]; then
  unset FLUFFYBOT_BOX_HELPER FLUFFYBOT_BOX_GID
  if [ -d /data ] && [ "$(stat -c %u /data)" != "$(id -u fluffy)" ]; then
    chown fluffy:fluffy /data
  fi
  if box_wanted; then
    adopt_legacy_data
    set_up_bot_box
  fi
  exec setpriv --reuid=fluffy --regid=fluffy --init-groups -- "$0" "$@"
fi

adopt_legacy_data
exec "$@"
