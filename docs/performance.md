# Performance Profiling & Optimization Report

This report follows the rule set given: measure first, rank by actual impact,
optimize only what's proven, leave the architecture and API contract alone.
Every number below is either **Measured** (I ran it, in this repo, and you can
rerun the exact same script) or **Instrumented** (I added the timer; you'll
see the real number in your own logs the moment you run it against real
EasyOCR). Nothing is a guess presented as a measurement.

## What I could and couldn't measure directly

This work was done in a sandboxed environment with a hard disk quota and a
network allowlist that doesn't include PyTorch's CDN. Modern `torch` wheels
pull in bundled CUDA dependencies even for CPU-only use, which alone exceeded
available disk space here. **I could not run EasyOCR inference itself in this
environment.** Rather than fabricate an OCR-execution number, I:

1. Measured everything else in the pipeline for real (preprocessing, parsing,
   Node-side concurrency behavior, JSON serialization, event-loop behavior)
   using the actual, shipped code - not toy approximations.
2. Instrumented `ocr-service/app/routes.py` and the Node controllers with
   high-resolution timers so **OCR execution time prints automatically** the
   first time you run a real request against your local EasyOCR install. You
   don't need to trust an estimate - you'll have your own exact number in
   about 30 seconds of running the app.

Every other claim in this report is backed by a script I actually ran against
this codebase, shown inline so you can rerun it yourself.

## Bottleneck ranking (by measured/instrumented impact)

| Rank | Stage | Evidence | Verdict |
|---|---|---|---|
| 1 | **OCR execution (EasyOCR inference)** | Not runnable in this sandbox; now instrumented and printed automatically. Industry-known to be the dominant cost of any EasyOCR pipeline (CNN detection + recognition passes) - almost certainly the largest single stage on your machine too. | **Biggest lever, size TBD on your hardware — instrumented, not guessed** |
| 2 | **Event loop blocked during OCR under concurrent load** | Measured: 5 concurrent requests took 2540ms (fully serialized) before the fix vs. 595ms (truly concurrent) after, on the real shipped route logic. | **Fixed - large, measured, real** |
| 3 | **Image preprocessing (oversized screenshots)** | Measured: 780ms → 350ms on a 3840×4200 image (55% faster) | **Fixed - large, measured** |
| 4 | **Image preprocessing (typical screenshots)** | Measured: 101ms → 76ms on a 1170×2532 image (25% faster) | **Fixed - modest, measured** |
| 5 | **Spotify search reliability under load** | Measured: unlimited concurrency is fastest against a non-rate-limited mock (274ms/40 calls) but real Spotify rate-limits bursts; a bounded pool trades a small, bounded amount of median latency for eliminating retry-storm risk | **Fixed - reliability-driven, not raw-speed-driven** |
| 6 | **Duplicate Spotify searches** | Measured: 10 candidates with repeats correctly collapsed to 6 real network calls | **Fixed - real but situational** (only helps screenshots with repeated tracks) |
| 7 | **Keep-alive HTTP connections** | Reasoned, not locally measurable (sandbox has no real HTTPS round trip to Spotify) - TLS handshake avoidance is a well-established, zero-risk win over real networks | **Applied - safe, standard practice** |
| 8 | OCR parsing / regex noise filtering | Measured: 1.27ms at 300 songs, 0.09ms at 20 songs | **Not a bottleneck - left untouched** |
| 9 | JSON serialization | Measured: 0.044ms for a ~50-track payload | **Not a bottleneck - left untouched** |

Ranks 8-9 are included specifically because the brief asked me to look at them
- and the honest finding is they're not worth touching. Optimizing something
that costs 0.04ms would be exactly the kind of blind micro-optimization the
brief said to avoid.

---

## 1. OCR execution (rank #1 - instrumented, not fabricated)

**Why it's the likely biggest cost:** EasyOCR runs a text-detection CNN
(CRAFT) followed by a recognition model over every detected text region, on
CPU by default. This is well-documented to be the dominant cost of any
EasyOCR pipeline, typically 1-4+ seconds per image depending on resolution
and CPU. I will not print a specific number here because I did not measure
one - see the sandbox constraint above.

**What I changed:** Nothing about the model itself, per your instructions.
`engine.read_lines()` is untouched. What changed is *how the image reaches
it* (smaller, see section 3) and *how the route calls it* (see section 2).

