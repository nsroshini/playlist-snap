const env = require('../config/env');
const spotifyService = require('./spotifyService');
const artworkService = require('./artworkService');
const { mapWithConcurrency } = require('../utils/concurrencyPool');

/**
 * Dev-only, per-candidate match diagnostics. Never runs in production
 * and never logs anything Spotify-credential-related (no tokens, no
 * secrets) - just the candidate/track text and scores needed to see
 * exactly why a song did or didn't match.
 */
function logMatchDebug(candidate, results, best, bestScore, accepted) {
  if (env.nodeEnv === 'production') return;
  const titleScore = best ? titleSimilarity(candidate.title, best.name) : 0;
  const bestArtists = best ? (best.artists || []).map((a) => a.name).join(', ') : null;
  const artistScore = best && candidate.artist ? artistSimilarity(candidate.artist, best.artists || []) : titleScore;
  // eslint-disable-next-line no-console
  console.log(
    [
      '--- PlaylistSnap Match Debug ---',
      `Candidate title:    ${candidate.title}`,
      `Candidate artist:   ${candidate.artist || '(none)'}`,
      `Spotify results:    ${results.length}`,
      `Best Spotify match: ${best ? best.name : '(none)'}`,
      `Spotify artist:     ${bestArtists || '(none)'}`,
      `Title similarity:   ${titleScore.toFixed(3)}`,
      `Artist similarity:  ${artistScore.toFixed(3)}`,
      `Final confidence:   ${bestScore.toFixed(3)}`,
      `Threshold:          ${env.matchConfidenceThreshold}`,
      `Accepted:           ${accepted}`,
      '---------------------------------',
    ].join('\n')
  );
}

/** Lowercases, strips punctuation, and collapses whitespace for comparison. */
function normalize(str) {
  return (str || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    // "(feat. X)" - also when the screenshot cut the title off before ")".
    .replace(/\((feat|ft|with)\b[^)]*(\)|$)/g, '')
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Classic edit-distance based similarity, normalized to 0-1. */
function similarity(a, b) {
  const s1 = normalize(a);
  const s2 = normalize(b);
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;

  const costs = [];
  for (let i = 0; i <= s1.length; i += 1) {
    let lastValue = i;
    for (let j = 0; j <= s2.length; j += 1) {
      if (i === 0) {
        costs[j] = j;
      } else if (j > 0) {
        let newValue = costs[j - 1];
        if (s1.charAt(i - 1) !== s2.charAt(j - 1)) {
          newValue = Math.min(newValue, lastValue, costs[j]) + 1;
        }
        costs[j - 1] = lastValue;
        lastValue = newValue;
      }
    }
    if (i > 0) costs[s2.length] = lastValue;
  }
  const distance = costs[s2.length];
  const maxLen = Math.max(s1.length, s2.length);
  return maxLen === 0 ? 1 : 1 - distance / maxLen;
}

// "..." / "…", or what OCR often makes of it ("_", "__").
const ELLIPSIS = /\s*(\.{2,}|…|_+)\s*$/;

/**
 * True when the screenshot cut the text off: it ends with an ellipsis,
 * or a bracket was opened and never closed ("Song (feat. Lana Del R").
 */
function isTruncated(str) {
  const s = str || '';
  return ELLIPSIS.test(s) || (s.match(/\(/g) || []).length > (s.match(/\)/g) || []).length;
}

function stripEllipsis(str) {
  return (str || '').replace(ELLIPSIS, '');
}

/**
 * Removes version/edition decorations Spotify appends to track names
 * but that never appear in a playlist UI's own title text, e.g.
 * "Song - Remastered 2011", "Song (with X)", "Song [Live]".
 */
function stripVersion(str) {
  return (str || '')
    .replace(/\s+-\s+.*$/, '')
    .replace(/\s*\((feat|ft|with)\b[^)]*(\)|$)/gi, '')
    .replace(/\s*\[[^\]]*\]/g, '')
    .trim();
}

