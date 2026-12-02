"""
Turns raw OCR lines into song candidates. This is where Spotify chrome
(navigation, buttons, ads, icons-as-text) gets filtered out and where
the two most common Spotify list layouts are recognized:

  1. Two-line entries:   "Blinding Lights"
                           "The Weeknd"
  2. Single-line entries: "Blinding Lights - The Weeknd"
                           "Blinding Lights • The Weeknd"
"""
import re
from app.engines.base_engine import OCRLine
from app.models import SongCandidate
from app.wrapped import parse_wrapped

# Chrome that appears in Spotify's UI (both light and dark mode) and
# should never be treated as a song title or artist.
UI_NOISE = {
    "home", "search", "your library", "create playlist", "liked songs",
    "premium", "install app", "log in", "sign up", "play", "pause",
    "shuffle", "repeat", "queue", "now playing", "connect to a device",
    "downloaded", "following", "followers", "monthly listeners",
    "add to liked songs", "add to playlist", "more options",
    "explicit", "playlist", "album", "artist", "podcasts", "made for you",
    "new releases", "charts", "discover weekly", "release radar",
    "advertisement", "upgrade", "whats new", "what's new", "settings",
    "friend activity", "recommended", "recently played",
    "date added", "about the recording", "show all", "see all",
}

TIME_PATTERN = re.compile(r"^\d{1,2}:\d{2}$")  # e.g. "3:45" track duration
NUMERIC_ONLY = re.compile(r"^[\d\s.,:%-]+$")
# Text after " - " that is a version label, not an artist:
# "Hit 'Em Up - Single Version", "Hypnotize - 2014 Remaster".
VERSION_SUFFIX = re.compile(
    r"\b(remaster(ed)?|version|edit|live|mix|remix|mono|stereo|acoustic|instrumental|"
    r"from\b.*\b(soundtrack|motion picture|film|series)|deluxe|demo|bonus|explicit)\b",
    re.IGNORECASE,
)
SEPARATOR_PATTERN = re.compile(r"\s+[-–—•|]\s+")

MIN_LINE_LENGTH = 2
MIN_CONFIDENCE = 0.35  # below this, EasyOCR itself is unsure - drop it

# Max horizontal drift (source-image pixels) from the title/artist
# column for a line to still be considered part of it. Spotify list
# rows keep title and artist left-aligned in one column; other columns
# (album, date added, duration) sit well to the right of it. Lines
# outside this tolerance are dropped before pairing - see
# _filter_to_title_column() below for why.
COLUMN_ALIGNMENT_TOLERANCE_PX = 40

# How much larger than the typical title->artist vertical gap a gap
# has to be before two consecutive lines are treated as belonging to
# DIFFERENT rows rather than the same title/artist pair. See
# _same_row_gap_limit() below for why this matters.
ROW_GAP_MULTIPLIER = 1.6

# Max distance (in multiples of the title's own text height) from a
# title's top to its artist line's top. Measured on a real phone
# screenshot: title->artist 0.97-1.15, title->next title ~2.7.
MAX_ARTIST_OFFSET_IN_TITLE_HEIGHTS = 1.7

# Max horizontal gap (in text heights) between two pieces of the same
# visual line for them to be joined. Measured: real word gaps <= 0.4,
# cover-art text next to a title ~0.73.
MAX_WORD_GAP_IN_HEIGHTS = 0.6

# Startswith/contains patterns for UI chrome that varies in exact
# wording across Spotify surfaces/locales - an exact-match set (like
# UI_NOISE above) misses variants like "Add to this playlist" vs
# "Add to playlist". Checked as substrings, not exact matches. This
# matters far more than it looks: a single leaked noise line doesn't
# just become one bad candidate - because pairing below consumes the
# filtered lines two at a time, one leaked line shifts EVERY pairing
# after it by one line, corrupting the rest of the list. Row-gap
# detection (see ROW_GAP_MULTIPLIER) also guards against this, but
# catching known noise here first is cheaper and more precise.
UI_NOISE_SUBSTRINGS = (
    "add to ", "remove from ", "more options", "connect to a device",
    "based on what's in this", "based on whats in this", "find more",
)