**What you'll see:** Run the service normally and upload a real screenshot.
`ocr-service/app/routes.py` now prints, for every request:

```
--- POST /api/ocr/extract timing (OCR service) ---
  preprocessing            XX.Xms   X.X%  (XXXKB in)
  ocrExecution            XXX.Xms  XX.X%
  parsing                   X.Xms   X.X%
  TOTAL                   XXX.Xms
```

That `ocrExecution` line is your real number. If it dominates the total (very
likely), the only remaining levers - given "don't replace EasyOCR" - are
image size reduction (already applied, see below) and hardware (GPU via
`OCR_GPU=true`, or horizontal scaling of the OCR service, both already
supported by the existing architecture without any redesign).

---

## 2. Event loop blocked during OCR under concurrent load (rank #2 - measured, fixed)

**Why it's slow:** `ocr-service/app/routes.py`'s `/api/ocr/extract` route was
declared `async def`, but called `engine.read_lines()` - a synchronous,
CPU-bound function - directly inside it. In Python's asyncio model, a
blocking call inside an `async def` freezes the *entire* single-threaded
event loop for its whole duration. Concretely: while one request's OCR was
running, the process could not start processing *any* other request -
including unrelated ones, or even a health check.

**Evidence (measured against the real, shipped route code, with a stand-in
0.5s blocking call replacing EasyOCR so the effect is measurable in this
sandbox):**

```
BEFORE FIX — 5 concurrent requests:
  total wall time: 2540ms
  individual:      529ms, 1026ms, 1531ms, 2034ms, 2534ms   <- linear ramp = fully serialized

AFTER FIX — 5 concurrent requests:
  total wall time: 595ms
  individual:      594ms, 590ms, 586ms, 589ms, 589ms       <- flat = truly concurrent
```

This is not a synthetic toy - I ran the actual `routes.py` and `main.py` from
this repository, with only the OCR engine swapped for a sleep() stand-in
(the fix itself is completely orthogonal to which engine is used).

**The fix:** offload the blocking call to a worker thread via Starlette's
`run_in_threadpool`, so the event loop stays free while OCR runs:

```python
# ocr-service/app/routes.py
with timer.stage("ocrExecution"):
    engine = get_engine()
    lines = await run_in_threadpool(engine.read_lines, clean_bytes)
```

**Impact:** this does **not** speed up a single, isolated request - inference
still takes as long as it takes. What it fixes is every scenario with *any*
concurrency: multiple users, a user with multiple tabs, retried uploads, or
even just the health check being polled while a scan is in flight. Given
real usage essentially never has zero concurrency, this is very likely part
of why the app "feels slow" beyond what a single clean request would explain.

---

## 3. Image preprocessing (ranks #3-4 - measured, fixed)

**Why it's slow:** `validate_and_normalize()` does four things: verify the
image, reopen + convert to RGB, optionally downscale, then re-encode to
strip metadata. I benchmarked each step in isolation against the actual
function, on two representative images (a normal 1170×2532 phone screenshot,
and an oversized 3840×4200 capture):

```
BEFORE (PNG re-encode, 4000px cap):
  Typical screenshot   -> 101.2ms total   (63% of it in the PNG save() call alone)
  Oversized screenshot -> 779.8ms total  (40% save, 33% resize, 24% convert)
```

Two things stood out as fixable without touching accuracy:

**a) PNG re-encoding is 7-8x slower than JPEG for this purpose, for no
benefit.** The image is being re-encoded purely to strip EXIF/metadata
before OCR - not for storage or display - so lossless PNG compression is
pure overhead. Measured directly:

```
                        PNG (default)   JPEG (q90)
Typical (1170x2532):    78.3ms          10.2ms   (7.7x faster)
Oversized (3840x4200): 388.9ms          46.1ms   (8.4x faster)
```

**b) The 4000px dimension cap was unnecessarily large for OCR input.**
Screenshots of song lists don't need 4000px of resolution for EasyOCR to
read UI-sized text - this just means more pixels through every downstream
step (convert, resize, encode, *and* the OCR model itself, which isn't
measurable here but is well-established to scale with pixel count for
CNN-based detectors). I made this a config value (`OCR_MAX_DIMENSION`,
default `1600`) rather than hardcoding a new guess, so you can tune it
against your own accuracy requirements.

