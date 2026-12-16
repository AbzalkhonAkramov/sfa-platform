#!/usr/bin/env bash
# Деплой на сервер одной командой (запускать на своём компьютере из корня проекта):
#   deploy/deploy.sh                       — сервер и ключ по умолчанию
#   SERVER=ubuntu@1.2.3.4 KEY=~/key.pem deploy/deploy.sh
# Копирует закоммиченные файлы (без mobile/), пересобирает и перезапускает контейнеры.
# .env на сервере не трогает — пароли и токены остаются там.
set -euo pipefail
SERVER="${SERVER:-ubuntu@abzalxon.me}"
KEY="${KEY:-$HOME/Downloads/warehouse.pem}"
DIR="${DIR:-sfa-platform}"
SSH=(ssh -i "$KEY" -o ConnectTimeout=15 "$SERVER")

cd "$(git rev-parse --show-toplevel)"
if [[ -n "$(git status --porcelain -- . ':!mobile')" ]]; then
  echo "Есть незакоммиченные изменения — сначала закоммитьте (деплоится только закоммиченное)." >&2
  exit 1
fi
echo "→ $(git log --oneline -1) → $SERVER:~/$DIR"
git archive --format=tar HEAD -- . ':!mobile' | gzip | "${SSH[@]}" "mkdir -p ~/$DIR && tar xzf - -C ~/$DIR"
"${SSH[@]}" "cd ~/$DIR && docker compose up -d --build --remove-orphans && docker builder prune -af >/dev/null && docker image prune -f >/dev/null && docker compose ps --format '{{.Service}}: {{.Status}}'"
for i in $(seq 1 30); do
  if "${SSH[@]}" "curl -fsS -m 5 http://127.0.0.1:5180/api/health" >/dev/null 2>&1; then echo "✓ работает"; exit 0; fi
  sleep 5
done
echo "✗ /api/health не отвечает — смотрите: docker compose logs api --tail 50" >&2
exit 1