// Version words OCR leaves at the end of a title once the " - " before
// them is lost: "Bohemian Rhapsody Remastered 2011", "Hypnotize 2014 Remaster".
const TRAILING_VERSION = /\s*-?\s*(?:(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?(?:\s+version)?|single version|radio edit|album version|mono|stereo)\s*$/i;

function stripTrailingVersion(str) {
  return (str || '').replace(TRAILING_VERSION, '').trim() || str;
}

/**
 * Title similarity that tolerates (a) Spotify version suffixes and
 * (b) titles truncated with an ellipsis in the screenshot. For a
 * truncated title only the visible prefix is compared, and it must be
 * long enough (>= 6 chars) that a prefix hit is meaningful.
 */
function titleSimilarity(detected, trackName) {
  const truncated = isTruncated(detected);
  const raw = stripEllipsis(detected);
  let best = similarity(raw, trackName);
  // Compare base titles only with base titles, so "Song Remastered 2011"
  // still matches "Song - Remastered 2011" but not "Song / Other Song - Live".
  const det = stripTrailingVersion(stripVersion(raw));
  for (const name of [stripVersion(trackName)]) {
    best = Math.max(best, similarity(det, name));
    if (truncated) {
      const nd = normalize(det);
      const nn = normalize(name);
      if (nd.length >= 6) best = Math.max(best, similarity(nd, nn.slice(0, nd.length)));
    }
  }
  return best;
}

/**
 * Artist similarity that compares each detected artist against each
 * Spotify artist individually, so "Ed Sheeran" isn't penalised just
 * because the track also credits Justin Bieber. Every detected artist
 * must be found among the track's artists for a high score.
 */
function artistSimilarity(detected, trackArtists) {
  const names = trackArtists.map((a) => a.name);
  if (names.length === 0) return 0;
  const truncated = isTruncated(detected);
  let parts = stripEllipsis(detected)
    .split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\band\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean);
  // A truncated list's last name is partial - don't score it.
  if (truncated && parts.length > 1) parts = parts.slice(0, -1);
  if (parts.length === 0) return 0;

  const perPart = parts.map((part) => Math.max(...names.map((n) => similarity(part, n))));
  const average = perPart.reduce((a, b) => a + b, 0) / perPart.length;
  const whole = similarity(stripEllipsis(detected), names.join(', '));
  return Math.max(average, whole);
}

/**
 * Scores a Spotify track result against an OCR candidate using both
 * title and artist similarity, weighted toward the title since OCR is
 * generally more reliable on the larger, bolder track title text.
 */
// When the screenshot shows an artist, it must at least roughly agree
// with the Spotify track's artist. Without this gate an exact title
// alone (0.65) plus a little artist noise clears the threshold, so a
// different song that merely shares the title would be accepted.
const MIN_ARTIST_SCORE = 0.5;
// Likewise the title must match well on its own: a perfect artist score
// must not carry a different song by the same artist over the threshold.
const MIN_TITLE_SCORE = 0.75;

function scoreTrack(candidate, track) {
  const titleScore = titleSimilarity(candidate.title, track.name);
  const artistScore = candidate.artist
    ? artistSimilarity(candidate.artist, track.artists || [])
    : titleScore;
  const score = titleScore * 0.65 + artistScore * 0.35;
  // No artist means nothing can confirm the title. In practice these
  // are album names, playlist headers or section labels the parser
  // couldn't pair, and an exact title hit on them adds a song that
  // isn't in the screenshot. Report them as unmatched instead.
  if (!candidate.artist) {
    return Math.min(score, env.matchConfidenceThreshold - 0.01);
  }
  if (artistScore < MIN_ARTIST_SCORE || titleScore < MIN_TITLE_SCORE) {
    // Keep it visible as a (low) best guess, but never above threshold.
    return Math.min(score, env.matchConfidenceThreshold - 0.01);
  }
  return score;
}

/**
 * Runs a single candidate through Spotify search + scoring and returns
 * either a `matched` or `unmatched` result shape. Pulled out of
 * matchSongs() so it can be reused for both cache hits and misses.
 */
