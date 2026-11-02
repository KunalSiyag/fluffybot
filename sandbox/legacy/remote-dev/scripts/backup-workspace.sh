#!/bin/bash
set -e
# GMI containers LOSE all data on Reconfigure. Push early, push often.
# Usage: backup-workspace.sh  (commits + pushes /workspace, tars to /backup if BACKUP_DIR set)
cd /workspace 2>/dev/null || { echo "no /workspace"; exit 1; }
if [ ! -d .git ]; then echo "[backup] /workspace is not a git repo — skipping git push (set GIT_REPO first)."; fi
if [ -d .git ]; then
  git add -A || true
  git -c user.name="${GIT_USER:-gmi-dev}" -c user.email="${GIT_EMAIL:-dev@gmi.local}" commit -m "auto-backup $(date -u +%FT%TZ)" || echo "[backup] nothing to commit"
  git push origin HEAD 2>&1 | tail -5 || echo "[backup] push failed — check 'gh auth login' / token"
fi
if [ -n "$BACKUP_DIR" ]; then
  mkdir -p "$BACKUP_DIR"
  tar -czf "$BACKUP_DIR/workspace-$(date -u +%F-%H%M).tgz" -C / workspace --exclude=.git
  echo "[backup] tarball in $BACKUP_DIR"
fi
echo "[backup] done. Tip: run every 15 min via: watch -n 900 /usr/local/bin/remote-scripts/backup-workspace.sh"
