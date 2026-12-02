# PlaylistSnap

Turn a screenshot of a song list into a real Spotify playlist. Upload an image,
PlaylistSnap reads every title and artist, matches them against Spotify, and
hands you a playlist — nothing is ever stored.

[![Watch the PlaylistSnap demo](docs/demo.jpg)](docs/demo.mp4)

▶ [Watch the 22-second demo](docs/demo.mp4)

```
User uploads a screenshot
        │
        ▼
OCR extracts song titles + artists
        │
        ▼
App searches Spotify for each song
        │
        ▼
App shows a summary (detected / matched / unmatched / accuracy)
        │
        ▼
User connects their Spotify account
        │
        ▼
App creates a playlist and adds every matched track
        │
        ▼
User is redirected straight to the playlist on Spotify
```

## Features

- **Landing page** with drag-and-drop or browse-to-upload, PNG/JPG/JPEG up to 20MB
- **OCR extraction** of song titles and artists, ignoring album art, icons, nav bars,
  ads, and buttons — tuned for both Spotify light and dark mode screenshots
- **Confidence-based Spotify matching** — high-confidence matches are accepted
  automatically; uncertain matches are skipped rather than guessed
- **Summary page** with detected/matched/unmatched counts and an accuracy percentage
- **Spotify OAuth** with the minimum required scopes, creating a brand-new playlist
  and redirecting straight to it — existing playlists are never touched
- **Fully stateless** — no database, no persisted screenshots, OCR results, or
  Spotify data; everything lives in memory only as long as a single request needs it

## Project structure

```
playlistsnap/
├── frontend/       React + Vite + Tailwind CSS single-page app
├── backend/        Node.js + Express API gateway
├── ocr-service/    Python + FastAPI + EasyOCR microservice
├── docs/           Architecture, API, and workflow documentation
└── README.md
```

Each service is independently deployable and has its own `package.json` /
`requirements.txt` and `.env.example`. See `docs/architecture.md` for how they
fit together.

## Prerequisites

- Node.js 18+
- Python 3.10+
- A Spotify application, created at the
  [Spotify Developer Dashboard](https://developer.spotify.com/dashboard),
  with a Redirect URI matching `SPOTIFY_REDIRECT_URI` below

## Environment variables

Copy each `.env.example` to `.env` and fill in the values.

### `backend/.env`

| Variable | Description |
|---|---|
| `PORT` | Port the Express server listens on (default `4000`) |
| `CORS_ORIGINS` | Comma-separated list of allowed frontend origins |
| `OCR_SERVICE_URL` | Base URL of the running OCR microservice |
| `OCR_SERVICE_TIMEOUT_MS` | How long the backend waits for OCR (default `60000`). Frontend wait is longer so this timeout can surface as `OCR_TIMEOUT`. |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | From your Spotify app |
| `SPOTIFY_REDIRECT_URI` | Must exactly match the URI registered on Spotify, e.g. `http://localhost:4000/api/spotify/callback` |
| `FRONTEND_URL` | Used to redirect back to the app on OAuth errors |
| `MAX_UPLOAD_MB` | Upload size limit (default `20`) |
| `MATCH_CONFIDENCE_THRESHOLD` | Minimum score (0–1) to accept a Spotify match automatically |
| `SPOTIFY_SEARCH_CONCURRENCY` | Max simultaneous Spotify search requests while matching (default `8`) — see `docs/performance.md` |

### `ocr-service/.env`

| Variable | Description |
|---|---|
| `PORT` | Port uvicorn listens on (default `8000`) |
| `ALLOWED_ORIGINS` | Should be the backend's URL only — this service is never called directly by the browser |
| `OCR_ENGINE` | Which engine implementation to use (`easyocr` built in) |
| `OCR_LANGUAGES` | Comma-separated EasyOCR language codes |
| `OCR_GPU` | `true` to use a GPU if available |
| `MAX_UPLOAD_MB` | Upload size limit (default `20`) |
| `ENVIRONMENT` | Set to `production` to silence dev-only per-stage timing logs |
| `OCR_MAX_DIMENSION` | Longest edge (px) images are downscaled to before OCR (default `1600`) — see `docs/performance.md` |
| `OCR_TORCH_THREADS` | PyTorch/OpenMP threads per inference (default `4`) |

### `frontend/.env`

| Variable | Description |
|---|---|
| `VITE_API_BASE_URL` | Base URL of the backend API, e.g. `http://localhost:4000/api` |

## Local setup

### 1. OCR service

```bash
cd ocr-service
python -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env
uvicorn main:app --port 8000
```

Do not use `--reload` while uploading screenshots: a reload throws away the
warm EasyOCR reader. The service loads the reader at startup (the first boot
may download model weights and take a minute). Wait until the console prints
that warmup is complete before uploading.

### 2. Backend

```bash
cd backend
npm install
cp .env.example .env            # fill in your Spotify credentials
npm run dev
```

### 3. Frontend

```bash
cd frontend
npm install
cp .env.example .env
npm run dev
```

Visit `http://localhost:5173`.

## Deployment

Each service is stateless and container-friendly, so it can be deployed to any
free-tier host that runs Node/Python processes (e.g. Render, Railway, Fly.io)
plus a static host for the frontend build (e.g. Netlify, Vercel, Cloudflare
Pages). See `docs/architecture.md` for deployment notes and scaling
considerations.

## Performance

Every stage of the pipeline is instrumented with high-resolution, dev-only
timers (silent in `production`), so you can see exactly where time is going
in your own environment without guessing. See `docs/performance.md` for the
full profiling methodology, measured before/after numbers, and the reasoning
behind each optimization (bounded Spotify search concurrency, request-level
de-dup caching, faster image re-encoding, and a fix for the OCR service
blocking under concurrent requests).

## Privacy & security

- No database. No file storage. No session history.
- Uploaded images exist only in request memory and are discarded as soon as
  OCR finishes — the OCR service never writes them to disk.
- Spotify OAuth requests only `playlist-modify-public` and
  `playlist-modify-private` — never read access to your library, history, or
  existing playlists.
- All file uploads are validated by both MIME type and file signature (magic
  bytes), not just extension, to reject spoofed or malformed files.