function evaluateSearchResults(candidate, results) {
  let best = null;
  let bestScore = 0;
  for (const track of results) {
    const score = scoreTrack(candidate, track);
    if (score > bestScore) {
      bestScore = score;
      best = track;
    }
  }

  const accepted = Boolean(best && bestScore >= env.matchConfidenceThreshold);
  logMatchDebug(candidate, results, best, bestScore, accepted);

  if (accepted) {
    return {
      type: 'matched',
      value: {
        detectedTitle: candidate.title,
        detectedArtist: candidate.artist,
        spotifyId: best.id,
        uri: best.uri,
        title: best.name,
        artist: (best.artists || []).map((a) => a.name).join(', '),
        albumArt: best.album?.images?.[0]?.url || null,
        confidence: Number(bestScore.toFixed(3)),
      },
    };
  }

  // Not confident enough to add automatically - but still offer the
  // closest track as a suggestion the user can tick themselves. Ranked by
  // the plain score (without the safety caps), since the user decides.
  let suggestion = null;
  let suggestionScore = 0;
  for (const track of results) {
    const score = rawScore(candidate, track);
    if (score > suggestionScore) {
      suggestionScore = score;
      suggestion = track;
    }
  }

  return {
    type: 'unmatched',
    value: {
      detectedTitle: candidate.title,
      detectedArtist: candidate.artist,
      bestGuessConfidence: best ? Number(bestScore.toFixed(3)) : 0,
      suggestion:
        suggestion && suggestionScore >= SUGGESTION_MIN_SCORE
          ? toSuggestion(suggestion, suggestionScore, 'text')
          : null,
    },
  };
}

// Below this the "closest" track is just noise and isn't shown at all.
const SUGGESTION_MIN_SCORE = 0.5;

/** Title/artist score without the acceptance safety caps. */
function rawScore(candidate, track) {
  const titleScore = titleSimilarity(candidate.title, track.name);
  const artistScore = candidate.artist
    ? artistSimilarity(candidate.artist, track.artists || [])
    : titleScore;
  return titleScore * 0.65 + artistScore * 0.35;
}

function toSuggestion(track, score, basis) {
  return {
    spotifyId: track.id,
    uri: track.uri,
    title: track.name,
    artist: (track.artists || []).map((a) => a.name).join(', '),
    albumArt: track.album?.images?.[0]?.url || null,
    confidence: Number(score.toFixed(3)),
    basis, // 'text' | 'artwork' | 'topArtist' | 'title' - what the suggestion is based on
  };
}

/**
 * For each OCR candidate: search Spotify, score every result, and keep
 * the best one only if it clears the confidence threshold. Anything
 * below the threshold is skipped rather than guessed - the product
 * must never knowingly add a wrong song to a playlist.
 *
 * Two performance measures, both evidence-based (see docs/performance.md):
 *
 *  1. Request-level de-dup cache - screenshots frequently contain the
 *     same track more than once (repeats in a "Discover Weekly" style
 *     list, a song appearing in multiple sections, etc). Without this,
 *     each repeat pays for its own Spotify network round trip even
 *     though the search query is identical. With it, only the first
 *     occurrence of a given (title, artist) pair ever hits the network.
 *
 *  2. Bounded concurrency instead of unlimited Promise.all - measured
 *     to be marginally slower in the best case against a non-rate-limited
 *     mock, but avoids bursting 30-50+ simultaneous requests at Spotify's
 *     real, rate-limited API, where a single 429 costs far more (a
 *     mandatory Retry-After wait) than the pool ever costs.
 *
 * `timer`, if provided, is the dev-only request timer from
 * utils/timing.js - used to log individual Spotify search latency.
 */
/**
 * Search queries tried in order, strictest first. A later query only
 * runs if the earlier ones produced no result above the threshold, so
 * the common case still costs one Spotify request. The fallbacks catch
 * OCR slips that make Spotify's strict field filters return nothing
 * (e.g. one wrong letter in the artist name).
 */
