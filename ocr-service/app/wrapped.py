"""
Reads Spotify Wrapped summary cards: a numbered "Top Songs" list that
has no artist names, usually next to a "Top Artists" list.

The artists are NOT paired with the songs by rank (song 1 is not
necessarily by artist 1). They are only passed on as hints, so the
backend can check whether one of them made a song with that title.
"""
import re

from app.engines.base_engine import OCRLine
from app.models import SongCandidate

SONGS_HEADER = re.compile(r"^(?:my |your )?top songs(?: (?:of )?\d{4})?$", re.IGNORECASE)
ARTISTS_HEADER = re.compile(r"^(?:my |your )?top artists(?: (?:of )?\d{4})?$", re.IGNORECASE)
OTHER_HEADER = re.compile(r"^(?:top genres?|top podcasts?|minutes listened|listening age)\b", re.IGNORECASE)
NUMBERED = re.compile(r"^(\d{1,3})[.)]?\s+(\S.*)$")

# Share of rows that must carry their own rank number. A list with an
# artist under each title has about half unnumbered rows; that layout is
# left to the normal parser.
MIN_NUMBERED_SHARE = 0.6
# A vertical jump this much bigger than the first row gap ends the list.
END_OF_LIST_GAP = 1.6


def _read_column(lines: list[OCRLine], header: OCRLine) -> list[tuple[str, OCRLine]]:
    """The ranked entries below `header`, with their rank numbers removed."""
    below = sorted(
        (
            line for line in lines
            if line.top > header.top + 0.5 * header.height
            and abs(line.left - header.left) <= 1.5 * header.height
        ),
        key=lambda line: line.top,
    )
    entries: list[tuple[str, OCRLine]] = []
    numbered = 0
    row_gap = None
    for line in below:
        text = line.text.strip()
        if SONGS_HEADER.match(text) or ARTISTS_HEADER.match(text) or OTHER_HEADER.match(text):
            break
        if entries:
            gap = line.center_y - entries[-1][1].center_y
            if row_gap is None:
                row_gap = gap
            elif gap > END_OF_LIST_GAP * row_gap:
                break
        match = NUMBERED.match(text)
        # Only strip the number this row should have, so a title such as
        # "99 Problems" keeps its own number.
        if match and int(match.group(1)) == len(entries) + 1:
            text = match.group(2).strip()
            numbered += 1
        entries.append((text, line))
    if not entries or numbered / len(entries) < MIN_NUMBERED_SHARE:
        return []
    return entries


def parse_wrapped(lines: list[OCRLine]) -> list[tuple[SongCandidate, OCRLine]] | None:
    """Song candidates of a Wrapped card, or None if this isn't one.
    `lines` must already be joined into visual rows."""
    header = next((line for line in lines if SONGS_HEADER.match(line.text.strip())), None)
    if header is None:
        return None
    songs = _read_column(lines, header)
    if len(songs) < 2:
        return None

    artists_header = next((line for line in lines if ARTISTS_HEADER.match(line.text.strip())), None)
    artists = _read_column(lines, artists_header) if artists_header else []
    hints = [name for name in (re.sub(r"[\W_]+$", "", text) for text, _ in artists) if name]

    return [
        (
            SongCandidate(
                title=title,
                artist=None,
                raw_text=line.text,
                confidence=line.confidence,
                artist_hints=hints,
                source="wrapped",
            ),
            line,
        )
        for title, line in songs
    ]
