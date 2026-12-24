#!/bin/bash
# Nightly copy to another machine, kept 90 days. The upload is renamed only when it is complete.
# Old copies go only after a new one has arrived, so a broken backup never empties the archive.
set -euo pipefail
: "${BACKUP_SSH_HOST:?}" "${BACKUP_DIR:?}"
NAME="mealnote-$(date -u +%Y%m%dT%H%M%SZ).db.gz"
sudo -n /usr/local/sbin/mealnote-admin backup | gzip -9 | ssh -o BatchMode=yes "$BACKUP_SSH_HOST" \
  "set -e; umask 077; mkdir -p '$BACKUP_DIR'; cat > '$BACKUP_DIR/$NAME.part'"
# A separate step: when the copy failed, pipefail has already stopped the script.
ssh -o BatchMode=yes "$BACKUP_SSH_HOST" \
  "set -e; cd '$BACKUP_DIR'; gzip -t < '$NAME.part'; mv '$NAME.part' '$NAME'; find . -maxdepth 1 -type f \\( -name 'mealnote-*.db.gz' -o -name 'mealnote-*.db.gz.part' \\) -mtime +90 -delete; echo \"\$(ls mealnote-*.db.gz | wc -l) copies\""
