import { useState, useMemo, useEffect, useRef, type CSSProperties } from 'react';
import { onIdTokenChanged } from 'firebase/auth';
import { auth, db, sparkAccounts } from './service/firebaseConfig';
import { createTempleSummary } from './service/templeSummary';
import { watchPcChecks } from './service/pcCheck';
import Header from './components/header';
import MemberTable from './components/memberTable';
import { LabelEditor } from './components/ui/labelEditor';
import { LabelList } from './components/ui/labelList';
import { useLabelBindings } from './hooks/useLabelBindings';
import { useUpdateCheck } from './hooks/useUpdateCheck';
import { UpdateCheckNotice } from './components/ui/updateCheckNotice';
import type { LabelItem } from './types/label';
import { ConfirmModal } from './components/ui/confirmModal';
import { SolapiSetupModal } from './components/ui/solapiSetupModal';
import { SmsSendModal } from './components/ui/smsSendModal';
import { SmsHistoryModal } from './components/ui/smsHistoryModal';
import { useMembers } from './hooks/useMembers';
import { useSMS } from './hooks/useSms';
import type { Member, Settings } from './types/member';
import { Button } from './components/ui/button';
import {
  getSolapiSettings,
  loadCloudSettings,
  saveCloudSettings,
  syncTempleSummary,
  saveTempleSolapi,
  saveTempleSolapiBalance,
  watchTempleSolapi,
  watchLabelAccess,
  type TempleSolapi,
  logTempleError,
  type TempleAccount,
} from './service/firebaseSyncService';

// 필터 타입 정의
type FilterType = '전체' | '사용중' | '한달전' | '2주전' | '종료';

interface DashboardProps {
  account?: TempleAccount | null;
  onLogout?: () => void;
}

