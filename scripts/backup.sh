#!/usr/bin/env sh
# Резервна копія журналу листів у папку backups/

cd "$(dirname "$0")/.."
mkdir -p backups
NAME="backups/mailer-$(date +%Y%m%d-%H%M%S).db"

docker compose stop mailer

if docker cp mailer:/app/data/mailer.db "$NAME"; then
  echo "Збережено $NAME"
else
  echo "Не вдалося скопіювати базу"
fi

docker compose start mailer