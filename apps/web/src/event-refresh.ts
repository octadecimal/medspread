import { useEffect, useState } from 'react';

export function useEventRefresh(path: string, refresh: () => void, enabled = true, disconnected?: () => void) {
  const [ready, setReady] = useState(() => typeof EventSource === 'undefined');
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    let released = false;
    const revalidate = () => {
      if (released) refresh();
      else {
        released = true;
        window.clearTimeout(fallback);
        setReady(true);
      }
    };
    // Events have no replay. Subscribe before taking the snapshot, with a fallback for stalled streams.
    const fallback = window.setTimeout(revalidate, 1000);
    let retry: number | undefined;
    let close: (() => void) | undefined;
    const connect = () => {
      const stream = new EventSource('/api' + path);
      const onError = () => {
        disconnected?.();
        if (stream.readyState !== EventSource.CLOSED) return;
        close?.();
        close = undefined;
        // EventSource hides HTTP errors. The JSON read also checks whether the session ended.
        revalidate();
        retry = window.setTimeout(connect, 5000);
      };
      stream.addEventListener('open', revalidate);
      stream.addEventListener('changed', revalidate);
      stream.addEventListener('error', onError);
      close = () => {
        stream.removeEventListener('open', revalidate);
        stream.removeEventListener('changed', revalidate);
        stream.removeEventListener('error', onError);
        stream.close();
      };
    };
    connect();
    return () => {
      window.clearTimeout(fallback);
      window.clearTimeout(retry);
      close?.();
    };
  }, [path, refresh, enabled, disconnected]);
  return enabled && ready;
}
