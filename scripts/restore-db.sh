#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: $0 <backup-file.sql.gz>"
  exit 1
fi

IN_FILE="$1"
: "${MYSQL_HOST:=localhost}"
: "${MYSQL_PORT:=3306}"
: "${MYSQL_USER:=tradepulse}"
: "${MYSQL_DATABASE:=tradepulse_x}"

gunzip -c "$IN_FILE" | mysql -h "$MYSQL_HOST" -P "$MYSQL_PORT" -u "$MYSQL_USER" -p "${MYSQL_DATABASE}"
echo "Restore completed from: $IN_FILE"
