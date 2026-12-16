#!/usr/bin/env bash
# Резервная копия на сервере: база (pg_dump, формат custom) + фото (том media).
# Ставится в cron пользователя ubuntu: каждый день в 02:30 по Ташкенту (21:30 UTC), хранится KEEP_DAYS дней.
#   crontab: 30 21 * * * $HOME/sfa-platform/deploy/backup.sh >> $HOME/backups/backup.log 2>&1
# Восстановление базы:
#   docker compose exec -T db pg_restore -U agentify -d agentify --clean --if-exists < ~/backups/db-....dump
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${BACKUP_DIR:-$HOME/backups}"
KEEP_DAYS="${KEEP_DAYS:-14}"
TS="$(date +%Y%m%d-%H%M)"
mkdir -p "$OUT"
docker compose exec -T db pg_dump -U agentify -Fc agentify > "$OUT/db-$TS.dump.part"
mv "$OUT/db-$TS.dump.part" "$OUT/db-$TS.dump"
docker compose exec -T api tar czf - -C /app/var media > "$OUT/media-$TS.tgz.part" && mv "$OUT/media-$TS.tgz.part" "$OUT/media-$TS.tgz"
find "$OUT" -name 'db-*.dump' -mtime +"$KEEP_DAYS" -delete
find "$OUT" -name 'media-*.tgz' -mtime +"$KEEP_DAYS" -delete
echo "$(date -Is) ok db-$TS.dump $(du -h "$OUT/db-$TS.dump" | cut -f1)"
