"""
Factory that resolves the configured OCR_ENGINE setting to a concrete
BaseOCREngine implementation. Routes depend on get_engine(), never on
a specific class - this is the single switch point for swapping engines.
"""
from app.config import settings
from app.engines.base_engine import BaseOCREngine
from app.engines.easyocr_engine import EasyOCREngine

_engine_instance: BaseOCREngine | None = None


def get_engine() -> BaseOCREngine:
    global _engine_instance
    if _engine_instance is not None:
        return _engine_instance

    if settings.ocr_engine == "easyocr":
        _engine_instance = EasyOCREngine()
    else:
        raise ValueError(f"Unknown OCR_ENGINE '{settings.ocr_engine}'")

    return _engine_instance
