#!/bin/bash
# Runs the assembled release against an empty database: admin command, login, backup.
set -euo pipefail
cd "$(dirname "$0")/../release"
work=$(mktemp -d)
export MEALNOTE_MODE=cloud MEALNOTE_DB_PATH="$work/test.db" MEALNOTE_ORIGIN=http://127.0.0.1:3230
user=$(node scripts/admin.ts create-user --name smoke)
code=$(node scripts/admin.ts issue-code --user "$user" | head -1)
HOSTNAME=127.0.0.1 PORT=3230 node server.js &
server=$!
trap 'kill $server' EXIT
for _ in $(seq 30); do curl -s -o /dev/null http://127.0.0.1:3230/ && break; sleep 0.5; done
page=$(curl -sf http://127.0.0.1:3230/)
asset=$(grep -oE '/_next/static/[^"]+\.js' <<<"$page" | head -1)
curl -sf -o /dev/null "http://127.0.0.1:3230$asset"
curl -sf -X POST -H "Origin: $MEALNOTE_ORIGIN" -H 'Content-Type: application/json' \
  -d "{\"code\":\"$code\"}" http://127.0.0.1:3230/api/auth/login | grep -q '"display_name":"smoke"'
test "$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:3230/_next/image?url=%2Fx.png&w=64&q=75")" = 404
test ! -e .next/cache/images
node scripts/backup.ts > "$work/copy.db"
session() { MEALNOTE_DB_PATH="$work/copy.db" node scripts/admin.ts list-sessions --user "$user"; }
session | grep -q null
MEALNOTE_DB_PATH="$work/copy.db" node scripts/admin.ts finish-restore | grep -q smoke
if session | grep -q null; then echo "restored session still works"; exit 1; fi
: > "$work/empty.db"
if MEALNOTE_DB_PATH="$work/empty.db" node scripts/admin.ts finish-restore; then echo "empty backup accepted"; exit 1; fi
echo "smoke test passed"
