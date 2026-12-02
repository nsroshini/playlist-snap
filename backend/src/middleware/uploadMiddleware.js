const multer = require('multer');
const env = require('../config/env');
const AppError = require('../utils/AppError');

const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg']);

/**
 * Files are held in memory only (never written to disk by the backend),
 * matching the privacy requirement that uploads never persist. The OCR
 * service receives the buffer directly and deletes its own temp copy
 * immediately after processing.
 */
const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
    cb(new AppError('Only PNG and JPEG images are supported.', 415, 'UNSUPPORTED_FILE_TYPE'));
    return;
  }
  cb(null, true);
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: env.maxUploadMb * 1024 * 1024,
    files: 1,
  },
});

/**
 * Wraps multer's single-file middleware so its errors (file too large,
 * wrong field name, etc.) become AppErrors with clear, user-facing text
 * instead of raw multer error objects.
 */
const uploadSingleImage = (req, res, next) => {
  upload.single('screenshot')(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return next(
          new AppError(`Image exceeds the ${env.maxUploadMb}MB limit.`, 413, 'FILE_TOO_LARGE')
        );
      }
      return next(new AppError('Upload failed. Please try again.', 400, 'UPLOAD_ERROR'));
    }
    if (err) return next(err);

    if (!req.file) {
      return next(new AppError('No image was uploaded.', 400, 'NO_FILE'));
    }

    return next();
  });
};

module.exports = { uploadSingleImage, ALLOWED_MIME_TYPES };