# Spotify draws small icons before an artist name (download arrow,
# "E" explicit badge, "Lyrics"/"Video" chips). OCR reads them as a
# stray "0", "E", "@" or similar token glued to the front of the line.
LEADING_ICON_TOKENS = re.compile(r"^(?:[0OoEe@©®•·|]\s+)+")


# Badges after a title ("E" explicit, download/lyrics icons) that OCR
# reads as a stray "0", "E", "@"... at the end of the line.
TRAILING_ICON_TOKENS = re.compile(r"(?:\s+[0OoEe@©®•·|_])+\s*$")


def _strip_trailing_icons(text: str) -> str:
    stripped = TRAILING_ICON_TOKENS.sub("", text).strip()
    return stripped or text.strip()


def _strip_leading_icons(text: str) -> str:
    stripped = LEADING_ICON_TOKENS.sub("", text).strip()
    return stripped or text.strip()


def _merge_row_fragments(lines: list[OCRLine]) -> list[OCRLine]:
    """
    Joins pieces of one visual line that the OCR engine returned as
    separate boxes - e.g. "You" + "Belong" + "With Me", or
    "Bohemian Rhapsody" + "Remastered 2011" (the " - " between them is
    often lost). Without this, each piece becomes its own "line", and
    because title/artist pairing works on consecutive lines, one split
    title shifts every pairing after it.

    Two boxes are merged when their vertical centres line up (same text
    row) and the horizontal gap between them is small relative to the
    text height. Far-apart text on the same row (a duration or a heart
    icon at the right edge) stays separate.
    """
    if not lines or all(line.height <= 0 for line in lines):
        return lines  # engine gave no geometry - nothing safe to merge

    ordered = sorted(lines, key=lambda line: line.center_y)
    rows: list[list[OCRLine]] = []
    for line in ordered:
        if rows:
            row = rows[-1]
            row_center = sum(item.center_y for item in row) / len(row)
            tolerance = 0.5 * max(line.height, max(item.height for item in row))
            if abs(line.center_y - row_center) <= tolerance:
                row.append(line)
                continue
        rows.append([line])

    merged: list[OCRLine] = []
    for row in rows:
        row.sort(key=lambda line: line.left)
        current = row[0]
        for nxt in row[1:]:
            # Words of one line sit within ~0.4 text-heights of each other
            # (measured). Text printed on a cover thumbnail sits further
            # left of the title (~0.7+), so it isn't joined.
            max_gap = MAX_WORD_GAP_IN_HEIGHTS * max(current.height, nxt.height)
            if nxt.left - current.right <= max_gap:
                current = OCRLine(
                    text=f"{current.text} {nxt.text}",
                    confidence=min(current.confidence, nxt.confidence),
                    left=current.left,
                    top=min(current.top, nxt.top),
                    right=max(current.right, nxt.right),
                    height=max(current.top + current.height, nxt.top + nxt.height)
                    - min(current.top, nxt.top),
                )
            else:
                merged.append(current)
                current = nxt
        merged.append(current)

    merged.sort(key=lambda line: (line.top, line.left))
    return merged


def _filter_to_title_column(lines: list[OCRLine]) -> list[OCRLine]:
    """
    Drops any line that isn't in the title/artist column.

    Spotify's list rows never OCR anything to the left of title/artist
    (the row number, play icon, and album art thumbnail are images,
    not text), so the title/artist column is normally the leftmost
    text column - but picking the SINGLE leftmost line as the
    reference point is fragile: if just one misread/noise line (a
    stray icon, a garbled fragment) happens to sit further left than
    the real column, it hijacks the reference and wipes out nearly
    every real line as "off column".

    Instead, bucket lines by approximate `left` position and pick the
    bucket with the MOST lines - the real title/artist column reliably
    has the most entries (roughly two per song), so it wins even if a
    single outlier sits further left.
    """
    if not lines:
        return lines
    buckets: dict[int, list[OCRLine]] = {}
    for line in lines:
        bucket_key = round(line.left / COLUMN_ALIGNMENT_TOLERANCE_PX)
        buckets.setdefault(bucket_key, []).append(line)
    # Most populated bucket wins; ties go to the leftmost bucket.
    dominant_key = max(buckets, key=lambda k: (len(buckets[k]), -k))
    dominant_left = min(line.left for line in buckets[dominant_key])
    return [
        line for line in lines
        if abs(line.left - dominant_left) <= COLUMN_ALIGNMENT_TOLERANCE_PX
    ]


