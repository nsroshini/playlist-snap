# Architecture

## Overview

PlaylistSnap is split into three independently deployable services, each with
a single responsibility:

```
┌───────────┐      ┌────────────────┐      ┌──────────────────┐      ┌─────────────┐
│  Frontend │ ───▶ │  Node API      │ ───▶ │  Python OCR       │      │  Spotify API │
│  (React)  │ ◀─── │  (Express)     │ ◀─── │  service (FastAPI)│      │              │
└───────────┘      └────────────────┘      └──────────────────┘      └─────────────┘
                            │                                               ▲
                            └───────────────────────────────────────────────┘
                                     (search, OAuth, playlist creation)
```

- **Frontend** never talks to the OCR service or Spotify directly. It only
  ever calls the Node backend. This keeps Spotify credentials and the OCR
  service's location out of the browser entirely.
- **Node backend** is the orchestrator: it validates uploads, forwards images
  to the OCR service, matches OCR output against the Spotify catalog, and
  handles the Spotify OAuth round-trip.
- **OCR service** is a pure function of "image bytes in → song candidates
  out." It has no knowledge of Spotify, playlists, or the frontend at all.

## Why the OCR service is separate

The brief requires the OCR engine to be replaceable without touching the
frontend. Isolating it as its own HTTP service, behind a stable contract
(`POST /api/ocr/extract` → `{ candidates: [...] }`), means:

- It can be rewritten in a different language or replaced with a different
  OCR engine (Tesseract, PaddleOCR, a cloud Vision API) by only changing
  `ocr-service/`.
- Inside the service itself, `app/engines/base_engine.py` defines the engine
  contract and `app/ocr_engine.py` is the only place that decides which
  concrete engine to instantiate — so even swapping engines *within* the
  Python service touches exactly one file.
- It can be scaled independently, since OCR is by far the most
  resource-intensive step.

## Request flow

1. **Upload** — the browser posts a screenshot to the frontend's `UploadZone`,
   which sends it to the backend as `multipart/form-data`.
2. **Validation** — the backend checks MIME type, file size, and the actual
   file signature (magic bytes) before doing anything else.
3. **OCR** — the backend forwards the raw bytes to the OCR service. The OCR
   service normalizes the image (strips metadata, caps dimensions), runs the
   configured engine, and returns cleaned text lines parsed into
   `{ title, artist, confidence }` candidates. The image is never written to
   disk and is discarded from memory once the response is sent.
4. **Matching** — the backend searches the Spotify catalog (via the Client
   Credentials flow — no user login needed yet) for each candidate, scores
   every result with a title/artist similarity function, and keeps only
   matches that clear `MATCH_CONFIDENCE_THRESHOLD`. Everything else is
   reported as unmatched rather than guessed.
5. **Summary** — the frontend renders the counts and accuracy percentage
   entirely from the response of step 4; nothing is persisted anywhere.
6. **Spotify connect** — clicking "Create Spotify Playlist" asks the backend
   for an authorize URL. The matched track URIs are held in a short-lived,
   in-memory store (keyed by a random `state` value, a few-minute TTL) purely
   to survive the OAuth redirect round-trip — this is not a database and
   holds no history.
7. **Playlist creation** — Spotify redirects back to the backend's callback
   with an authorization code. The backend exchanges it for a user access
   token, creates a brand-new playlist, adds the matched tracks, and redirects
   the browser straight to the playlist on open.spotify.com. The access token
   is used once and discarded; it is never stored.

## Statelessness

There is no database anywhere in this system. The only server-side memory
used is:

- Request-scoped buffers (the uploaded image, OCR results) — freed when the
  request completes.
- A short-TTL in-memory map bridging the Spotify OAuth redirect — each entry
  is deleted the instant it's consumed, and unused entries expire after a few
  minutes regardless.

This is intentional: it's what makes the "never permanently store anything"
requirement true by construction rather than by policy.

## Scaling considerations

