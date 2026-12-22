'use strict';
//логи у форматі JSON: один рядок на подію, у консоль контейнера і у файл з ротацією

const fs = require('node:fs');
const path = require('node:path');

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

//поля з такими назвами в лог не потрапляють
const SECRET_FIELDS = /token|password|secret|authorization/i;

//копія даних без порожніх полів і з прихованими секретами
function redact(data) {
  if (!data || typeof data !== 'object') return data;

  const result = Array.isArray(data) ? [] : {};
  for (const key of Object.keys(data)) {
    const value = data[key];
    if (value === undefined || value === null) continue;

    if (SECRET_FIELDS.test(key)) {
      result[key] = '[REDACTED]';
    } else if (typeof value === 'object') {
      result[key] = redact(value);
    } else {
      result[key] = value;
    }
  }
  return result;
}

//запис у файл: коли файл більший за maxBytes, він стає app.log.1, старі копії зсуваються, зберігається keep копій
function createFileWriter(file, maxBytes = 5 * 1024 * 1024, keep = 3) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let size = fs.existsSync(file) ? fs.statSync(file).size : 0;

  function rotate() {
    for (let i = keep - 1; i >= 1; i--) {
      if (fs.existsSync(`${file}.${i}`)) fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    }
    fs.renameSync(file, `${file}.1`);
    size = 0;
  }

  return function write(line) {
    if (size + line.length > maxBytes && size > 0) rotate();
    fs.appendFileSync(file, line);
    size += Buffer.byteLength(line);
  };
}

function createLogger(level = 'info', options = {}) {
  const minLevel = LEVELS[level] || LEVELS.info;
  const silent = options.silent || false;
  const writeToFile = options.file ? createFileWriter(options.file, options.maxBytes) : null;

  function log(eventLevel, message, data = {}) {
    if (silent || LEVELS[eventLevel] < minLevel) return;

    const entry = { time: new Date().toISOString(), level: eventLevel, msg: message, ...redact(data) };
    const line = JSON.stringify(entry) + '\n';

    //попередження й помилки йдуть у потік помилок
    if (LEVELS[eventLevel] >= LEVELS.warn) {
      process.stderr.write(line);
    } else {
      process.stdout.write(line);
    }

    if (writeToFile) {
      try {
        writeToFile(line);
      } catch (err) {
        process.stderr.write(`Не вдалося записати лог у файл: ${err.message}\n`);
      }
    }
  }

  return {
    debug: (message, data) => log('debug', message, data),
    info: (message, data) => log('info', message, data),
    warn: (message, data) => log('warn', message, data),
    error: (message, data) => log('error', message, data),
  };
}

module.exports = { createLogger, redact };