const express = require('express');
const { startAuth, handleCallback } = require('../controllers/spotifyController');

const router = express.Router();

// POST /api/spotify/auth  -> { authorizeUrl }
router.post('/auth', startAuth);

// GET /api/spotify/callback  (Spotify redirects here)
router.get('/callback', handleCallback);

module.exports = router;
