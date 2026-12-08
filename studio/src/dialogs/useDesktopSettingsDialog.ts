import { useEffect, useRef, useState } from 'react';

/** Shared read / busy / error / notice lifecycle for desktop settings dialogs. */
export function useDesktopSettingsDialog<TStatus, TBusy extends string | boolean>(
  read: (() => Promise<TStatus>) | undefined,
  options: {
    initialBusy: TBusy;
    readFallbackError: string;
    onLoaded: (status: TStatus) => void;
  },
) {
  const desktop = !!read;
  const [status, setStatus] = useState<TStatus | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<TBusy>(options.initialBusy);
  const [loaded, setLoaded] = useState(!desktop);
  const onLoadedRef = useRef(options.onLoaded);
  onLoadedRef.current = options.onLoaded;

  useEffect(() => {
    if (!read) return;
    let alive = true;
    void read().then(value => {
      if (!alive) return;
      setStatus(value);
      onLoadedRef.current(value);
      setLoaded(true);
    }).catch(cause => {
      if (!alive) return;
      setError(cause instanceof Error && cause.message ? cause.message : options.readFallbackError);
      setLoaded(true);
    });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async (busyValue: TBusy, fallbackError: string, task: () => Promise<void>) => {
    setBusy(busyValue);
    setError('');
    setNotice('');
    try { await task(); }
    catch (cause) { setError(cause instanceof Error && cause.message ? cause.message : fallbackError); }
    finally { setBusy(options.initialBusy); }
  };

  return { desktop, status, setStatus, error, setError, notice, setNotice, busy, loaded, run };
}
