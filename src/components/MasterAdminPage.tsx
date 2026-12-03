import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Dialog } from 'radix-ui';
import { Landmark, LogOut, Plus, RefreshCw, Trash2, UserRound, Wallet } from 'lucide-react';
import {
  createTemple,
  createTempleAccount,
  deleteTemple,
  deleteTempleAccount,
  listTemples,
  type ManagedTemple,
  type TempleAccount,
} from '../service/firebaseSyncService';
import { Button } from './ui/button';
import { Input } from './ui/input';

const firebaseActions = { listTemples, createTemple, createTempleAccount, deleteTemple, deleteTempleAccount };

export type TempleAdminActions = typeof firebaseActions;

interface Props {
  account: TempleAccount;
  onLogout: () => void;
  actions?: TempleAdminActions;
}

type Action =
  | { kind: 'add-temple' }
  | { kind: 'add-account'; temple: ManagedTemple }
  | { kind: 'delete-temple'; temple: ManagedTemple }
  | { kind: 'delete-account'; uid: string; loginId: string };

const titles = {
  'add-temple': '사찰 추가',
  'add-account': '계정 추가',
  'delete-temple': '사찰 삭제',
  'delete-account': '계정 삭제',
};

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message !== 'internal' ? error.message : fallback;
}

export const MasterAdminPage = ({ account, onLogout, actions = firebaseActions }: Props) => {
  const [temples, setTemples] = useState<ManagedTemple[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setListError('');
    try {
      const result = await actions.listTemples();
      setTemples(result.temples);
    } catch (error) {
      setListError(errorMessage(error, '사찰 목록을 불러오지 못했습니다.'));
    } finally {
      setLoading(false);
    }
  }, [actions]);

  useEffect(() => { void refresh(); }, [refresh]);

  const openAction = (next: Action) => {
    setActionError('');
    setAction(next);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!action || saving) return;
    const values = new FormData(event.currentTarget);
    setSaving(true);
    setActionError('');
    try {
      switch (action.kind) {
        case 'add-temple':
          await actions.createTemple(String(values.get('templeName') ?? '').trim());
          break;
        case 'add-account':
          await actions.createTempleAccount({
            templeId: action.temple.id,
            loginId: String(values.get('loginId') ?? '').trim(),
            password: String(values.get('password') ?? ''),
          });
          break;
        case 'delete-temple':
          await actions.deleteTemple(action.temple.id);
          break;
        case 'delete-account':
          await actions.deleteTempleAccount(action.uid);
          break;
      }
      setAction(null);
      await refresh();
    } catch (error) {
      setActionError(errorMessage(error, '변경을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.'));
    } finally {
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
            <Button disabled={loading || saving} onClick={() => openAction({ kind: 'add-temple' })}>
              <Plus /> 사찰 추가
            </Button>
          </div>
        </div>

        {listError && <p role="alert" className="mb-4 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700">{listError}</p>}
        {temples.length === 0 && !listError && (
          <p role="status" className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-600">
            {loading ? '사찰 목록을 불러오는 중입니다.' : '등록된 사찰이 없습니다.'}
          </p>
        )}

        <div className="space-y-4" aria-busy={loading}>
          {temples.map((temple) => (
            <section key={temple.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                <div className="min-w-0">
                  <h2 className="break-words text-lg font-semibold">{temple.name}</h2>
                  <p className="mt-1 flex items-center gap-2 text-sm text-slate-600">
                    <Wallet aria-hidden className="size-4" />
                    솔라피 잔액
                    <span className="font-medium tabular-nums text-slate-900">
                      {temple.solapiBalance === null ? '조회 내역 없음' : `${temple.solapiBalance.toLocaleString('ko-KR')}원`}
                    </span>
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" disabled={loading || saving} onClick={() => openAction({ kind: 'add-account', temple })}>
                    <Plus /> 계정 추가
                  </Button>
                  <Button variant="ghost" size="sm" className="text-red-700 hover:text-red-800"
                    disabled={loading || saving || temple.accounts.length > 0}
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
                        {!member.isActive && <span className="text-xs text-slate-500">비활성</span>}
                      </div>
                      <Button variant="ghost" size="sm" className="text-red-700 hover:text-red-800"
                        aria-label={`${member.loginId} 계정 삭제`} disabled={loading || saving}
                        onClick={() => openAction({ kind: 'delete-account', uid: member.uid, loginId: member.loginId })}>
                        <Trash2 /> 삭제
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="border-t border-slate-100 px-5 py-3 text-sm text-slate-500">소속 계정이 없습니다.</p>
              )}
            </section>
          ))}
        </div>
      </main>

      <Dialog.Root open={action !== null} onOpenChange={(open) => { if (!open && !saving) setAction(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 bg-slate-950/40" />
          {action && (
            <Dialog.Content className="fixed left-1/2 top-1/2 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl bg-white p-6 shadow-xl"
              aria-describedby={action.kind === 'add-temple' ? undefined : 'temple-action-description'}>
              <Dialog.Title className="mb-3 text-lg font-semibold">{titles[action.kind]}</Dialog.Title>
              <form onSubmit={submit} className="space-y-4">
                {action.kind === 'add-temple' && (
                  <label className="block space-y-1.5 text-sm font-medium">
                    <span>사찰명</span>
                    <Input name="templeName" required maxLength={100} />
                  </label>
                )}
                {action.kind === 'add-account' && (
                  <>
                    <Dialog.Description id="temple-action-description" className="text-sm text-slate-600">{action.temple.name}</Dialog.Description>
                    <label className="block space-y-1.5 text-sm font-medium">
                      <span>아이디</span>
                      <Input name="loginId" required minLength={3} maxLength={64} pattern={'[A-Za-z0-9._\\-]{3,64}'}
                        placeholder="영문, 숫자, 점, 밑줄, 하이픈" autoComplete="off" />
                    </label>
                    <label className="block space-y-1.5 text-sm font-medium">
                      <span>초기 비밀번호</span>
                      <Input name="password" type="password" required minLength={6} placeholder="6자 이상" autoComplete="new-password" />
                    </label>
                  </>
                )}
                {action.kind === 'delete-account' && (
                  <Dialog.Description id="temple-action-description" className="text-sm text-slate-600">
                    <strong>{action.loginId}</strong> 계정을 삭제하면 이 아이디의 로그인 권한이 사라집니다.
                  </Dialog.Description>
                )}
                {action.kind === 'delete-temple' && (
                  <Dialog.Description id="temple-action-description" className="text-sm text-slate-600">
                    <strong>{action.temple.name}</strong> 사찰을 목록에서 삭제할까요?
                  </Dialog.Description>
                )}
                {actionError && <p role="alert" className="text-sm text-red-700">{actionError}</p>}
                <div className="flex justify-end gap-2">
                  <Dialog.Close asChild><Button type="button" variant="outline" disabled={saving}>취소</Button></Dialog.Close>
                  <Button type="submit" disabled={saving} variant={deleting ? 'destructive' : 'default'}>
                    {saving ? '처리 중…' : deleting ? '삭제' : '추가'}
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
