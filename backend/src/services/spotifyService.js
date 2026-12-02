const axios = require('axios');
const https = require('https');
const querystring = require('querystring');
const env = require('../config/env');
const logger = require('../utils/logger');
const AppError = require('../utils/AppError');

const ACCOUNTS_BASE = 'https://accounts.spotify.com';
const API_BASE = 'https://api.spotify.com/v1';

/**
 * Every call in this file goes through this one client instead of the
 * bare `axios` default export. The default export uses Node's global
 * HTTPS agent, which does NOT keep connections alive by default - every
 * request pays a fresh TCP handshake + TLS negotiation. A shared
 * keep-alive agent lets Spotify calls within the same matching batch
 * (and across the accounts/API hosts, which each get their own pooled
 * connections) reuse sockets instead of re-negotiating TLS every time.
 */
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 50 });
const spotifyHttp = axios.create({ httpsAgent });

// Minimum scopes needed to create a playlist and add tracks to it.
// Deliberately excludes anything to do with reading the user's library,
// listening history, or existing playlists.
const SCOPES = ['playlist-modify-public', 'playlist-modify-private'].join(' ');

let clientCredentialsCache = { token: null, expiresAt: 0 };

/**
 * App-level token (Client Credentials flow) used only for searching
 * the public catalog. Never tied to a user, never used to touch a
 * user's account.
 */
async function getClientCredentialsToken() {
  if (clientCredentialsCache.token && Date.now() < clientCredentialsCache.expiresAt) {
    return clientCredentialsCache.token;
  }

  const basic = Buffer.from(
    `${env.spotify.clientId}:${env.spotify.clientSecret}`
  ).toString('base64');

  try {
    const res = await spotifyHttp.post(
      `${ACCOUNTS_BASE}/api/token`,
      querystring.stringify({ grant_type: 'client_credentials' }),
      {
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      }
    );
    clientCredentialsCache = {
      token: res.data.access_token,
      expiresAt: Date.now() + (res.data.expires_in - 60) * 1000,
    };
    return clientCredentialsCache.token;
  } catch (err) {
    logger.error('Failed to obtain Spotify client credentials token', {
      error: err.response?.data || err.message,
    });
    throw new AppError('Could not reach Spotify. Please try again shortly.', 503, 'SPOTIFY_UNAVAILABLE');
  }
}

// On HTTP 429 (rate limited), wait for Spotify's Retry-After and try
// again, but only for short waits: a scan shouldn't hang for minutes.
const RATE_LIMIT_MAX_RETRIES = 2;
const RATE_LIMIT_MAX_WAIT_MS = 5000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Runs one raw Spotify search query and returns up to `limit` tracks.
 *
 * Ordinary failures return an empty array (that candidate just stays
 * unmatched). Rate limiting is different: an empty result would show
 * real songs as "not found", so after brief retries it throws a clear
 * SPOTIFY_RATE_LIMITED error for the whole scan instead.
 */
async function searchTracksByQuery(q, limit = 10, offset = 0) {
  for (let attempt = 0; ; attempt += 1) {
    const token = await getClientCredentialsToken();
    try {
      const res = await spotifyHttp.get(`${API_BASE}/search`, {
        headers: { Authorization: `Bearer ${token}` },
        // Spotify currently rejects limit > 10 ("Invalid limit"); use
        // `offset` to page for more results.
        params: { q, type: 'track', limit: Math.min(limit, 10), offset },
      });
      return res.data.tracks?.items || [];
    } catch (err) {
      if (err.response?.status === 429) {
        const waitMs = (parseInt(err.response.headers?.['retry-after'], 10) || 1) * 1000;
        if (attempt < RATE_LIMIT_MAX_RETRIES && waitMs <= RATE_LIMIT_MAX_WAIT_MS) {
          // eslint-disable-next-line no-await-in-loop
          await sleep(waitMs);
          continue; // eslint-disable-line no-continue
        }
        logger.warn('Spotify rate limit hit during search', { retryAfterMs: waitMs });
        throw new AppError(
          'Spotify is limiting requests right now. Please wait a few minutes and try again.',
          429,
          'SPOTIFY_RATE_LIMITED'
        );
      }
      logger.warn('Spotify search failed for a candidate', {
        q,
        error: err.response?.data || err.message,
      });
      return [];
    }
  }
}

