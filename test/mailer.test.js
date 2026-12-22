'use strict';
//функціональні тести, запуск: npm test (вбудований модуль node:test)

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');
const { createLogger, redact } = require('../src/logger');
const { validate, parseRecipients, buildMessage } = require('../src/mailer');

const USER = 'admin';
const PASSWORD = 'test-password-123';
const LETTER = { to: 'ivan@example.com', subject: 'Привіт', body: 'Тестовий лист', template: 'plain' };

//тестовий транспорт замість Mailpit: запамʼятовує листи, а адреси на @fail.test "не приймає"
function createTestTransport(smtpWorks = true) {
  const sent = [];
  return {
    sent,
    async send(email) {
      if (email.to.endsWith('@fail.test')) throw new Error('550 Mailbox unavailable');
      sent.push(email);
    },
    async verify() {
      if (!smtpWorks) throw new Error('SMTP недоступний');
      return true;
    },
  };
}

//запускає сервер на вільному порту з базою в памʼяті і повертає його адресу і транспорт
//settings змінюють налаштування за замовчуванням, наприклад { rateLimitMax: 2 }
async function startServer(t, settings = {}, smtpWorks = true) {
  const config = {
    env: 'test',
    adminUser: USER,
    adminPassword: PASSWORD,
    fromAddress: 'no-reply@mailer.local',
    rateLimitWindowMs: 60000,
    rateLimitMax: 1000,
    ...settings,
  };
  const db = openDb(':memory:');
  const logger = createLogger('error', { silent: true });
  const transport = createTestTransport(smtpWorks);
  const app = createApp({ config, db, logger, transport });

  const server = app.listen(0);
  await once(server, 'listening');

  //після тесту сервер і база закриваються
  t.after(() => {
    server.closeAllConnections();
    server.close();
    db.close();
  });

  return { base: `http://127.0.0.1:${server.address().port}`, transport };
}

function basicAuth(user, password) {
  return 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64');
}

//надсилає запит і повертає код, заголовки, текст і JSON відповіді
async function request(base, path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...options.headers };
  if (options.login) {
    headers.Authorization = basicAuth(USER, PASSWORD);
  }

  let body;
  if (typeof options.body === 'string') {
    body = options.body;
  } else if (options.body !== undefined) {
    body = JSON.stringify(options.body);
  }

  const res = await fetch(base + path, { method: options.method || 'GET', headers, body });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, text, json };
}

//надіслати лист
function send(base, letter, headers) {
  return request(base, '/api/mail', { method: 'POST', body: letter, headers });
}

//запит після входу за логіном і паролем
function adminGet(base, path) {
  return request(base, path, { login: true });
}

test('валідація: розбір і дедуплікація отримувачів', () => {
  assert.deepEqual(parseRecipients('A@x.com, a@x.com; b@y.org'), ['a@x.com', 'b@y.org']);

  try {
    validate({ to: 'bad', subject: '', body: '' });
    assert.fail('мала бути помилка валідації');
  } catch (err) {
    assert.ok(err.errors.to);
    assert.ok(err.errors.subject);
    assert.ok(err.errors.body);
  }
});

test('валідація адрес: коректні й некоректні', () => {
  function isValid(to) {
    try {
      validate({ to, subject: 's', body: 'b' });
      return true;
    } catch {
      return false;
    }
  }

  const good = ['ivan@example.com', 'i.van+tag@mail.example.ua'];
  const bad = ['a..b@x.com', '.a@x.com', 'a.@x.com', 'a@b.c', 'a@-x.com', 'a@x', 'a b@x.com'];

  for (const address of good) {
    assert.ok(isValid(address), address);
  }
  for (const address of bad) {
    assert.ok(!isValid(address), address);
  }
});

