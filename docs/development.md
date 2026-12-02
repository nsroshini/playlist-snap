# Development Workflow

## Running everything locally

Three processes run side by side during development:

```bash
# terminal 1 — do not use --reload while testing uploads.
# Reload drops the warm EasyOCR reader and any in-flight inference.
cd ocr-service && source venv/bin/activate && uvicorn main:app --port 8000

# terminal 2
cd backend && npm run dev

# terminal 3
cd frontend && npm run dev
```

Windows Command Prompt:

```bat
cd /d ocr-service
venv\Scripts\activate
uvicorn main:app --port 8000
```

```bat
cd /d backend
npm run dev
```

```bat
cd /d frontend
npm run dev
```

The OCR process prints `[ocr] EasyOCR reader ready` after startup warmup. Wait for that before uploading; the first boot can download models and take a minute.

Frontend: `http://localhost:5173`
Backend: `http://localhost:4000`
OCR service: `http://localhost:8000`

## Making changes safely

- **Frontend changes** should never need to know the OCR service exists.
  If a change requires the frontend to reach into OCR-specific concepts
  (engine name, confidence internals, etc.), that's a sign the abstraction
  is leaking and the backend's `/api/scan` response shape should absorb it
  instead.
- **Backend changes** to matching behavior (e.g. adjusting the similarity
  algorithm) live entirely in `backend/src/services/matchingService.js` and
  are unit-testable in isolation from HTTP concerns.
- **OCR engine changes** (swapping EasyOCR for something else) only touch
  `ocr-service/app/engines/` and `ocr-service/app/ocr_engine.py`. The
  `/api/ocr/extract` contract (`candidates: [{title, artist, raw_text,
  confidence}]`) must stay stable — that contract is what makes the engine
  swappable without touching the backend or frontend.

## Code organization principles used throughout

- **Single responsibility per file** — each route file only wires HTTP to a
  controller; each controller only orchestrates; each service only knows its
  one integration (OCR, Spotify, matching).
- **Errors are explicit** — `AppError` (Node) and FastAPI's `HTTPException`
  mark expected, user-facing failures; anything else is treated as a bug,
  logged with detail server-side, and hidden from the client.
- **No premature persistence** — before adding any new field to a response
  or any new piece of server memory, check whether it needs to survive past
  the current request. If not, it shouldn't be stored.

## Testing a full round trip manually

1. Take a screenshot of a Spotify playlist (light or dark mode).
2. Upload it on the homepage.
3. Confirm the summary page shows sensible detected/matched/unmatched counts.
4. Click "Create Spotify Playlist," approve access on Spotify's page.
5. Confirm you land directly on a new playlist containing the matched tracks,
   and that no existing playlist was modified.

## Linting

```bash
cd backend && npm run lint
cd frontend && npm run lint
```

## Adding a new OCR engine (example)

1. Create `ocr-service/app/engines/my_engine.py` implementing
   `BaseOCREngine.read_lines(image_bytes) -> list[OCRLine]`.
2. Register it in `ocr_engine.py`'s `get_engine()` factory.
3. Set `OCR_ENGINE=my_engine` in `ocr-service/.env`.

No other file in the repository needs to change.
