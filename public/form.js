'use strict';
//сторінка "Новий лист": надсилання форми і показ помилок біля полів

const form = document.querySelector('#mail-form');
const result = document.querySelector('#send-result');

function clearErrors()
{
  form.querySelectorAll('.err').forEach((span) => (span.textContent = ''));
}

function showResult(text, className)
{
  result.className = className;
  result.textContent = text;
}

form.addEventListener('submit', async (event) =>
{
  event.preventDefault();
  clearErrors();
  showResult('Надсилання…', '');

  const letter = Object.fromEntries(new FormData(form));
  let res;
  let data = null;
  try {
    res = await fetch('/api/mail', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(letter),
    });
    data = await res.json();
  } catch {
    showResult('Сервер не відповідає', 'bad');
    return;
  }

//помилки валідації показуємо біля відповідних полів
  if (res.status === 400 && data.fields) {
    for (const field of Object.keys(data.fields)) {
      form.querySelector(`[data-for="${field}"]`).textContent = data.fields[field];
    }
    showResult('', '');
    return;
  }

  if (res.status !== 201 && res.status !== 502) {
    showResult(data.error || `Помилка ${res.status}`, 'bad');
    return;
  }

  const text = `Надіслано: ${data.sent}, з помилкою: ${data.failed}.`;
  if (data.failed > 0) {
    showResult(text, 'bad');
  } else {
    showResult(text, 'ok');
    form.reset();
  }
});