function buildQueries(candidate) {
  const title = stripTrailingVersion(stripEllipsis(candidate.title));
  const artist = candidate.artist ? stripEllipsis(candidate.artist) : null;
  const queries = [];
  if (artist) {
    queries.push(`track:${title} artist:${artist}`);
    queries.push(`${title} ${artist}`);
  }
  queries.push(title);
  return queries;
}

// Cover-art confirmation (used only when title + artist matching failed,
// e.g. the artist line was cut off). Calibrated on a real screenshot:
// correct covers scored 0.83-0.98, the best wrong cover 0.62.
const ART_MATCH_THRESHOLD = 0.75;
// Without a usable artist, the title has to match almost exactly.
const ART_MIN_TITLE_SCORE = 0.9;
const ART_MAX_TRACKS_COMPARED = 12;
// Covers at or above this are shown as a suggestion (user decides),
// even when below ART_MATCH_THRESHOLD.
const ART_SUGGESTION_MIN = 0.5;

function primaryArtist(track) {
  return normalize(track.artists?.[0]?.name || '');
}

/**
 * Title-only search, confirmed by comparing the screenshot's cover
 * thumbnail with each result's Spotify cover. Returns a `matched`
 * evaluation or null.
 */
async function matchByArtwork(candidate, alreadySeen, timer) {
  const signature = candidate.art_signature;
  if (!Array.isArray(signature) || signature.length === 0) return { match: null, suggestion: null };

  const title = stripTrailingVersion(stripEllipsis(candidate.title));
  const done = timer?.start(`artworkSearch: "${title}"`);
  const pages = await Promise.all([
    spotifyService.searchTracksByQuery(title, 10, 0),
    spotifyService.searchTracksByQuery(title, 10, 10),
  ]);
  const pool = new Map(alreadySeen);
  for (const track of pages.flat()) if (track?.id) pool.set(track.id, track);

  const titled = [...pool.values()]
    .map((track) => ({ track, titleScore: titleSimilarity(candidate.title, track.name) }))
    .filter((t) => t.titleScore >= ART_MIN_TITLE_SCORE)
    .slice(0, ART_MAX_TRACKS_COMPARED);

  const scored = await Promise.all(
    titled.map(async (t) => ({
      ...t,
      artScore: artworkService.compareSignatures(
        signature,
        await artworkService.coverSignature(t.track)
      ),
    }))
  );
  done?.();

  const passing = scored
    .filter((t) => t.artScore >= ART_MATCH_THRESHOLD)
    .sort((a, b) => b.artScore - a.artScore || (b.track.popularity || 0) - (a.track.popularity || 0));

  if (env.nodeEnv !== 'production') {
    // eslint-disable-next-line no-console
    console.log(
      `--- Artwork match: "${candidate.title}" -> ` +
        (scored.length === 0
          ? 'no title matches to compare'
          : scored
              .sort((a, b) => b.artScore - a.artScore)
              .slice(0, 3)
              .map((t) => `${t.artScore.toFixed(2)} ${t.track.name} / ${t.track.artists?.[0]?.name}`)
              .join(' | '))
    );
  }

  // Closest cover, offered to the user if nothing is confident enough.
  const top = [...scored].sort((a, b) => b.artScore - a.artScore)[0];
  const suggestion =
    top && top.artScore >= ART_SUGGESTION_MIN
      ? toSuggestion(top.track, top.titleScore * 0.65 + top.artScore * 0.35, 'artwork')
      : null;

  if (passing.length === 0) return { match: null, suggestion };
  // Two different artists' covers both look right: ambiguous, don't guess.
  if (new Set(passing.map((t) => primaryArtist(t.track))).size > 1) {
    return { match: null, suggestion };
  }

  const best = passing[0];
  const confidence = best.titleScore * 0.65 + best.artScore * 0.35;
  return { suggestion: null, match: {
    type: 'matched',
    value: {
      detectedTitle: candidate.title,
      detectedArtist: candidate.artist,
      spotifyId: best.track.id,
      uri: best.track.uri,
      title: best.track.name,
      artist: (best.track.artists || []).map((a) => a.name).join(', '),
      albumArt: best.track.album?.images?.[0]?.url || null,
      confidence: Number(confidence.toFixed(3)),
      matchedBy: 'artwork',
    },
  } };
}

