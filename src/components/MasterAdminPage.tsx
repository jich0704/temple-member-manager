import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { LogOut, Plus, RefreshCw, Search, X } from 'lucide-react';
import {
  listTempleAccounts,
  setTempleAccountActive,
  updateTempleAccount,
  type ManagedTempleAccount,
  type TempleAccount,
} from '../service/firebaseSyncService';
import { MasterAdminModal } from './ui/masterAdminModal';

interface Props {
  account: TempleAccount;
  onLogout: () => void;
}

function formatCompactDate(iso: string | null): string {
  if (!iso) return '-';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '-';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}.${m}.${d} ${hh}:${mm}`;
}

export const MasterAdminPage = ({ account, onLogout }: Props) => {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [accounts, setAccounts] = useState<ManagedTempleAccount[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [updatingUid, setUpdatingUid] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<ManagedTempleAccount | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [versionFilter, setVersionFilter] = useState<string | null>(null);
  const [showAllVersions, setShowAllVersions] = useState(false);
  const [currentAppVersion, setCurrentAppVersion] = useState<string>('');
  const [dropboxRelease, setDropboxRelease] = useState<{
    configured: boolean;
    version?: string;
    size?: number | null;
    error?: string;
  } | null>(null);

  // 계정 수정 모달 상태
  const [editTarget, setEditTarget] = useState<ManagedTempleAccount | null>(null);
  const [editTempleName, setEditTempleName] = useState('');
  const [editCanCreateTemple, setEditCanCreateTemple] = useState(false);
  const [editNewPassword, setEditNewPassword] = useState('');
  const [editConfirmPassword, setEditConfirmPassword] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);

  const loadAccounts = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const rows = await listTempleAccounts();
      setAccounts(rows);
    } catch (err: any) {
      setError(err?.message || '사찰 계정 목록을 불러오지 못했습니다.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAccounts();
    window.api?.getAppVersion?.().then((v) => setCurrentAppVersion(v || '')).catch(() => {});
    window.api?.getDropboxReleaseInfo?.().then((info) => setDropboxRelease(info)).catch(() => {});
  }, [loadAccounts]);

  const versionSummary = useMemo(() => {
    const map = new Map<string, number>();
    accounts.forEach((item) => {
      const label = item.appVersion ? `v${item.appVersion}` : '미접속';
      map.set(label, (map.get(label) || 0) + 1);
    });
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [accounts]);

  const stats = useMemo(() => {
    const total = accounts.length;
    const active = accounts.filter((item) => item.isActive).length;
    return { total, active, inactive: total - active };
  }, [accounts]);

  const filteredAccounts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return accounts.filter((item) => {
      if (versionFilter) {
        const verLabel = item.appVersion ? `v${item.appVersion}` : '미접속';
        if (verLabel !== versionFilter) return false;
      }
      if (!q) return true;
      const target = [
        item.templeName,
        item.loginId,
        item.createdByName,
        item.createdByLoginId,
      ]
        .join(' ')
        .toLowerCase();
      return target.includes(q);
    });
  }, [accounts, searchQuery, versionFilter]);

  const issuerAccounts = useMemo(
    () => filteredAccounts.filter((item) => item.canCreateTemple),
    [filteredAccounts]
  );

  const regularAccounts = useMemo(
    () => filteredAccounts.filter((item) => !item.canCreateTemple),
    [filteredAccounts]
  );

  const handleToggleActive = (target: ManagedTempleAccount) => {
    setConfirmTarget(target);
  };

  const executeToggleActive = async () => {
    if (!confirmTarget) return;
    const target = confirmTarget;
    const nextActive = !target.isActive;
    setConfirmTarget(null);
    setUpdatingUid(target.uid);
    setError(null);
    try {
      await setTempleAccountActive(target.uid, nextActive);
      setAccounts((prev) =>
        prev.map((item) => (item.uid === target.uid ? { ...item, isActive: nextActive } : item))
      );
      showToast(`${target.templeName} 계정을 ${nextActive ? '활성화' : '비활성화'}했어요.`);
    } catch (err: any) {
      setError(err?.message || '사찰 계정 상태를 변경하지 못했습니다.');
    } finally {
      setUpdatingUid(null);
    }
  };

  const openEditModal = (target: ManagedTempleAccount) => {
    setEditTarget(target);
    setEditTempleName(target.templeName || '');
    setEditCanCreateTemple(Boolean(target.canCreateTemple));
    setEditNewPassword('');
    setEditConfirmPassword('');
    setEditError(null);
  };

  const handleSaveEdit = async (event: FormEvent) => {
    event.preventDefault();
    if (!editTarget) return;
    const trimmedName = editTempleName.trim();
    if (!trimmedName) {
      setEditError('사찰명을 입력해 주세요.');
      return;
    }
    if (editNewPassword.length > 0) {
      if (editNewPassword.length < 10) {
        setEditError('새 비밀번호는 10자 이상이어야 합니다.');
        return;
      }
      if (editNewPassword !== editConfirmPassword) {
        setEditError('새 비밀번호 확인이 일치하지 않습니다.');
        return;
      }
    }

    setIsSavingEdit(true);
    setEditError(null);
    try {
      await updateTempleAccount({
        uid: editTarget.uid,
        templeName: trimmedName,
        canCreateTemple: editCanCreateTemple,
        password: editNewPassword || undefined,
      });
      setAccounts((prev) =>
        prev.map((item) =>
          item.uid === editTarget.uid
            ? { ...item, templeName: trimmedName, canCreateTemple: editCanCreateTemple }
            : item
        )
      );
      setEditTarget(null);
      showToast(
        editNewPassword
          ? `${trimmedName} 계정 정보와 비밀번호를 변경했어요.`
          : `${trimmedName} 계정 정보를 수정했어요.`
      );
    } catch (err: any) {
      setEditError(err?.message || '사찰 계정 정보를 수정하지 못했습니다.');
    } finally {
      setIsSavingEdit(false);
    }
  };

  const renderAccountSection = (
    title: string,
    subtitle: string,
    rows: ManagedTempleAccount[],
    badgeClass: string,
    emptyText: string
  ) => (
    <section className="overflow-hidden rounded-2xl bg-white shadow-[0_1px_4px_rgba(0,0,0,0.03)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F2F4F6] px-5 py-3.5">
        <div className="flex items-center gap-2">
          <h3 className="whitespace-nowrap text-sm font-bold text-[#191F28]">{title}</h3>
          <span className={`rounded-md px-2 py-0.5 text-xs font-semibold ${badgeClass}`}>
            {rows.length}
          </span>
        </div>
        <span className="text-xs font-medium text-[#333D4B]">{subtitle}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] table-fixed border-collapse text-left">
          <colgroup>
            <col className="w-[140px]" />
            <col className="w-[125px]" />
            <col className="w-[85px]" />
            <col className="w-[115px]" />
            <col className="w-[130px]" />
            <col className="w-[130px]" />
            <col className="w-[100px]" />
            <col className="w-[120px]" />
          </colgroup>
          <thead>
            <tr className="border-b border-[#E5E8EB] text-xs font-bold text-[#191F28]">
              <th className="whitespace-nowrap px-5 py-3">사찰명</th>
              <th className="whitespace-nowrap px-4 py-3">로그인 아이디</th>
              <th className="whitespace-nowrap px-4 py-3">버전</th>
              <th className="whitespace-nowrap px-4 py-3">솔라피 잔액</th>
              <th className="whitespace-nowrap px-4 py-3">생성일</th>
              <th className="whitespace-nowrap px-4 py-3">최근 접속</th>
              <th className="whitespace-nowrap px-4 py-3">발급자</th>
              <th className="whitespace-nowrap px-5 py-3 text-right">관리</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#F2F4F6] text-[13px] text-[#191F28]">
            {isLoading && accounts.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-5 py-10 text-center text-[13px] text-[#333D4B]">
                  사찰 계정 목록을 불러오고 있어요...
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-5 py-10 text-center text-[13px] text-[#333D4B]">
                  {searchQuery.trim() ? '검색 결과가 없어요.' : emptyText}
                </td>
              </tr>
            ) : (
              rows.map((item) => {
                const isBusy = updatingUid === item.uid;
                return (
                  <tr key={item.uid} className="transition-colors hover:bg-[#F9FAFB]">
                    <td className="whitespace-nowrap px-5 py-3.5 font-bold text-[#191F28]">
                      {item.templeName || '-'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 font-mono font-medium text-[#191F28]">
                      {item.loginId || '-'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5">
                      <div className="inline-flex items-center gap-1.5">
                        <span className="rounded-md bg-[#F2F4F6] px-1.5 py-0.5 text-xs font-semibold text-[#191F28]">
                          {item.appVersion ? `v${item.appVersion}` : '-'}
                        </span>
                        {dropboxRelease?.version &&
                          item.appVersion &&
                          item.appVersion !== dropboxRelease.version && (
                            <span className="rounded-md bg-[#FFF4E5] px-1.5 py-0.5 text-[11px] font-bold text-[#B54708]">
                              구버전
                            </span>
                          )}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 tabular-nums font-medium text-[#191F28]">
                      {item.solapiBalance != null
                        ? `${item.solapiBalance.toLocaleString()}원`
                        : '미연동'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 tabular-nums text-[#191F28]">
                      {formatCompactDate(item.createdAt)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 tabular-nums text-[#191F28]">
                      {formatCompactDate(item.lastLoginAt)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3.5 font-medium text-[#191F28]">
                      {item.createdByName || item.createdByLoginId ? (
                        <span title={item.createdByLoginId || undefined}>
                          {item.createdByName || item.createdByLoginId}
                        </span>
                      ) : (
                        <span className="text-[#333D4B]">-</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3.5 text-right">
                      <div className="inline-flex items-center justify-end gap-2.5">
                        <button
                          type="button"
                          onClick={() => openEditModal(item)}
                          className="h-7 rounded-lg bg-[#E5E8EB] px-2.5 text-xs font-bold text-[#191F28] transition-colors hover:bg-[#D1D6DB]"
                        >
                          수정
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={item.isActive}
                          aria-label={`${item.templeName} 계정 사용 권한 ${item.isActive ? '끄기' : '켜기'}`}
                          disabled={isBusy}
                          onClick={() => handleToggleActive(item)}
                          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors duration-200 ease-out focus:outline-none focus:ring-2 focus:ring-[#34C759]/30 disabled:cursor-not-allowed disabled:opacity-50 ${
                            item.isActive ? 'bg-[#34C759]' : 'bg-[#D1D6DB]'
                          }`}
                        >
                          <span
                            className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.2)] transition-transform duration-200 ease-out ${
                              item.isActive ? 'translate-x-5' : 'translate-x-0'
                            }`}
                          />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </section>
  );

  return (
    <div className="min-h-screen bg-[#F2F4F6] text-[#191F28] antialiased">
      {/* 상단 네비게이션 바 */}
      <header className="sticky top-0 z-20 border-b border-[#E5E8EB] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center justify-between px-6">
          <div className="flex items-center gap-2.5">
            <h1 className="whitespace-nowrap text-[15px] font-bold tracking-tight text-[#191F28]">
              마스터 관리자
            </h1>
            <span className="whitespace-nowrap rounded-md bg-[#F2F4F6] px-2 py-0.5 text-xs font-medium text-[#6B7684]">
              {account.loginId}
            </span>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[13px] font-medium text-[#6B7684] transition-colors hover:bg-[#F2F4F6] hover:text-[#191F28]"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>로그아웃</span>
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl space-y-5 px-6 py-7">
        {/* 상단 타이틀 & 액션 */}
        <section className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-[22px] font-bold tracking-tight text-[#191F28]">사찰 계정 관리</h2>
            <p className="mt-1 text-[13px] text-[#6B7684]">
              사찰 로그인 계정을 발급하고 사용 권한과 운영 현황을 실시간으로 관리할 수 있어요.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={loadAccounts}
              disabled={isLoading}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl bg-white px-3.5 text-[13px] font-semibold text-[#4E5968] ring-1 ring-[#E5E8EB] transition-colors hover:bg-[#F9FAFB] active:scale-[0.98] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>새로고침</span>
            </button>
            <button
              type="button"
              onClick={() => setIsModalOpen(true)}
              className="inline-flex h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-xl bg-[#3182F6] px-3.5 text-[13px] font-semibold text-white transition-colors hover:bg-[#1B64DA] active:scale-[0.98]"
            >
              <Plus className="h-4 w-4" />
              <span>사찰 계정 만들기</span>
            </button>
          </div>
        </section>

        {/* 요약 통계 카드 */}
        <section className="grid grid-cols-3 gap-3.5">
          <div className="rounded-2xl bg-white px-5 py-4 shadow-[0_1px_4px_rgba(0,0,0,0.03)]">
            <p className="whitespace-nowrap text-xs font-medium text-[#8B95A1]">전체 사찰</p>
            <p className="mt-1 text-xl font-bold tracking-tight text-[#191F28]">
              {stats.total}
              <span className="ml-0.5 text-xs font-medium text-[#8B95A1]">곳</span>
            </p>
          </div>

          <div className="rounded-2xl bg-white px-5 py-4 shadow-[0_1px_4px_rgba(0,0,0,0.03)]">
            <p className="whitespace-nowrap text-xs font-medium text-[#8B95A1]">활성 사찰</p>
            <p className="mt-1 text-xl font-bold tracking-tight text-[#24A148]">
              {stats.active}
              <span className="ml-0.5 text-xs font-medium text-[#8B95A1]">곳</span>
            </p>
          </div>

          <div className="rounded-2xl bg-white px-5 py-4 shadow-[0_1px_4px_rgba(0,0,0,0.03)]">
            <p className="whitespace-nowrap text-xs font-medium text-[#8B95A1]">비활성 사찰</p>
            <p className="mt-1 text-xl font-bold tracking-tight text-[#6B7684]">
              {stats.inactive}
              <span className="ml-0.5 text-xs font-medium text-[#8B95A1]">곳</span>
            </p>
          </div>
        </section>

        {/* 배포 버전 현황 카드 */}
        <section className="rounded-2xl bg-white px-5 py-4 shadow-[0_1px_4px_rgba(0,0,0,0.03)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4 text-[13px]">
              <span className="whitespace-nowrap font-bold text-[#191F28]">배포 버전 현황</span>
              <span className="whitespace-nowrap text-[#333D4B]">
                현재 앱:{' '}
                <strong className="font-semibold text-[#191F28]">
                  {currentAppVersion ? `v${currentAppVersion}` : '웹/개발'}
                </strong>
              </span>
              <span className="whitespace-nowrap text-[#333D4B]">
                Dropbox 최신:{' '}
                <strong className="font-semibold text-[#3182F6]">
                  {dropboxRelease?.version
                    ? `v${dropboxRelease.version}${
                        dropboxRelease.size
                          ? ` (${(dropboxRelease.size / (1024 * 1024)).toFixed(1)}MB)`
                          : ''
                      }`
                    : dropboxRelease?.error
                    ? dropboxRelease.error
                    : '미설정'}
                </strong>
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              {versionSummary.slice(0, 3).map(([ver, count]) => {
                const isSelected = versionFilter === ver;
                return (
                  <button
                    key={ver}
                    type="button"
                    onClick={() => setVersionFilter((prev) => (prev === ver ? null : ver))}
                    className={`whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold transition-colors ${
                      isSelected
                        ? 'bg-[#3182F6] text-white'
                        : 'bg-[#F2F4F6] text-[#191F28] hover:bg-[#E5E8EB]'
                    }`}
                  >
                    {ver} · {count}곳
                  </button>
                );
              })}
              {versionSummary.length > 3 && (
                <button
                  type="button"
                  onClick={() => setShowAllVersions((prev) => !prev)}
                  className="whitespace-nowrap rounded-md bg-[#E8F3FF] px-2 py-0.5 text-xs font-semibold text-[#3182F6] transition-colors hover:bg-[#D6E8FF]"
                >
                  {showAllVersions ? '접기' : `+${versionSummary.length - 3}개 더보기`}
                </button>
              )}
              {versionFilter && (
                <button
                  type="button"
                  onClick={() => setVersionFilter(null)}
                  className="whitespace-nowrap rounded-md px-1.5 py-0.5 text-xs font-semibold text-[#333D4B] hover:bg-[#F2F4F6]"
                >
                  초기화
                </button>
              )}
            </div>
          </div>

          {/* 버전이 4개 이상일 때 펼침 그리드 */}
          {showAllVersions && versionSummary.length > 3 && (
            <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[#F2F4F6] pt-3 sm:grid-cols-5 md:grid-cols-6">
              {versionSummary.map(([ver, count]) => {
                const isSelected = versionFilter === ver;
                return (
                  <button
                    key={ver}
                    type="button"
                    onClick={() => setVersionFilter((prev) => (prev === ver ? null : ver))}
                    className={`flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                      isSelected
                        ? 'bg-[#3182F6] text-white'
                        : 'bg-[#F9FAFB] text-[#191F28] ring-1 ring-[#E5E8EB] hover:bg-[#F2F4F6]'
                    }`}
                  >
                    <span className="truncate">{ver}</span>
                    <span className={isSelected ? 'text-white/90' : 'text-[#333D4B]'}>
                      {count}곳
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* 검색 바 */}
        <section className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[#8B95A1]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="사찰명, 로그인 아이디, 발급자로 검색"
            className="h-10 w-full rounded-xl bg-white pr-9 pl-10 text-[13px] text-[#191F28] placeholder-[#8B95A1] shadow-[0_1px_4px_rgba(0,0,0,0.03)] ring-1 ring-[#E5E8EB] outline-none transition-all focus:ring-2 focus:ring-[#3182F6]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute top-1/2 right-2.5 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-[#8B95A1] hover:bg-[#F2F4F6] hover:text-[#191F28]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </section>

        {/* 에러 알림 */}
        {error && (
          <div className="rounded-xl bg-[#FFEEEE] px-4 py-3 text-[13px] font-medium text-[#F04452]">
            {error}
          </div>
        )}

        {/* 발급권한 계정 테이블 카드 */}
        {renderAccountSection(
          '발급권한 계정',
          '다른 사찰 계정을 발급할 수 있는 계정',
          issuerAccounts,
          'bg-[#E8F3FF] text-[#3182F6]',
          '발급권한이 부여된 계정이 없어요.'
        )}

        {/* 일반 사찰 계정 테이블 카드 */}
        {renderAccountSection(
          '일반 사찰 계정',
          '신도 관리 전용 일반 계정',
          regularAccounts,
          'bg-[#F2F4F6] text-[#6B7684]',
          '등록된 일반 사찰 계정이 없어요.'
        )}
      </main>

      <MasterAdminModal
        isOpen={isModalOpen}
        allowGrantCreatePermission={true}
        onClose={() => {
          setIsModalOpen(false);
          loadAccounts();
        }}
      />

      {/* 계정 정보 수정 및 비밀번호 재설정 모달 */}
      {editTarget && (
        <div
          className="fixed inset-0 z-[600] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
          onClick={() => !isSavingEdit && setEditTarget(null)}
        >
          <form
            onSubmit={handleSaveEdit}
            onClick={(event) => event.stopPropagation()}
            className="w-full max-w-[400px] overflow-hidden rounded-2xl bg-white shadow-[0_16px_48px_rgba(0,0,0,0.16)]"
          >
            <div className="flex items-center justify-between px-6 pt-5 pb-3">
              <div>
                <h3 className="text-[17px] font-bold tracking-tight text-[#191F28]">계정 정보 수정</h3>
                <p className="mt-0.5 font-mono text-xs text-[#8B95A1]">{editTarget.loginId}</p>
              </div>
              <button
                type="button"
                disabled={isSavingEdit}
                onClick={() => setEditTarget(null)}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[#8B95A1] hover:bg-[#F2F4F6] hover:text-[#191F28]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3.5 px-6 py-2">
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#4E5968]">사찰명</span>
                <input
                  value={editTempleName}
                  onChange={(event) => setEditTempleName(event.target.value)}
                  disabled={isSavingEdit}
                  maxLength={100}
                  className="h-10 w-full rounded-xl border border-[#E5E8EB] bg-[#F9FAFB] px-3.5 text-sm text-[#191F28] outline-none transition-all focus:border-[#3182F6] focus:bg-white focus:ring-2 focus:ring-[#3182F6]/15"
                />
              </label>

              <div className="flex items-center justify-between rounded-xl border border-[#E5E8EB] bg-[#F9FAFB] px-3.5 py-2.5">
                <div>
                  <p className="text-xs font-semibold text-[#191F28]">계정 생성 권한 부여</p>
                  <p className="mt-0.5 text-[11px] text-[#8B95A1]">
                    이 계정이 다른 사찰 계정을 발급할 수 있어요
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={editCanCreateTemple}
                  disabled={isSavingEdit}
                  onClick={() => setEditCanCreateTemple((prev) => !prev)}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full p-0.5 transition-colors duration-200 ease-out focus:outline-none disabled:opacity-50 ${
                    editCanCreateTemple ? 'bg-[#34C759]' : 'bg-[#D1D6DB]'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.2)] transition-transform duration-200 ease-out ${
                      editCanCreateTemple ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              <div className="border-t border-[#F2F4F6] pt-3">
                <p className="mb-2 text-xs font-semibold text-[#4E5968]">
                  비밀번호 재설정 <span className="font-normal text-[#8B95A1]">(변경 시에만 입력)</span>
                </p>
                <div className="space-y-2.5">
                  <input
                    type="password"
                    value={editNewPassword}
                    onChange={(event) => setEditNewPassword(event.target.value)}
                    disabled={isSavingEdit}
                    autoComplete="new-password"
                    placeholder="새 비밀번호 (10자 이상)"
                    className="h-10 w-full rounded-xl border border-[#E5E8EB] bg-[#F9FAFB] px-3.5 text-sm text-[#191F28] placeholder-[#B0B8C1] outline-none transition-all focus:border-[#3182F6] focus:bg-white focus:ring-2 focus:ring-[#3182F6]/15"
                  />
                  <input
                    type="password"
                    value={editConfirmPassword}
                    onChange={(event) => setEditConfirmPassword(event.target.value)}
                    disabled={isSavingEdit}
                    autoComplete="new-password"
                    placeholder="새 비밀번호 확인"
                    className="h-10 w-full rounded-xl border border-[#E5E8EB] bg-[#F9FAFB] px-3.5 text-sm text-[#191F28] placeholder-[#B0B8C1] outline-none transition-all focus:border-[#3182F6] focus:bg-white focus:ring-2 focus:ring-[#3182F6]/15"
                  />
                </div>
              </div>

              {editError && (
                <div className="rounded-xl bg-[#FFEEEE] px-3.5 py-2.5 text-[13px] font-medium text-[#F04452]">
                  {editError}
                </div>
              )}
            </div>

            <div className="mt-3 flex items-center justify-end gap-2 px-6 py-4">
              <button
                type="button"
                disabled={isSavingEdit}
                onClick={() => setEditTarget(null)}
                className="h-9 rounded-xl px-4 text-[13px] font-semibold text-[#4E5968] hover:bg-[#F2F4F6]"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={isSavingEdit}
                className="h-9 rounded-xl bg-[#3182F6] px-4 text-[13px] font-semibold text-white transition-colors hover:bg-[#1B64DA] disabled:opacity-50"
              >
                {isSavingEdit ? '저장 중...' : '저장'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 토스 스타일 커스텀 확인 다이얼로그 */}
      {confirmTarget && (
        <div
          className="fixed inset-0 z-[600] flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
          onClick={() => setConfirmTarget(null)}
        >
          <div
            className="w-full max-w-[340px] rounded-2xl bg-white p-6 shadow-[0_16px_48px_rgba(0,0,0,0.16)]"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 className="text-[17px] font-bold tracking-tight text-[#191F28]">
              {confirmTarget.isActive ? '계정을 비활성화할까요?' : '계정을 활성화할까요?'}
            </h3>
            <p className="mt-2 text-[13px] leading-5 text-[#4E5968]">
              <span className="font-semibold text-[#191F28]">{confirmTarget.templeName}</span>
              <span className="ml-1 font-mono text-xs text-[#8B95A1]">({confirmTarget.loginId})</span>
              {confirmTarget.isActive
                ? ' 계정의 로그인과 클라우드 접근이 즉시 차단돼요.'
                : ' 계정이 다시 앱에 로그인할 수 있게 돼요.'}
            </p>
            <div className="mt-5 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConfirmTarget(null)}
                className="h-10 rounded-xl bg-[#F2F4F6] text-[13px] font-semibold text-[#4E5968] transition-colors hover:bg-[#E5E8EB]"
              >
                취소
              </button>
              <button
                type="button"
                onClick={executeToggleActive}
                className={`h-10 rounded-xl text-[13px] font-semibold text-white transition-colors active:scale-[0.98] ${
                  confirmTarget.isActive
                    ? 'bg-[#F04452] hover:bg-[#D93845]'
                    : 'bg-[#3182F6] hover:bg-[#1B64DA]'
                }`}
              >
                {confirmTarget.isActive ? '비활성화' : '활성화'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 토스 스타일 하단 토스트 알림 */}
      {toastMessage && (
        <div className="pointer-events-none fixed inset-x-0 bottom-6 z-[650] flex justify-center px-4">
          <div className="rounded-full bg-[#191F28]/90 px-4 py-2.5 text-[13px] font-medium text-white shadow-lg backdrop-blur-sm">
            {toastMessage}
          </div>
        </div>
      )}
    </div>
  );
};
