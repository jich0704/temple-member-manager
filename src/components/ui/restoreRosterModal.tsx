import { useEffect, useRef, useState } from 'react';
import { Dialog } from 'radix-ui';
import {
  ArrowRight, CheckCircle2, CircleAlert, Clock3, History, Loader2, RefreshCw,
  ShieldCheck, X,
} from 'lucide-react';
import type { TempleAccount } from '../../service/firebaseSyncService';
import { Button } from './button';

type Preview = Awaited<ReturnType<Window['api']['getRestorePreview']>>;
type State =
  | { stage: 'loading' }
  | { stage: 'error'; message: string }
  | { stage: 'empty'; identical: boolean }
  | { stage: 'preview' | 'confirm' | 'saving'; current: Preview['current']; previous: NonNullable<Preview['previous']>; token: string }
  | { stage: 'success'; restored: number; retained: number; warning: string };

interface Props {
  account?: TempleAccount | null;
  onClose: () => void;
  onRestored: () => Promise<void>;
}

const sources = { excel: '엑셀', mdb: 'MDB', mixed: '여러 원본', other: '앱 저장 자료' };

function savedTime(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return '보관 시각 정보 없음';
  return new Date(value).toLocaleString('ko-KR', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }) + ' 보관';
}

function RosterCard({ roster, previous = false }: { roster: Preview['current']; previous?: boolean }) {
  const sample = roster.names.slice(0, 3).join(' · ');
  return (
    <section className={`min-w-0 rounded-xl border p-5 ${previous ? 'border-blue-300 bg-blue-50/80 text-blue-800' : 'border-slate-200 bg-slate-50 text-slate-700'}`}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{previous ? '복원할 직전 명단' : '현재 명단'}</h3>
        {roster.count > 0 && (
          <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${previous ? 'bg-blue-100' : 'bg-slate-200/70'}`}>
            {sources[roster.source]}
          </span>
        )}
      </div>
      <p className="mt-3 text-3xl font-bold tabular-nums tracking-tight">
        {roster.count.toLocaleString()}<span className="ml-1 text-base font-medium">건</span>
      </p>
      <p className="mt-2 truncate text-sm text-slate-600" title={sample}>
        {sample || (roster.count ? '이름 정보 없음' : '등록된 회원 없음')}
      </p>
    </section>
  );
}

export function RestoreRosterModal({ account, onClose, onRestored }: Props) {
  const [session] = useState(() => window.api?.sessionId());
  const [state, setState] = useState<State>({ stage: 'loading' });
  const [revision, setRevision] = useState(0);
  const mounted = useRef(false);
  const submitting = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const [opener] = useState(() => document.activeElement);

  useEffect(() => {
    let cancelled = false;
    mounted.current = true;
    const load = async () => {
      try {
        if (!session || session !== window.api?.sessionId()) throw new Error('로그인 상태를 확인해 주세요.');
        const { current, previous, token } = await window.api.getRestorePreview();
        if (cancelled) return;
        if (session !== window.api.sessionId()) throw new Error('로그인 계정이 바뀌었습니다. 창을 다시 열어 주세요.');
        if (!previous || !token) setState({ stage: 'empty', identical: !!previous });
        else setState({ stage: 'preview', current, previous, token });
      } catch (error) {
        if (!cancelled) setState({ stage: 'error', message: error instanceof Error ? error.message : '보관한 명단을 읽지 못했습니다.' });
      }
    };
    void load();
    return () => { cancelled = true; mounted.current = false; };
  }, [session, revision]);

  const refresh = () => {
    setState({ stage: 'loading' });
    setRevision(value => value + 1);
  };

  const restore = async () => {
    if (submitting.current || state.stage !== 'confirm') return;
    if (!session || session !== window.api?.sessionId()) {
      setState({ stage: 'error', message: '로그인 계정이 바뀌어 복원을 중단했습니다.' });
      return;
    }
    submitting.current = true;
    setState({ ...state, stage: 'saving' });
    try {
      const result = await window.api.restorePreviousMembers(state.token);
      if (!mounted.current || session !== window.api.sessionId()) return;
      if (!result.ok) {
        setState({ stage: 'error', message: result.error || '복원을 진행할 수 없습니다. 명단을 다시 확인해 주세요.' });
        return;
      }
      // 명단 저장 후 화면 갱신만 실패한 경우, 다시 복원해 결과를 뒤집지 않도록 안내한다.
      let warning = result.warning || '';
      try {
        await onRestored();
      } catch {
        warning += ' 화면을 새로 고치지 못했습니다. 앱을 다시 열어 복원된 명단을 확인해 주세요.';
      }
      if (mounted.current && session === window.api.sessionId()) {
        setState({ stage: 'success', restored: result.count ?? state.previous.count, retained: state.current.count, warning });
      }
    } catch {
      if (mounted.current) setState({ stage: 'error', message: '복원 결과를 확인하지 못했습니다. 다시 실행하기 전에 현재 명단을 확인해 주세요.' });
    } finally {
      submitting.current = false;
    }
  };

  const saving = state.stage === 'saving';
  const title = state.stage === 'success' ? '명단을 복원했습니다'
    : state.stage === 'confirm' ? '이 명단으로 복원할까요?'
    : saving ? '명단을 복원하고 있습니다' : '직전 명단 복원';
  const Icon = state.stage === 'success' ? CheckCircle2 : History;
  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !submitting.current) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[500] bg-slate-950/40 backdrop-blur-[2px]" />
        <Dialog.Content
          data-stage={state.stage}
          className="fixed left-1/2 top-1/2 z-[501] flex max-h-[92vh] w-[calc(100%-2rem)] max-w-[680px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl bg-white text-sm text-slate-700 shadow-2xl outline-none"
          onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus(); }}
          onCloseAutoFocus={event => { event.preventDefault(); if (opener instanceof HTMLElement) opener.focus(); }}
        >
          <header className="flex items-center gap-3 border-b border-slate-100 px-6 py-5">
            <div className={`rounded-xl p-2.5 ${state.stage === 'success' ? 'bg-emerald-50 text-emerald-700' : 'bg-blue-50 text-blue-700'}`}>
              <Icon className="size-6" />
            </div>
            <div className="min-w-0 flex-1">
              <Dialog.Title ref={heading} tabIndex={-1} aria-live="polite" className="text-lg font-bold text-slate-900 outline-none">{title}</Dialog.Title>
              <Dialog.Description className="truncate text-slate-500">
                {account?.templeName || '현재 사찰'}
                {account?.loginId && account.loginId !== account.templeName && ' · ' + account.loginId}
              </Dialog.Description>
            </div>
            <Dialog.Close asChild><Button size="icon" variant="ghost" disabled={saving} aria-label="복원 창 닫기"><X /></Button></Dialog.Close>
          </header>
          <div className="space-y-4 overflow-y-auto px-6 py-5 leading-relaxed break-keep">
            {state.stage === 'loading' && <p role="status" className="flex items-center justify-center gap-2 py-8"><Loader2 className="size-4 animate-spin" />보관한 명단을 확인하고 있습니다.</p>}
            {state.stage === 'error' && <p role="alert" className="rounded-lg bg-red-50 p-4 break-words text-red-800">{state.message}</p>}
            {state.stage === 'empty' && (
              <div className="py-4 text-center">
                <h3 className="mb-2 text-base font-semibold text-slate-800">{state.identical ? '두 명단이 같습니다' : '복원할 명단이 없습니다'}</h3>
                <p>{state.identical ? '현재 명단과 같은 보관본이 있어 복원할 필요가 없습니다.' : '엑셀이나 MDB 전체 동기화로 기존 명단을 교체하면 직전 명단 하나를 보관합니다.'}</p>
              </div>
            )}
            {'previous' in state && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold text-slate-900">{state.stage === 'preview' ? '명단 비교' : '최종 확인'}</h3>
                  <span className="flex items-center gap-1.5 text-xs text-slate-500"><Clock3 className="size-3.5" />{savedTime(state.previous.savedAt)}</span>
                </div>
                <div className="grid items-center gap-3 sm:grid-cols-[1fr_auto_1fr]">
                  <RosterCard roster={state.current} />
                  <ArrowRight className="size-5 justify-self-center text-slate-400 max-sm:rotate-90" />
                  <RosterCard roster={state.previous} previous />
                </div>
                <div className="flex gap-2">
                  <ShieldCheck className="mt-0.5 size-5 shrink-0 text-emerald-600" />
                  <div>
                    <p className="font-semibold text-slate-900">{state.current.count ? '현재 명단은 새 보관본으로 남습니다.' : '현재 명단이 비어 있어 기존 보관본을 유지합니다.'}</p>
                    <p className="mt-0.5 text-slate-600">{state.current.count ? '직전 명단 하나만 보관하므로 다음 교체 전까지 다시 되돌릴 수 있습니다.' : '복원 후에도 같은 명단을 보관합니다.'}</p>
                  </div>
                </div>
                <div className="flex gap-2 rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-900">
                  <CircleAlert className="mt-0.5 size-4 shrink-0" />
                  <div>
                    <p className="font-semibold">복원하면 MDB 연결을 해제하고 자동 문자 발송을 끕니다.</p>
                    <p>엑셀·MDB 원본 파일과 문자 발송 이력은 그대로 유지됩니다.</p>
                  </div>
                </div>
              </>
            )}
            {state.stage === 'success' && (
              <>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-emerald-900">
                  <p className="font-semibold">복원된 명단</p>
                  <p className="mt-1 text-3xl font-bold tabular-nums">{state.restored.toLocaleString()}<span className="ml-1 text-base font-medium">건</span></p>
                </div>
                {state.retained > 0
                  ? <p>복원 전 명단 <strong>{state.retained.toLocaleString()}건</strong>을 보관했습니다. 되돌리려면 다음 명단 교체 전에 <strong>데이터 관리 → 명단 복원</strong>을 다시 열어 주세요.</p>
                  : <p>빈 명단으로 보관본을 덮어쓰지 않고 기존 보관본을 유지했습니다.</p>}
                {state.warning ? <p role="alert" className="rounded-lg bg-amber-50 p-4 text-amber-900">{state.warning}</p>
                  : <p className="text-slate-600">MDB 연결과 자동 문자 발송은 꺼져 있습니다. 명단을 확인한 뒤 필요한 기능만 다시 켜 주세요.</p>}
              </>
            )}
          </div>
          <footer className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50 px-6 py-4">
            {(state.stage === 'preview' || state.stage === 'empty' || state.stage === 'error') && (
              <Button variant="ghost" onClick={refresh} className="mr-auto text-slate-600"><RefreshCw />새로고침</Button>
            )}
            {state.stage === 'confirm' && <Button variant="ghost" onClick={() => setState({ ...state, stage: 'preview' })}>이전</Button>}
            {!saving && (
              <Dialog.Close asChild>
                <Button variant={state.stage === 'success' ? 'default' : 'outline'}>
                  {state.stage === 'preview' || state.stage === 'confirm' ? '취소' : '닫기'}
                </Button>
              </Dialog.Close>
            )}
            {state.stage === 'preview' && (
              <Button key="preview" className="bg-blue-700 hover:bg-blue-800" onClick={() => setState({ ...state, stage: 'confirm' })}>
                복원 전 확인<ArrowRight />
              </Button>
            )}
            {(state.stage === 'confirm' || saving) && (
              <Button key="commit" className="bg-blue-700 hover:bg-blue-800" disabled={saving} onClick={event => { if (event.detail <= 1) void restore(); }}>
                {saving ? <><Loader2 className="animate-spin" />복원 중</> : <><History />복원 실행</>}
              </Button>
            )}
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
