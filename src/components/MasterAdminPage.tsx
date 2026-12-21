import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Dialog } from 'radix-ui';
import { Landmark, LogOut, Plus, RefreshCw, Trash2, UserRound, Wallet } from 'lucide-react';
import {
  createTemple,
  createTempleAccount,
  deleteTemple,
  deleteTempleAccount,
  listTemples,
  setTempleElectronicLabel,
  type ManagedTemple,
  type TempleAccount,
} from '../service/firebaseSyncService';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { PcStatusDialog } from './PcStatusDialog';
import { AutoSmsOwnerDialog } from './AutoSmsOwnerDialog';

const firebaseActions = { listTemples, setTempleElectronicLabel, createTemple, createTempleAccount, deleteTemple, deleteTempleAccount };

export type TempleAdminActions = typeof firebaseActions;

interface Props {
  account: TempleAccount;
  onLogout: () => void;
  actions?: TempleAdminActions;
}

type Action =
  | { kind: 'add-temple' }
  | { kind: 'add-account'; temple: ManagedTemple; previous?: {uid: string; loginId: string; password: string} }
  | { kind: 'delete-temple'; temple: ManagedTemple }
  | { kind: 'delete-account'; temple: ManagedTemple; uid: string; loginId: string };

const titles = {
  'add-temple': '사찰 추가',
  'add-account': '계정 추가',
  'delete-temple': '사찰 삭제',
  'delete-account': '계정 삭제',
};

function errorMessage(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback;
  const message = error.message.replace(/\s*\[\d{3}\]$/, '').trim();
  return message && !/^(internal|unavailable|unknown|deadline.exceeded)$/i.test(message) ? message : fallback;
}

function TempleId({ id }: { id: string }) {
  return (
    <span className="mt-1 block text-xs text-slate-600">
      사찰 ID <bdi className="break-all font-mono">{id}</bdi>
    </span>
  );
}

