'use strict';
//точка входу: читає налаштування, відкриває базу, запускає сервер і коректно його зупиняє

const { loadConfig } = require('./config');
const { createLogger } = require('./logger');
const { openDb } = require('./db');
const { createSmtpTransport } = require('./mailer');
const { createApp } = require('./app');

const config = loadConfig();
const logger = createLogger(config.logLevel, { file: config.logFile });
const db = openDb(config.dbPath);
const transport = createSmtpTransport({ host: config.smtpHost, port: config.smtpPort });
const app = createApp({ config, db, logger, transport });

const server = app.listen(config.port, () => {
  let journal = 'enabled';
  if (!config.adminPassword) {
    journal = 'disabled (ADMIN_PASSWORD не задано)';
  }

  logger.info('server.started', {
    port: config.port,
    env: config.env,
    db: config.dbPath,
    smtp: `${config.smtpHost}:${config.smtpPort}`,
    logFile: config.logFile || 'off',
    journal: journal,
  });
});

//коректна зупинка: дочекатися поточних запитів і закрити базу (docker stop надсилає SIGTERM)
function shutdown(signal) {
  logger.info('server.stopping', { signal });

  server.close(() => {
    db.close();
    logger.info('server.stopped');
    process.exit(0);
  });

  //якщо за 10 секунд не вийшло, зупинитися примусово
  const timer = setTimeout(() => process.exit(1), 10000);
  timer.unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

//помилка в асинхронному коді, яку ніхто не обробив: записати в лог, щоб не загубилась
process.on('unhandledRejection', (err) => {
  logger.error('unhandledRejection', { error: String(err) });
});
