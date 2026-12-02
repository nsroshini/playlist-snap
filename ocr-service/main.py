"""
Entry point for the PlaylistSnap OCR microservice.

Run locally with:  uvicorn main:app --port 8000
Avoid --reload while processing screenshots: a reload drops the warm
EasyOCR reader and in-flight inference, which looks like a random timeout.
"""
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.config import settings
from app.ocr_engine import get_engine
from app.routes import router


@asynccontextmanager
async def lifespan(_app: FastAPI):
    print("[ocr] warming OCR engine at startup (first run may download models)...")
    engine = get_engine()
    await run_in_threadpool(engine.warmup)
    print("[ocr] startup warmup complete")
    yield


app = FastAPI(
    title="PlaylistSnap OCR Service",
    description="Stateless OCR microservice that extracts song titles and artists from screenshots.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins_list,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    # Keep FastAPI/Starlette HTTP errors as `detail` so the backend can
    # distinguish 413/415/422 from a generic OCR crash.
    if isinstance(exc, StarletteHTTPException):
        return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
    # Never leak stack traces or internal details to a caller.
    return JSONResponse(
        status_code=500,
        content={"error": {"code": "INTERNAL_ERROR", "message": "Something went wrong processing this image."}},
    )


app.include_router(router, prefix="/api")
