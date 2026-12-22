'use strict';
//метрики у текстовому форматі Prometheus, їх показує адреса /metrics

function createMetrics() {
  const counters = {};
  const summaries = {};
  const startedAt = Date.now();


  function inc(name, by = 1) {
    counters[name] = (counters[name] || 0) + by;
  }

  //записати ще одне значення, наприклад тривалість запиту
  function observe(name, value) {
    if (!summaries[name]) {
      summaries[name] = { count: 0, sum: 0, max: 0 };
    }
    const summary = summaries[name];
    summary.count++;
    summary.sum += value;
    summary.max = Math.max(summary.max, value);
  }

  //поточні значення для /api/stats
  function snapshot() {
    return { counters: { ...counters }, summaries: { ...summaries } };
  }

  //текст для /metrics: рядок "# TYPE" описує метрику,а наступний містить її значення
  function render(extra = {}) {
    const memory = process.memoryUsage();
    const uptime = Math.round((Date.now() - startedAt) / 1000);
    const lines = [];

    function add(name, type, value) {
      lines.push(`# TYPE mailer_${name} ${type}`);
      lines.push(`mailer_${name} ${value}`);
    }

    lines.push('# HELP mailer_up 1 якщо сервіс працює');
    add('up', 'gauge', 1);
    add('uptime_seconds', 'gauge', uptime);
    add('memory_rss_bytes', 'gauge', memory.rss);
    add('memory_heap_used_bytes', 'gauge', memory.heapUsed);

    for (const name of Object.keys(counters)) {
      add(name, 'counter', counters[name]);
    }

    for (const name of Object.keys(summaries)) {
      const summary = summaries[name];
      lines.push(`# TYPE mailer_${name} summary`);
      lines.push(`mailer_${name}_count ${summary.count}`);
      lines.push(`mailer_${name}_sum ${summary.sum}`);
      add(name + '_max', 'gauge', summary.max);
    }

    for (const name of Object.keys(extra)) {
      add(name, 'gauge', extra[name]);
    }

    return lines.join('\n') + '\n';
  }

  return { inc, observe, snapshot, render };
}

module.exports = { createMetrics };