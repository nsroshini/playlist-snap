"""
Centralized, validated settings for the OCR service. Everything that
varies between environments (dev/staging/prod) is read here and
nowhere else, so swapping deployments never means hunting through
the codebase for hardcoded values.
"""
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    host: str = "0.0.0.0"
    port: int = 8000

    allowed_origins: str = "http://localhost:4000"

    ocr_engine: str = "easyocr"
    ocr_languages: str = "en"
    ocr_gpu: bool = False

    max_upload_mb: int = 20

    # Dev-only timing logs are printed unless this is "production".
    environment: str = "development"

    # Longest edge (px) an image is downscaled to before OCR runs.
    # Lower = faster OCR (CNN-based text detection cost scales with
    # pixel count) at some risk to legibility of very small text;
    # higher = safer for legibility but slower. 1600px comfortably
    # covers the actual text height of every standard phone/desktop
    # screenshot resolution while cutting the pixel count (and thus
    # OCR + preprocessing cost) dramatically versus the previous
    # 4000px cap. See docs/performance.md for the measured preprocessing
    # impact; validate against your own accuracy requirements before
    # lowering further.
    ocr_max_dimension: int = 1600

    # Documented here for operators; EasyOCR reads OCR_TORCH_THREADS from
    # the environment before importing torch (see easyocr_engine.py).
    ocr_torch_threads: int = 4

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    @property
    def allowed_origins_list(self) -> list[str]:
        return [o.strip() for o in self.allowed_origins.split(",") if o.strip()]

    @property
    def ocr_languages_list(self) -> list[str]:
        return [lang.strip() for lang in self.ocr_languages.split(",") if lang.strip()]


settings = Settings()
