'use strict';

const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { createMailer, ValidationError } = require('./mailer');
const { createMetrics } = require('./metrics');

//допоміжні функції

//захисні заголовки для кожної відповіді
function securityHeaders(req, res, next) {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Content-Security-Policy', "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'");
  next();
}

//не більше max запитів з однієї IP за windowMs мілісекунд
function rateLimit(windowMs, max) {
  const visitors = {};

  //раз на вікно прибираємо старі записи, щоб памʼять не росла
  const timer = setInterval(() => {
    const now = Date.now();
    for (const ip in visitors) {
      if (visitors[ip].resetAt <= now) delete visitors[ip];
    }
  }, windowMs);
  timer.unref();

  return (req, res, next) => {
    const now = Date.now();
    let visitor = visitors[req.ip];
    if (!visitor || visitor.resetAt <= now) {
      visitor = { count: 0, resetAt: now + windowMs };
      visitors[req.ip] = visitor;
    }
    visitor.count++;

    res.set('X-RateLimit-Limit', String(max));
    res.set('X-RateLimit-Remaining', String(Math.max(0, max - visitor.count)));

    if (visitor.count > max) {
      const seconds = Math.ceil((visitor.resetAt - now) / 1000);
      res.set('Retry-After', String(seconds));
      return res.status(429).json({ error: 'Забагато запитів, спробуйте пізніше' });
    }
    next();
  };
}

//порівняння за однаковий час, щоб пароль не можна було підібрати за часом відповіді
function sameText(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

//базова автентифікація: браузер сам показує вікно входу і надсилає логін і пароль з кожним запитом
function requireLogin(user, password) {
  return (req, res, next) => {
    if (!password) {
      return res.status(503).json({ error: 'ADMIN_PASSWORD не налаштовано на сервері' });
    }

    const header = req.get('authorization') || '';
    let givenUser = '';
    let givenPassword = '';
    if (header.startsWith('Basic ')) {
      const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
      const colon = decoded.indexOf(':');
      if (colon !== -1) {
        givenUser = decoded.slice(0, colon);
        givenPassword = decoded.slice(colon + 1);
      }
    }

    //обидві перевірки виконуються завжди, щоб час відповіді не підказував, що саме неправильне
    const userOk = sameText(givenUser, user);
    const passwordOk = sameText(givenPassword, password);
    if (!userOk || !passwordOk) {
      res.set('WWW-Authenticate', 'Basic realm="Mailer", charset="UTF-8"');
      return res.status(401).json({ error: 'Потрібен вхід за логіном і паролем' });
    }
    next();
  };
}

//запис з бази -> обʼєкт для відповіді API
function formatEmail(row) {
  return {
    id: row.id,
    messageId: row.message_id,
    from: row.from_addr,
    to: row.to_addr,
    subject: row.subject,
    body: row.body,
    template: row.template,
    status: row.status,
    error: row.error,
    durationMs: row.duration_ms,
    createdAt: row.created_at,
  };
}

//дата у форматі 2026-12-19
function localDay(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  //захист від формул в Excel: значення не повинно починатися з = + - @
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  //значення з комою, лапками чи переносом рядка беремо в лапки
  if (/[",\n\r]/.test(text)) text = '"' + text.replaceAll('"', '""') + '"';
  return text;
}

const CSV_COLUMNS = ['id', 'messageId', 'from', 'to', 'subject', 'body', 'template', 'status', 'error', 'durationMs', 'createdAt'];

function toCsv(emails) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const email of emails) {
    lines.push(CSV_COLUMNS.map((column) => csvCell(email[column])).join(','));
  }
  //BOM на початку, щоб Excel розпізнав кодування UTF-8
  return '\uFEFF' + lines.join('\r\n');
}

//дата з форми (2026-12-19) -> момент у UTC; nextDay дає початок наступного дня
function dayToUtc(text, nextDay) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  const date = new Date(`${text}T00:00:00`);
  if (Number.isNaN(date.getTime())) return undefined;
  if (nextDay) date.setDate(date.getDate() + 1);
  return date.toISOString();
}

//пошук і фільтри зі рядка запиту (?q=...&status=...&from=...&to=...)
function readFilters(query) {
  const filters = {};
  if (query.q) filters.q = String(query.q).slice(0, 100);
  if (query.status === 'sent' || query.status === 'failed') filters.status = query.status;
  if (query.from) filters.from = dayToUtc(String(query.from), false);
  if (query.to) filters.to = dayToUtc(String(query.to), true);
  return filters;
}

//число з рядка запиту в межах від min до max
function readNumber(text, defaultValue, min, max) {
  const number = Number.parseInt(text, 10) || defaultValue;
  return Math.min(Math.max(number, min), max);
}

//ідентифікатор листа: лише цифри, інакше null
function parseId(text) {
  if (/^\d{1,15}$/.test(text)) return Number(text);
  return null;
}

//проміс, який завершується помилкою, якщо не встиг за ms мілісекунд
function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

//застосунок

