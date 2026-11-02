# Loads /run/dotbox/session.env into the current shell (POSIX sh).
# Variables the caller already set to a non-empty value are kept.
# Sourced by /etc/profile.d/dotbox.sh, /etc/bash.bashrc and BASH_ENV.
if [ -r /run/dotbox/session.env ]; then
  while IFS= read -r __dotbox_line || [ -n "$__dotbox_line" ]; do
    case "$__dotbox_line" in [A-Za-z_]*=*) ;; *) continue ;; esac
    __dotbox_key=${__dotbox_line%%=*}
    case "$__dotbox_key" in *[!A-Za-z0-9_]*) continue ;; esac
    eval "__dotbox_cur=\${$__dotbox_key:-}"
    [ -n "$__dotbox_cur" ] || export "$__dotbox_line"
  done < /run/dotbox/session.env
  unset __dotbox_line __dotbox_key __dotbox_cur
fi
