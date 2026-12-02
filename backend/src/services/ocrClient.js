const axios = require('axios');
const http = require('http');
const FormData = require('form-data');
const env = require('../config/env');
const logger = require('../utils/logger');
const AppError = require('../utils/AppError');

/**
 * Thin client for the Python OCR microservice. This is the ONLY place
 * in the backend that knows the OCR service exists - if it's ever
 * swapped for a different engine or a different language entirely,
 * nothing outside this file needs to change, and the frontend is
 * completely unaware of the substitution.
 *
 * Uses a keep-alive agent so repeated calls to the same OCR host reuse
 * one TCP connection instead of renegotiating a new one per request -
 * a well-established, zero-risk win for any service called more than
 * once per process lifetime (most visible over HTTPS, where it also
 * avoids repeating the TLS handshake; still a small win over plain
 * HTTP/localhost since it skips a fresh TCP 3-way handshake each time).
 */
const keepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 20 });

const ocrClient = axios.create({
  baseURL: env.ocrServiceUrl,
  timeout: env.ocrServiceTimeoutMs,
  httpAgent: keepAliveAgent,
});

function mapOcrHttpError(err) {
  const status = err.response.status;
  const detail = err.response.data?.detail || err.response.data?.error?.message;

  if (status === 413) {
    return new AppError('The image is too large. Try a smaller screenshot.', 413, 'FILE_TOO_LARGE');
  }
  if (status === 415) {
    return new AppError('Only PNG and JPEG images are supported.', 415, 'UNSUPPORTED_FILE_TYPE');
  }
  if (status === 422) {
    return new AppError(
      detail || 'The uploaded file is not a valid image.',
      422,
      'INVALID_IMAGE_CONTENT'
    );
  }

  if (status === 503) {
    logger.error('OCR service out of memory', { status, detail });
    return new AppError(
      'The OCR service ran out of memory. Close some apps and try again.',
      503,
      'OCR_OUT_OF_MEMORY'
    );
  }

  logger.error('OCR service returned an error', {
    status,
    data: err.response.data,
  });
  return new AppError(
    'We could not read any text from this image.',
    502,
    'OCR_SERVICE_ERROR'
  );
}

/**
 * Sends an image buffer to the OCR service and returns the list of
 * detected {title, artist, rawText, confidence} candidates.
 */
async function extractSongsFromImage(fileBuffer, originalName, mimetype) {
  const form = new FormData();
  form.append('file', fileBuffer, {
    filename: originalName || 'screenshot.png',
    contentType: mimetype || 'image/png',
  });

  try {
    const response = await ocrClient.post('/api/ocr/extract', form, {
      headers: form.getHeaders(),
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    });
    return response.data.candidates || [];
  } catch (err) {
    if (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT') {
      throw new AppError(
        'Processing is taking longer than expected. Please try again.',
        504,
        'OCR_TIMEOUT'
      );
    }
    if (err.response) {
      throw mapOcrHttpError(err);
    }
    logger.error('OCR service unreachable', { error: err.message });
    throw new AppError(
      'OCR service is temporarily unavailable. Please try again.',
      503,
      'OCR_UNAVAILABLE'
    );
  }
}

module.exports = { extractSongsFromImage };
