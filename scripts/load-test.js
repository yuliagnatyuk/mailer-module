//навантажувальний тест: багато одночасних з'єднань надсилають листи протягом заданого часу
//запуск: node scripts/load-test.js http://127.0.0.1:3000 30 50  (адреса, секунди, з'єднання)
//перед тестом підніміть RATE_LIMIT_MAX у .env, інакше після 20 запитів буде 429

const base = process.argv[2] || 'http://127.0.0.1:3000';
const seconds = Number(process.argv[3] || 30);
const connections = Number(process.argv[4] || 50);

async function sendOne(i) {
  const start = performance.now();
  try {
    const res = await fetch(base + '/api/mail', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: `load${i % 50}@example.com`, subject: `Load ${i}`, body: 'Навантажувальний тест' }),
    });
    await res.text();
    return { status: res.status, ms: performance.now() - start };
  } catch {
    return { status: 'ERR', ms: 0 };
  }
}

function percentile(times, p) {
  const index = Math.min(times.length - 1, Math.floor((times.length * p) / 100));
  return times[index].toFixed(1);
}

//одне з'єднання: надсилає листи один за одним, доки не вийде час
async function connection(results, endAt) {
  while (performance.now() < endAt) {
    results.push(await sendOne(results.length));
  }
}

async function main() {
  const results = [];
  const started = performance.now();
  const endAt = started + seconds * 1000;

  const all = [];
  for (let c = 0; c < connections; c++) {
    all.push(connection(results, endAt));
  }
  await Promise.all(all);

  const elapsed = (performance.now() - started) / 1000;
  const times = results.filter((r) => r.status !== 'ERR').map((r) => r.ms).sort((a, b) => a - b);

  const codes = {};
  for (const r of results) {
    codes[r.status] = (codes[r.status] || 0) + 1;
  }

  console.log(`Тривалість: ${elapsed.toFixed(1)} с, з'єднань: ${connections}, запитів: ${results.length}`);
  console.log(`Пропускна здатність: ${(results.length / elapsed).toFixed(1)} запит/с`);
  if (times.length > 0) {
    console.log(`Затримка, мс: p50=${percentile(times, 50)} p95=${percentile(times, 95)} p99=${percentile(times, 99)} max=${percentile(times, 100)}`);
  }
  console.log('Коди відповідей:', codes);

  //502 означає, що SMTP-сервер не прийняв лист; це не помилка самого сервісу
  const errors = results.filter((r) => r.status === 'ERR' || (r.status >= 500 && r.status !== 502));
  process.exit(errors.length > 0 ? 1 : 0);
}

main();