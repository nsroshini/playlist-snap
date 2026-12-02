const crypto = require('crypto');
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/AppError');
const env = require('../config/env');
const spotifyService = require('../services/spotifyService');
const ephemeralStore = require('../utils/ephemeralStore');
const logger = require('../utils/logger');
const { createRequestTimer } = require('../utils/timing');

/**
 * Step 1 of OAuth: the frontend sends the matched track URIs here once
 * the user clicks "Create Spotify Playlist". They're held in the
 * short-lived ephemeral store (never a database) keyed by a random
 * state value, and picked back up in the callback below once Spotify
 * redirects the user back.
 */
const startAuth = asyncHandler(async (req, res) => {
  const { trackUris, playlistName } = req.body;

  if (!Array.isArray(trackUris) || trackUris.length === 0) {
    throw new AppError('No matched tracks were provided.', 400, 'NO_TRACKS');
  }
  if (trackUris.length > 500) {
    throw new AppError('Too many tracks for a single playlist request.', 400, 'TOO_MANY_TRACKS');
  }

  const state = crypto.randomBytes(16).toString('hex');
  ephemeralStore.set(`spotify_state_${state}`, {
    trackUris,
    playlistName: typeof playlistName === 'string' ? playlistName.slice(0, 100) : undefined,
  });

  res.status(200).json({ authorizeUrl: spotifyService.getAuthorizeUrl(state) });
});

/**
 * Step 2: Spotify redirects here with a code (or an error). We
 * exchange the code for a user access token, create the playlist,
 * add the previously matched tracks, and send the browser straight
 * to the new playlist on Spotify - no intermediate app page, per spec.
 */
const handleCallback = asyncHandler(async (req, res) => {
  const { code, state, error } = req.query;

  if (error) {
    logger.warn('Spotify authorization denied or failed', { error });
    return res.redirect(`${env.frontendUrl}/summary?spotifyError=access_denied`);
  }

  if (!code || !state) {
    return res.redirect(`${env.frontendUrl}/summary?spotifyError=invalid_callback`);
  }

  const pending = ephemeralStore.consume(`spotify_state_${state}`);
  if (!pending) {
    return res.redirect(`${env.frontendUrl}/summary?spotifyError=session_expired`);
  }

  const timer = createRequestTimer('GET /api/spotify/callback');

  try {
    const doneToken = timer.start('tokenExchange');
    const accessToken = await spotifyService.exchangeCodeForToken(code);
    doneToken();

    const doneProfile = timer.start('fetchUserProfile');
    const userId = await spotifyService.getCurrentUserId(accessToken);
    doneProfile();

    const donePlaylist = timer.start('playlistCreation');
    const playlist = await spotifyService.createPlaylistWithTracks(
      accessToken,
      userId,
      pending.trackUris,
      pending.playlistName
    );
    donePlaylist(`${pending.trackUris.length} track(s) added`);

    timer.printSummary();

    const playlistUrl = playlist.external_urls?.spotify || `https://open.spotify.com/playlist/${playlist.id}`;
    return res.redirect(playlistUrl);
  } catch (err) {
    timer.printSummary();
    logger.error('Spotify callback failed', { error: err.message });
    return res.redirect(`${env.frontendUrl}/summary?spotifyError=playlist_creation_failed`);
  }
});

module.exports = { startAuth, handleCallback };
