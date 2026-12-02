const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const ocrClient = require('../services/ocrClient');
const matchingService = require('../services/matchingService');
const { createRequestTimer } = require('../utils/timing');
const logger = require('../utils/logger');

/**
 * The single endpoint behind "upload a screenshot, see the summary".
 * Nothing is written to disk or persisted anywhere: the buffer lives
 * only in this request's memory and is discarded once the response
 * is sent.
 *
 * Instrumented end-to-end with high-resolution timers (dev-only - see
 * utils/timing.js) so every stage's real cost is visible without
 * guessing. See docs/performance.md for the profiling methodology and
 * results this instrumentation produced.
 */
const scanScreenshot = asyncHandler(async (req, res) => {
  const timer = createRequestTimer('POST /api/scan');
  const { buffer, originalname, mimetype } = req.file;

  logger.info('Scan request received', {
    fileSizeKB: Math.round(buffer.length / 1024),
    mimetype,
  });

  // This single call covers the full round trip to the OCR service:
  // network transfer + image preprocessing + OCR execution + parsing.
  // Those sub-stages are timed independently INSIDE the OCR service
  // (see ocr-service/app/routes.py) and printed there, since they run
  // in a different process and can't be measured from here - only
  // their combined wall-clock cost is visible from the Node side.
  const doneOcr = timer.start('ocrServiceRoundTrip');
  const candidates = await ocrClient.extractSongsFromImage(buffer, originalname, mimetype);
  doneOcr(`${candidates.length} candidate(s) detected`);

  if (candidates.length === 0) {
    timer.printSummary();
    throw new AppError(
      'No song titles were detected in this screenshot. Try a clearer image of a song list.',
      422,
      'NO_SONGS_DETECTED'
    );
  }

  const doneMatching = timer.start('spotifyMatching');
  const result = await matchingService.matchSongs(candidates, timer);
  doneMatching(`${result.matched.length}/${result.totalDetected} matched`);

  const doneSerialize = timer.start('jsonSerialization');
  const payload = {
    totalDetected: result.totalDetected,
    matchedCount: result.matched.length,
    unmatchedCount: result.unmatched.length,
    accuracy: result.accuracy,
    matched: result.matched,
    unmatched: result.unmatched,
  };
  const body = JSON.stringify(payload);
  doneSerialize();

  res.status(200).type('application/json').send(body);
  timer.printSummary();
});

module.exports = { scanScreenshot };
