/**
 * The page's signature element: a mock screenshot of a song list being
 * swept by a scan line, with rows resolving into a track + a small
 * confidence tick as it passes - a literal picture of what PlaylistSnap
 * does (pixels in, matched songs out).
 */
const ROWS = [
  { title: 'Midnight Static', artist: 'Nova Reyes' },
  { title: 'Glass Rooms', artist: 'Ferro' },
  { title: 'Low Orbit', artist: 'Kite Season' },
  { title: 'Paper Tigers', artist: 'Ada Voss' },
];

function ScanAnimation() {
  return (
    <div className="relative mx-auto w-full max-w-sm">
      <div className="relative overflow-hidden rounded-2xl border border-border bg-surface p-4 shadow-2xl shadow-black/40">
        {/* fake screenshot chrome */}
        <div className="mb-4 flex items-center gap-1.5 opacity-60">
          <span className="h-2 w-2 rounded-full bg-muted/50" />
          <span className="h-2 w-2 rounded-full bg-muted/50" />
          <span className="h-2 w-2 rounded-full bg-muted/50" />
        </div>

        <div className="space-y-3">
          {ROWS.map((row) => (
            <div key={row.title} className="flex items-center gap-3 rounded-lg bg-surface-raised px-3 py-2.5">
              <div className="h-9 w-9 flex-shrink-0 rounded-md bg-gradient-to-br from-violet/40 to-teal/30" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-body text-[13px] font-medium text-ink">{row.title}</p>
                <p className="truncate font-body text-[11px] text-muted">{row.artist}</p>
              </div>
              <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-teal animate-pulseGlow" />
            </div>
          ))}
        </div>

        {/* the scan line itself */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-full">
          <div className="animate-scanline absolute inset-x-3 h-16 rounded-lg bg-gradient-to-b from-violet/0 via-violet/25 to-violet/0" />
        </div>
      </div>

      <div className="mt-4 flex items-center justify-center gap-2 font-mono text-[11px] text-muted">
        <span className="h-1.5 w-1.5 rounded-full bg-teal" />
        4 of 4 matched · 96.2% accuracy
      </div>
    </div>
  );
}

export default ScanAnimation;