test('тема до 150 символів і лише відомі шаблони', () => {
  assert.doesNotThrow(() => validate({ ...LETTER, subject: 'x'.repeat(150) }));
  assert.throws(() => validate({ ...LETTER, subject: 'x'.repeat(151) }), (err) => err.errors.subject !== undefined);
  assert.throws(() => validate({ ...LETTER, template: 'spam' }), (err) => err.errors.template !== undefined);
  assert.equal(validate({ to: 'a@x.com', subject: 's', body: 'b' }).template, 'plain');
});

test('шаблони: позначка в темі, підпис і екранування HTML', () => {
  const plain = buildMessage('plain', 'Тема', 'Текст');
  assert.equal(plain.subject, 'Тема');
  assert.equal(plain.text, 'Текст');

  const notification = buildMessage('notification', 'Тема', 'Рядок 1\nРядок 2');
  assert.equal(notification.subject, '[Сповіщення] Тема');
  assert.match(notification.text, /автоматичне сповіщення/);
  assert.match(notification.html, /Рядок 1<br>Рядок 2/);

  const newsletter = buildMessage('newsletter', 'Новини', '<script>alert(1)</script>');
  assert.equal(newsletter.subject, '[Розсилка] Новини');
  assert.match(newsletter.html, /&lt;script&gt;/);
  assert.doesNotMatch(newsletter.html, /<script>/);
});

test('логер маскує секрети', () => {
  const result = redact({ token: 'x', nested: { Authorization: 'y' }, password: 'p', a: 1 });
  assert.deepEqual(result, { token: '[REDACTED]', nested: { Authorization: '[REDACTED]' }, password: '[REDACTED]', a: 1 });
});

test('логер пише у файл і ротує його', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailer-logs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'app.log');

  //маленький maxBytes, щоб ротація спрацювала після кількох записів; вивід у консоль вимикаємо
  const stdout = process.stdout.write;
  process.stdout.write = () => true;
  try {
    const logger = createLogger('info', { file, maxBytes: 300 });
    for (let i = 0; i < 10; i++) logger.info('event', { i });
  } finally {
    process.stdout.write = stdout;
  }

  assert.ok(fs.existsSync(file));
  assert.ok(fs.existsSync(`${file}.1`));
  const lastLine = fs.readFileSync(file, 'utf8').trim().split('\n').pop();
  assert.equal(JSON.parse(lastLine).i, 9);
});

