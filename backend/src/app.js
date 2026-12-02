const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');

const env = require('./config/env');
const AppError = require('./utils/AppError');
const logger = require('./utils/logger');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');

const healthRoutes = require('./routes/health.routes');
const scanRoutes = require('./routes/scan.routes');
const spotifyRoutes = require('./routes/spotify.routes');

const app = express();

// Behind Render/Railway/Fly/etc. proxies, needed for correct rate-limit
// and secure-cookie behaviour.
app.set('trust proxy', 1);

app.use(helmet());

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow same-origin/non-browser requests (no Origin header) and
      // anything explicitly whitelisted in CORS_ORIGINS.
      if (!origin || env.corsOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new AppError('Not allowed by CORS', 403, 'CORS_REJECTED'));
    },
    methods: ['GET', 'POST'],
    credentials: false,
  })
);

app.use(morgan(env.nodeEnv === 'production' ? 'combined' : 'dev'));
app.use(express.json({ limit: '100kb' }));

// Dev-only: marks when a request arrives and logs total wall-clock time
// when the response finishes. Per-stage breakdowns for /api/scan and
// /api/spotify/callback are logged separately by their controllers
// (see utils/timing.js) - this is just the outermost measurement.
if (env.nodeEnv !== 'production') {
  app.use((req, res, next) => {
    const t0 = process.hrtime.bigint();
    const { method, path } = req; // captured now, not read again at 'finish' time
    logger.info('Request started', { method, path });
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      logger.info('Request finished', { method, path, totalMs: Math.round(ms) });
    });
    next();
  });
}

// Generous but bounded: protects the OCR/Spotify upstreams from abuse
// without getting in the way of normal use.
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please slow down.' } },
});
app.use('/api', apiLimiter);

app.use('/api/health', healthRoutes);
app.use('/api/scan', scanRoutes);
app.use('/api/spotify', spotifyRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
