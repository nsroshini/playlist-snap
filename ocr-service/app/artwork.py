"""
Finds the small cover-art thumbnail to the left of each song title and
reduces it to a tiny colour fingerprint (8x8 RGB = 192 numbers).

Why: when a song's artist line is cut off or unreadable, the title alone
is ambiguous ("Stay", "Diamonds"...). The backend can then compare this
fingerprint with the covers of Spotify's title-search results to tell
which song it really is.

Privacy: the screenshot is only read in memory. The 8x8 fingerprint is
far too small to show anything recognisable; it is returned in the
response and never stored. Header text (playlist name, owner, buttons)
has no thumbnail next to it, so it gets no fingerprint - which also
stops it from being "confirmed" as a song.
"""
import io

import numpy as np
from PIL import Image

from app.engines.base_engine import OCRLine
from app.models import SongCandidate

SIGNATURE_SIZE = 8
# Trim this fraction from each edge of the detected thumbnail before
# fingerprinting, to ignore borders/rounded corners. The backend trims
# Spotify covers by the same fraction so both sides compare like for like.
INSET_FRACTION = 0.08
# A pixel is "not background" if any colour channel differs from the
# list background by more than this. Kept low so dark covers on a black
# background (common in dark mode) still register.
BACKGROUND_TOLERANCE = 16
# A column / row counts as part of a cover when at least this fraction of
# its pixels is not background.
COVERAGE = 0.3
# Columns this far apart (px) still count as one cover column.
MAX_COLUMN_GAP = 8
MIN_SIDE_PX = 20
# Minimum share of non-background pixels for a square to count as a cover.
MIN_CONTENT = 0.05
# A detected vertical run is trusted as the cover itself when its length
# is within this fraction of the cover column's width (covers are square).
SIDE_TOLERANCE = 0.2


def _runs(active: np.ndarray) -> list[tuple[int, int]]:
    """[start, end) spans of consecutive True values."""
    spans, start = [], None
    for i, on in enumerate(active):
        if on and start is None:
            start = i
        elif not on and start is not None:
            spans.append((start, i))
            start = None
    if start is not None:
        spans.append((start, len(active)))
    return spans


class _Layout:
    """Cover column shared by every row of the list."""

    def __init__(self, x0: int, x1: int, background: np.ndarray, offset: float | None):
        self.x0, self.x1 = x0, x1
        self.side = x1 - x0
        self.background = background
        self.offset = offset  # typical (cover centre - title top), px


def _busy(rgb: np.ndarray, background: np.ndarray) -> np.ndarray:
    return np.abs(rgb.astype(np.int16) - background).max(axis=2) > BACKGROUND_TOLERANCE


def _find_layout(rgb: np.ndarray, titles: list[OCRLine]) -> _Layout | None:
    """
    Finds the column the cover thumbnails sit in, using all song rows at
    once. Checking every row separately fails on dark covers against a
    black background; across the whole list the column stands out clearly.
    """
    h_img = rgb.shape[0]
    text_h = float(np.median([t.height for t in titles]))
    x_end = int(min(t.left for t in titles) - 0.15 * text_h)
    if x_end < MIN_SIDE_PX:
        return None
    y0 = max(0, int(min(t.top for t in titles) - text_h))
    y1 = min(h_img, int(max(t.top for t in titles) + 3 * text_h))

    # Background: the strip just left of the title text.
    strip = rgb[y0:y1, max(0, x_end - 4):x_end].reshape(-1, 3)
    background = np.median(strip, axis=0)
    busy = _busy(rgb[y0:y1, 0:x_end], background)

    # Relative threshold: how much of a column is covered depends on how
    # many rows the list spans, so compare columns with the strongest one.
    col_share = busy.mean(axis=0)
    col_active = col_share > max(0.08, 0.3 * col_share.max())
    spans = _runs(col_active)
    if not spans:
        return None
    # Join pieces separated by small gaps (a cover with a dark vertical
    # band can split the column), then take the widest group; ties go
    # to the group nearest the titles.
    groups = [list(spans[0])]
    for start, end in spans[1:]:
        if start - groups[-1][1] <= MAX_COLUMN_GAP:
            groups[-1][1] = end
        else:
            groups.append([start, end])
    x0, x1 = max(groups, key=lambda g: (g[1] - g[0], g[1]))
    if x1 - x0 < MIN_SIDE_PX or x1 - x0 > 6 * text_h:
        return None

    layout = _Layout(x0, x1, background, None)
    # Typical vertical offset, from rows whose cover was cleanly detected.
    offsets = []
    for title in titles:
        run = _cover_run(rgb, layout, title)
        if run and abs((run[1] - run[0]) - layout.side) <= SIDE_TOLERANCE * layout.side:
            offsets.append((run[0] + run[1]) / 2 - title.top)
    layout.offset = float(np.median(offsets)) if offsets else None
    return layout