const Dashboard = ({ account, onLogout }: DashboardProps) => {
  const [activeLocation, setActiveLocation] = useState<string>('전체');
  const [activeFilter, setActiveFilter] = useState<FilterType>('전체');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(50);
  const [sortKey, setSortKey] = useState('신도번호');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResetId, setSearchResetId] = useState(0);
  function selectCard(location: string, filter: FilterType) {
    setActiveLocation(location);
    setActiveFilter(filter);
    setSearchResetId(id => id + 1);
    setSearchQuery('');
    setPage(1);
  }

  const { members, memberRevision, totalCount, totalPages, isLoading, pageFailed, retryMembers, locationStats, handleUpload, handleDeleteMembers, refreshAll, settings: deviceSettings, handleUpdateSettings, handleExportExcel } = useMembers(
    activeLocation, activeFilter, page, limit, sortKey, sortDir, searchQuery
  );
  
  const [labelView, setLabelView] = useState<LabelItem | 'list' | null>(null);
  const [labelsEnabled, setLabelsEnabled] = useState(false);
  useEffect(() => {
    if (!account) return;
    return watchLabelAccess(account, enabled => {
      setLabelsEnabled(enabled);
      if (!enabled) setLabelView(null);
    });
  }, [account]);
  const labels = useLabelBindings(members, labelsEnabled);
  const { sendSMS, isSending } = useSMS();
  const [modalState, setModalState] = useState<{ isOpen: boolean; title: string; message: string; isAlert: boolean; onConfirm: () => void } | null>(null);
  const [localBalance, setLocalBalance] = useState<number | null>(null);
  const [templeSolapi, setTempleSolapi] = useState<TempleSolapi | null>(null);
  const [smsSetupFailed, setSmsSetupFailed] = useState(false);
  const [smsAttempt, setSmsAttempt] = useState(0);
  const [balanceRefresh, setBalanceRefresh] = useState(0);
  const templeId = account?.templeId;
  useEffect(() => {
    if (!db || !templeId || !account?.uid || account.isLocalMode || account.isMasterAdmin || !window.api?.replyPcCheck) return;
    return watchPcChecks(db, templeId, window.api.replyPcCheck);
  }, [templeId, account?.uid, account?.isLocalMode, account?.isMasterAdmin]);
  useEffect(() => {
    if (!auth || !templeId || !window.api?.refreshSmsToken) return;
    let cancelled = false;
    const stop = onIdTokenChanged(auth, async user => {
      if (!user || user.uid !== account?.uid) return;
      try {
        const token = await user.getIdToken();
        if (!cancelled) await window.api.refreshSmsToken(token);
      } catch { /* Expired tokens cannot authorize a send. */ }
    });
    return () => { cancelled = true; stop(); };
  }, [account?.uid, templeId]);
  const { solapiApiKey, solapiApiSecret, solapiSenderNumber } = getSolapiSettings(
    account?.offline ? undefined : templeId ? templeSolapi ?? undefined : deviceSettings
  );
  const settings = useMemo(() => ({
    ...deviceSettings, solapiApiKey, solapiApiSecret, solapiSenderNumber,
  }), [deviceSettings, solapiApiKey, solapiApiSecret, solapiSenderNumber]);
  const sharedBalance = useRef(templeSolapi?.balance);
  useEffect(() => { sharedBalance.current = templeSolapi?.balance; }, [templeSolapi]);
  const solapiBalance = templeId ? templeSolapi?.balance ?? null : localBalance;

  useEffect(() => {
    if (totalPages > 0 && page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  useEffect(() => {
    setTempleSolapi(null);
    setSmsSetupFailed(false);
    if (!templeId || account?.offline) return;
    return watchTempleSolapi(templeId, setTempleSolapi, () => setSmsSetupFailed(true));
  }, [templeId, account?.uid, account?.offline, smsAttempt]);

  useEffect(() => {
    if (!account?.uid || !templeId) return;
    let cancelled = false;
    Promise.all([
      window.api?.loadSettings?.().catch(() => null),
      loadCloudSettings(account.uid),
    ]).then(([localSaved, cloudData]) => {
      if (cancelled || !cloudData?.settings) return;
      const preferences = { ...cloudData.settings };
      delete preferences.solapiApiKey;
      delete preferences.solapiApiSecret;
      delete preferences.solapiSenderNumber;
      return handleUpdateSettings({ ...deviceSettings, ...preferences, ...localSaved });
    }).catch((error) => console.warn('[Firebase] 설정 적용 실패:', error));
    return () => { cancelled = true; };
    // 로그인할 때만 기존 환경설정을 가져온다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account?.uid, templeId]);

  const handleSaveAndSyncSettings = async (newSettings: Settings) => {
    if (!templeId || !account?.uid) {
      await handleUpdateSettings(newSettings);
      return;
    }
    const preferences = { ...newSettings };
    delete preferences.solapiApiKey;
    delete preferences.solapiApiSecret;
    delete preferences.solapiSenderNumber;
    await handleUpdateSettings({ ...preferences, ...getSolapiSettings(deviceSettings) });
    if (!account.offline) await saveCloudSettings(account.uid, { settings: preferences });
  };

  const handleSaveSolapi = async (newSettings: Settings) => {
    if (account?.offline) throw new Error('인터넷 연결 후 문자 설정을 저장해 주세요.');
    if (templeId) {
      await saveTempleSolapi(templeId, newSettings, templeSolapi);
      setBalanceRefresh((value) => value + 1);
    } else {
      await handleUpdateSettings(newSettings);
    }
  };

  const summary = useRef<ReturnType<typeof createTempleSummary> | null>(null);
  const summaryUid = account?.isMasterAdmin || account?.isLocalMode ? undefined : account?.uid;
  const initialSummary = account?.initialSummary;
  useEffect(() => {
    if (!summaryUid || !window.api) return;
    const session = window.api.sessionId();
    const active = () => auth?.currentUser?.uid === summaryUid && session === window.api.sessionId();
    const queue = createTempleSummary(initialSummary, async patch => {
      if (active()) await syncTempleSummary(summaryUid, patch);
    }, message => {
      if (active()) void logTempleError(summaryUid, 'MDB_SYNC', message);
    });
    summary.current = queue;
    const stopClosing = window.api.onSummaryClose?.(queue.finish);
    let receivedStatus = false;
    const stop = window.api.onMdbSyncStatus(status => {
      receivedStatus = true;
      queue.status(status);
    });
    // Reconcile from the local DB after closing a session before its next flush.
    void window.api.getMdbSyncStatus().then(status => {
      if (!receivedStatus && (status.syncedAt || status.state === 'error' || initialSummary?.mdbStatus)) {
        queue.status(status);
      }
    }).catch(() => {});
    void window.api.getAppVersion().then(queue.version).catch(() => {});
    return () => {
      stop();
      stopClosing?.();
      queue.dispose();
      summary.current = null;
    };
  }, [summaryUid, initialSummary]);

  useEffect(() => {
    summary.current?.setOnline(!account?.offline);
  }, [summaryUid, initialSummary, account?.offline]);

  useEffect(() => {
    summary.current?.stats(locationStats);
  }, [summaryUid, initialSummary, locationStats]);

  useEffect(() => {
    const credentials = { solapiApiKey, solapiApiSecret, solapiSenderNumber };
    void window.api?.setSolapiSession?.(credentials).catch(console.error);
    return () => { void window.api?.setSolapiSession?.(null).catch(() => {}); };
  }, [solapiApiKey, solapiApiSecret, solapiSenderNumber]);

  useEffect(() => {
    if (!window.api || !solapiApiKey || !solapiApiSecret) {
      setLocalBalance(null);
      return;
    }
    let cancelled = false;
    let checking = false;
    const refreshBalance = async () => {
      if (checking) return;
      checking = true;
      try {
        const result = await window.api.getSolapiBalance({ apiKey: solapiApiKey, apiSecret: solapiApiSecret });
        if (cancelled || !result.success || result.balance === undefined) return;
        const data = result.balance;
        const balance = typeof data === 'object' && data !== null
          ? Number(data.balance || 0) + Number(data.point || 0)
          : Number(data);
        if (!Number.isFinite(balance)) return;
        if (templeId) {
          await saveTempleSolapiBalance(templeId, { solapiApiKey, solapiApiSecret, solapiSenderNumber }, balance, sharedBalance.current);
        } else {
          setLocalBalance(balance);
        }
      } catch (error) {
        if (!cancelled) console.warn('솔라피 잔액을 갱신하지 못했습니다.', error);
      } finally {
        checking = false;
      }
    };
    void refreshBalance();
    // Each cloud balance check also verifies account and temple on the server.
    // Saving settings and successful manual sends still trigger immediate refreshes.
    const timer = window.setInterval(refreshBalance, sparkAccounts && templeId ? 30 * 60_000 : 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [templeId, solapiApiKey, solapiApiSecret, solapiSenderNumber, balanceRefresh]);

  // SMS 관련 상태
  const [isSetupModalOpen, setIsSetupModalOpen] = useState(false);
  const [isSendModalOpen, setIsSendModalOpen] = useState(false);
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
  const [historyError, setHistoryError] = useState(false);
  useEffect(() => window.api?.onHistoryWriteFailed(() => setHistoryError(true)), []);
  const updateCheck = useUpdateCheck();
  const [mdbNotice, setMdbNotice] = useState('');
  useEffect(() => {
    if (!window.api?.getMdbSyncStatus) return;
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      try {
        // 신규 파일의 전체 조회가 실패해도 기존 명단으로 계속 발송할 수 있는 경우가 있다.
        const status = await window.api.getMdbSyncStatus();
        if (revision !== request) return;
        setMdbNotice(status.canSend !== false ? '' : status.state === 'error'
          ? 'MDB 연동을 확인할 수 없어 문자 발송을 보류합니다. MDB 설정에서 연결 상태와 오류를 확인해 주세요.'
          : 'MDB 변경 사항을 확인하는 동안 문자 발송을 보류합니다.');
      } catch {
        if (revision === request) setMdbNotice('MDB 연동 상태를 확인할 수 없습니다. 발송 전 연결 상태를 확인해 주세요.');
      }
    };
    const unsubscribe = window.api.onMdbSyncStatus(status => {
      if (status.state === 'syncing') {
        ++revision;
        setMdbNotice('MDB 변경 사항을 확인하는 동안 문자 발송을 보류합니다.');
      } else void refresh();
    });
    void refresh();
    return () => { ++revision; unsubscribe(); };
  }, []);
  const [smsTargets, setSmsTargets] = useState<Member[]>([]);
  const [isCardsExpanded, setIsCardsExpanded] = useState(false);
  const cardsGridRef = useRef<HTMLDivElement>(null);
  const [cardRowHeights, setCardRowHeights] = useState<{ collapsed: number; expanded: number }>({
    collapsed: 120,
    expanded: 320,
  });

  // 단체 발송 로직은 삭제됨 (Header 버튼 제거)

  // 선택 발송 (멤버테이블)
  const handleSendSelected = (targets: Member[]) => {
    if (targets.length === 0) return;
    openSmsFlow(targets);
  };

  const openSmsFlow = (targets: Member[]) => {
    if (!settings.solapiApiKey || !settings.solapiApiSecret || !settings.solapiSenderNumber) {
      setIsSetupModalOpen(true);
      return;
    }
    setSmsTargets(targets);
    setIsSendModalOpen(true);
  };

  const handleExecuteSend = async (recipients: Member[], message: string, imageBase64?: string) => {
    const session = window.api?.sessionId();
    const result = await sendSMS({
      targets: recipients,
      message,
      imageBase64,
    });
    
    if (session !== window.api?.sessionId()) return;
    if (result.historyWarning) setHistoryError(true);
    if (result.deliveryStatus === 'unknown') {
      setIsSendModalOpen(false);
      setModalState({
        isOpen: true,
        title: '접수 확인 필요',
        message: result.error || '접수 결과가 불분명합니다. 재발송 전에 솔라피 발송 내역을 확인해 주세요.',
        isAlert: true,
        onConfirm: () => setModalState(null),
      });
      await refreshAll();
    } else if (result.success) {
      setBalanceRefresh((value) => value + 1);
      setIsSendModalOpen(false);
      await refreshAll();
      const failedCount = result.failedCount || 0;
      const successCount = result.successCount ?? recipients.length;
      setModalState({
        isOpen: true,
        title: result.partial ? '일부 발송 실패' : '발송 완료',
        message: result.partial
          ? `${recipients.length}명 중 ${successCount}명은 접수되었고 ${failedCount}명은 실패했습니다. 발송 이력에서 실패 사유를 확인해 주세요.`
          : `${successCount}명에게 문자를 성공적으로 접수했습니다.`,
        isAlert: true,
        onConfirm: () => setModalState(null),
      });
    } else {
      let errorMsg = result.error || '';
      logTempleError(account?.uid, 'SMS_SEND', errorMsg || '문자 발송 실패', {
        targetCount: recipients.length,
        hasImage: Boolean(imageBase64),
      });
      if (errorMsg.includes('존재하지 않습니다') || errorMsg.includes('유효한 수신자')) {
        errorMsg += '\n\n💡 팁: 솔라피 홈페이지에 [발신번호]가 등록되어 있지 않거나, 수신자의 휴대폰 번호가 올바르지 않으면 발송이 거부됩니다. 솔라피 사이트에서 발신번호 인증을 꼭 완료해 주세요.';
      }
      
      setModalState({
        isOpen: true,
        title: '발송 실패',
        message: `문자 발송 중 오류가 발생했습니다.\n${errorMsg}`,
        isAlert: true,
        onConfirm: () => setModalState(null),
      });
    }
  };

  // 위치 목록 추출 (locationStats가 변경될 때만 계산)
  const locations = useMemo(() => {
    const locSet = new Set(Object.keys(locationStats || {}));
    return ['전체', ...Array.from(locSet).filter(l => l !== '전체').sort()];
  }, [locationStats]);

  // '전체' 카드 제거에 따른 기본 위치 자동 설정 및 초기화 대응
  const locationInitialized = useRef(false);
  useEffect(() => {
    const availableLocs = locations.filter(l => l !== '전체');
    if (availableLocs.length === 0) {
      locationInitialized.current = false;
      if (activeLocation !== '전체') {
        setActiveLocation('전체');
      }
      return;
    }
    if (!locationInitialized.current || activeLocation === '전체' || !availableLocs.includes(activeLocation)) {
      locationInitialized.current = true;
      setActiveLocation(availableLocs[0]);
    }
  }, [locations, activeLocation]);

  // 카드 높이에 맞춰 접기(1줄 높이) / 펼치기(전체 카드 높이) 동적 계산
  useEffect(() => {
    const el = cardsGridRef.current;
    if (!el) return;

    const measure = () => {
      const children = Array.from(el.children) as HTMLElement[];
      if (children.length === 0) {
        setCardRowHeights({ collapsed: 0, expanded: 0 });
        return;
      }
      const firstTop = children[0].offsetTop;
      let firstRowMaxHeight = 0;
      for (const child of children) {
        if (Math.abs(child.offsetTop - firstTop) <= 4) {
          firstRowMaxHeight = Math.max(firstRowMaxHeight, child.offsetHeight);
        }
      }
      const totalHeight = el.scrollHeight;
      const maxViewportAllowance = Math.round(window.innerHeight * 0.42);
      setCardRowHeights({
        collapsed: firstRowMaxHeight + 12,
        expanded: Math.min(Math.max(totalHeight + 12, firstRowMaxHeight + 12), maxViewportAllowance),
      });
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [locations, settings.menuFontSize]);

  const menuFontStyle = {
    '--menu-font-size': `${settings.menuFontSize ?? 14}px`,
  } as CSSProperties;

  const visibleLocations = locations.filter(l => l !== '전체');

  const handleRestored = async () => {
    setSmsTargets([]);
    setIsSendModalOpen(false);
    setModalState(null);
    selectCard('전체', '전체');
    locationInitialized.current = false;
    await refreshAll({ restored: true });
  };

  return (
    <div className="min-h-screen bg-slate-50/50 w-full overflow-x-hidden">
      <div className="flex h-screen w-full min-w-0 flex-col overflow-y-auto">
        {/* 상단 헤더 영역 */}
        <div className="shrink-0 px-4 pt-4 pb-2 lg:px-10 lg:pt-8 lg:pb-4">
          <UpdateCheckNotice check={updateCheck} />
          {mdbNotice && !updateCheck.pending && (
            <div role="status" className="mb-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              {mdbNotice}
            </div>
          )}
          {historyError && (
            <div role="alert" className="mb-3 flex items-center justify-between rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
              <span>문자 이력을 저장하지 못했습니다. 재발송 전에 솔라피 접수 내역과 디스크 여유 공간을 확인해 주세요.</span>
              <button onClick={() => setHistoryError(false)}>닫기</button>
            </div>
          )}
          {labels.failure && (
            <div role="alert" className="mb-2 flex items-center gap-4 rounded-lg bg-amber-50 px-4 py-2 text-sm text-amber-900">
              {labels.failure === 'lookup' ? <>
                명패 연결을 불러오지 못했습니다.
                <button className="font-semibold underline" onClick={labels.refresh}>명패 다시 조회</button>
              </> : <>
                명단과 명패 정보가 일치하지 않습니다. 명단을 새로고침하면 회원 선택이 해제됩니다.
                <button className="shrink-0 font-semibold underline" onClick={() => void refreshAll()}>명단 새로고침</button>
              </>}
            </div>
          )}
          {account?.offline && <div role="status" className="mb-3 rounded-lg bg-amber-50 px-4 py-2 text-sm text-amber-900">
            오프라인 · 명단과 MDB 작업은 이 PC에 저장됩니다. 문자 발송은 연결 및 권한 확인 후 재개됩니다.
          </div>}
          {smsSetupFailed && <div role="alert" className="mb-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            문자 설정을 확인하지 못해 이 PC의 발송을 보류했습니다.
            <button className="ml-3 underline" onClick={() => setSmsAttempt(n => n + 1)}>다시 확인</button>
          </div>}
          <Header
            onOpenLabels={labelsEnabled ? () => setLabelView('list') : undefined}
            settings={settings}
            onUpdateSettings={handleSaveAndSyncSettings}
            hasMembers={visibleLocations.length > 0 || members.length > 0}
            onOpenSolapiSetup={() => setIsSetupModalOpen(true)}
            onOpenSmsHistory={() => setIsHistoryModalOpen(true)}
            solapiBalance={solapiBalance}
            onMdbSynced={refreshAll}
            updateCheck={updateCheck}
            onRestored={handleRestored}
            onUploadExcel={handleUpload}
            onExportExcel={handleExportExcel}
            locations={locations}
            account={account}
            onLogout={onLogout && (async () => {
              const queue = summary.current;
              await queue?.finish();
              if (summary.current === queue) onLogout();
            })}
          />
        </div>

        {/* 종합 관제탑 Grid UI (컴팩트 버전) */}
        {visibleLocations.length > 0 && (
          <>
            <div className="menu-font-scope flex shrink-0 justify-end px-4 mb-1 lg:px-10" style={menuFontStyle}>
              <Button variant="ghost" size="sm" className="h-6 text-xs text-slate-500 hover:text-slate-800" onClick={() => setIsCardsExpanded(!isCardsExpanded)}>
                {isCardsExpanded ? '카드 접기' : '카드 펼치기'}
              </Button>
            </div>
            <div
              className={`menu-font-scope shrink-0 px-4 lg:px-10 mb-4 pb-2 custom-scrollbar transition-all duration-300 ${isCardsExpanded ? 'overflow-y-auto' : 'overflow-hidden'}`}
              style={{
                ...menuFontStyle,
                maxHeight: isCardsExpanded ? `${cardRowHeights.expanded}px` : `${cardRowHeights.collapsed}px`,
              }}
            >
              <div ref={cardsGridRef} className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 p-0.5">
                {visibleLocations.map(loc => {
                  const stat = locationStats[loc] || { total: 0, active: 0, twoWeeks: 0, oneMonth: 0, expired: 0 };
                  const isSelected = activeLocation === loc;

                  // 뱃지 색상 - 선택 여부 무관하게 항상 동일
                  const BADGE_COLORS: Record<string, string> = {
                    '전체':  'bg-slate-100 text-slate-700 hover:bg-slate-200',
                    '사용중': 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200',
                    '한달전': 'bg-amber-100 text-amber-700 hover:bg-amber-200',
                    '2주전': 'bg-orange-100 text-orange-700 hover:bg-orange-200',
                    '종료':  'bg-red-100 text-red-700 hover:bg-red-200',
                  };
                  const getBadgeClass = (filter: string) => {
                    const base = 'flex gap-1 items-center px-1.5 py-0.5 rounded transition-all';
                    const color = BADGE_COLORS[filter] || 'bg-slate-100 text-slate-700';
                    const active = isSelected && activeFilter === filter
                      ? 'ring-2 ring-current ring-offset-1 font-bold shadow'
                      : '';
                    return `${base} ${color} ${active}`.trim();
                  };

                  return (
                    <div 
                      key={loc}
                      className={`relative p-3 rounded-xl border transition-all duration-200 ease-in-out ${
                        isSelected 
                          ? 'bg-blue-50/90 text-blue-950 border-blue-500 shadow-md ring-2 ring-blue-500/20' 
                          : 'bg-white text-slate-700 border-slate-200 shadow-sm hover:shadow-md'
                      }`}
                    >
                      <h3 
                        className={`font-bold text-[15px] mb-2 whitespace-normal break-words border-b pb-1.5 cursor-pointer hover:opacity-80 ${
                          isSelected ? 'border-blue-200 text-blue-900' : 'border-slate-100 text-slate-800'
                        }`}
                        onClick={() => { selectCard(loc, '전체'); }}
                      >
                        {loc}
                      </h3>
                      <div className="flex flex-wrap gap-1.5 text-[11px]">
                        <button className={getBadgeClass('전체')} onClick={() => { selectCard(loc, '전체'); }}>
                          <span className="font-medium opacity-80">총인원</span>
                          <span className="font-bold text-[12px]">{stat.total.toLocaleString()}</span>
                        </button>
                        <button className={getBadgeClass('사용중')} onClick={() => { selectCard(loc, '사용중'); }}>
                          <span className="font-medium opacity-80">사용중</span>
                          <span className="font-bold text-[12px]">{stat.active.toLocaleString()}</span>
                        </button>
                        <button className={getBadgeClass('한달전')} onClick={() => { selectCard(loc, '한달전'); }}>
                          <span className="font-medium opacity-80">1달전</span>
                          <span className="font-bold text-[12px]">{stat.oneMonth.toLocaleString()}</span>
                        </button>
                        <button className={getBadgeClass('2주전')} onClick={() => { selectCard(loc, '2주전'); }}>
                          <span className="font-medium opacity-80">2주전</span>
                          <span className="font-bold text-[12px]">{stat.twoWeeks.toLocaleString()}</span>
                        </button>
                        <button className={getBadgeClass('종료')} onClick={() => { selectCard(loc, '종료'); }}>
                          <span className="font-medium opacity-80">만료</span>
                          <span className="font-bold text-[12px]">{stat.expired.toLocaleString()}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}

        {/* 메인 테이블 영역 */}
        <div className="min-h-[340px] w-full min-w-0 flex-1 overflow-hidden px-4 pb-4 lg:px-10 lg:pb-10">
          <div className="h-full bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden flex flex-col w-full min-w-0">
            <MemberTable
              labelItems={labels.items}
              onOpenLabel={labelsEnabled ? setLabelView : undefined}
              members={members}
              totalCount={totalCount}
              totalPages={totalPages}
              currentPage={page}
              itemsPerPage={limit}
              isLoading={isLoading}
              pageFailed={pageFailed}
              onRetry={retryMembers}
              sortConfig={{ key: sortKey, direction: sortDir }}
              searchQuery={searchQuery}
              searchResetId={searchResetId}
              filterResetKey={`${activeLocation}|${activeFilter}|${searchQuery}|${memberRevision}`}
              onPageChange={(p) => { setPage(p); }}
              onItemsPerPageChange={(l) => { setLimit(l); setPage(1); }}
              onSortChange={(k, d) => {
                if (d === null) {
                  setSortKey('신도번호');
                  setSortDir('desc');
                } else {
                  setSortKey(k);
                  setSortDir(d);
                }
                setPage(1);
              }}
              onSearchChange={(q) => { setSearchQuery(q); setPage(1); }}
              onDeleteMembers={handleDeleteMembers}
              onSendSelected={handleSendSelected}
              settings={settings}
            />
          </div>
        </div>
      </div>

      <div className="menu-font-scope" style={menuFontStyle}>
        <ConfirmModal
          isOpen={modalState?.isOpen || false}
          title={modalState?.title || ''}
          message={modalState?.message || ''}
          isAlert={modalState?.isAlert}
          onConfirm={modalState?.onConfirm || (() => {})}
          onCancel={() => setModalState(null)}
        />
      </div>

      <div className="menu-font-scope" style={menuFontStyle}>
        <SolapiSetupModal
          isOpen={isSetupModalOpen}
          onClose={() => setIsSetupModalOpen(false)}
          settings={settings}
          onSaveSettings={handleSaveSolapi}
          onSuccess={() => {
            setModalState({
              isOpen: true,
              title: '연동 성공',
              message: '사찰의 공용 솔라피 설정을 저장했습니다.\n이제 문자 발송이 가능합니다.',
              isAlert: true,
              onConfirm: () => setModalState(null),
            });
          }}
        />
      </div>

      {labelView === 'list' ? (
        <LabelList
          templeName={account?.templeName} revision={memberRevision}
          onChanged={labels.refresh} onClose={() => setLabelView(null)}
        />
      ) : labelView && (
        <LabelEditor
          initial={labelView} templeName={account?.templeName}
          onChanged={labels.refresh} onClose={() => setLabelView(null)}
        />
      )}

      <SmsSendModal 
        isOpen={isSendModalOpen}
        onClose={() => setIsSendModalOpen(false)}
        targets={smsTargets}
        onSend={handleExecuteSend}
        isSending={isSending}
        onAlert={(msg) => {
          setModalState({
            isOpen: true,
            title: '알림',
            message: msg,
            isAlert: true,
            onConfirm: () => setModalState(null),
          });
        }}
      />

      <div className="menu-font-scope" style={menuFontStyle}>
        {isHistoryModalOpen && <SmsHistoryModal
          isOpen
          onClose={() => { setIsHistoryModalOpen(false); void refreshAll(); }}
        />}
      </div>
    </div>
  );
};

export default Dashboard;
