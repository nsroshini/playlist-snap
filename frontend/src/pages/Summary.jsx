import { useEffect, useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import StatCard from '../components/StatCard.jsx';
import ErrorBanner from '../components/ErrorBanner.jsx';
import { useScanContext } from '../context/AppContext.jsx';
import { startSpotifyAuth } from '../services/api.js';

const SPOTIFY_ERROR_MESSAGES = {
  access_denied: 'Spotify sign-in was cancelled.',
  invalid_callback: 'Something went wrong connecting to Spotify.',
  session_expired: 'That took a bit too long — please try creating the playlist again.',
  playlist_creation_failed: 'Spotify accepted the sign-in, but the playlist could not be created.',
};

/** Toggles `key` in a Set held in React state. */
function toggleIn(setter, key) {
  setter((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
}

/** Every track offered for one uncertain song, most likely first. */
const optionsFor = (item) => [item.suggestion, ...(item.alternatives || [])];
const optionKey = (position, uri) => `${position}|${uri}`;

const SUGGESTION_BADGES = {
  artwork: ['similar cover', 'Same title, and the cover looks similar to the one in your screenshot.'],
  topArtist: ['by a top artist', 'By an artist in the Top Artists list of your screenshot.'],
  title: ['same title', 'The title fits, but your screenshot does not show who made this song.'],
  text: ['closest match', 'The closest Spotify result for the text we read.'],
};
const MATCH_BADGES = {
  artwork: [
    'matched by cover',
    "The artist wasn't readable in the screenshot; this song was confirmed by its cover art.",
  ],
  topArtist: [
    'matched by top artist',
    'Your screenshot shows no artist for this song. One of its Top Artists has a song with this exact title.',
  ],
};

function AlbumArt({ src }) {
  return src ? (
    <img src={src} alt="" className="h-11 w-11 shrink-0 rounded" />
  ) : (
    <div className="h-11 w-11 shrink-0 rounded bg-border" />
  );
}

function ReadAs({ title, artist }) {
  return (
    <p className="truncate font-mono text-[11px] text-muted">
      read as: {title}
      {artist ? ` / ${artist}` : ' / (no artist)'}
    </p>
  );
}

function Badge({ children, title }) {
  return (
    <span
      title={title}
      className="ml-2 whitespace-nowrap rounded-full border border-border px-1.5 py-px font-mono text-[10px] text-violet-soft"
    >
      {children}
    </span>
  );
}

function LabelBadge({ label }) {
  return label ? <Badge title={label[1]}>{label[0]}</Badge> : null;
}

/** One selectable song row. */
function TrackRow({ checked, onToggle, track, detectedTitle, detectedArtist, badge }) {
  return (
    <li>
      <label className="flex cursor-pointer items-center gap-3 px-4 py-3">
        <input
          type="checkbox"
          checked={checked}
          onChange={onToggle}
          className="h-4 w-4 shrink-0 accent-violet"
        />
        <AlbumArt src={track.albumArt} />
        <div className={`min-w-0 flex-1 ${checked ? '' : 'opacity-50'}`}>
          <p className="truncate font-body text-sm font-medium text-ink">{track.title}</p>
          <p className="truncate font-body text-xs text-muted">
            {track.artist}
            {badge}
          </p>
          <ReadAs title={detectedTitle} artist={detectedArtist} />
        </div>
        <span className="shrink-0 font-mono text-xs text-muted">
          {/* Wrapped results rest on a rule, not a measured score. */}
          {['topArtist', 'title'].includes(track.basis || track.matchedBy)
            ? null
            : `${Math.round(track.confidence * 100)}%`}
        </span>
      </label>
    </li>
  );
}

function Screenshot({ url }) {
  return (
    <img
      src={url}
      alt="Your uploaded screenshot"
      className="w-full rounded-xl border border-border object-contain md:max-h-[calc(100vh-3rem)]"
    />
  );
}

function Summary() {
  const { scanResult, sourceFileName, screenshotUrl } = useScanContext();
  const [searchParams] = useSearchParams();
  const [isConnecting, setIsConnecting] = useState(false);
  const [error, setError] = useState(null);
  // Selection is keyed by each song's position in the screenshot.
  // Confident matches start ticked (the user can untick them);
  // suggestions start unticked (the user can tick them).
  const [excluded, setExcluded] = useState(() => new Set());
  const [included, setIncluded] = useState(() => new Set());

  useEffect(() => {
    const spotifyError = searchParams.get('spotifyError');
    if (spotifyError) {
      setError(SPOTIFY_ERROR_MESSAGES[spotifyError] || 'Something went wrong with Spotify.');
    }
  }, [searchParams]);

  if (!scanResult) {
    return <Navigate to="/" replace />;
  }

  const { totalDetected, matchedCount, unmatchedCount, accuracy, matched, unmatched = [] } = scanResult;
  const withSuggestion = unmatched.filter((item) => item.suggestion);
  const withoutSuggestion = unmatched.filter((item) => !item.suggestion);

  // Everything that will be added, in screenshot order, without repeats.
  const chosen = [
    ...matched.filter((t) => !excluded.has(t.position)).map((t) => ({ position: t.position, uri: t.uri })),
    ...withSuggestion
      .flatMap((u) => optionsFor(u).map((option) => ({ position: u.position, uri: option.uri })))
      .filter((c) => included.has(optionKey(c.position, c.uri))),
  ].sort((a, b) => a.position - b.position);
  const trackUris = [...new Set(chosen.map((c) => c.uri))];

  const handleCreatePlaylist = async () => {
    setError(null);
    setIsConnecting(true);
    try {
      const playlistName = sourceFileName
        ? `PlaylistSnap — ${sourceFileName.replace(/\.[^/.]+$/, '')}`
        : 'PlaylistSnap Import';
      const authorizeUrl = await startSpotifyAuth(trackUris, playlistName);
      // Full navigation, not client-side routing: this leaves the app
      // entirely to authorize with Spotify and returns via the backend
      // callback, landing directly on the created playlist.
      window.location.href = authorizeUrl;
    } catch (err) {
      setError(err.message || 'Could not start Spotify sign-in.');
      setIsConnecting(false);
    }
  };

  const listClass =
    'mt-4 divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface';

  return (
    <div className="mx-auto max-w-6xl px-4 py-12 md:px-6 md:py-16">
      <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1 font-mono text-[11px] text-muted">
        <span className="h-1.5 w-1.5 rounded-full bg-teal" />
        Scan complete
      </span>

      <h1 className="mt-5 font-display text-3xl font-semibold tracking-tight text-ink md:text-4xl">
        Here&apos;s what we found
      </h1>

      <div className="mt-8 grid grid-cols-1 gap-8 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        {/* Screenshot, for comparing against the results. */}
        {screenshotUrl && (
          <>
            <details className="rounded-xl border border-border bg-surface md:hidden">
              <summary className="cursor-pointer px-4 py-3 font-body text-sm text-ink">
                Show your screenshot
              </summary>
              <div className="px-3 pb-3">
                <Screenshot url={screenshotUrl} />
              </div>
            </details>
            <aside className="hidden md:block">
              <div className="sticky top-6">
                <Screenshot url={screenshotUrl} />
              </div>
            </aside>
          </>
        )}

        {/* min-w-0 lets long text truncate instead of widening the page. */}
        <div className={`min-w-0 ${screenshotUrl ? '' : 'md:col-span-2'}`}>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatCard label="Detected" value={totalDetected} />
            <StatCard label="Matched" value={matchedCount} accent="teal" />
            <StatCard label="Unmatched" value={unmatchedCount} accent="coral" />
            <StatCard label="Accuracy" value={`${accuracy}%`} accent="violet" />
          </div>

          {error && (
            <div className="mt-6">
              <ErrorBanner message={error} onDismiss={() => setError(null)} />
            </div>
          )}

          {matched.length > 0 && (
            <section className="mt-9">
              <h2 className="font-display text-lg font-semibold text-ink">Matched</h2>
              <p className="mt-1 font-body text-sm text-muted">
                Confident matches. Untick anything that isn&apos;t in your screenshot.
              </p>
              <ul className={listClass}>
                {matched.map((track) => (
                  <TrackRow
                    key={track.position}
                    checked={!excluded.has(track.position)}
                    onToggle={() => toggleIn(setExcluded, track.position)}
                    track={track}
                    detectedTitle={track.detectedTitle}
                    detectedArtist={track.detectedArtist}
                    badge={<LabelBadge label={MATCH_BADGES[track.matchedBy]} />}
                  />
                ))}
              </ul>
            </section>
          )}

          {withSuggestion.length > 0 && (
            <section className="mt-9">
              <h2 className="font-display text-lg font-semibold text-ink">Check these</h2>
              <p className="mt-1 font-body text-sm text-muted">
                We weren&apos;t sure enough to add these, often because part of the name is cut off.
                Compare with your screenshot and tick the ones that are right. A song can have several options.
              </p>
              <ul className={listClass}>
                {withSuggestion.flatMap((item) =>
                  optionsFor(item).map((option) => {
                    const key = optionKey(item.position, option.uri);
                    return (
                      <TrackRow
                        key={key}
                        checked={included.has(key)}
                        onToggle={() => toggleIn(setIncluded, key)}
                        track={option}
                        detectedTitle={item.detectedTitle}
                        detectedArtist={item.detectedArtist}
                        badge={
                          <LabelBadge label={SUGGESTION_BADGES[option.basis] || SUGGESTION_BADGES.text} />
                        }
                      />
                    );
                  })
                )}
              </ul>
            </section>
          )}

          {matched.length === 0 && withSuggestion.length === 0 ? (
            <p className="mt-8 font-body text-sm text-muted">
              We couldn&apos;t find any songs from this screenshot on Spotify, so there&apos;s nothing to
              add yet. Try a clearer or higher-resolution screenshot.
            </p>
          ) : (
            <button
              type="button"
              onClick={handleCreatePlaylist}
              disabled={isConnecting || trackUris.length === 0}
              className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-violet px-6 py-3.5 font-body text-sm font-semibold text-white transition hover:bg-violet-soft disabled:cursor-not-allowed disabled:opacity-60 md:w-auto"
            >
              {isConnecting
                ? 'Connecting to Spotify…'
                : `Create Spotify Playlist (${trackUris.length} song${trackUris.length === 1 ? '' : 's'})`}
            </button>
          )}

          {withoutSuggestion.length > 0 && (
            <section className="mt-10">
              <h2 className="font-display text-lg font-semibold text-ink">Not found</h2>
              <p className="mt-1 font-body text-sm text-muted">
                Text we read but couldn&apos;t find on Spotify, usually page labels rather than songs.
              </p>
              <ul className="mt-4 divide-y divide-border rounded-xl border border-border bg-surface">
                {withoutSuggestion.map((item) => (
                  <li key={item.position} className="px-4 py-2.5">
                    <p className="truncate font-body text-sm text-ink">{item.detectedTitle}</p>
                    <p className="truncate font-body text-xs text-muted">
                      {item.detectedArtist || 'no artist detected'}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

export default Summary;
