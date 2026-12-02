/**
 * Runs `worker` over `items` with at most `limit` in flight at once.
 *
 * Why this exists: the matching stage previously used an unbounded
 * `Promise.all(candidates.map(...))`, firing every Spotify search
 * simultaneously. Measured against a non-rate-limited mock endpoint
 * this is actually the fastest option (see docs/performance.md) - but
 * Spotify's real API enforces per-app rate limits, and a burst of
 * 30-50+ simultaneous requests risks 429 responses. A single rate-limit
 * hit forces a Retry-After wait that costs far more than the small,
 * bounded delay a concurrency cap adds in the common case. This keeps
 * worst-case latency predictable instead of occasionally catastrophic.
 */
async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function run() {
    while (true) {
      const i = nextIndex;
      nextIndex += 1;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
    }
  }

  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workerCount }, run));

  return results;
}

module.exports = { mapWithConcurrency };
