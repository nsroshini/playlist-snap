const AppError = require('../utils/AppError');

/**
 * Confirms the uploaded buffer's actual bytes match a real PNG or JPEG
 * signature. This protects against spoofed uploads where someone
 * renames an arbitrary file to end in .png/.jpg or fakes the mimetype
 * header - the extension and Content-Type alone are not trustworthy.
 */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

const isValidImageBuffer = (buffer) => {
  if (!buffer || buffer.length < 8) return false;
  if (buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return true;
  if (buffer.subarray(0, 3).equals(JPEG_SIGNATURE)) return true;
  return false;
};

const validateImageMagicBytes = (req, res, next) => {
  if (!req.file || !isValidImageBuffer(req.file.buffer)) {
    return next(
      new AppError(
        'The uploaded file is not a valid PNG or JPEG image.',
        422,
        'INVALID_IMAGE_CONTENT'
      )
    );
  }
  return next();
};

module.exports = { validateImageMagicBytes, isValidImageBuffer };
