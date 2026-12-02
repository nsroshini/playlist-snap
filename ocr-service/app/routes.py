import asyncio
import time

from fastapi import APIRouter, UploadFile, File, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from app.config import settings
from app.preprocessing import validate_and_normalize, InvalidImageError
from app.ocr_engine import get_engine
from app.parser import parse_song_candidates_with_lines
from app.artwork import attach_art_signatures
from app.models import ExtractResponse
from app.timing import RequestTimer
router = APIRouter()

ALLOWED_CONTENT_TYPES = {"image/png", "image/jpeg", "image/jpg"}

# One OCR inference at a time in this process. EasyOCR/PyTorch is not
# reliably thread-safe, and overlapping jobs after a client timeout are
# the main way sequential uploads start failing.
_ocr_lock = asyncio.Lock()


@router.get("/health")
async def health():
    return {
        "status": "ok",
        "service": "playlistsnap-ocr",
        "engine": settings.ocr_engine,
        "readerReady": get_engine().is_ready(),
        "gpu": settings.ocr_gpu,
        "device": getattr(get_engine(), "device", lambda: "unknown")(),
    }


@router.post("/ocr/extract", response_model=ExtractResponse)
async def extract(request: Request, file: UploadFile = File(...)):
    timer = RequestTimer("POST /api/ocr/extract")

    if file.content_type not in ALLOWED_CONTENT_TYPES:
        raise HTTPException(status_code=415, detail="Only PNG and JPEG images are supported.")

    with timer.stage("readUpload"):
        raw_bytes = await file.read()

    max_bytes = settings.max_upload_mb * 1024 * 1024
    if len(raw_bytes) > max_bytes:
        raise HTTPException(status_code=413, detail=f"Image exceeds the {settings.max_upload_mb}MB limit.")

    try:
        with timer.stage("preprocessing", extra=f"{len(raw_bytes)/1024:.0f}KB in"):
            normalized = validate_and_normalize(raw_bytes)
        timer.record(
            "imageDimensions",
            0,
            (
                f"original={normalized.original_width}x{normalized.original_height} "
                f"ocr={normalized.width}x{normalized.height}"
            ),
        )
        clean_bytes = normalized.data
    except InvalidImageError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    lines = []
    candidates = []
    try:
        # Inference is offloaded so FastAPI's event loop can still serve
        # health checks while OCR runs. The lock keeps only one EasyOCR
        # call in flight; later uploads wait instead of competing for CPU.
        wait_started = time.perf_counter()
        async with _ocr_lock:
            timer.record("ocrQueueWait", (time.perf_counter() - wait_started) * 1000)
            # If the backend already gave up (its timeout fired while this
            # job waited in the queue), skip inference. Otherwise abandoned
            # jobs pile up and every later upload times out behind them.
            if await request.is_disconnected():
                print("[ocr] client disconnected while queued; skipping inference")
                timer.print_summary()
                raise HTTPException(status_code=499, detail="Client disconnected before OCR started.")
            engine = get_engine()
            lines = await run_in_threadpool(engine.read_lines, clean_bytes, timer)

        with timer.stage("parsing"):
            pairs = parse_song_candidates_with_lines(lines)

        # Cover-art fingerprints must be taken while the image is still in
        # memory. A failure here only loses the fingerprints, never the scan.
        try:
            with timer.stage("artwork"):
                found = await run_in_threadpool(attach_art_signatures, clean_bytes, pairs)
            timer.record("artworkFound", 0, f"{found}/{len(pairs)} thumbnails")
        except Exception as exc:  # noqa: BLE001
            print(f"[ocr] artwork fingerprinting failed, continuing without it: {exc}")
        candidates = [candidate for candidate, _title in pairs]
    except HTTPException:
        raise
    except MemoryError as exc:
        print("[ocr] out of memory during OCR")
        raise HTTPException(status_code=503, detail="OCR service ran out of memory.") from exc
    except Exception as exc:
        # Windows reports exhausted RAM/page file as RuntimeError/OSError
        # from torch ("not enough memory", "paging file is too small").
        msg = str(exc).lower()
        if "memory" in msg or "paging file" in msg:
            print(f"[ocr] out of memory during OCR: {exc}")
            raise HTTPException(status_code=503, detail="OCR service ran out of memory.") from exc
        print(f"[ocr] OCR failed: {type(exc).__name__}: {exc}")
        raise HTTPException(status_code=502, detail="OCR processing failed for this image.") from exc
    finally:
        # Nothing was ever written to disk, but make the intent explicit:
        # drop every in-memory reference to the image the moment OCR is done.
        del raw_bytes
        del clean_bytes

    timer.print_summary()

    if not candidates:
        return ExtractResponse(candidates=[], engine=settings.ocr_engine)

    return ExtractResponse(candidates=candidates, engine=settings.ocr_engine)
