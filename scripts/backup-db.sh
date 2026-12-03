#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${1:-./backups}"
mkdir -p "$BACKUP_DIR"
STAMP=$(date -u +"%Y%m%dT%H%M%SZ")
OUT_FILE="$BACKUP_DIR/tradepulse_x_${STAMP}.sql.gz"

: "${MYSQL_HOST:=localhost}"
: "${MYSQL_PORT:=3306}"
: "${MYSQL_USER:=tradepulse}"
: "${MYSQL_DATABASE:=tradepulse_x}"

mysqldump -h "$MYSQL_HOST" -P "$MYSQL_PORT" -u "$MYSQL_USER" -p "${MYSQL_DATABASE}" --single-transaction --routines --triggers | gzip > "$OUT_FILE"
echo "Backup created: $OUT_FILE"
