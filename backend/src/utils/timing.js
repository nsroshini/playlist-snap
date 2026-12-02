const env = require('../config/env');

/**
 * High-resolution, request-scoped timing collector. Used ONLY for
 * development-time performance visibility - it never appears in any
 * HTTP response body, so it cannot change the API contract.
 *
 * Usage:
 *   const timer = createRequestTimer();
 *   const done = timer.start('ocrService');
 *   ... await work ...
 *   done(); // records elapsed ms under 'ocrService'
 *   timer.printSummary();
 */
function createRequestTimer(label = 'request') {
  const marks = [];
  const requestStart = process.hrtime.bigint();

  function start(stageName) {
    const t0 = process.hrtime.bigint();
    return function end(extra) {
      const t1 = process.hrtime.bigint();
      const ms = Number(t1 - t0) / 1e6;
      marks.push({ stage: stageName, ms, extra });
      return ms;
    };
  }

  function printSummary() {
    if (env.nodeEnv === 'production') return; // dev-only, by design

    const totalMs = Number(process.hrtime.bigint() - requestStart) / 1e6;
    const lines = [`\n--- ${label} timing ---`];
    for (const mark of marks) {
      const pct = totalMs > 0 ? ((mark.ms / totalMs) * 100).toFixed(1) : '0.0';
      const extra = mark.extra ? ` (${mark.extra})` : '';
      lines.push(`  ${mark.stage.padEnd(22)} ${mark.ms.toFixed(1).padStart(8)}ms  ${pct.padStart(5)}%${extra}`);
    }
    lines.push(`  ${'TOTAL'.padEnd(22)} ${totalMs.toFixed(1).padStart(8)}ms`);
    // eslint-disable-next-line no-console
    console.log(lines.join('\n'));
  }

  return { start, printSummary, marks };
}

module.exports = { createRequestTimer };
