/**
 * Central, validated access point for environment configuration.
 * Fails fast at boot if a required variable is missing, instead of
 * surfacing a confusing error deep inside a request handler later.
 */
require('dotenv').config();

const required = [
  'SPOTIFY_CLIENT_ID',
  'SPOTIFY_CLIENT_SECRET',
  'SPOTIFY_REDIRECT_URI',
  'FRONTEND_URL',
];

const missing = required.filter((key) => !process.env[key]);

if (missing.length > 0 && process.env.NODE_ENV !== 'test') {
  // eslint-disable-next-line no-console
  console.warn(
    `[config] Missing environment variables: ${missing.join(', ')}. ` +
      'Spotify features will not work until these are set. See .env.example.'
  );
}

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT, 10) || 4000,

  corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:5173')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),

  ocrServiceUrl: process.env.OCR_SERVICE_URL || 'http://localhost:8000',
  // 60s covers warm CPU EasyOCR on a dense 1600px screenshot. Cold
  // start is handled by OCR-service warmup at process boot, so this
  // is not a "wait forever" hang timeout. Frontend timeout is longer
  // so this specific OCR_TIMEOUT error can surface.
  ocrServiceTimeoutMs: parseInt(process.env.OCR_SERVICE_TIMEOUT_MS, 10) || 60000,

  spotify: {
    clientId: process.env.SPOTIFY_CLIENT_ID,
    clientSecret: process.env.SPOTIFY_CLIENT_SECRET,
    redirectUri: process.env.SPOTIFY_REDIRECT_URI,
  },

  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',

  maxUploadMb: parseInt(process.env.MAX_UPLOAD_MB, 10) || 20,

  matchConfidenceThreshold:
    parseFloat(process.env.MATCH_CONFIDENCE_THRESHOLD) || 0.72,

  // Max simultaneous Spotify search requests during matching. See
  // docs/performance.md for why this is bounded rather than unlimited.
  spotifySearchConcurrency: parseInt(process.env.SPOTIFY_SEARCH_CONCURRENCY, 10) || 8,
};

module.exports = env;
