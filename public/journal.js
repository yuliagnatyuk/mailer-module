'use strict';
//сторінка "Журнал": показники, фільтри, таблиця листів, перегляд, видалення, експорт
//логін і пароль браузер запитує сам і надсилає з кожним запитом до /api

const TEMPLATE_NAMES = { plain: 'Звичайний лист', notification: 'Сповіщення', newsletter: 'Розсилка' };
const PAGE_SIZE = 15;
let page = 1;

const $ = (selector) => document.querySelector(selector);

//створити елемент; текст вставляється через textContent, тому HTML у даних не виконується
function el(tag, props = {}, ...children)
{
  const element = Object.assign(document.createElement(tag), props);
  children.forEach((child) => element.append(child));
  return element;
}

async function getJson(url, options = {})
{
  const res = await fetch(url, options);
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

//поточні фільтри у вигляді рядка запиту
function filterParams()
{
  const params = new URLSearchParams();
  if ($('#q').value) params.set('q', $('#q').value);
  if ($('#status').value) params.set('status', $('#status').value);
  if ($('#from').value) params.set('from', $('#from').value);
  if ($('#to').value) params.set('to', $('#to').value);
  return params;
}

//показники над таблицею і графік за днями
async function loadStats()
{
  const { ok, data } = await getJson('/api/stats');
  const cards = $('#cards');
  cards.replaceChildren();
  if (!ok) {
    cards.append(el('p', { className: 'bad', textContent: data?.error || 'Не вдалося завантажити показники' }));
    return;
  }

  const rate = data.total ? ((data.sent / data.total) * 100).toFixed(1) + '%' : '—';
  const items = [
    ['Усього листів', data.total],
    ['Надіслано', data.sent],
    ['З помилкою', data.failed],
    ['Успішність', rate],
    ['Сер. час відправлення, мс', data.avgDurationMs],
  ];
  for (const [label, value] of items) {
    cards.append(el('div', { className: 'card' }, el('b', { textContent: value }), el('span', { textContent: label })));
  }

  const chart = $('#chart');
  chart.replaceChildren();
  const max = Math.max(1, ...data.perDay.map((day) => day.sent + day.failed));
  for (const day of data.perDay) {
    const bar = el('div', { className: 'bar', title: `${day.day}: надіслано ${day.sent}, з помилкою ${day.failed}` });
    const sent = el('i', { className: 's' });
    sent.style.height = (day.sent / max) * 100 + '%';
    const failed = el('i', { className: 'f' });
    failed.style.height = (day.failed / max) * 100 + '%';
    bar.append(sent, failed, el('em', { textContent: day.day.slice(5) }));
    chart.append(bar);
  }
}

function showDetails(email)
{
  let text = `Message-ID: ${email.messageId}\nFrom: ${email.from}\nTo: ${email.to}\n`;
  text += `Subject: ${email.subject}\nШаблон: ${TEMPLATE_NAMES[email.template] || email.template}\n`;
  text += `Status: ${email.status}\n`;
  if (email.error) text += `Error: ${email.error}\n`;
  text += `Date: ${new Date(email.createdAt).toLocaleString('uk-UA')}\n\n${email.body}`;
  $('#details-body').textContent = text;
  $('#details').showModal();
}

async function deleteEmail(email)
{
  if (!confirm(`Видалити запис #${email.id}?`)) return;
  await getJson('/api/mail/' + email.id, { method: 'DELETE' });
  loadLog();
  loadStats();
}

function emailRow(email)
{
  const del = el('button', { textContent: '✕', title: 'Видалити' });
  del.addEventListener('click', (event) =>
  {
    event.stopPropagation();
    deleteEmail(email);
  });

  const row = el('tr', {},
    el('td', { textContent: email.id }),
    el('td', { textContent: new Date(email.createdAt).toLocaleString('uk-UA') }),
    el('td', { textContent: email.to }),
    el('td', { textContent: email.subject }),
    el('td', { textContent: TEMPLATE_NAMES[email.template] || email.template }),
    el('td', {}, el('span', { className: 'badge ' + email.status, textContent: email.status })),
    el('td', { className: 'num', textContent: email.durationMs }),
    el('td', {}, del));
  row.addEventListener('click', () => showDetails(email));
  return row;
}

//одна сторінка журналу з урахуванням фільтрів
async function loadLog()
{
  const params = filterParams();
  params.set('page', page);
  params.set('limit', PAGE_SIZE);
  const { ok, data } = await getJson('/api/mail?' + params);

  const tbody = $('#rows');
  tbody.replaceChildren();
  if (!ok) {
    tbody.append(el('tr', {}, el('td', { colSpan: 8, className: 'bad', textContent: data?.error || 'Помилка завантаження' })));
    $('#page-info').textContent = '';
    $('#prev').disabled = true;
    $('#next').disabled = true;
    return;
  }

  const pages = Math.max(1, Math.ceil(data.total / PAGE_SIZE));
  if (page > pages)
  {
    page = pages;
    return loadLog();
  }

  for (const email of data.items) tbody.append(emailRow(email));
  if (data.items.length === 0)
  {
    tbody.append(el('tr', {}, el('td', { colSpan: 8, textContent: 'Записів немає' })));
  }

  $('#page-info').textContent = `${page} / ${pages} (усього ${data.total})`;
  $('#prev').disabled = page <= 1;
  $('#next').disabled = page >= pages;
}

//експорт: браузер сам завантажить файл, логін і пароль уже збережені
function exportLog(format)
{
  const params = filterParams();
  params.set('format', format);
  window.location.assign('/api/mail/export?' + params);
}

function applyFilters()
{
  page = 1;
  loadLog();
}

let searchTimer;
$('#q').addEventListener('input', () =>
{
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applyFilters, 300);
});
$('#status').addEventListener('change', applyFilters);
$('#from').addEventListener('change', applyFilters);
$('#to').addEventListener('change', applyFilters);
$('#reset').addEventListener('click', () =>
{
  $('#q').value = '';
  $('#status').value = '';
  $('#from').value = '';
  $('#to').value = '';
  applyFilters();
});
$('#prev').addEventListener('click', () =>
{
  if (page > 1) {
    page--;
    loadLog();
  }
});
$('#next').addEventListener('click', () =>
{
  page++;
  loadLog();
});
$('#export-csv').addEventListener('click', () => exportLog('csv'));
$('#export-json').addEventListener('click', () => exportLog('json'));

loadStats();
loadLog();