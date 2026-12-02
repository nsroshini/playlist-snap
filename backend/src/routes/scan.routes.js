const express = require('express');
const { uploadSingleImage } = require('../middleware/uploadMiddleware');
const { validateImageMagicBytes } = require('../middleware/validateRequest');
const { scanScreenshot } = require('../controllers/scanController');

const router = express.Router();

// POST /api/scan  (multipart/form-data, field name: "screenshot")
router.post('/', uploadSingleImage, validateImageMagicBytes, scanScreenshot);

module.exports = router;
