"""Pydantic schemas for the OCR service's request/response contracts."""
from pydantic import BaseModel, Field


class SongCandidate(BaseModel):
    """A single detected song, before it's ever matched against Spotify."""

    title: str = Field(..., description="Best-guess song title extracted from the image")
    artist: str | None = Field(None, description="Best-guess artist name, if separable from the title")
    raw_text: str = Field(..., description="The original OCR line(s) this candidate was derived from")
    confidence: float = Field(..., ge=0, le=1, description="OCR engine's own confidence for this line")
    art_signature: list[int] | None = Field(
        None,
        description="8x8 RGB colour fingerprint (192 values) of the cover thumbnail next to the "
        "title, if one was found. Used to confirm a song when its artist is missing.",
    )
    artist_hints: list[str] = Field(
        default_factory=list,
        description="Artists shown elsewhere in the image (Wrapped's Top Artists). Any of them, "
        "or none, may be this song's artist.",
    )
    source: str | None = Field(None, description='"wrapped" for a Spotify Wrapped Top Songs list')


class ExtractResponse(BaseModel):
    candidates: list[SongCandidate]
    engine: str


class ErrorResponse(BaseModel):
    error: dict
