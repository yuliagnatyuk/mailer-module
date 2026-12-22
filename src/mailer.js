'use strict';
//логіка Mailer-модуля: перевірка листа, шаблони, надсилання через Nodemailer на Mailpit, запис у журнал

const crypto = require('node:crypto');
const nodemailer = require('nodemailer');

const LIMITS = { recipients: 10, subject: 150, body: 10000 };

//шаблони листів: назва для форми, позначка в темі й підпис унизу листа
const TEMPLATES = {
  plain: { title: 'Звичайний лист', prefix: '', footer: '' },
  notification: {
    title: 'Сповіщення',
    prefix: '[Сповіщення] ',
    footer: 'Це автоматичне сповіщення, відповідати на нього не потрібно.',
  },
  newsletter: {
    title: 'Розсилка',
    prefix: '[Розсилка] ',
    footer: 'Ви отримали цей лист, бо підписані на розсилку.',
  },
};

class ValidationError extends Error {
  constructor(errors) {
    super('Помилка валідації');
    this.errors = errors;
  }
}

//перевірка адреси e-mail крок за кроком
function isValidEmail(address) {
  if (address.length > 254) return false;

  const parts = address.split('@');
  if (parts.length !== 2) return false;
  const local = parts[0];
  const domain = parts[1];

  //частина до @: 1-64 символи, без пробілів і спецсимволів, без крапки на краях і двох крапок підряд
  if (local.length < 1 || local.length > 64) return false;
  if (/[\s<>()[\],;:"\\]/.test(local)) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;

  //частина після @: мітки через крапку, остання (доменна зона) лише з літер, щонайменше 2
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  const zone = labels.pop();
  if (!/^[A-Za-z]{2,63}$/.test(zone)) return false;

  //інші мітки: літери, цифри й дефіс, але дефіс не на початку і не в кінці
  for (const label of labels) {
    if (!/^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label)) return false;
  }
  return true;
}

//поле "Кому" -> список адрес без пробілів, у нижньому регістрі й без повторів
function parseRecipients(to) {
  let list;
  if (Array.isArray(to)) {
    list = to;
  } else {
    list = String(to || '').split(/[,;\s]+/);
  }

  const result = [];
  for (const item of list) {
    const address = String(item).trim().toLowerCase();
    if (address !== '' && !result.includes(address)) {
      result.push(address);
    }
  }
  return result;
}

function validate(input) {
  const data = input || {};
  const recipients = parseRecipients(data.to);
  const subject = String(data.subject || '').trim();
  const body = String(data.body || '').trim();
  const template = data.template || 'plain';
  const errors = {};

  if (recipients.length === 0) {
    errors.to = 'Вкажіть хоча б одного отримувача';
  } else if (recipients.length > LIMITS.recipients) {
    errors.to = `Не більше ${LIMITS.recipients} отримувачів`;
  } else {
    const bad = recipients.filter((address) => !isValidEmail(address));
    if (bad.length > 0) {
      errors.to = `Некоректні адреси: ${bad.join(', ')}`;
    }
  }

  if (subject === '') {
    errors.subject = 'Тема обовʼязкова';
  } else if (subject.length > LIMITS.subject) {
    errors.subject = `Тема — до ${LIMITS.subject} символів`;
  }

  if (body === '') {
    errors.body = 'Текст листа обовʼязковий';
  } else if (body.length > LIMITS.body) {
    errors.body = `Текст — до ${LIMITS.body} символів`;
  }

  if (!Object.hasOwn(TEMPLATES, template)) {
    errors.template = 'Невідомий шаблон листа';
  }

  if (Object.keys(errors).length > 0) {
    throw new ValidationError(errors);
  }
  return { recipients, subject, body, template };
}

function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

//готовий лист за шаблоном: тема, звичайний текст і HTML-версія
function buildMessage(template, subject, body) {
  const t = TEMPLATES[template];
  let text = body;
  let html = `<p>${escapeHtml(body).replaceAll('\n', '<br>')}</p>`;

  if (t.footer) {
    text += `\n\n—\n${t.footer}`;
    html += `<hr><p style="color:#888;font-size:12px">${escapeHtml(t.footer)}</p>`;
  }
  return { subject: t.prefix + subject, text, html };
}

//транспорт Nodemailer до SMTP-сервера (Mailpit): листи не виходять за межі середовища
function createSmtpTransport({ host, port }) {
  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: false,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
  });

  return {
    async send(email) {
      return transporter.sendMail(email);
    },
    //чи відповідає SMTP-сервер, для /health
    async verify() {
      await transporter.verify();
      return true;
    },
  };
}

function createMailer({ db, transport, from, logger, metrics }) {
  //надіслати один лист одному отримувачу і записати результат у журнал
  async function sendOne(to, letter, clientIp) {
    const messageId = `<${crypto.randomUUID()}@mailer.local>`;
    const message = buildMessage(letter.template, letter.subject, letter.body);
    const started = Date.now();
    let status = 'sent';
    let error = null;

    try {
      await transport.send({ from, to, messageId, ...message });
    } catch (err) {
      status = 'failed';
      error = err.message;
    }

    const durationMs = Date.now() - started;
    const record = db.insert({
      messageId,
      from,
      to,
      subject: letter.subject,
      body: letter.body,
      template: letter.template,
      status,
      error,
      durationMs,
      clientIp,
    });

    if (metrics) {
      metrics.inc(`emails_${status}_total`);
      metrics.observe('email_send_duration_ms', durationMs);
    }

    const logData = { id: record.id, to, template: letter.template, messageId, durationMs, error };
    if (status === 'sent') {
      logger.info('email.sent', logData);
    } else {
      logger.warn('email.failed', logData);
    }
    return record;
  }

  //перевірити лист і надіслати кожному отримувачу по черзі
  async function send(input, options = {}) {
    const letter = validate(input);
    const results = [];
    for (const to of letter.recipients) {
      results.push(await sendOne(to, letter, options.clientIp));
    }
    return results;
  }

  return { send };
}

module.exports = {
  createMailer,
  createSmtpTransport,
  validate,
  parseRecipients,
  buildMessage,
  ValidationError,
  LIMITS,
  TEMPLATES,
};