/**
 * ---- Spotify Wrapped "Top Songs" ----
 * These lists show no artists. The only extra evidence is the card's
 * "Top Artists" list (`artist_hints`), where any artist may have made any
 * of the songs, or none of them. So:
 *  - exactly one listed artist has a song with exactly this title, and no
 *    other listed artist has a longer title starting with it: match;
 *  - anything else: up to WRAPPED_MAX_OPTIONS choices for the user.
 * The "longer title" check matters because OCR can drop the "..." of a
 * cut-off title, which makes "Here We Go..." look like a full title.
 */
const WRAPPED_MAX_HINTS = 5;
const WRAPPED_MAX_OPTIONS = 5;
const WRAPPED_HINT_SIMILARITY = 0.85;
const WRAPPED_MIN_HINT_PREFIX = 8;

/** The hint naming one of the track's artists, or null. */
function matchingHint(track, hints) {
  const names = (track.artists || []).map((a) => a.name);
  return (
    hints.find((hint) => {
      const h = normalize(hint);
      return names.some(
        (name) =>
          similarity(hint, name) >= WRAPPED_HINT_SIMILARITY ||
          // The card cuts long artist names off ("Tyler, The Cre").
          (h.length >= WRAPPED_MIN_HINT_PREFIX && normalize(name).startsWith(h))
      );
    }) || null
  );
}

/** 'exact', 'prefix' (the track's title continues after ours) or null. */
function wrappedTitleMatch(detected, trackName) {
  const title = normalize(stripEllipsis(detected));
  const name = normalize(stripTrailingVersion(stripVersion(trackName)));
  if (!title || !name) return null;
  if (name === title) return isTruncated(detected) ? 'prefix' : 'exact';
  return name.startsWith(isTruncated(detected) ? title : `${title} `) ? 'prefix' : null;
}

async function findWrappedMatch(candidate, timer) {
  const hints = (candidate.artist_hints || []).slice(0, WRAPPED_MAX_HINTS);
  const title = stripEllipsis(candidate.title);
  const pool = new Map();
  for (const q of [title, ...hints.map((hint) => `${title} ${hint}`)]) {
    const done = timer?.start(`spotifySearch: "${q}"`);
    // eslint-disable-next-line no-await-in-loop
    const results = await spotifyService.searchTracksByQuery(q);
    done?.();
    for (const track of results) if (track?.id && !pool.has(track.id)) pool.set(track.id, track);
  }

  const options = [...pool.values()]
    .map((track) => ({
      track,
      titleMatch: wrappedTitleMatch(candidate.title, track.name),
      hint: matchingHint(track, hints),
    }))
    .filter((o) => o.titleMatch);

  const rank = (o) => (o.hint ? 2 : 0) + (o.titleMatch === 'exact' ? 1 : 0);
  // Stable sort: equal ranks keep Spotify's own relevance order.
  options.sort((a, b) => rank(b) - rank(a));
  // One entry per song: singles and albums repeat the same recording.
  const seenSongs = new Set();
  const unique = options.filter((o) => {
    const key = `${normalize(stripVersion(o.track.name))}|${primaryArtist(o.track)}`;
    if (seenSongs.has(key)) return false;
    seenSongs.add(key);
    return true;
  });

  const hinted = unique.filter((o) => o.hint);
  const exact = hinted.filter((o) => o.titleMatch === 'exact');
  const ambiguous =
    exact.length !== 1 || hinted.some((o) => o.titleMatch === 'prefix' && o.hint !== exact[0].hint);
  const describe = (o) =>
    toSuggestion(o.track, o.hint && o.titleMatch === 'exact' ? 0.9 : 0.5, o.hint ? 'topArtist' : 'title');

  if (env.nodeEnv !== 'production') {
    // eslint-disable-next-line no-console
    console.log(
      `--- Wrapped: "${candidate.title}" -> ${ambiguous ? 'user decides' : 'matched'}: ` +
        unique
          .slice(0, WRAPPED_MAX_OPTIONS)
          .map((o) => `${o.track.name} / ${o.track.artists?.[0]?.name} [${o.titleMatch}${o.hint ? ', top artist' : ''}]`)
          .join(' | ')
    );
  }

  if (!ambiguous) {
    const { basis, ...track } = describe(exact[0]);
    return {
      type: 'matched',
      value: {
        detectedTitle: candidate.title,
        detectedArtist: candidate.artist,
        ...track,
        matchedBy: 'topArtist',
      },
    };
  }

  const [suggestion = null, ...alternatives] = unique.slice(0, WRAPPED_MAX_OPTIONS).map(describe);
  return {
    type: 'unmatched',
    value: {
      detectedTitle: candidate.title,
      detectedArtist: candidate.artist,
      bestGuessConfidence: suggestion ? suggestion.confidence : 0,
      suggestion,
      alternatives,
    },
  };
}

