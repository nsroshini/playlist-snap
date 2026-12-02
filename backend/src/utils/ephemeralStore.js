/**
 * Short-lived, in-process key/value store used ONLY to bridge the
 * Spotify OAuth redirect round-trip (the browser leaves the app to
 * authorize, then comes back). This is NOT a database and holds no
 * history: every entry has a hard TTL, is deleted the instant it's
 * consumed, and nothing here survives a server restart.
 *
 * In a multi-instance deployment this would be swapped for a shared
 * store with the same TTL semantics (e.g. Redis) - the rest of the
 * app only depends on the get/set/consume interface below.
 */
const store = new Map();
const DEFAULT_TTL_MS = 5 * 60 * 1000; // 5 minutes - enough for an OAuth round trip

function set(key, value, ttlMs = DEFAULT_TTL_MS) {
  const expiresAt = Date.now() + ttlMs;
  store.set(key, { value, expiresAt });
}

function consume(key) {
  const entry = store.get(key);
  store.delete(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) return null;
  return entry.value;
}

// Periodic sweep so expired-but-unused entries don't linger in memory.
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of store.entries()) {
    if (now > entry.expiresAt) store.delete(key);
  }
}, 60 * 1000).unref();

module.exports = { set, consume };