function createApp({ config, db, logger, transport }) {
  const app = express();
  const metrics = createMetrics();
  const mailer = createMailer({ db, logger, metrics, transport, from: config.fromAddress });
  const login = requireLogin(config.adminUser, config.adminPassword);
  const sendLimit = rateLimit(config.rateLimitWindowMs, config.rateLimitMax);
  const startedAt = Date.now();

  //кожен запит отримує ідентифікатор і записується в лог та метрики
  function logRequests(req, res, next) {
    const started = Date.now();
    req.id = req.get('x-request-id') || crypto.randomUUID();
    res.set('X-Request-Id', req.id);

    res.on('finish', () => {
      const ms = Date.now() - started;
      metrics.inc('http_requests_total');
      if (res.statusCode >= 500) metrics.inc('http_errors_total');
      metrics.observe('http_request_duration_ms', ms);

      //перевірки стану не пишемо в лог, щоб його не засмічувати
      if (req.path === '/health' || req.path === '/metrics') return;
      logger.info('http', { reqId: req.id, method: req.method, path: req.path, status: res.statusCode, ms, ip: req.ip });
    });
    next();
  }

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy || false);
  app.use(securityHeaders);
  app.use(logRequests);
  app.use(express.json({ limit: '32kb' }));
  app.use(express.urlencoded({ extended: false, limit: '32kb' }));
  app.use(express.static(path.join(__dirname, '..', 'public')));

  //моніторинг

  //чи працює застосунок, база і SMTP-сервер, і скільки секунд без перезапуску
  app.get('/health', async (req, res) => {
    let dbOk = false;
    try {
      dbOk = db.ping();
    } catch (err) {
      logger.error('health.db', { error: err.message });
    }

    let smtpOk = false;
    try {
      smtpOk = await withTimeout(transport.verify(), 3000);
    } catch (err) {
      logger.warn('health.smtp', { error: err.message });
    }

    let status = 'ok';
    if (!dbOk) status = 'error';
    else if (!smtpOk) status = 'degraded';

    //без бази сервіс не працює зовсім, а без SMTP листи лише записуються зі статусом failed
    res.status(dbOk ? 200 : 503).json({
      status: status,
      db: dbOk ? 'ok' : 'error',
      smtp: smtpOk ? 'ok' : 'error',
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    });
  });

  app.get('/metrics', (req, res) => {
    res.type('text/plain; version=0.0.4');
    res.send(metrics.render({ emails_logged: db.count() }));
  });

  //сторінка журналу (лише після входу)

  app.get('/journal', login, (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'pages', 'journal.html'));
  });

  //відправлення листа
  app.post('/api/mail', sendLimit, async (req, res, next) => {
    try {
      const emails = await mailer.send(req.body, { clientIp: req.ip });
      const failed = emails.filter((email) => email.status === 'failed').length;
      const sent = emails.length - failed;
      const status = sent === 0 ? 502 : 201;
      res.status(status).json({ sent, failed, items: emails.map(formatEmail) });
    } catch (err) {
      next(err);
    }
  });

  //журнал (лише після входу)

  app.get('/api/mail', login, (req, res) => {
    const limit = readNumber(req.query.limit, 20, 1, 100);
    const page = readNumber(req.query.page, 1, 1, Infinity);
    const filters = readFilters(req.query);
    const { total, items } = db.list({ ...filters, limit, offset: (page - 1) * limit });
    res.json({ total, page, limit, items: items.map(formatEmail) });
  });

  app.get('/api/mail/export', login, (req, res) => {
    const emails = db.all(readFilters(req.query)).map(formatEmail);
    const format = req.query.format === 'csv' ? 'csv' : 'json';
    const fileName = `emails-${localDay(new Date())}.${format}`;
    logger.info('export', { reqId: req.id, format, rows: emails.length });

    res.attachment(fileName);
    if (format === 'csv') {
      res.type('text/csv; charset=utf-8').send(toCsv(emails));
    } else {
      res.json(emails);
    }
  });

  app.get('/api/mail/:id', login, (req, res) => {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: 'Некоректний ідентифікатор' });

    const row = db.get(id);
    if (!row) return res.status(404).json({ error: 'Лист не знайдено' });

    res.json(formatEmail(row));
  });

  app.delete('/api/mail/:id', login, (req, res) => {
    const id = parseId(req.params.id);
    if (id === null) return res.status(400).json({ error: 'Некоректний ідентифікатор' });

    const deleted = db.remove(id);
    if (!deleted) return res.status(404).json({ error: 'Лист не знайдено' });

    logger.info('email.deleted', { reqId: req.id, id });
    res.status(204).end();
  });

  app.get('/api/stats', login, (req, res) => {
    res.json({ ...db.stats(localDay), runtime: metrics.snapshot() });
  });

  //помилки
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Маршрут не знайдено' });
  });

  //Express розпізнає обробник помилок за чотирма параметрами, тому _next тут потрібен
  app.use((err, req, res, _next) => {
    if (err instanceof ValidationError) {
      return res.status(400).json({ error: err.message, fields: err.errors });
    }
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Некоректний JSON' });
    }
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Запит завеликий' });
    }
    logger.error('unhandled', { reqId: req.id, error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Внутрішня помилка сервера', requestId: req.id });
  });

  return app;
}
module.exports = { createApp };