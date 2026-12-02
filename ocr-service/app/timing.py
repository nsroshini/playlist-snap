"""
High-resolution, request-scoped timing collector for the OCR service.
Dev-only by design: nothing captured here is ever added to the JSON
response contract, so it can't affect any client of this API.
"""
import time
from contextlib import contextmanager

from app.config import settings


class RequestTimer:
    def __init__(self, label: str = "request"):
        self.label = label
        self.marks: list[tuple[str, float, str | None]] = []
        self._start = time.perf_counter()

    @contextmanager
    def stage(self, name: str, extra: str | None = None):
        t0 = time.perf_counter()
        try:
            yield
        finally:
            ms = (time.perf_counter() - t0) * 1000
            self.marks.append((name, ms, extra))

    def record(self, name: str, ms: float, extra: str | None = None):
        self.marks.append((name, ms, extra))

    def print_summary(self):
        if settings.environment == "production":
            return  # dev-only, by design

        total_ms = (time.perf_counter() - self._start) * 1000
        lines = [f"\n--- {self.label} timing (OCR service) ---"]
        for name, ms, extra in self.marks:
            pct = (ms / total_ms * 100) if total_ms > 0 else 0
            suffix = f" ({extra})" if extra else ""
            lines.append(f"  {name:<22} {ms:8.1f}ms  {pct:5.1f}%{suffix}")
        lines.append(f"  {'TOTAL':<22} {total_ms:8.1f}ms")
        print("\n".join(lines))
