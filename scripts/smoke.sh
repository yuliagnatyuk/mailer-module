#!/usr/bin/env sh
# Smoke-тест: швидка перевірка, що розгорнутий сервіс працює
# Запуск: sh scripts/smoke.sh http://127.0.0.1:3000

BASE=${1:-http://127.0.0.1:3000}

result() {
  if [ "$3" = "$2" ]; then
    echo "  ok   $1 ($3)"
  else
    echo "  FAIL $1: очікувався $2, отримано $3"
    exit 1
  fi
}

check_get() {
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE$3")
  result "$1" "$2" "$code"
}

check_post() {
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d "$4" "$BASE$3")
  result "$1" "$2" "$code"
}

echo "==> Smoke-тест $BASE"
check_get  "health"             200 /health
check_get  "metrics"            200 /metrics
check_get  "форма"              200 /
check_post "відправлення листа" 201 /api/mail '{"to":"smoke@example.com","subject":"smoke","body":"smoke test"}'
check_post "валідація"          400 /api/mail '{"to":"x"}'
check_get  "журнал без входу"   401 /api/mail
check_get  "сторінка журналу"   401 /journal
echo "Усі перевірки пройдено"
