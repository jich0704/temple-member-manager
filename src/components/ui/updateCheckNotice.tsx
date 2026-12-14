import { useState } from 'react';
import { AlertTriangle, Loader2, RefreshCcw, ShieldCheck, X } from 'lucide-react';
import type { UpdateCheck } from '../../hooks/useUpdateCheck';
import { Button } from './button';

interface Props {
  check: UpdateCheck;
  details?: boolean;
  disabled?: boolean;
}

export function UpdateCheckNotice({ check, details = false, disabled }: Props) {
  const [dismissed, setDismissed] = useState<string>();
  const { result, failed, retry, retrying } = check;
  if (!failed && (!result || result.state === 'none')) return null;
  const done = !failed && result?.state === 'done';
  const waiting = failed || result?.state === 'waiting';
  const corrected = result?.corrected ?? 0;
  const noticeId = result?.checkedAt || String(corrected);
  if (!details && done && ((!corrected && !result?.autoPaused) || dismissed === noticeId)) return null;

  const tone = waiting ? 'border-amber-200 bg-amber-50 text-amber-900'
    : done ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
      : 'border-blue-200 bg-blue-50 text-blue-900';
  const Icon = waiting ? AlertTriangle : done ? ShieldCheck : Loader2;
  const date = result?.checkedAt ? new Date(result.checkedAt) : null;
  return (
    <div role="status" className={`flex items-start gap-3 rounded-lg border p-3 text-sm ${tone} ${details ? '' : 'mb-3'}`}>
      <Icon aria-hidden className={`mt-0.5 h-4 w-4 shrink-0 ${!done && !waiting ? 'animate-spin' : ''}`} />
      <div className="min-w-0 flex-1 space-y-1 break-keep">
        <p className="font-semibold">
          {failed ? '업데이트 검사 상태를 불러오지 못했습니다.'
            : waiting ? '업데이트 검사 보류'
              : !done ? '업데이트 후 명단 검사 중'
                : corrected ? `${result?.backup ? '업데이트 백업 완료' : '업데이트 검사 완료'} · 삭제된 동참자 ${corrected.toLocaleString()}건 정정`
                  : '업데이트 처리 결과'}
        </p>
        {!failed && (details || waiting) && result?.message && <p>{result.message}</p>}
        {!failed && !done && <p>검사가 끝날 때까지 문자 발송을 보류합니다.</p>}
        {details && !failed && waiting && !result?.needsConnection && result?.backup && <p>다시 검사는 저장된 연결을 사용합니다. 원본이 바뀌었다면 올바른 파일과 명단을 확인한 뒤 전체 동기화하세요.</p>}
        {done && result?.autoPaused && <p>명단 변경 시 자동 문자를 껐습니다. 명단과 현재 발송 설정을 확인하세요.</p>}
        {details && !failed && result?.backup && (
          <p className="text-xs leading-relaxed">
            백업 위치 · 이 PC의 사찰 데이터 폴더 내 <code className="break-all">update-backups/mdb-participant-v1</code>
          </p>
        )}
        {details && done && date && Number.isFinite(date.getTime()) && (
          <p className="text-xs">검사 일시 {date.toLocaleString('ko-KR')}</p>
        )}
      </div>
      {waiting && (failed || !result?.needsConnection) && (
        <Button type="button" variant="outline" size="sm" disabled={disabled || retrying} onClick={retry}>
          <RefreshCcw aria-hidden className={retrying ? 'animate-spin' : ''} />
          {failed ? '상태 새로고침' : '다시 검사'}
        </Button>
      )}
      {done && !details && (
        <Button type="button" variant="ghost" size="icon-xs" aria-label="업데이트 검사 안내 닫기" onClick={() => setDismissed(noticeId)}>
          <X aria-hidden />
        </Button>
      )}
    </div>
  );
}
