'use strict';
//журнал "відправлених" листів у базі SQLite (вбудований модуль node:sqlite, без сторонніх залежностей)

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS emails (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id  TEXT NOT NULL UNIQUE,
  from_addr   TEXT NOT NULL,
  to_addr     TEXT NOT NULL,
  subject     TEXT NOT NULL,
  body        TEXT NOT NULL,
  template    TEXT NOT NULL DEFAULT 'plain',
  status      TEXT NOT NULL CHECK (status IN ('sent','failed')),
  error       TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  client_ip   TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_emails_created ON emails(created_at);
CREATE INDEX IF NOT EXISTS idx_emails_status  ON emails(status);
`;

//текст для пошуку через LIKE: символи % і _ шукаються як звичайні, а не як шаблон
function likePattern(text) {
  const escaped = text.replace(/[\\%_]/g, (char) => '\\' + char);
  return '%' + escaped + '%';
}

//частина запиту WHERE для пошуку і фільтрів за статусом і датою
//filters.from і filters.to вже в UTC: початок першого дня і початок дня після останнього
function buildWhere(filters) {
  const conditions = [];
  const params = [];

  if (filters.status) {
    conditions.push('status = ?');
    params.push(filters.status);
  }
  if (filters.q) {
    const pattern = likePattern(filters.q);
    conditions.push("(to_addr LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\')");
    params.push(pattern, pattern);
  }
  if (filters.from) {
    conditions.push('created_at >= ?');
    params.push(filters.from);
  }
  if (filters.to) {
    conditions.push('created_at < ?');
    params.push(filters.to);
  }

  const sql = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';
  return { sql, params };
}

//дата у форматі 2026-12-19 за UTC
function utcDay(date) {
  return date.toISOString().slice(0, 10);
}

function openDb(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
  db.exec(SCHEMA);

  //у базі зі старої версії ще немає стовпця template: додаємо його, записи журналу лишаються
  const columns = db.prepare('PRAGMA table_info(emails)').all().map((column) => column.name);
  if (!columns.includes('template')) {
    db.exec("ALTER TABLE emails ADD COLUMN template TEXT NOT NULL DEFAULT 'plain'");
  }

  const insertEmail = db.prepare(`INSERT INTO emails
    (message_id, from_addr, to_addr, subject, body, template, status, error, duration_ms, client_ip)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const selectById = db.prepare('SELECT * FROM emails WHERE id = ?');
  const deleteById = db.prepare('DELETE FROM emails WHERE id = ?');
  const countAll = db.prepare('SELECT COUNT(*) AS n FROM emails');
  const selectOne = db.prepare('SELECT 1 AS ok');

  function insert(email) {
    const result = insertEmail.run(
      email.messageId,
      email.from,
      email.to,
      email.subject,
      email.body,
      email.template || 'plain',
      email.status,
      email.error || null,
      email.durationMs || 0,
      email.clientIp || null,
    );
    return selectById.get(Number(result.lastInsertRowid));
  }

  function get(id) {
    return selectById.get(id);
  }

  function remove(id) {
    return deleteById.run(id).changes > 0;
  }

  //одна сторінка журналу з пошуком і фільтром, нові листи першими
  function list(filters = {}) {
    const limit = filters.limit || 20;
    const offset = filters.offset || 0;
    const where = buildWhere(filters);

    const total = db.prepare(`SELECT COUNT(*) AS n FROM emails ${where.sql}`).get(...where.params).n;
    const items = db
      .prepare(`SELECT * FROM emails ${where.sql} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...where.params, limit, offset);
    return { total, items };
  }

  //усі листи з пошуком і фільтром, для експорту
  function all(filters = {}) {
    const where = buildWhere(filters);
    return db.prepare(`SELECT * FROM emails ${where.sql} ORDER BY id`).all(...where.params);
  }

  //dayOf перетворює дату на день у потрібному часовому поясі; у базі час зберігається в UTC
  function stats(dayOf = utcDay) {
    const totals = db.prepare(`SELECT
        COUNT(*) AS total,
        SUM(status = 'sent') AS sent,
        SUM(status = 'failed') AS failed,
        ROUND(AVG(duration_ms), 1) AS avgDurationMs
      FROM emails`).get();

    //листи за останні 15 днів, згруповані за днями
    const since = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString();
    const rows = db.prepare('SELECT created_at, status FROM emails WHERE created_at >= ?').all(since);
    const days = {};
    for (const row of rows) {
      const day = dayOf(new Date(row.created_at));
      if (!days[day]) {
        days[day] = { day: day, sent: 0, failed: 0 };
      }
      days[day][row.status]++;
    }
    const perDay = Object.values(days)
      .sort((a, b) => a.day.localeCompare(b.day))
      .slice(-14);

    const topRecipients = db.prepare(`SELECT to_addr AS address, COUNT(*) AS count
      FROM emails GROUP BY to_addr ORDER BY count DESC, address LIMIT 5`).all();

    return {
      total: totals.total || 0,
      sent: totals.sent || 0,
      failed: totals.failed || 0,
      avgDurationMs: totals.avgDurationMs || 0,
      perDay: perDay,
      topRecipients: topRecipients,
    };
  }

  function count() {
    return countAll.get().n;
  }

  function ping() {
    return selectOne.get().ok === 1;
  }

  function close() {
    db.close();
  }

  return { insert, get, remove, list, all, stats, count, ping, close };
}
module.exports = { openDb };