export const MasterAdminPage = ({ account, onLogout, actions = firebaseActions }: Props) => {
  const [temples, setTemples] = useState<ManagedTemple[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [saved, setSaved] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState('');
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const refreshVersion = useRef(0);
  const submitting = useRef(false);
  const requestIds = useRef(new Map<string, string>());
  const changesLocked = loading || saving || !!listError;

  const refresh = useCallback(async (deletionNotice = '') => {
    const version = ++refreshVersion.current;
    setLoading(true);
    setDeleteError(deletionNotice);
    try {
      const result = await actions.listTemples();
      if (version !== refreshVersion.current) return;
      setTemples(result.temples);
      setListError('');
      setSaved(false);
    } catch (error) {
      if (version === refreshVersion.current) {
        setListError(errorMessage(error, '네트워크 연결을 확인해 주세요.'));
      }
    } finally {
      if (version === refreshVersion.current) setLoading(false);
    }
  }, [actions]);

  const cancelRefresh = useCallback(() => { refreshVersion.current++; }, []);
  useEffect(() => {
    void refresh();
    return cancelRefresh;
  }, [refresh, cancelRefresh]);

  const toggleLabels = async (temple: ManagedTemple) => {
    if (changesLocked || submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setDeleteError('');
    try {
      await actions.setTempleElectronicLabel(temple.id, !temple.electronicLabel);
      setTemples(current => current.map(t => t.id === temple.id
        ? { ...t, electronicLabel: !temple.electronicLabel } : t));
    } catch (error) {
      await refresh(errorMessage(error, '전자라벨 설정을 저장하지 못했습니다.'));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  const openAction = (next: Action) => {
    if (changesLocked) return;
    requestIds.current.clear();
    setShowPassword(false);
    setUnconfirmed(false);
    setDeleteError('');
    setActionError('');
    setAction(next);
  };

  // 대화상자 안에서 같은 사찰명 또는 아이디를 재시도할 때만 같은 요청으로 처리한다.
  const requestIdFor = (target: string) => {
    const id = requestIds.current.get(target) ?? crypto.randomUUID();
    requestIds.current.set(target, id);
    return id;
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!action || changesLocked || submitting.current) return;
    const values = new FormData(event.currentTarget);
    const version = refreshVersion.current;
    submitting.current = true;
    setSaving(true);
    setActionError('');
    try {
      switch (action.kind) {
        case 'add-temple': {
          const name = String(values.get('templeName') ?? '').trim();
          if (!name) {
            setActionError('사찰명을 입력해 주세요.');
            return;
          }
          await actions.createTemple(name, requestIdFor(name));
          break;
        }
        case 'add-account': {
          const loginId = String(values.get('loginId') ?? '').trim();
          await actions.createTempleAccount({
            templeId: action.temple.id,
            ...(action.previous ? {replaces: action.previous.uid} : {}),
            loginId,
            password: action.previous?.password ?? String(values.get('password') ?? ''),
            requestId: requestIdFor(loginId),
          });
          break;
        }
        case 'delete-temple':
          await actions.deleteTemple(action.temple.id);
          break;
        case 'delete-account':
          await actions.deleteTempleAccount(action.uid);
          break;
      }
      if (version !== refreshVersion.current) return;
      setAction(null);
      setSaved(true);
      await refresh();
    } catch (error) {
      if (version !== refreshVersion.current) return;
      if (action.kind === 'delete-account' || action.kind === 'delete-temple') {
        setAction(null);
        const detail = errorMessage(error, '삭제 결과를 확인하지 못했습니다.');
        const retry = action.kind === 'delete-account'
          ? `‘${action.loginId}’ 계정이 비활성 또는 삭제 대기 상태로 남아 있으면 삭제를 다시 시도해 주세요.`
          : '목록에 사찰이 남아 있다면 소속 계정을 확인한 뒤 삭제를 다시 시도해 주세요.';
        await refresh(`${detail} ${retry}`);
      } else {
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
        const rejected = /^(functions\/)?(invalid-argument|already-exists|permission-denied|unauthenticated|not-found|failed-precondition)$/.test(code);
        setUnconfirmed(!rejected);
        setActionError(errorMessage(error, '추가 결과를 확인하지 못했습니다.'));
      }
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  };

  const deleting = action?.kind === 'delete-temple' || action?.kind === 'delete-account';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 px-6 py-4">
          <div className="flex items-center gap-2.5 font-semibold">
            <Landmark aria-hidden className="size-5 text-slate-600" />
            사찰 계정 관리
          </div>
          <div className="flex items-center gap-3">
            <span className="text-sm text-slate-600">{account.loginId}</span>
            <Button variant="ghost" onClick={onLogout}><LogOut /> 로그아웃</Button>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-6 py-9">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-2xl font-semibold tracking-tight">사찰 목록</h1>
          <div className="flex gap-2">
            <Button variant="outline" disabled={loading || saving} onClick={() => void refresh()}>
              <RefreshCw className={loading ? 'animate-spin' : undefined} /> 새로고침
            </Button>
            <Button disabled={changesLocked} onClick={() => openAction({ kind: 'add-temple' })}>
              <Plus /> 사찰 추가
            </Button>
          </div>
        </div>

        {deleteError && <p role="alert" className="mb-4 break-words rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{deleteError}</p>}
        {listError && (
          <p role="alert" className="mb-4 break-words rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">
            {saved && <strong>변경 사항을 저장했습니다. </strong>}
            최신 사찰 목록을 불러오지 못했습니다. {listError}
            <span className="mt-1 block">새로고침으로 목록을 확인한 뒤 추가하거나 삭제할 수 있습니다.</span>
          </p>
        )}
        {temples.length === 0 && !listError && (
          <p role="status" className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-600">
            {loading ? '사찰 목록을 불러오는 중입니다.' : '등록된 사찰이 없습니다.'}
          </p>
        )}


        <div className="space-y-4" aria-busy={loading || saving}>
          {temples.map((temple) => (
            <section key={temple.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                <div className="min-w-0 max-w-full">
                  <h2 className="break-words text-lg font-semibold">{temple.name}</h2>
                  <TempleId id={temple.id} />
                  <p className="mt-1 flex items-center gap-2 text-sm text-slate-600">
                    <Wallet aria-hidden className="size-4" />
                    솔라피 잔액
                    <span className="font-medium tabular-nums text-slate-900">
                      {temple.solapiReadFailed ? '확인 불가' : temple.solapiBalance === null ? '조회 내역 없음' : `${temple.solapiBalance.toLocaleString('ko-KR')}원`}
                    </span>
                  </p>
                  {temple.solapiReadFailed && <p role="alert" className="mt-1 text-sm text-amber-800">
                    문자 설정을 조회하지 못했습니다. 목록을 새로고침해 주세요.
                  </p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" role="switch" aria-label={temple.name + ' 전자라벨'}
                    aria-checked={temple.electronicLabel === true} disabled={changesLocked}
                    onClick={() => void toggleLabels(temple)}
                    className="mr-2 flex h-8 items-center gap-2 text-sm font-medium disabled:opacity-50">
                    전자라벨
                    <span className={`flex h-5 w-9 items-center rounded-full p-0.5 ${temple.electronicLabel ? 'bg-emerald-700' : 'bg-slate-400'}`}>
                      <span className={`size-4 rounded-full bg-white shadow-sm transition-transform ${temple.electronicLabel ? 'translate-x-4' : ''}`} />
                    </span>
                    {temple.electronicLabel ? '켜짐' : '꺼짐'}
                  </button>
                  {actions === firebaseActions && <PcStatusDialog temple={temple} />}
                  {actions === firebaseActions && <AutoSmsOwnerDialog id={temple.id} name={temple.name} disabled={changesLocked}/>}
                  <Button variant="outline" size="sm" disabled={changesLocked} onClick={() => openAction({ kind: 'add-account', temple })}>
                    <Plus /> 계정 추가
                  </Button>
                  <Button variant="ghost" size="sm" className="text-red-700 hover:text-red-800"
                    disabled={changesLocked || temple.accounts.length > 0}
                    onClick={() => openAction({ kind: 'delete-temple', temple })}>
                    사찰 삭제
                  </Button>
                </div>
              </div>
              {temple.accounts.length > 0 ? (
                <ul className="divide-y divide-slate-100 border-t border-slate-100">
                  {temple.accounts.map((member) => (
                    <li key={member.uid} className="flex items-center justify-between gap-4 px-5 py-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                        <UserRound aria-hidden className="size-4 shrink-0 text-slate-400" />
                        <span className="break-all font-medium">{member.loginId}</span>
                        {(!member.isActive || member.creationPending || member.deletionPending) && <span className="text-xs text-slate-500">비활성</span>}
                        {member.deletionPending ? (
                          <span className="text-xs text-amber-800">{temple.retired ? '삭제 대기 · 이전 관리 환경에서 먼저 처리하세요.' : '삭제 대기 · 삭제를 다시 시도해 주세요.'}</span>
                        ) : member.creationPending && (
                          <span className="text-xs text-amber-800">{temple.retired ? '생성 대기 · 이전 관리 환경에서 먼저 처리하세요.' : '생성 대기 · 계정을 삭제한 뒤 다시 등록할 수 있습니다.'}</span>
                        )}
                      </div>
                      <Button variant="ghost" size="sm" className="text-red-700 hover:text-red-800"
                        aria-label={`${member.loginId} 계정 ${temple.retired ? '사용 종료' : '삭제'}`}
                        disabled={changesLocked || (!!temple.retired && (member.creationPending || member.deletionPending))}
                        onClick={() => openAction({ kind: 'delete-account', temple, uid: member.uid, loginId: member.loginId })}>
                        <Trash2 /> {temple.retired ? '사용 종료' : member.deletionPending ? '삭제 재시도' : '삭제'}
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="border-t border-slate-100 px-5 py-3 text-sm text-slate-500">소속 계정이 없습니다.</p>
              )}
              {!!temple.retired?.length && (
                <details className="border-t px-5 py-3 text-sm">
                  <summary className="cursor-pointer text-slate-600">사용 종료 계정 ({temple.retired.length})</summary>
                  {temple.retired.map(previous => (
                    <div className="flex items-center justify-between py-2" key={previous.uid}>
                      <bdi>{previous.loginId}</bdi>
                      {previous.unavailable ? <span>기존 아이디 확인 필요 · 재발급 불가</span> :
                      <Button variant="outline" size="sm" disabled={changesLocked}
                        onClick={() => openAction({kind: 'add-account', temple,
                          previous: {...previous, password: crypto.randomUUID().replaceAll('-', '').slice(0, 20) + 'Aa1!'}})}>동일 아이디 재발급</Button>}
                    </div>
                  ))}
                </details>
              )}
            </section>
          ))}
        </div>
      </main>

      <Dialog.Root open={action !== null} onOpenChange={(open) => {
        if (open || submitting.current) return;
        setAction(null);
        if (unconfirmed) void refresh();
      }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 bg-slate-950/40" />
          {action && (
            <Dialog.Content className="fixed left-1/2 top-1/2 max-h-[90vh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto break-words rounded-xl bg-white p-6 shadow-xl"
              aria-describedby={action.kind === 'add-temple' ? undefined : 'temple-action-description'}>
              <Dialog.Title className="mb-3 text-lg font-semibold">
                {action.kind === 'add-account' && action.previous ? '동일 아이디 재발급'
                  : action.kind === 'delete-account' && action.temple.retired ? '계정 사용 종료' : titles[action.kind]}
              </Dialog.Title>
              <form onSubmit={submit} className="space-y-4">
                {action.kind === 'add-temple' && (
                  <label className="block space-y-1.5 text-sm font-medium">
                    <span>사찰명</span>
                    <Input name="templeName" required maxLength={100} readOnly={saving || unconfirmed} />
                  </label>
                )}
                {action.kind !== 'add-temple' && (
                  <Dialog.Description id="temple-action-description" className="text-sm text-slate-600">
                    <strong>{action.temple.name}</strong>
                    {action.kind === 'delete-temple' && ' 사찰을 목록에서 삭제할까요?'}
                    <TempleId id={action.temple.id} />
                    {action.kind === 'delete-account' && (
                      <span className="mt-3 block"><strong>{action.loginId}</strong>{action.temple.retired
                        ? ' 계정의 사찰 접근을 차단합니다. 인증 기록과 PC 자료는 남습니다. 오프라인 PC에서는 별도로 로그아웃해 주세요.'
                        : ' 계정을 삭제하면 이 아이디의 로그인 권한이 사라집니다.'}</span>
                    )}
                  </Dialog.Description>
                )}
                {action.kind === 'add-account' && (
                  <>
                    <label className="block space-y-1.5 text-sm font-medium">
                      <span>아이디</span>
                      <Input name="loginId" required minLength={3} maxLength={64} pattern={'[A-Za-z0-9._\\-]{3,64}'}
                        placeholder="영문, 숫자, 점, 밑줄, 하이픈" autoComplete="off" defaultValue={action.previous?.loginId} readOnly={!!action.previous || saving || unconfirmed} />
                    </label>
                    {action.temple.retired && !action.previous && <p className="text-sm text-amber-800">
                      발급 도중 연결이 끊기면 목록을 확인한 뒤 같은 아이디로 다시 시도하세요.
                    </p>}
                    {action.previous && <p className="text-sm text-amber-800">
                      이 사찰의 기존 PC 명단에 접근할 새 계정입니다.
                      첫 접속 후 자동 문자 설정을 확인해 주세요.
                    </p>}
                    <label className="block space-y-1.5 text-sm font-medium">
                      <span>초기 비밀번호</span>
                      {action.previous
                        ? <Input readOnly type={showPassword ? 'text' : 'password'} autoComplete="off"
                            value={action.previous.password} className="font-mono" onFocus={e => e.currentTarget.select()} />
                        : <Input name="password" type="password" required minLength={6} placeholder="6자 이상" autoComplete="new-password" readOnly={saving || unconfirmed} />}
                    </label>
                    {action.previous && <Button type="button" variant="outline" size="sm" onClick={() => setShowPassword(v => !v)}>
                      {showPassword ? '비밀번호 숨기기' : '비밀번호 보기'}
                    </Button>}
                    {action.previous && <label className="block text-sm">
                      <input type="checkbox" required /> 이 창에서만 보이는 새 비밀번호를 안전하게 보관했습니다.
                    </label>}
                  </>
                )}
                {actionError && <p role="alert" className="text-sm text-red-700">{actionError}</p>}
                {unconfirmed && (
                  <p className="text-sm text-amber-800">
                    추가 결과가 확인되지 않았습니다. 같은 내용으로 다시 시도하거나 창을 닫고 새로고침된 목록을 확인해 주세요.
                  </p>
                )}
                <div className="flex justify-end gap-2">
                  <Dialog.Close asChild><Button type="button" variant="outline" disabled={saving}>{unconfirmed ? '닫기' : '취소'}</Button></Dialog.Close>
                  <Button type="submit" disabled={changesLocked} variant={deleting ? 'destructive' : 'default'}>
                    {saving ? '처리 중…' : action.kind === 'delete-account' && action.temple.retired ? '사용 종료'
                      : deleting ? '삭제' : unconfirmed ? '다시 시도' : action.kind === 'add-account' && action.previous ? '재발급' : '추가'}
                  </Button>
                </div>
              </form>
            </Dialog.Content>
          )}
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
};
