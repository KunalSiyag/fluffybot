# Shared helpers for the supervisord run scripts (bash).
set -a
# shellcheck disable=SC1091
. /run/fluffybot/session.env
set +a

log() { echo "[fluffybot:${0##*/}] $*" >&2; }

# wait_for <description> <timeout-seconds> <command...>
wait_for() {
  local what="$1" timeout="$2" i=0
  shift 2
  until "$@" >/dev/null 2>&1; do
    i=$((i + 1))
    if [ "$i" -ge $((timeout * 5)) ]; then
      log "timed out after ${timeout}s waiting for $what"
      return 1
    fi
    sleep 0.2
  done
}

x_up() { xset -display "$DISPLAY" q; }
bus_up() { dbus-send --session --dest=org.freedesktop.DBus --type=method_call --print-reply / org.freedesktop.DBus.GetId; }
a11y_up() { dbus-send --session --dest=org.a11y.Bus --type=method_call --print-reply /org/a11y/bus org.a11y.Bus.GetAddress; }
port_up() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
