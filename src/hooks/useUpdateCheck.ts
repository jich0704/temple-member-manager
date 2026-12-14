import { useCallback, useEffect, useRef, useState } from 'react';
import type { UpdateCheckResult } from '../types';

export function useUpdateCheck() {
  const [result, setResult] = useState<UpdateCheckResult>();
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const latest = useRef<symbol | null>(null);
  const [session] = useState(() => window.api?.sessionId?.());

  const refresh = useCallback(async (retry: boolean) => {
    if (!session || session !== window.api?.sessionId()) return;
    const request = Symbol();
    latest.current = request;
    const current = () => request === latest.current && session === window.api?.sessionId();
    try {
      const next = await (retry ? window.api.retryUpdateCheck() : window.api.getUpdateCheck());
      if (current()) {
        setResult(next);
        setFailed(false);
      }
    } catch {
      if (current()) setFailed(true);
    }
  }, [session]);

  useEffect(() => {
    if (!window.api?.getUpdateCheck) return;
    // 전체 동기화 중에는 페이지마다 진행 상황이 전송된다. 시작과 종료 시에만 다시 읽는다.
    let syncing = false;
    const unsubscribe = window.api.onMdbSyncStatus(status => {
      const wasSyncing = syncing;
      syncing = status.state === 'syncing';
      if (!syncing || !wasSyncing) void refresh(false);
    });
    void refresh(false);
    return () => {
      latest.current = null;
      unsubscribe();
    };
  }, [refresh]);

  const retry = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      await refresh(!failed && result?.state === 'waiting');
    } finally {
      setRetrying(false);
    }
  };

  return {
    result, failed, retry, retrying,
    checking: retrying || result?.state === 'checking',
    pending: retrying || result?.state === 'checking' || result?.state === 'waiting',
  };
}

export type UpdateCheck = ReturnType<typeof useUpdateCheck>;