def _cover_run(rgb: np.ndarray, layout: _Layout, title: OCRLine) -> tuple[int, int] | None:
    """Vertical span of busy rows in the cover column around `title`."""
    h_img = rgb.shape[0]
    y0 = max(0, int(title.top - layout.side))
    y1 = min(h_img, int(title.top + 1.5 * layout.side))
    busy = _busy(rgb[y0:y1, layout.x0:layout.x1], layout.background)
    spans = _runs(busy.mean(axis=1) > COVERAGE)
    if not spans:
        return None
    # The run overlapping the title's line (or nearest to it).
    target = title.center_y - y0
    start, end = min(spans, key=lambda sp: 0 if sp[0] <= target < sp[1] else min(abs(sp[0] - target), abs(sp[1] - target)))
    if start > target + layout.side or end < target - layout.side:
        return None
    return y0 + start, y0 + end


def _find_thumbnail(rgb: np.ndarray, title: OCRLine, layout: _Layout | None = None) -> tuple[int, int, int, int] | None:
    """Returns (x0, y0, x1, y1) of the cover thumbnail for `title`, or None."""
    if layout is None:
        layout = _find_layout(rgb, [title])
        if layout is None:
            return None
    h_img = rgb.shape[0]
    side = layout.side
    run = _cover_run(rgb, layout, title)
    if run is not None and (run[0] <= 0 or run[1] >= h_img):
        return None  # cover cut off at the screen edge - can't compare it
    if run is not None and abs((run[1] - run[0]) - side) <= SIDE_TOLERANCE * side:
        top = run[0]
    elif run is None and layout.offset is None:
        return None
    else:
        # Dark edges blend into a dark background (run too short) or the
        # cover touches its neighbour (run too long). Place a square of the
        # column's width at the row's typical offset instead.
        offset = layout.offset if layout.offset is not None else title.height
        top = int(round(title.top + offset - side / 2))
    bottom = top + side
    if top < 0 or bottom > h_img:
        return None  # cover cut off at the screen edge - can't compare it
    # Must contain something. Near-black covers on a black background
    # (very common in dark mode) only differ in a small part, so the bar
    # is low; a completely empty square is rejected.
    if _busy(rgb[top:bottom, layout.x0:layout.x1], layout.background).mean() < MIN_CONTENT:
        return None
    return layout.x0, top, layout.x1, bottom


def signature_from_image(image: Image.Image) -> list[int]:
    """8x8 RGB area-average of the image after trimming its edges."""
    w, h = image.size
    dx, dy = int(w * INSET_FRACTION), int(h * INSET_FRACTION)
    inner = image.crop((dx, dy, w - dx, h - dy))
    small = inner.resize((SIGNATURE_SIZE, SIGNATURE_SIZE), Image.Resampling.BOX)
    return [int(v) for v in np.asarray(small.convert("RGB"), dtype=np.uint8).reshape(-1)]


def attach_art_signatures(image_bytes: bytes, pairs: list[tuple[SongCandidate, OCRLine]]) -> int:
    """Sets `art_signature` on every candidate whose row has a cover
    thumbnail. Returns how many were found."""
    titled = [(c, t) for c, t in pairs if t.height > 0]
    if not titled:
        return 0
    image = Image.open(io.BytesIO(image_bytes)).convert("RGB")
    rgb = np.asarray(image)
    # Rows with an artist are certainly songs; use them to find the layout
    # so header lines (playlist name, owner) don't skew it.
    song_rows = [t for c, t in titled if c.artist] or [t for _c, t in titled]
    layout = _find_layout(rgb, song_rows)
    if layout is None:
        return 0
    found = 0
    for candidate, title_line in titled:
        box = _find_thumbnail(rgb, title_line, layout)
        if box is None:
            continue
        candidate.art_signature = signature_from_image(image.crop(box))
        found += 1
    return found