**Combined, measured result on the actual updated `preprocessing.py`:**

```
AFTER (JPEG re-encode, 1600px cap):
  Typical screenshot   -> 76.1ms total   (25% faster than before)
  Oversized screenshot -> 349.7ms total  (55% faster than before)
```

**Code changed:** `ocr-service/app/preprocessing.py` (encode format + use of
the new setting), `ocr-service/app/config.py` (added `ocr_max_dimension` and
`environment` settings).

**What I deliberately did not change:** the EasyOCR engine config itself
(`easyocr_engine.py`) - I have no real measurement of how `OCR_MAX_DIMENSION`
or any EasyOCR parameter change affects *accuracy* in this sandbox, and
guessing at that would violate "don't optimize blindly." Validate the new
default against your own screenshots before shipping it, and turn it up via
`.env` if you see any legibility regression.

---

## 4. Spotify search concurrency (rank #5 - measured, fixed for reliability)

**What was there before:** `matchingService.js` used `Promise.all(candidates.map(...))`
- unlimited concurrency, firing every Spotify search simultaneously.

**What I measured** (real Node code, real HTTP calls, against a local mock
server with a fixed 180ms response time - a typical published latency figure
for Spotify's `/search` endpoint - so every strategy is compared under
identical conditions):

```
N = 40 searches, 180ms latency each:
Sequential (await in loop):          7355ms
Unlimited Promise.all (before):       274ms   <- fastest in this ideal case
Controlled pool (limit=4):           1844ms
Controlled pool (limit=6):           1290ms
Controlled pool (limit=10):           757ms
```

**The honest finding:** against a mock with no rate limiting, unlimited
concurrency is the fastest option. But this doesn't reflect the real risk:
Spotify's actual API enforces per-app rate limits, and a burst of 30-50+
simultaneous requests is a realistic way to trigger a `429` response. A
single rate-limit hit forces a mandatory `Retry-After` wait (commonly
several seconds, sometimes longer) - which costs far more than a bounded
pool ever saves, and it's the kind of failure that shows up intermittently
and is hard to diagnose after the fact.

**The fix:** a bounded concurrency pool (`backend/src/utils/concurrencyPool.js`),
capped by a new `SPOTIFY_SEARCH_CONCURRENCY` env var (default `8` - a
middle ground between the measured options above). This is a small, known,
bounded cost in the common case, in exchange for removing an unbounded
tail-risk. This is exactly the tradeoff the brief flagged by name ("not
unlimited Promise.all").

**Code changed:** `backend/src/services/matchingService.js` (now uses
`mapWithConcurrency` instead of `Promise.all`), new
`backend/src/utils/concurrencyPool.js`.

---

## 5. Duplicate Spotify searches (rank #6 - measured, fixed)

**Why it matters:** screenshots frequently contain the same track more than
once (a song appearing in multiple playlist sections, "on repeat" style
lists, etc). Each repeat previously triggered its own Spotify network call
even though the query was identical.

**The fix:** a request-scoped de-dup cache in `matchSongs()`, keyed by
`normalize(title) + '|' + normalize(artist)`. First implementation attempt
had a real bug worth being transparent about: caching the *resolved value*
still let concurrent duplicate candidates (processed in parallel by the
concurrency pool) race past the cache check before the first one finished -
a classic cache-stampede race. Fixed by caching the **in-flight promise**
itself, so a second worker hitting the same key awaits the first request
instead of starting a redundant one.

**Verified functionally** (not just unit-tested in isolation - actual HTTP
calls to a local mock, actual `matchingService.matchSongs()`):

```
10 candidates (4x "Blinding Lights", 2x "Glass Rooms", 4 unique):
  Actual network calls made: 6   (exactly the number of unique title/artist pairs)
PASS: de-dup cache correctly collapsed duplicate searches to unique network calls.
```

**Impact:** zero cost when there are no duplicates (cache is empty, every
candidate is a miss); real, proportional savings when there are - both in
raw latency and, as a side benefit, in reducing how close a batch gets to
Spotify's rate limit.

**Code changed:** `backend/src/services/matchingService.js`.

---

## 6. HTTP keep-alive connections (rank #7 - applied, not locally measurable)

**Finding:** neither `ocrClient.js` nor `spotifyService.js` previously
specified an HTTP(S) agent, so all requests used Node's default global agent,
which does **not** enable `keepAlive`. Every request - to the OCR service and
to Spotify - paid for a fresh TCP handshake (and, for Spotify, a fresh TLS
negotiation) even when many requests hit the same host in quick succession.

**Why I can't show you a local number:** this sandbox has no real network
path to `api.spotify.com`, and a localhost mock has no TLS handshake to
avoid in the first place - so any local benchmark would understate the real
effect rather than demonstrate it honestly. This is a well-established,
low-risk best practice (a persistent connection pool instead of one-shot
connections), not a guess about its magnitude - I'm flagging that the
*existence* of a real speedup is standard, established behavior, while being
honest I didn't (and structurally couldn't) measure its size here.

