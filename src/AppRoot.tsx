import { useEffect, useState } from 'react';
import Dashboard from './Dashboard';
import { LoginPage } from './components/LoginPage';
import { MasterAdminPage } from './components/MasterAdminPage';
import {
  logoutTempleAccount,
  observeTempleAuthState,
  type TempleAccount,
  type TempleAuthState,
} from './service/firebaseSyncService';
import { auth } from './service/firebaseConfig';

function AccountNotice({ title, error, onRetry, onLogout }: {
  title: string; error: string; onRetry: () => void; onLogout: () => void;
}) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
      <div className="max-w-md rounded-xl border bg-white p-6 text-sm text-slate-700">
        <h1 className="text-lg font-bold">{title}</h1>
        {error ? <>
          <p className="my-4 break-all" role="alert">{error}</p>
          <button className="mr-4 text-blue-700" onClick={onRetry}>다시 시도</button>
          <button onClick={onLogout}>로그아웃</button>
        </> : <p className="mt-2">사찰 계정과 저장된 자료를 확인하고 있습니다…</p>}
      </div>
    </div>
  );
}

function TempleDashboard({ account, onLogout }: { account: TempleAccount; onLogout: () => void }) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const { uid, templeId, isLocalMode } = account;

  useEffect(() => {
    let cancelled = false;
    const open = async () => {
      if (!window.api) {
        setReady(true);
        return;
      }
      try {
        const token = await auth?.currentUser?.getIdToken();
        if (cancelled) return;
        const opened = await window.api.openTemple({ uid, templeId, token, local: isLocalMode });
        if (cancelled) return;
        if (opened) setReady(true);
        else setError('기존 자료 연결을 취소했습니다. 다른 사찰 계정으로 로그인하거나 다시 시도해 주세요.');
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : '계정과 저장소를 확인하지 못했습니다.');
      }
    };
    void open();
    return () => {
      cancelled = true;
      void window.api?.closeTemple().catch(console.error);
    };
  }, [uid, templeId, isLocalMode, attempt]);

  if (ready) return <Dashboard account={account} onLogout={onLogout} />;
  return <AccountNotice title={account.templeName} error={error} onLogout={onLogout}
    onRetry={() => { setError(''); setAttempt(n => n + 1); }} />;
}

export const AppRoot = () => {
  const [authState, setAuthState] = useState<TempleAuthState>({ status: 'loading' });
  const [authAttempt, setAuthAttempt] = useState(0);

  useEffect(() => observeTempleAuthState(setAuthState), [authAttempt]);

  const handleLogout = async () => {
    setAuthState({ status: 'loading' });
    await window.api?.closeTemple().catch(console.error);
    await logoutTempleAccount();
    if (auth?.currentUser) {
      setAuthState({ status: 'verification-error', message: '로그아웃하지 못했습니다. 다시 로그아웃해 주세요.' });
      return;
    }
    setAuthState({ status: 'signed-out' });
  };

  if (authState.status === 'loading') {
    return <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">인증 상태를 확인하는 중입니다…</div>;
  }

  if (authState.status === 'verification-error') {
    return <AccountNotice title="사찰 계정 확인" error={authState.message} onLogout={handleLogout}
      onRetry={() => { setAuthState({ status: 'loading' }); setAuthAttempt(n => n + 1); }} />;
  }

  if (authState.status === 'configuration-error') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
        <div className="w-full max-w-md rounded-xl border border-red-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-lg font-bold text-slate-900">Firebase 설정이 필요합니다</h1>
          <p className="mt-3 text-sm leading-6 text-slate-600">{authState.message}</p>
        </div>
      </div>
    );
  }

  if (authState.status === 'signed-out') {
    return <LoginPage errorMessage={authState.message} onLoginSuccess={(account) => {
      if (account.isLocalMode) setAuthState({ status: 'authenticated', account });
    }} />;
  }

  if (authState.account.isMasterAdmin) {
    return <MasterAdminPage account={authState.account} onLogout={handleLogout} />;
  }

  const { uid, templeId } = authState.account;
  return <TempleDashboard key={JSON.stringify([uid, templeId])} account={authState.account} onLogout={handleLogout} />;
};
