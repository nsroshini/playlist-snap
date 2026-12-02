import { createContext, useCallback, useContext, useMemo, useState } from 'react';

/**
 * Holds the current scan result in memory only, for the duration of
 * the browser tab. Nothing here is written to localStorage, cookies,
 * or any backend database - refreshing the page clears it, matching
 * the product's "completely stateless" privacy requirement.
 */
const ScanContext = createContext(null);

export function ScanProvider({ children }) {
  const [scanResult, setScanResult] = useState(null);
  const [sourceFileName, setSourceFileName] = useState(null);
  // Local preview of the uploaded screenshot, shown next to the results
  // for comparison. It's a blob: URL pointing at the file in this tab's
  // memory - nothing is uploaded or stored for it - and it's released
  // as soon as a new screenshot replaces it.
  const [screenshotUrl, setScreenshotUrlState] = useState(null);

  const setScreenshotFile = useCallback((file) => {
    setScreenshotUrlState((previous) => {
      if (previous) URL.revokeObjectURL(previous);
      return file ? URL.createObjectURL(file) : null;
    });
  }, []);

  const value = useMemo(
    () => ({
      scanResult,
      setScanResult,
      sourceFileName,
      setSourceFileName,
      screenshotUrl,
      setScreenshotFile,
    }),
    [scanResult, sourceFileName, screenshotUrl, setScreenshotFile]
  );

  return <ScanContext.Provider value={value}>{children}</ScanContext.Provider>;
}

export function useScanContext() {
  const ctx = useContext(ScanContext);
  if (!ctx) throw new Error('useScanContext must be used within a ScanProvider');
  return ctx;
}