def _is_noise(text: str) -> bool:
    lowered = text.strip().lower()
    if len(lowered) < MIN_LINE_LENGTH:
        return True
    if lowered in UI_NOISE:
        return True
    if any(sub in lowered for sub in UI_NOISE_SUBSTRINGS):
        return True
    if TIME_PATTERN.match(lowered):
        return True
    if NUMERIC_ONLY.match(lowered):
        return True
    return False


def _clean_lines(lines: list[OCRLine]) -> list[OCRLine]:
    # Drop unreadable fragments BEFORE joining row pieces. Otherwise junk
    # read from a cover thumbnail or a badge ("Joioo", a stray "2") gets
    # glued onto a real title, and the joined line inherits the junk's
    # position or low confidence and is thrown away.
    readable = [line for line in lines if line.confidence >= MIN_CONFIDENCE]
    lines = _merge_row_fragments(readable)
    noise_filtered = [line for line in lines if not _is_noise(line.text)]
    return _filter_to_title_column(noise_filtered)


def _same_row_gap_limit(lines: list[OCRLine]) -> float | None:
    """
    Returns the largest vertical gap (between consecutive line tops)
    that still counts as "title, then its own artist".

    In a song list the gaps come in two sizes: small (title -> its
    artist) and larger (artist -> next song's title, which includes row
    padding). The limit is placed halfway between the two, using the
    lower and upper quartiles of all gaps as their typical sizes.

    The old version used the plain median, which broke whenever header
    lines (playlist name, owner, buttons) added extra large gaps: the
    median then landed on the between-songs gap, every line paired with
    the next one, and the whole list shifted by one song.
    """
    gaps = sorted(b.top - a.top for a, b in zip(lines, lines[1:]) if b.top > a.top)
    if not gaps:
        return None
    small = gaps[len(gaps) // 4]
    large = gaps[(3 * len(gaps)) // 4]
    if large <= small * 1.2:
        # No clear two-size pattern (e.g. every line is a single-line
        # "Title - Artist" entry); accept only gaps near the typical one.
        return small * ROW_GAP_MULTIPLIER
    return (small + large) / 2


def _looks_like_same_row(line: OCRLine, next_line: OCRLine, gap_limit: float | None) -> bool:
    """
    Decides whether `next_line` is really `line`'s artist (same row)
    rather than the next row's title.

    Without this check, pairing just grabs whatever's next in the
    list - so if even one stray line slips past noise filtering (a
    button label, a misread icon, etc.), every pairing after it shifts
    by one and the rest of the list corrupts. Checking the vertical
    gap makes a bad line an ORPHAN (title with artist=None) instead of
    stealing the next real title's pairing slot, so the rest of the
    list re-syncs on its own instead of cascading.
    """
    if gap_limit is None or gap_limit <= 0:
        return True  # no position data available - fall back to old behavior
    gap = next_line.top - line.top
    if gap <= 0:
        return True  # same line / no meaningful vertical order info
    if line.height > 0 and gap > MAX_ARTIST_OFFSET_IN_TITLE_HEIGHTS * line.height:
        # An artist line sits right under its title (~1 title-height
        # lower). The next song's title is ~2.5+ heights lower. This also
        # holds when artist lines are cut off entirely, where the
        # gap-statistics limit above can't tell the two apart.
        return False
    return gap <= gap_limit


def parse_song_candidates(lines: list[OCRLine]) -> list[SongCandidate]:
    return [candidate for candidate, _title in parse_song_candidates_with_lines(lines)]


def parse_song_candidates_with_lines(lines: list[OCRLine]) -> list[tuple[SongCandidate, OCRLine]]:
    """Same as parse_song_candidates, but also returns each candidate's
    title line so its position can be used (e.g. to find cover art)."""
    wrapped = parse_wrapped(
        _merge_row_fragments([line for line in lines if line.confidence >= MIN_CONFIDENCE])
    )
    if wrapped is not None:
        return wrapped

    cleaned = _clean_lines(lines)
    gap_limit = _same_row_gap_limit(cleaned)
    candidates: list[tuple[OCRLine, SongCandidate]] = []

    i = 0
    while i < len(cleaned):
        line = cleaned[i]

        # Two-line "Title" then "Artist" pattern (checked FIRST: Spotify
        # also uses " - " inside titles, e.g. "Hit 'Em Up - Single Version",
        # so a line with its own artist underneath must not be split).
        # This is the common Spotify track-row layout. `cleaned` has already been filtered down to
        # the title/artist column (see _filter_to_title_column). Also
        # require the next line to actually be close enough vertically
        # to be THIS row's artist (see _looks_like_same_row) rather
        # than assuming whatever's next always belongs together.
        # If BOTH lines are "X - Y" lines, this is a single-line list
        # ("Title - Artist" per row), not a title with its artist below.
        both_single_line = (
            i + 1 < len(cleaned)
            and SEPARATOR_PATTERN.search(line.text)
            and SEPARATOR_PATTERN.search(cleaned[i + 1].text)
        )
        if (
            i + 1 < len(cleaned)
            and not both_single_line
            and _looks_like_same_row(line, cleaned[i + 1], gap_limit)
        ):
            next_line = cleaned[i + 1]
            candidates.append((line, SongCandidate(
                title=_strip_trailing_icons(line.text),
                artist=_strip_trailing_icons(_strip_leading_icons(next_line.text)),
                raw_text=f"{line.text} / {next_line.text}",
                confidence=min(line.confidence, next_line.confidence),
            )))
            i += 2
            continue

        # Otherwise, single-line "Title - Artist" / "Title • Artist" pattern.
        if SEPARATOR_PATTERN.search(line.text):
            parts = SEPARATOR_PATTERN.split(line.text, maxsplit=1)
            if (
                len(parts) == 2
                and parts[0].strip()
                and parts[1].strip()
                and not VERSION_SUFFIX.search(parts[1])
            ):
                candidates.append((line, SongCandidate(
                    title=parts[0].strip(),
                    artist=parts[1].strip(),
                    raw_text=line.text,
                    confidence=line.confidence,
                )))
                i += 1
                continue

        # Trailing single line, or the next line belongs to a
        # different row - keep the title, leave artist unset rather
        # than guessing.
        candidates.append((line, SongCandidate(
            title=_strip_trailing_icons(line.text),
            artist=None,
            raw_text=line.text,
            confidence=line.confidence,
        )))
        i += 1

    return _drop_repeats([(candidate, title) for title, candidate in candidates])


def _norm(text: str | None) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (text or "").lower()).strip()


def _drop_repeats(pairs: list[tuple[SongCandidate, OCRLine]]) -> list[tuple[SongCandidate, OCRLine]]:
    """
    Drops a song that repeats an earlier one with the same title when the
    repeat has no artist or the same artist. On phones this is almost
    always the "now playing" bar at the bottom of the screen showing a
    song that is also in the list.
    """
    seen: dict[str, set[str]] = {}
    kept = []
    for candidate, title_line in pairs:
        key = _norm(candidate.title)
        artist = _norm(candidate.artist)
        if key in seen and (not artist or artist in seen[key]):
            continue
        seen.setdefault(key, set()).add(artist)
        kept.append((candidate, title_line))
    return kept