import { Link } from 'react-router-dom';

function Header() {
  return (
    <header className="border-b border-border/60">
      <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-5">
        <Link to="/" className="flex items-center gap-2.5">
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-violet">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
              <path d="M2 11V3.6L10 2v7.4" stroke="#fff" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="3.4" cy="11.2" r="1.6" fill="#fff" />
              <circle cx="8.6" cy="9.8" r="1.6" fill="#fff" />
            </svg>
          </span>
          <span className="font-display text-[15px] font-semibold tracking-tight text-ink">
            PlaylistSnap
          </span>
        </Link>
        <a
          href="https://github.com"
          target="_blank"
          rel="noreferrer"
          className="font-body text-sm text-muted transition hover:text-ink"
        >
          Source
        </a>
      </div>
    </header>
  );
}

export default Header;
