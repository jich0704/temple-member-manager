import { useEffect, useState } from 'react';
import type { LabelStatus } from '../types/label';

export function useLabelStatus() {
  const [status, setStatus] = useState<LabelStatus>();
  useEffect(() => {
    let closed = false;
    let revision = 0;
    let timer: number;
    async function poll() {
      try {
        const next = await window.api.labelStatus(revision);
        if (next && !closed) {
          setStatus(next);
          revision = next.revision;
        }
      } catch {
        revision = 0;
        if (!closed) setStatus(undefined);
      }
      if (!closed) timer = window.setTimeout(poll, 500);
    }
    void poll();
    return () => { closed = true; window.clearTimeout(timer); };
  }, []);
  return status;
}