/**
 * Searches the public Spotify catalog for a track using the strict
 * field-filtered query. Kept for backward compatibility; the matching
 * service now also runs looser fallback queries via searchTracksByQuery.
 */
async function searchTrack(title, artist) {
  const q = artist ? `track:${title} artist:${artist}` : title;
  return searchTracksByQuery(q);
}

function getAuthorizeUrl(state) {
  const params = querystring.stringify({
    response_type: 'code',
    client_id: env.spotify.clientId,
    scope: SCOPES,
    redirect_uri: env.spotify.redirectUri,
    state,
    show_dialog: 'false',
  });
  return `${ACCOUNTS_BASE}/authorize?${params}`;
}

async function exchangeCodeForToken(code) {
  const basic = Buffer.from(
    `${env.spotify.clientId}:${env.spotify.clientSecret}`
  ).toString('base64');

  try {
    const res = await spotifyHttp.post(
      `${ACCOUNTS_BASE}/api/token`,
      querystring.stringify({
        grant_type: 'authorization_code',
        code,
        redirect_uri: env.spotify.redirectUri,
      }),
      {
        headers: {
          Authorization: `Basic ${basic}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      }
    );
    return res.data.access_token;
  } catch (err) {
    logger.error('Spotify token exchange failed', { error: err.response?.data || err.message });
    throw new AppError('Spotify sign-in failed. Please try again.', 401, 'SPOTIFY_AUTH_FAILED');
  }
}

async function getCurrentUserId(accessToken) {
  try {
    const res = await spotifyHttp.get(`${API_BASE}/me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    return res.data.id;
  } catch (err) {
    logger.error('Failed to fetch Spotify profile', { error: err.response?.data || err.message });
    throw new AppError('Could not verify your Spotify account.', 401, 'SPOTIFY_AUTH_FAILED');
  }
}

/**
 * Creates a brand-new playlist and adds every matched track to it.
 * Never touches, reads, or modifies any existing playlist.
 */
async function createPlaylistWithTracks(accessToken, userId, trackUris, playlistName) {
  let playlist;
  try {
    const createRes = await spotifyHttp.post(
      `${API_BASE}/me/playlists`,
      {
        name: playlistName || 'PlaylistSnap Import',
        description: 'Created by PlaylistSnap from a screenshot.',
        public: false,
      },
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    playlist = createRes.data;
  } catch (err) {
    logger.error('Failed to create Spotify playlist', { error: err.response?.data || err.message });
    throw new AppError('Could not create the playlist on Spotify.', 502, 'PLAYLIST_CREATE_FAILED');
  }

  if (trackUris.length > 0) {
    // Spotify allows up to 100 URIs per request.
    const chunks = [];
    for (let i = 0; i < trackUris.length; i += 100) {
      chunks.push(trackUris.slice(i, i + 100));
    }
    try {
      for (const chunk of chunks) {
        await spotifyHttp.post(
          `${API_BASE}/playlists/${playlist.id}/items`,
          { uris: chunk },
          { headers: { Authorization: `Bearer ${accessToken}` } }
        );
      }
    } catch (err) {
      logger.error('Failed to add tracks to playlist', { error: err.response?.data || err.message });
      throw new AppError('The playlist was created but adding songs failed.', 502, 'ADD_TRACKS_FAILED');
    }
  }

  return playlist;
}

module.exports = {
  searchTrack,
  searchTracksByQuery,
  getAuthorizeUrl,
  exchangeCodeForToken,
  getCurrentUserId,
  createPlaylistWithTracks,
};
