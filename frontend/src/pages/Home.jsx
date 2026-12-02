import { useState } from 'react';
import UploadZone from '../components/UploadZone.jsx';
import ScanAnimation from '../components/ScanAnimation.jsx';
import ErrorBanner from '../components/ErrorBanner.jsx';
import LoadingState from '../components/LoadingState.jsx';
import { useUpload } from '../hooks/useUpload.js';

function Home() {
  const { uploadFile, isUploading, error, setError } = useUpload();
  const [localError, setLocalError] = useState(null);

  const handleFileSelected = (file, validationError) => {
    if (validationError) {
      setLocalError(validationError);
      return;
    }
    setLocalError(null);
    uploadFile(file);
  };

  const activeError = localError || error;

  return (
    <div className="mx-auto max-w-5xl px-6 py-16 md:py-24">
      <div className="grid items-center gap-14 md:grid-cols-2 md:gap-10">
        <div className="animate-fadeUp">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1 font-mono text-[11px] text-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-teal" />
            One job, done well
          </span>

          <h1 className="mt-5 font-display text-4xl font-semibold leading-[1.1] tracking-tight text-ink md:text-5xl">
            Turn a <span className="text-gradient">screenshot</span> into a real Spotify playlist
          </h1>

          <p className="mt-5 max-w-md font-body text-[15px] leading-relaxed text-muted">
            Upload a screenshot of any song list. PlaylistSnap reads every title and artist,
            matches them against Spotify, and hands you a playlist — nothing stored, nothing
            saved, nothing left behind.
          </p>

          <div className="mt-9">
            {isUploading ? (
              <LoadingState />
            ) : (
              <UploadZone onFileSelected={handleFileSelected} disabled={isUploading} />
            )}
          </div>

          {activeError && (
            <div className="mt-4">
              <ErrorBanner
                message={activeError}
                onDismiss={() => {
                  setLocalError(null);
                  setError(null);
                }}
              />
            </div>
          )}
        </div>

        <div className="animate-fadeUp [animation-delay:150ms]">
          <ScanAnimation />
        </div>
      </div>
    </div>
  );
}

export default Home;
