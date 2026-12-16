#!/usr/bin/env bash
# Скачать резервные копии с сервера на этот компьютер (копия вне сервера).
#   deploy/pull-backups.sh   → ~/agentify-backups
set -euo pipefail
SERVER="${SERVER:-ubuntu@abzalxon.me}"
KEY="${KEY:-$HOME/Downloads/warehouse.pem}"
DEST="${DEST:-$HOME/agentify-backups}"
mkdir -p "$DEST"
rsync -av --ignore-existing -e "ssh -i $KEY" "$SERVER:backups/" "$DEST/"
