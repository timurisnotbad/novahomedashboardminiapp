#!/bin/sh
# Runs in a throwaway container: /import = unpacked nova-transfer.zip, /data = the app's data volume.
set -e
mkdir -p /data/inbox_media /data/wa-auth
if [ -f /import/nova_dashboard.db ]; then
  cp /import/nova_dashboard.db /data/nova_dashboard.db
  rm -f /data/nova_dashboard.db-wal /data/nova_dashboard.db-shm
fi
[ -d /import/data ] && cp -a /import/data/. /data/
[ -d /import/inbox_media ] && cp -a /import/inbox_media/. /data/inbox_media/
if [ -d /import/wa-auth ]; then
  find /data/wa-auth -mindepth 1 -delete
  cp -a /import/wa-auth/. /data/wa-auth/
fi
echo "  в хранилище: $(ls /data | tr '\n' ' ')"