test('health показує базу, SMTP і час роботи; metrics', async (t) => {
  const { base } = await startServer(t);

  const health = await request(base, '/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.status, 'ok');
  assert.equal(health.json.db, 'ok');
  assert.equal(health.json.smtp, 'ok');
  assert.equal(typeof health.json.uptimeSeconds, 'number');

  const metrics = await request(base, '/metrics');
  assert.match(metrics.text, /mailer_up 1/);
  assert.match(metrics.text, /mailer_memory_rss_bytes \d+/);
});

test('health без SMTP: degraded, але сервіс працює', async (t) => {
  const { base } = await startServer(t, {}, false);

  const health = await request(base, '/health');
  assert.equal(health.status, 200);
  assert.equal(health.json.status, 'degraded');
  assert.equal(health.json.smtp, 'error');
});

test('POST /api/mail надсилає лист через SMTP і зберігає в журнал', async (t) => {
  const { base, transport } = await startServer(t);

  const res = await send(base, { ...LETTER, template: 'notification' });
  assert.equal(res.status, 201);
  assert.equal(res.json.sent, 1);
  assert.equal(res.json.items[0].status, 'sent');
  assert.equal(res.json.items[0].template, 'notification');
  assert.match(res.json.items[0].messageId, /^<.+@mailer\.local>$/);
  assert.ok(res.headers.get('x-request-id'));

  assert.equal(transport.sent.length, 1);
  assert.equal(transport.sent[0].to, 'ivan@example.com');
  assert.equal(transport.sent[0].subject, '[Сповіщення] Привіт');

  const log = await adminGet(base, '/api/mail');
  assert.equal(log.json.total, 1);
  assert.equal(log.json.items[0].subject, 'Привіт');
});

test('кілька отримувачів і помилка SMTP записується як failed', async (t) => {
  const { base } = await startServer(t);

  const partly = await send(base, { ...LETTER, to: 'a@example.com, b@fail.test' });
  assert.equal(partly.status, 201);
  assert.equal(partly.json.sent, 1);
  assert.equal(partly.json.failed, 1);

  const allFailed = await send(base, { ...LETTER, to: 'x@fail.test' });
  assert.equal(allFailed.status, 502);

  const failed = await adminGet(base, '/api/mail?status=failed');
  assert.equal(failed.json.total, 2);
  assert.match(failed.json.items[0].error, /550/);
});

test('валідація на рівні API повертає 400 з полями', async (t) => {
  const { base } = await startServer(t);

  const res = await send(base, { to: 'not-an-email', subject: '', body: 'x' });
  assert.equal(res.status, 400);
  assert.ok(res.json.fields.to);
  assert.ok(res.json.fields.subject);

  const brokenJson = await send(base, '{oops');
  assert.equal(brokenJson.status, 400);
});

test('журнал недоступний без входу або з неправильним паролем', async (t) => {
  const { base } = await startServer(t);

  const noLogin = await request(base, '/api/mail');
  assert.equal(noLogin.status, 401);
  assert.match(noLogin.headers.get('www-authenticate'), /^Basic/);

  const wrong = await request(base, '/api/stats', { headers: { Authorization: basicAuth(USER, 'wrong') } });
  assert.equal(wrong.status, 401);

  const wrongUser = await request(base, '/api/stats', { headers: { Authorization: basicAuth('root', PASSWORD) } });
  assert.equal(wrongUser.status, 401);

  assert.equal((await request(base, '/api/mail/export')).status, 401);
  assert.equal((await request(base, '/journal')).status, 401);
});

test('сторінка журналу відкривається після входу', async (t) => {
  const { base } = await startServer(t);

  const page = await adminGet(base, '/journal');
  assert.equal(page.status, 200);
  assert.match(page.text, /journal\.js/);

  //сама сторінка не лежить серед відкритих файлів
  assert.equal((await request(base, '/journal.html')).status, 404);
});

test('пошук, сторінки, видалення, статистика', async (t) => {
  const { base } = await startServer(t);
  for (let i = 1; i <= 5; i++) {
    await send(base, { to: `u${i}@example.com`, subject: `Звіт ${i}`, body: 'текст' });
  }
  await send(base, { to: 'boss@corp.ua', subject: 'Відпустка', body: 'заява' });

  const bySubject = await adminGet(base, '/api/mail?q=' + encodeURIComponent('Відпуст'));
  assert.equal(bySubject.json.total, 1);

  const byAddress = await adminGet(base, '/api/mail?q=boss');
  assert.equal(byAddress.json.total, 1);

  const page2 = await adminGet(base, '/api/mail?limit=4&page=2');
  assert.equal(page2.json.items.length, 2);

  const id = bySubject.json.items[0].id;
  const one = await adminGet(base, `/api/mail/${id}`);
  assert.equal(one.json.to, 'boss@corp.ua');

  const deleted = await request(base, `/api/mail/${id}`, { method: 'DELETE', login: true });
  assert.equal(deleted.status, 204);

  const gone = await adminGet(base, `/api/mail/${id}`);
  assert.equal(gone.status, 404);

  const stats = await adminGet(base, '/api/stats');
  assert.equal(stats.json.total, 5);
  assert.equal(stats.json.sent, 5);
  assert.equal(stats.json.perDay.length, 1);
});

test('фільтр журналу за датою', async (t) => {
  const { base } = await startServer(t);
  await send(base, LETTER);

  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  assert.equal((await adminGet(base, `/api/mail?from=${today}&to=${today}`)).json.total, 1);
  assert.equal((await adminGet(base, '/api/mail?from=2000-01-01&to=2000-01-31')).json.total, 0);
  assert.equal((await adminGet(base, '/api/mail?from=2099-01-01')).json.total, 0);
  //неправильна дата просто ігнорується
  assert.equal((await adminGet(base, '/api/mail?from=вчора')).json.total, 1);
});

test('експорт CSV і JSON, захист від формула-інʼєкцій', async (t) => {
  const { base } = await startServer(t);
  await send(base, { to: 'a@example.com', subject: '=HYPERLINK("x")', body: 'рядок, з комою' });

  const csv = await adminGet(base, '/api/mail/export?format=csv');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.text, /"'=HYPERLINK\(""x""\)"/);
  assert.match(csv.text, /"рядок, з комою"/);
  assert.match(csv.text, /template/);

  const json = await adminGet(base, '/api/mail/export?format=json');
  assert.equal(json.json.length, 1);
});

