#!/bin/bash
# Collects the standalone build and the operator scripts into release/ and mealnote.tar.gz.
set -euo pipefail
cd "$(dirname "$0")/.."
test ! -e release
cp -R .next/standalone release
mkdir -p release/.next release/scripts release/src/lib/server
cp -R .next/static release/.next/static
cp scripts/admin.ts scripts/backup.ts release/scripts/
# Node runs these three directly for the scripts above.
cp src/lib/server/{auth,config,database}.ts release/src/lib/server/
mkdir release/deploy
cp deploy/backup.sh release/deploy/
tar -czf mealnote.tar.gz -C release .
