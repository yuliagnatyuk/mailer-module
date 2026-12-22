# Розгортання

## Змінні середовища
| Змінна | За замовчуванням | Опис |
| ADMIN_USER | admin | логін для входу в журнал |
| ADMIN_PASSWORD | - (обовʼязкова в production) | пароль для входу в журнал, щонайменше 12 символів |
| PORT | 3000 | порт сервера; у Docker зафіксований на 3000 (змінюйте HOST_PORT) |
| HOST_PORT | 3000 | порт модуля на компʼютері (compose) |
| MAILPIT_PORT | 8025 | порт вебінтерфейсу Mailpit на компʼютері (compose) |
| SMTP_HOST | localhost (у Docker - mailpit) | адреса SMTP-сервера |
| SMTP_PORT | 1025 | порт SMTP-сервера |
| MAIL_FROM | no-reply@mailer.local | адреса відправника |
| DB_PATH | /app/data/mailer.db | шлях до файлу бази |
| LOG_LEVEL | info | debug, info, warn або error |
| LOG_FILE | /app/logs/app.log | файл логу; порожнє значення вимикає запис у файл |
| RATE_LIMIT_WINDOW_MS | 60000 | вікно rate limit у мілісекундах |
| RATE_LIMIT_MAX | 20 | запитів на відправлення з однієї IP за вікно |
| TZ | Europe/Kyiv | часовий пояс для статистики за днями, фільтра дат і імені файлу експорту |
| TRUST_PROXY | false | довіра до X-Forwarded-For: false, якщо сервіс доступний напряму; 1, якщо перед ним один зворотний проксі |

## Ручне розгортання
```bash
git clone <repo> mailer-module && cd mailer-module
cp .env.example .env && nano .env          # задати ADMIN_PASSWORD
docker compose up -d --build
docker compose ps                          # mailer: healthy, mailpit: running
./scripts/smoke.sh http://127.0.0.1:3000
```
Після запуску форма доступна на http://localhost:3000, журнал на http://localhost:3000/journal, надіслані листи в Mailpit на http://localhost:8025. На Windows те саме робить start.bat, а stop.bat зупиняє контейнери.

## Автоматизоване розгортання
./scripts/deploy.sh виконує по черзі:
1. перевіряє, що є .env і що ADMIN_PASSWORD має щонайменше 12 символів;
2. збирає образ і позначає його тегом з датою й часом (наприклад mailer-module:20261219-0130), щоб можна було відкотитися;
3. перезапускає контейнери (docker compose up -d), томи з базою й логами зберігаються;
4. чекає, поки /health відповість 200 (до 30 с), інакше виводить логи й завершується з помилкою;
5. запускає smoke-тест.

## Pipeline (GitHub Actions, .github/workflows/ci.yml)
Pipeline запускається при кожному push у main і кожному pull request:
1. test - встановлення залежностей (npm ci), перевірка коду ESLint, автотести (npm test) і перевірка залежностей на вразливості (npm audit).
2. docker - збирання образу, запуск mailer і mailpit, очікування /health, smoke-тест і перевірка, що тестовий лист дійшов до Mailpit.
3. Публікація (лише для гілки main) - образ завантажується в GitHub Container Registry з тегами коміту і latest.

Кожен наступний крок виконується, лише якщо попередній пройшов успішно. Розгортання опублікованого образу на сервері:
```bash
docker pull ghcr.io/<user>/mailer-module:latest
docker compose up -d
```

## Відкат
```bash
docker images mailer-module                # знайти попередній тег
docker tag mailer-module:<стара_версія> mailer-module:latest
docker compose up -d --no-build
```

## Резервне копіювання
./scripts/backup.sh на кілька секунд зупиняє модуль, копіює файл бази з контейнера в ./backups/ і запускає модуль знову.
Відновлення: зупинити контейнер, скопіювати файл у том (docker compose cp), запустити.

## Оновлення
```bash
git pull && ./scripts/deploy.sh
```
Схема бази створюється й оновлюється автоматично: якщо в старій базі немає нового стовпця, він додається під час запуску, записи журналу зберігаються. Ручні міграції не потрібні.

## За зворотним проксі (HTTPS)
У production модуль варто розміщувати за nginx або Caddy з TLS: через звичайний HTTP пароль журналу передається незашифрованим. Тоді в .env треба задати TRUST_PROXY=1: модуль візьме реальну IP клієнта із заголовка X-Forwarded-For, який додає проксі, і rate limit працюватиме правильно.
Без проксі залишайте TRUST_PROXY=false, інакше будь-який клієнт може підставити в X-Forwarded-For довільну адресу й обійти обмеження частоти запитів. Порт контейнера в цьому разі варто публікувати лише для проксі (127.0.0.1:3000:3000).