test('rate limit повертає 429', async (t) => {
  const { base } = await startServer(t, { rateLimitMax: 2 });

  await send(base, LETTER);
  await send(base, LETTER);
  const third = await send(base, LETTER);

  assert.equal(third.status, 429);
  assert.ok(third.headers.get('retry-after'));
});

test('заголовки безпеки', async (t) => {
  const { base } = await startServer(t);

  const res = await request(base, '/');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(res.headers.get('x-powered-by'), null);
});

test('rate limit не обходиться підробленим X-Forwarded-For', async (t) => {
  const { base } = await startServer(t, { rateLimitMax: 2 });

  const codes = [];
  for (let i = 1; i <= 3; i++) {
    const res = await send(base, LETTER, { 'X-Forwarded-For': `9.9.9.${i}` });
    codes.push(res.status);
  }
  assert.deepEqual(codes, [201, 201, 429]);
});

test('невідомий маршрут API — 404, некоректний id — 400', async (t) => {
  const { base } = await startServer(t);

  assert.equal((await request(base, '/api/nope')).status, 404);
  assert.equal((await adminGet(base, '/api/mail/abc')).status, 400);
  assert.equal((await request(base, '/api/mail/abc', { method: 'DELETE', login: true })).status, 400);
  assert.equal((await request(base, '/api/mail/999', { method: 'DELETE', login: true })).status, 404);
});

test('пошук екранує % і _', async (t) => {
  const { base } = await startServer(t);
  await send(base, { to: 'a@example.com', subject: 'Знижка 50%', body: 'текст' });
  await send(base, { to: 'b@example.com', subject: 'Звичайний', body: 'текст' });

  const underscore = await adminGet(base, '/api/mail?q=_');
  assert.equal(underscore.json.total, 0);

  const percent = await adminGet(base, '/api/mail?q=' + encodeURIComponent('50%'));
  assert.equal(percent.json.total, 1);
});

test('статистика групує дні за переданою функцією часового поясу', (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());

  db.insert({ messageId: '<1>', from: 'f@x.com', to: 'a@x.com', subject: 's', body: 'b', status: 'sent' });
  const stats = db.stats(() => '2000-01-01');
  assert.deepEqual(stats.perDay, [{ day: '2000-01-01', sent: 1, failed: 0 }]);
});

test('база зі старої версії оновлюється без втрати записів', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mailer-db-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'old.db');

  //таблиця як у попередній версії: без стовпця template
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE emails (
    id INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT NOT NULL UNIQUE, from_addr TEXT NOT NULL,
    to_addr TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('sent','failed')), error TEXT,
    duration_ms INTEGER NOT NULL DEFAULT 0, client_ip TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
  old.exec("INSERT INTO emails (message_id, from_addr, to_addr, subject, body, status) VALUES ('<old>', 'f@x.com', 'a@x.com', 'Старий', 'b', 'sent')");
  old.close();

  const db = openDb(file);
  t.after(() => db.close());
  assert.equal(db.count(), 1);
  assert.equal(db.get(1).template, 'plain');
  db.insert({ messageId: '<new>', from: 'f@x.com', to: 'b@x.com', subject: 'Новий', body: 'b', template: 'newsletter', status: 'sent' });
  assert.equal(db.get(2).template, 'newsletter');
});