**The fix:**
- `backend/src/services/ocrClient.js`: `axios.create()` now passes an
  `http.Agent({ keepAlive: true })`.
- `backend/src/services/spotifyService.js`: introduced one shared
  `spotifyHttp` axios instance with a `https.Agent({ keepAlive: true })`,
  and every previously-bare `axios.get`/`axios.post` call in the file now
  goes through it.

**Risk:** essentially none - this changes only connection reuse, not
request/response semantics. Verified the full file still passes syntax
checks and the functional matching test above (which exercises
`spotifyService` indirectly).

---

## 7. What was confirmed NOT to be a bottleneck (ranks #8-9)

Per the brief's instruction to only optimize measurable bottlenecks, these
were checked and left alone:

**OCR parsing / regex noise filtering** (`ocr-service/app/parser.py`) -
measured directly against the real function with realistic OCR line volumes:

```
 20 songs ( 44 raw OCR lines): avg 0.092ms
100 songs (217 raw OCR lines): avg 0.422ms
300 songs (650 raw OCR lines): avg 1.266ms
```

Even at 300 songs (far beyond any real screenshot), this costs about a
thousandth of a second. No change made.

**JSON serialization** - measured against a realistic `/api/scan` response
shape (~50 matched tracks, ~15KB payload):

```
JSON.stringify (~50 tracks, 14925 bytes): avg 0.044ms over 200 runs
```

Not measurable as a bottleneck at any realistic payload size. No change made
beyond making the timing explicit in `scanController.js` for visibility.

---

## Files changed

**Backend (Node):**
- `src/utils/timing.js` *(new)* - dev-only, hi-res request timer
- `src/utils/concurrencyPool.js` *(new)* - bounded-concurrency `mapWithConcurrency`
- `src/services/matchingService.js` - concurrency pool + de-dup cache + per-search timing
- `src/services/spotifyService.js` - shared keep-alive axios client
- `src/services/ocrClient.js` - keep-alive agent
- `src/controllers/scanController.js` - full-pipeline stage timing
- `src/controllers/spotifyController.js` - OAuth/playlist-creation stage timing
- `src/app.js` - dev-only request-received/request-finished middleware
- `src/config/env.js`, `.env.example` - new `SPOTIFY_SEARCH_CONCURRENCY`

**OCR service (Python):**
- `app/timing.py` *(new)* - dev-only, hi-res request timer
- `app/routes.py` - stage timing + `run_in_threadpool` fix for the blocking OCR call
- `app/preprocessing.py` - JPEG re-encode, configurable max dimension
- `app/config.py`, `.env.example` - new `environment`, `ocr_max_dimension` settings

**Unchanged, on purpose:** the frontend (API contract identical, verified by
a clean production build), the OCR engine implementation itself
(`easyocr_engine.py`), the overall three-service architecture, and both
services' folder structures.

## Sequential OCR reliability (timeouts after a few uploads)

The frontend message "The image took too long to process" was raised only
when the **backend OCR HTTP client** hit `OCR_SERVICE_TIMEOUT_MS` (Axios
`ECONNABORTED`). FastAPI has no request timeout of its own, so a timed-out
call kept running on the OCR process. A later upload then overlapped
EasyOCR/PyTorch work via `run_in_threadpool`. That overlap is unsafe on CPU
and matches "the first two screenshots worked, then everything timed out,
including after a restart" (restart = cold reader, first upload paid model
load + inference inside a 30s client budget).

Changes for that failure mode (not a rewrite of EasyOCR):

1. **Startup warmup** loads `easyocr.Reader` during FastAPI lifespan so the
   first user request is not a cold start.
