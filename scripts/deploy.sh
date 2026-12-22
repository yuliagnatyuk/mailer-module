#!/usr/bin/env sh
#розгортання: перевірка пароля, збірка, запуск, smoke-тест
set -e
cd "$(dirname "$0")/.."

PASSWORD=$(grep '^ADMIN_PASSWORD=' .env 2>/dev/null | cut -d= -f2- | tr -d '\r')
if [ ${#PASSWORD} -lt 12 ]; then
  echo "Немає файлу .env або ADMIN_PASSWORD у ньому коротший за 12 символів"
  exit 1
fi

VERSION=$(date +%Y%m%d-%H%M)
docker compose build
docker tag mailer-module:latest mailer-module:$VERSION
docker compose up -d

PORT=$(grep '^HOST_PORT=' .env | cut -d= -f2 | tr -d '\r')
URL=http://127.0.0.1:${PORT:-3000}

echo "Чекаю, поки сервіс запуститься..."
for i in $(seq 1 30); do
  curl -fs $URL/health > /dev/null && break
  sleep 1
done

if ! curl -fs $URL/health > /dev/null; then
  echo "Сервіс не запустився за 30 секунд. Останні логи:"
  docker compose logs --tail 50 mailer
  exit 1
fi

sh scripts/smoke.sh $URL
echo "Готово: версія $VERSION працює на $URL"