async function findBestMatch(candidate, timer) {
  if (candidate.source === 'wrapped') return findWrappedMatch(candidate, timer);
  const seen = new Map(); // track id -> track, across all queries
  let evaluation = null;
  for (const q of buildQueries(candidate)) {
    const done = timer?.start(`spotifySearch: "${q}"`);
    // eslint-disable-next-line no-await-in-loop
    const results = await spotifyService.searchTracksByQuery(q);
    done?.();
    for (const track of results) if (track?.id) seen.set(track.id, track);
    evaluation = evaluateSearchResults(candidate, [...seen.values()]);
    if (evaluation.type === 'matched') {
      evaluation.value.matchedBy = 'text';
      return evaluation;
    }
  }
  // Title + artist didn't confirm anything (artist missing, cut off or
  // unreadable). Try confirming the title with the cover thumbnail.
  const byArt = await matchByArtwork(candidate, seen, timer);
  if (byArt.match) return byArt.match;
  // A cover-based suggestion beats a text-only one: the title already
  // matched closely AND the cover looks similar.
  if (byArt.suggestion) evaluation.value.suggestion = byArt.suggestion;
  return evaluation;
}

async function matchSongs(candidates, timer) {
  const searchCache = new Map(); // normalized "title|artist" -> Promise<evaluation>
  let cacheHits = 0;

  const results = await mapWithConcurrency(
    candidates,
    env.spotifySearchConcurrency,
    async (candidate) => {
      const cacheKey = `${candidate.source || ''}|${normalize(candidate.title)}|${normalize(candidate.artist)}|${(candidate.art_signature || []).join(',')}`;

      // The cache stores the in-flight PROMISE, not just the resolved
      // value, so two duplicate candidates picked up by two workers at
      // the same instant share one search instead of both searching
      // (a classic cache-stampede race).
      let evaluationPromise = searchCache.get(cacheKey);
      if (evaluationPromise) {
        cacheHits += 1;
      } else {
        evaluationPromise = findBestMatch(candidate, timer);
        searchCache.set(cacheKey, evaluationPromise);
      }

      const evaluation = await evaluationPromise;
      // Report the detected text of THIS candidate, not the cached one.
      return {
        ...evaluation,
        value: {
          ...evaluation.value,
          detectedTitle: candidate.title,
          detectedArtist: candidate.artist,
        },
      };
    }
  );

  const matched = [];
  const unmatched = [];
  // `position` = order in the screenshot (top to bottom), so the client
  // can keep that order when it mixes matched songs and suggestions.
  results.forEach((result, position) => {
    const value = { ...result.value, position };
    if (result.type === 'matched') matched.push(value);
    else unmatched.push(value);
  });

  if (timer && cacheHits > 0) {
    timer.marks.push({
      stage: 'dedupCacheHits',
      ms: 0,
      extra: `${cacheHits} duplicate search(es) skipped`,
    });
  }

  const total = candidates.length;
  const accuracy = total === 0 ? 0 : Number(((matched.length / total) * 100).toFixed(1));

  return {
    totalDetected: total,
    matched,
    unmatched,
    accuracy,
  };
}

module.exports = { matchSongs, similarity, normalize, scoreTrack };