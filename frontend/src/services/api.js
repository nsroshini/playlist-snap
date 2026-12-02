import axios from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:4000/api';

const client = axios.create({
  baseURL: API_BASE_URL,
  // Longer than the backend OCR timeout (60s) so the specific
  // OCR_TIMEOUT / OCR_UNAVAILABLE messages can reach the UI.
  timeout: 90000,
});

const ERROR_COPY = {
  OCR_TIMEOUT: 'Processing is taking longer than expected. Please try again.',
  OCR_UNAVAILABLE: 'OCR service is temporarily unavailable. Please try again.',
  SPOTIFY_RATE_LIMITED: 'Spotify is limiting requests right now. Please wait a few minutes and try again.',
  OCR_OUT_OF_MEMORY: 'The OCR service ran out of memory. Close some apps and try again.',
  OCR_SERVICE_ERROR: 'We could not read any text from this image.',
  NO_SONGS_DETECTED: 'No song titles could be detected. Try a clearer screenshot of a song list.',
  FILE_TOO_LARGE: 'The image is too large. Try a smaller screenshot.',
  UNSUPPORTED_FILE_TYPE: 'Only PNG and JPEG images are supported.',
  INVALID_IMAGE_CONTENT: 'That file does not look like a valid PNG or JPEG image.',
  NO_FILE: 'No image was uploaded.',
};

/** Extracts a friendly error message from any axios error shape. */
function toFriendlyError(err) {
  const code = err.response?.data?.error?.code || (err.code === 'ECONNABORTED' ? 'OCR_TIMEOUT' : 'UNKNOWN');
  const message =
    ERROR_COPY[code] ||
    err.response?.data?.error?.message ||
    (err.code === 'ECONNABORTED'
      ? ERROR_COPY.OCR_TIMEOUT
      : 'Something went wrong. Please try again.');
  return { message, code };
}

/** Uploads a screenshot and returns the OCR + matching summary. */
export async function scanScreenshot(file) {
  const form = new FormData();
  form.append('screenshot', file);

  try {
    const res = await client.post('/scan', form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return res.data;
  } catch (err) {
    throw toFriendlyError(err);
  }
}

/** Kicks off Spotify OAuth for the given matched tracks. */
export async function startSpotifyAuth(trackUris, playlistName) {
  try {
    const res = await client.post('/spotify/auth', { trackUris, playlistName });
    return res.data.authorizeUrl;
  } catch (err) {
    throw toFriendlyError(err);
  }
}
