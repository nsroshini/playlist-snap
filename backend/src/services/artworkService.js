const axios = require('axios');
const { Jimp } = require('jimp');
const logger = require('../utils/logger');

/**
 * Cover-art fingerprints for Spotify tracks, used to confirm a song when
 * the screenshot's artist line is missing or unreadable.
 *
 * The OCR service sends an 8x8 RGB fingerprint (192 numbers) of the
 * thumbnail next to each title. Here the same fingerprint is computed for
 * Spotify's 64px cover of each candidate track, using the SAME recipe
 * (trim 8% from each edge, then average each 1/8 x 1/8 block), so the two
 * can be compared directly.
 *
 * Only public Spotify album covers are downloaded and cached here - never
 * anything from the user's screenshot.
 */

const SIZE = 8;
const INSET_FRACTION = 0.08; // must match ocr-service/app/artwork.py
const CACHE_LIMIT = 500;

// url -> Promise<number[] | null>. Album covers are public and identical
// for every user, so a small in-memory cache avoids re-downloading the
// same cover. Oldest entries are evicted first.
const cache = new Map();

function signatureFromBitmap({ width, height, data }) {
  const dx = Math.floor(width * INSET_FRACTION);
  const dy = Math.floor(height * INSET_FRACTION);
  const w = width - 2 * dx;
  const h = height - 2 * dy;
  const out = [];
  for (let row = 0; row < SIZE; row += 1) {
    const y0 = dy + Math.floor((row * h) / SIZE);
    const y1 = dy + Math.floor(((row + 1) * h) / SIZE);
    for (let col = 0; col < SIZE; col += 1) {
      const x0 = dx + Math.floor((col * w) / SIZE);
      const x1 = dx + Math.floor(((col + 1) * w) / SIZE);
      const sum = [0, 0, 0];
      let n = 0;
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const i = (y * width + x) * 4;
          sum[0] += data[i];
          sum[1] += data[i + 1];
          sum[2] += data[i + 2];
          n += 1;
        }
      }
      for (let c = 0; c < 3; c += 1) out.push(n ? Math.round(sum[c] / n) : 0);
    }
  }
  return out;
}

async function fetchSignature(url) {
  try {
    const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 5000 });
    const image = await Jimp.read(Buffer.from(res.data));
    return signatureFromBitmap(image.bitmap);
  } catch (err) {
    logger.warn('Could not fingerprint a Spotify cover', { error: err.message });
    return null;
  }
}

/** Fingerprint of a track's smallest Spotify cover, or null if unavailable. */
function coverSignature(track) {
  const images = track?.album?.images || [];
  if (images.length === 0) return Promise.resolve(null);
  // Spotify lists covers largest first; the last (64px) is enough.
  const url = images[images.length - 1].url;
  if (!cache.has(url)) {
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
    cache.set(url, fetchSignature(url));
  }
  return cache.get(url);
}

/**
 * Similarity of two fingerprints, 0-1. Combines:
 *  - colour closeness (mean absolute difference per channel), and
 *  - layout (correlation of the brightness pattern), so two different
 *    covers that merely share an overall colour don't look alike.
 * Returns the lower of the two, so BOTH must agree.
 */
function compareSignatures(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff += Math.abs(a[i] - b[i]);
  const colour = 1 - diff / a.length / 255;

  const gray = (s) => {
    const g = [];
    for (let i = 0; i < s.length; i += 3) g.push(0.299 * s[i] + 0.587 * s[i + 1] + 0.114 * s[i + 2]);
    return g;
  };
  const ga = gray(a);
  const gb = gray(b);
  const mean = (v) => v.reduce((x, y) => x + y, 0) / v.length;
  const ma = mean(ga);
  const mb = mean(gb);
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < ga.length; i += 1) {
    num += (ga[i] - ma) * (gb[i] - mb);
    da += (ga[i] - ma) ** 2;
    db += (gb[i] - mb) ** 2;
  }
  // Flat (single-colour) covers have no layout to compare; rely on colour.
  const layout = da < 1 || db < 1 ? colour : Math.max(0, num / Math.sqrt(da * db));
  return Math.min(colour, layout);
}

module.exports = { coverSignature, compareSignatures, signatureFromBitmap };
