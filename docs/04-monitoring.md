# Моніторинг, логування і супровід

## Логування
Усі події пишуться у форматі JSON Lines, по одному обʼєкту на рядок: у консоль контейнера (stdout і stderr) і у файл logs/app.log. Файл лежить в окремому томі mailer-logs; коли він досягає 5 МБ, стає app.log.1, а найстаріші копії понад три видаляються. Консольні логи Docker теж ротує: 3 файли по 10 МБ (docker-compose.yml).
```json
{"time":"2026-12-19T12:47:20.833Z","level":"info","msg":"server.started","port":3000,"env":"production","smtp":"mailpit:1025","logFile":"/app/logs/app.log"}
{"time":"...","level":"info","msg":"http","reqId":"d6a1...","method":"POST","path":"/api/mail","status":201,"ms":24,"ip":"172.18.0.1"}
{"time":"...","level":"info","msg":"email.sent","id":42,"to":"ivan@example.com","template":"newsletter","durationMs":12}
{"time":"...","level":"warn","msg":"email.failed","id":43,"to":"olena@example.com","error":"connect ECONNREFUSED 172.18.0.2:1025"}
```

| Подія (msg) | Рівень | Коли |
| server.started, server.stopping, server.stopped | info | запуск і зупинка |
| http | info | кожен HTTP-запит (крім /health і /metrics) |
| email.sent, email.failed | info, warn | кожна спроба відправлення |
| email.deleted, export | info | дії адміністратора |
| health.smtp | warn | SMTP-сервер не відповідає на перевірку |
| health.db, unhandled | error | збої |

- Кожен запит має reqId (заголовок X-Request-Id), за ним повʼязуються записи логу й відповідь клієнту.
- Значення полів token, password, secret і authorization у логах замінюються на [REDACTED].

Корисні команди:
```bash
docker compose logs -f mailer
docker compose logs mailer | grep '"level":"warn"'
docker compose exec mailer tail -n 20 /app/logs/app.log
```

## Перевірка стану (/health)
GET /health повертає стан застосунку, бази та SMTP-сервера і час роботи:
```json
{"status":"ok","db":"ok","smtp":"ok","uptimeSeconds":512}
```
| status | Що означає | Код відповіді |
| ok | база і SMTP-сервер доступні | 200 |
| degraded | база працює, SMTP-сервер не відповідає: листи записуються як failed | 200 |
| error | база недоступна | 503 |

Docker перевіряє /health через HEALTHCHECK кожні 15 секунд; docker compose ps показує healthy або unhealthy. Якщо процес падає, restart: unless-stopped перезапускає контейнер. Стан degraded не перезапускає модуль: проблема в SMTP-сервері, а не в самому модулі.

## Метрики (/metrics)
| Метрика | Тип | Зміст |
| mailer_up | gauge | 1, якщо сервіс відповідає |
| mailer_uptime_seconds | gauge | час роботи |
| mailer_memory_rss_bytes, mailer_memory_heap_used_bytes | gauge | памʼять процесу |
| mailer_http_requests_total | counter | HTTP-запити |
| mailer_http_errors_total | counter | відповіді 5xx (включно з 502, коли SMTP не прийняв жодного листа) |
| mailer_http_request_duration_ms_{count,sum,max} | summary | тривалість запитів |
| mailer_emails_sent_total, mailer_emails_failed_total | counter | результати відправлень |
| mailer_email_send_duration_ms_{count,sum,max} | summary | тривалість відправлення |
| mailer_emails_logged | gauge | кількість записів у журналі |

Ресурси контейнерів (процесор, памʼять, мережа): docker stats mailer mailpit. Приклад конфігурації Prometheus:
```yaml
scrape_configs:
  - job_name: mailer
    static_configs:
      - targets: ['mailer:3000']
```

## Показники на сторінці журналу
Угорі сторінки /journal: скільки всього листів, скільки надіслано, скільки завершилися помилкою, частка успішних, середній час відправлення і графік за днями. Ті самі дані, а також найчастіших отримувачів і лічильники з метрик, віддає GET /api/stats.

## Ключові показники і пороги
| Показник | Норма | Тривога |
| /health | ok | degraded або error |
| Частка помилок відправлення | 0 | більше 0 (SMTP-сервер недоступний або відхиляє листи) |
| Середня тривалість запиту (sum / count) | до 100 мс | більше 300 мс |
| Памʼять mailer (RSS) | до 170 МБ | більше 220 МБ (ліміт 256 МБ) |

## Супровід
- Оновлення: git pull && ./scripts/deploy.sh.
- Резервні копії: ./scripts/backup.sh.
- Очищення журналу: видалення записів на сторінці журналу або через API.
- Діагностика: знайти requestId у відповіді 500 і відфільтрувати лог за reqId.
- Залежності: npm audit виконується в CI на кожен push.