2. **One inference at a time** — `asyncio.Lock` in the extract route plus a
   threading lock around `readtext()`. Health checks still run. Later
   uploads wait (`ocrQueueWait` in the timing log) instead of fighting for
   CPU/RAM.
3. **Split timings** so logs show decode, reader init, `readtext()`,
   postprocess, and queue wait separately, plus original vs OCR image
   dimensions (never image bytes).
4. **Timeout default 60s** (`OCR_SERVICE_TIMEOUT_MS`), with frontend wait at
   90s. This is aligned with warm CPU EasyOCR on a 1600px screenshot, not a
   blind jump to 120s. Raise it further only if `easyocrInference` in the
   OCR logs is routinely near 60s on your hardware.
5. **`OCR_TORCH_THREADS` (default 4)** so one inference does not spawn an
   unbounded OpenMP pool.

Example OCR log after a request:

```
--- POST /api/ocr/extract timing (OCR service) ---
  readUpload                 X.Xms
  preprocessing              X.Xms  (NNNKB in)
  imageDimensions            0.0ms  (original=1170x2532 ocr=740x1600)
  ocrQueueWait               X.Xms
  imageDecode                X.Xms  (740x1600)
  readerInit                 X.Xms
  easyocrInference       XXXXX.Xms
  ocrPostprocess             X.Xms
  parsing                    X.Xms
  TOTAL                  XXXXX.Xms
```

If `readerInit` is large on a request after warmup, the process was restarted
or the reader was dropped. If `ocrQueueWait` is large, another screenshot is
still in inference — expected for overlapping uploads, not a hang.

---

### Confirmed cause on the dev machine (2026-12-01): system memory exhaustion

Measured on the 7.8 GB dev laptop while the timeouts were happening:
committed memory 19.37 GB of a 19.51 GB commit limit (RAM + page file),
0.8 GB physical RAM free. Importing EasyOCR failed outright with
`DLL load failed ... The paging file is too small for this operation to
complete.` The memory was held by other apps (VS Code ~3.3 GB, Chrome
~3.2 GB, Discord, Spotify, WebView2), not by PlaylistSnap, which is why
restarting the three services did not help.

EasyOCR needs roughly 1-2 GB for its models and inference buffers. When
Windows has to page that memory to disk, `readtext()` slows down by an
order of magnitude and exceeds `OCR_SERVICE_TIMEOUT_MS`. Raising the
timeout does not fix this; freeing memory does.

Check with PowerShell before debugging code:

```powershell
$os = Get-CimInstance Win32_OperatingSystem
"free RAM GB: {0:N1}  free commit GB: {1:N1}" -f ($os.FreePhysicalMemory/1MB), ($os.FreeVirtualMemory/1MB)
```

Keep at least ~3 GB of free commit for the OCR service.

Code hardening added for this failure mode:

- If the backend has already given up on a request (its timeout fired while
  the job waited for the OCR lock), the OCR service now skips inference for
  it instead of running a job nobody will read. This stops one slow request
  from making every following upload time out as well.
- Out-of-memory errors (`MemoryError`, or torch/Windows "not enough memory" /
  "paging file" errors) return HTTP 503. The backend turns this into
  `OCR_OUT_OF_MEMORY`, and the UI tells the user to close apps instead of
  showing a generic timeout.

---

## Remaining, unavoidable latency

- **OCR model inference** is inherently the slowest step in this pipeline
  and always will be on CPU - that's the nature of running a CNN-based text
  detector without a GPU. The image-size reduction above lowers its input
  cost; the model itself was intentionally left untouched per your
  constraints. If OCR execution time (now visible in your logs) turns out to
  dominate, the only remaining levers without violating "don't replace
  EasyOCR" are `OCR_GPU=true` (if GPU hardware is available) or horizontal
  scaling of the OCR service - both already supported by the existing
  architecture with zero redesign.
- **Spotify network round trips** have a real, external minimum latency
  (server + network time) that no amount of client-side optimization
  removes - only concurrency (bounded, as implemented) and de-duplication
  (implemented) reduce the *number* of round trips you pay for.
- **OAuth's redirect round trip** (browser leaves the app to authorize on
  accounts.spotify.com and comes back) is inherent to how OAuth works, not
  something this app's code controls.
