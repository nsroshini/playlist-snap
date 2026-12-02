# API Reference

All endpoints below are served by the Node backend at `VITE_API_BASE_URL`
(default `http://localhost:4000/api`). The OCR service's API is internal —
it's only ever called by the backend, never by the browser — but is
documented at the bottom for completeness.

## Backend API

### `GET /api/health`

Liveness check.

**Response `200`**
```json
{ "status": "ok", "service": "playlistsnap-backend" }
```

---

### `POST /api/scan`

Uploads a screenshot and returns the OCR + Spotify-matching summary in one call.

**Request**: `multipart/form-data`

| Field | Type | Required | Notes |
|---|---|---|---|
| `screenshot` | file | yes | PNG or JPEG, ≤ 20MB |

**Response `200`**
```json
{
  "totalDetected": 47,
  "matchedCount": 45,
  "unmatchedCount": 2,
  "accuracy": 95.7,
  "matched": [
    {
      "detectedTitle": "Blinding Lights",
      "detectedArtist": "The Weeknd",
      "spotifyId": "0VjIjW4GlUZAMYd2vXMi3b",
      "uri": "spotify:track:0VjIjW4GlUZAMYd2vXMi3b",
      "title": "Blinding Lights",
      "artist": "The Weeknd",
      "albumArt": "https://i.scdn.co/image/...",
      "confidence": 0.97
    }
  ],
  "unmatched": [
    { "detectedTitle": "some smudged title", "detectedArtist": null, "bestGuessConfidence": 0.41 }
  ]
}
```

**Errors**

| Status | Code | Meaning |
|---|---|---|
| `400` | `NO_FILE` | No file field on the request |
| `413` | `FILE_TOO_LARGE` | Exceeds `MAX_UPLOAD_MB` |
| `415` | `UNSUPPORTED_FILE_TYPE` | Not PNG/JPEG by declared MIME type |
| `422` | `INVALID_IMAGE_CONTENT` | Bytes don't match a real PNG/JPEG signature |
| `422` | `NO_SONGS_DETECTED` | OCR ran but found no readable song lines |
| `503` | `OCR_UNAVAILABLE` | OCR service unreachable |
| `503` | `OCR_OUT_OF_MEMORY` | OCR service ran out of RAM/page file during inference |
| `504` | `OCR_TIMEOUT` | Backend waited `OCR_SERVICE_TIMEOUT_MS` (default 60s) and OCR did not finish |

The frontend timeout is 90s, longer than the backend OCR wait, so users see
the `OCR_TIMEOUT` copy instead of a generic browser/Axios timeout. Other
failures use distinct copy (`FILE_TOO_LARGE`, `OCR_UNAVAILABLE`,
`NO_SONGS_DETECTED`, invalid image, etc.).

---

### `POST /api/spotify/auth`

Starts the Spotify OAuth flow for a set of already-matched tracks.

**Request body**
```json
{
  "trackUris": ["spotify:track:0VjIjW4GlUZAMYd2vXMi3b"],
  "playlistName": "PlaylistSnap — my_screenshot"
}
```

**Response `200`**
```json
{ "authorizeUrl": "https://accounts.spotify.com/authorize?..." }
```

The frontend should navigate the full browser window to `authorizeUrl`
(`window.location.href = ...`), not fetch it via XHR.

**Errors**

| Status | Code | Meaning |
|---|---|---|
| `400` | `NO_TRACKS` | Empty or missing `trackUris` |
| `400` | `TOO_MANY_TRACKS` | More than 500 tracks in one request |

---

### `GET /api/spotify/callback`

Spotify redirects the user's browser here after they approve or deny access.
Not intended to be called directly by frontend code.

- On success: creates the playlist, adds the matched tracks, and redirects
  (`302`) the browser straight to the new playlist on `open.spotify.com`.
- On failure: redirects to `${FRONTEND_URL}/summary?spotifyError=<reason>`,
  where `<reason>` is one of `access_denied`, `invalid_callback`,
  `session_expired`, or `playlist_creation_failed`.

## OCR service API (internal)

Base URL: `OCR_SERVICE_URL` (only called by the backend).

### `GET /api/health`

```json
{ "status": "ok", "service": "playlistsnap-ocr", "engine": "easyocr" }
```

### `POST /api/ocr/extract`

**Request**: `multipart/form-data` with a `file` field (PNG/JPEG).

**Response `200`**
```json
{
  "candidates": [
    { "title": "Blinding Lights", "artist": "The Weeknd", "raw_text": "...", "confidence": 0.91 }
  ],
  "engine": "easyocr"
}
```

Returns `candidates: []` if no readable song-like lines were found — the
backend is responsible for turning that into a user-facing `NO_SONGS_DETECTED`
error, keeping presentation concerns out of the OCR service.

### Scan result fields added for review (`POST /api/scan`)

Every item in `matched` and `unmatched` has `position`: its order in the
screenshot (0 = top). The client uses it to keep the screenshot's order when
building the playlist.

`matched[].matchedBy`: `"text"` (title + artist) or `"artwork"` (title + cover).

`unmatched[].suggestion`: the closest Spotify track, or `null`. It is **never
added automatically**; the results page lists it under "Check these" with an
unticked checkbox for the user to decide.

```json
{
  "detectedTitle": "Cry Wolf",
  "detectedArtist": null,
  "position": 3,
  "bestGuessConfidence": 0.71,
  "suggestion": {
    "spotifyId": "…", "uri": "spotify:track:…",
    "title": "Cry Wolf", "artist": "a-ha", "albumArt": "https://…",
    "confidence": 0.93,
    "basis": "artwork"
  }
}
```

`basis` is `"artwork"` (same title and a similar cover) or `"text"` (closest
result for the text that was read). Suggestions below 0.5 are not returned.

Spotify Wrapped cards only: candidates from the OCR service carry
`source: "wrapped"` and `artist_hints` (the card's Top Artists). Results then use
`matchedBy: "topArtist"`, or `basis: "topArtist"` (by a listed top artist) /
`"title"` (only the title fits). `unmatched[].alternatives` lists up to 4 further
tracks in the same shape as `suggestion`. Their `confidence` is a fixed label
(0.9 or 0.5), not a measured score, so the results page hides it.

| Status | `error.code` | Meaning |
|---|---|---|
| `429` | `SPOTIFY_RATE_LIMITED` | Spotify kept refusing searches after brief retries. Wait and try again. |
