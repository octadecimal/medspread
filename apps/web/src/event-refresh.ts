import { useEffect } from 'react';

export function useEventRefresh(path: string, refresh: () => void) {
  useEffect(() => {
    if (typeof EventSource === 'undefined') return;
    let retry: number | undefined;
    let close: (() => void) | undefined;
    const connect = () => {
      const stream = new EventSource('/api' + path);
      const onError = () => {
        if (stream.readyState !== EventSource.CLOSED) return;
        close?.();
        close = undefined;
        // EventSource hides HTTP errors. The JSON read also checks whether the session ended.
        refresh();
        retry = window.setTimeout(connect, 5000);
      };
      stream.addEventListener('open', refresh);
      stream.addEventListener('changed', refresh);
      stream.addEventListener('error', onError);
      close = () => {
        stream.removeEventListener('open', refresh);
        stream.removeEventListener('changed', refresh);
        stream.removeEventListener('error', onError);
        stream.close();
      };
    };
    connect();
    return () => {
      window.clearTimeout(retry);
      close?.();
    };
  }, [path, refresh]);
}
