'use strict';
//налаштування беруться зі змінних середовища (файл .env), секрети в коді не зберігаються

const path = require('node:path');

//число зі змінної середовища або значення за замовчуванням
function readInt(name, defaultValue) {
  const text = process.env[name];
  if (!text) return defaultValue;

  const number = Number.parseInt(text, 10);
  if (Number.isNaN(number)) {
    throw new Error(`Змінна ${name} має бути числом, отримано "${text}"`);
  }
  return number;
}

//довіра до X-Forwarded-For: вмикати лише за зворотним проксі, інакше rate limit можна обійти
function readTrustProxy() {
  const text = process.env.TRUST_PROXY;
  if (!text || text === 'false' || text === '0') return false;
  if (text === 'true') return true;
  if (/^\d+$/.test(text)) return Number(text);
  return text;
}

//шлях до файлу логу; порожнє значення вимикає запис у файл
function readLogFile() {
  if (process.env.LOG_FILE === undefined) {
    return path.join(__dirname, '..', 'logs', 'app.log');
  }
  return process.env.LOG_FILE;
}

function loadConfig() {
  const env = process.env.NODE_ENV || 'development';

  const config = {
    env: env,
    port: readInt('PORT', 3000),
    dbPath: process.env.DB_PATH || path.join(__dirname, '..', 'data', 'mailer.db'),
    logLevel: process.env.LOG_LEVEL || (env === 'production' ? 'info' : 'debug'),
    logFile: readLogFile(),

    //вхід у журнал
    adminUser: process.env.ADMIN_USER || 'admin',
    adminPassword: process.env.ADMIN_PASSWORD || '',

    //тестовий SMTP-сервер Mailpit
    smtpHost: process.env.SMTP_HOST || 'localhost',
    smtpPort: readInt('SMTP_PORT', 1025),
    fromAddress: process.env.MAIL_FROM || 'no-reply@mailer.local',

    //обмеження частоти відправлень з однієї IP
    rateLimitWindowMs: readInt('RATE_LIMIT_WINDOW_MS', 60000),
    rateLimitMax: readInt('RATE_LIMIT_MAX', 20),

    trustProxy: readTrustProxy(),
  };

  if (env === 'production' && config.adminPassword.length < 12) {
    throw new Error('ADMIN_PASSWORD обовʼязковий у production і має містити щонайменше 12 символів');
  }

  return config;
}

module.exports = { loadConfig };