- The Node backend and OCR service can each be scaled horizontally. If run
  behind a load balancer with multiple OCR instances, the in-memory
  Client Credentials token cache in the backend is duplicated per instance,
  which is harmless (it's just an access token, not user data).
- If the backend is ever scaled to multiple instances, the OAuth
  ephemeral store (`backend/src/utils/ephemeralStore.js`) should be swapped
  for a shared store with the same TTL semantics (e.g. Redis) so a callback
  can land on a different instance than the one that started the auth flow.
  The rest of the code only depends on its `set`/`consume` interface.
- The OCR service is the heaviest component (model inference). It's the
  natural candidate to scale independently or move to GPU-backed hosting
  first if usage grows.

## Deployment notes

- **Frontend**: static build (`npm run build`) deployable to any static host.
- **Backend**: standard Node process; deployable to any free-tier PaaS.
  Needs the Spotify redirect URI to match its public URL exactly.
- **OCR service**: standard Python/ASGI process (`uvicorn`); the EasyOCR
  reader is loaded during process startup (`lifespan` warmup) so the first
  user upload is not a cold start. Run **without** `--reload` when testing
  real screenshots. Only one EasyOCR inference runs at a time in a process
  (async queue + thread lock) because the model is not safe to overlap on
  CPU; health checks still run on the event loop while inference is busy.

## Matching details

For each OCR candidate the backend runs up to three Spotify searches,
strictest first, and stops as soon as one result clears
`MATCH_CONFIDENCE_THRESHOLD` (so most songs still cost one request):

1. `track:<title> artist:<artist>`
2. `<title> <artist>` (catches OCR slips such as "Eag1es" that make the
   strict field filter return nothing)
3. `<title>` alone

Scoring (`title * 0.65 + artist * 0.35`) tolerates:

- Spotify version suffixes: "Song - 2013 Remaster", "(feat. X)", "(with X)", "[Live]".
- Text Spotify shortened with "…" in the screenshot: only the visible prefix is compared.
- Multiple artists: each detected artist is compared with each Spotify artist
  separately, so a correct track with an extra credited artist isn't penalised.

Safety gate: if the screenshot shows an artist and it scores below 0.5 against
the track's artists, the track is never accepted, however well the title matches.
This stops a different song that merely shares the title from being added.

### Cover-art confirmation (artist missing or unreadable)

When title + artist matching fails, for example because the artist line is cut
off at the screen edge, the song can still be confirmed by its cover:

1. **OCR service** ([`app/artwork.py`](../ocr-service/app/artwork.py)) finds the
   square thumbnail left of each title and reduces it to an 8x8 RGB fingerprint
   (192 numbers, `art_signature` in the response). Nothing recognisable is kept
   and nothing is stored. Header text has no thumbnail, so it gets no fingerprint.
2. **Backend** ([`artworkService.js`](../backend/src/services/artworkService.js))
   searches Spotify by title (2 pages of 10), keeps results whose title scores
   at least 0.9, fingerprints each one's 64px cover the same way, and compares them.
3. A song is accepted when the cover similarity is at least **0.75** and all passing
   covers belong to the same artist (otherwise it's ambiguous and not added).
   Calibration on a real screenshot: correct covers 0.83-0.98, best wrong cover 0.62.
   With every thumbnail deliberately swapped to the wrong song, 0 of 8 matched.
4. Such matches carry `matchedBy: "artwork"` and show a "matched by cover" label
   in the review list.

Spotify covers' fingerprints are cached in memory (max 500, public data only).

### Spotify Wrapped "Top Songs" (no artists shown)

[`app/wrapped.py`](../ocr-service/app/wrapped.py) looks for a "Top Songs" heading
with a numbered list under it and reads only that column. "Top Artists" names become
hints; they are not paired with songs by rank. Other layouts use the normal parser.

`findWrappedMatch` in `matchingService.js` searches by title, then by title plus each
hint (at most 6 searches per song). It matches automatically only when exactly one
listed artist has that exact title and no other listed artist has a longer title
starting with it. That last check is needed because OCR can lose the "..." of a cut-off
title. Everything else is offered as up to 5 unticked options.

