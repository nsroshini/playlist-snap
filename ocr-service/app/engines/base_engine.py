"""
Abstract contract every OCR engine must satisfy. The rest of the
service (routes, parsing, preprocessing) only ever talks to this
interface, never to a specific library. Swapping EasyOCR for Tesseract,
PaddleOCR, or a cloud Vision API later means writing one new class
here and flipping the OCR_ENGINE setting - nothing else changes,
and the Node backend / React frontend are completely unaffected.
"""
from abc import ABC, abstractmethod


class OCRLine:
    """
    A single line of recognized text with its detection confidence and
    position. `left`/`top` are the bounding box's top-left corner in
    source-image pixel coordinates - kept so downstream parsing can
    tell columns apart (e.g. a title/artist pair on the left vs an
    album name or duration further right at a similar height), not
    just used for display. Default to 0.0 so engines/tests that don't
    provide position still work, just without column-awareness.
    """

    def __init__(
        self,
        text: str,
        confidence: float,
        left: float = 0.0,
        top: float = 0.0,
        right: float | None = None,
        height: float = 0.0,
    ):
        self.text = text
        self.confidence = confidence
        self.left = left
        self.top = top
        # `right`/`height` let the parser join pieces of one visual line
        # that the engine returned separately ("You" + "Belong" + "With Me").
        self.right = right if right is not None else left
        self.height = height

    @property
    def center_y(self) -> float:
        return self.top + self.height / 2


class BaseOCREngine(ABC):
    def warmup(self) -> None:
        """
        Optional hook to load models at process start so the first user
        upload does not pay cold-start latency. Default is a no-op.
        """
        return None

    def is_ready(self) -> bool:
        """True when warmup has finished and inference can run."""
        return True

    @abstractmethod
    def read_lines(self, image_bytes: bytes, timer=None) -> list[OCRLine]:
        """
        Runs OCR on raw image bytes and returns text lines in roughly
        top-to-bottom reading order, each with a 0-1 confidence score.

        `timer` is an optional RequestTimer for split stage logs.
        """
        raise NotImplementedError