# Loads /run/fluffybot/session.env into the current shell (POSIX sh).
# Variables the caller already set to a non-empty value are kept.
# Sourced by /etc/profile.d/fluffybot.sh, /etc/bash.bashrc and BASH_ENV.
if [ -r /run/fluffybot/session.env ]; then
  while IFS= read -r __fluffybot_line || [ -n "$__fluffybot_line" ]; do
    case "$__fluffybot_line" in [A-Za-z_]*=*) ;; *) continue ;; esac
    __fluffybot_key=${__fluffybot_line%%=*}
    case "$__fluffybot_key" in *[!A-Za-z0-9_]*) continue ;; esac
    eval "__fluffybot_cur=\${$__fluffybot_key:-}"
    [ -n "$__fluffybot_cur" ] || export "$__fluffybot_line"
  done < /run/fluffybot/session.env
  unset __fluffybot_line __fluffybot_key __fluffybot_cur
fi
