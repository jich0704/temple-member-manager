import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Member, Settings } from '../types/member';

const ALL_LOCATION = '전체';
const RECENT_SMS_DATE = '최근발송일';

type RefreshOptions = {
  clear?: boolean;
  restored?: boolean;
};

const DEFAULT_SETTINGS: Settings = {
  warningDays: 30,
  criticalDays: 14,
  warningColor: 'from-orange-400 to-orange-500',
  criticalColor: 'from-red-500 to-red-600',
  expiredColor: 'from-slate-500 to-slate-600',
  safeColor: 'from-green-500 to-emerald-500',
  memberListFontSize: 14,
  menuFontSize: 14,
};

const formatDate = (dateValue: string) => {
  const d = new Date(dateValue);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const normalizePhone = (value: unknown) => String(value || '').replace(/[^0-9]/g, '');
const getMemberPhone = (member: Member) =>
  normalizePhone(member.phone || member['휴대폰'] || member['전화번호'] || member['연락처']);

export const useMembers = (
  activeLocation: string = ALL_LOCATION,
  activeFilter: string = '전체',
  page: number = 1,
  limit: number = 50,
  sortKey: string = '신도번호',
  sortDir: 'asc' | 'desc' = 'desc',
  searchQuery: string = ''
) => {
  const [members, setMembers] = useState<Member[]>([]);
  const [memberRevision, setMemberRevision] = useState(0);
  const mounted = useRef(false);
  const [session] = useState(() => window.api?.sessionId());
  const isCurrent = useCallback(() => mounted.current && !!session && window.api?.sessionId() === session, [session]);
  const checkSession = useCallback(() => {
    if (!isCurrent()) throw new Error('로그인 계정이 변경되어 작업을 중단했습니다.');
  }, [isCurrent]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  // 초기값 true → 마운트 직후 "데이터 없음" 깜빡임 방지
  const [isLoading, setIsLoading] = useState(true);
  const [pageFailed, setPageFailed] = useState(false);
  const [initAttempt, setInitAttempt] = useState(0);
  const [locationStats, setLocationStats] = useState<Record<string, {
    total: number; expired: number; twoWeeks: number; oneMonth: number; active: number
  }>>({});
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);

  // ref 관리 → 변경 시 reloadMembers 재생성 방지
  const settingsRef = useRef<Settings>(DEFAULT_SETTINGS);
  const isInitialized = useRef(false);       // init 완료 여부
  const suppressEffect = useRef(true);       // init 직후 effect 중복 실행 억제
  const reloadMembersRef = useRef<(reportError?: boolean) => Promise<void>>(async () => {});
  // 최신 요청만 화면 상태를 바꾸도록 보장한다. 대용량 목록 조회가 겹쳐도
  // 먼저 시작된 요청의 오래된 응답이 최신 목록을 덮어쓰지 않는다.
  const memberRequestIdRef = useRef(0);
  const pageInFlight = useRef<Promise<unknown> | null>(null);
  const statsRequestIdRef = useRef(0);

  // settings state → ref 동기화
  useEffect(() => { settingsRef.current = settings; }, [settings]);

  // ─── 회원 데이터 로드 ────────────────────────────────────────────────────
  const reloadMembers = useCallback(async (reportError = false) => {
    if (!isInitialized.current || !isCurrent()) return;
    if (!window.api?.getMembersPage) {
      setIsLoading(false);
      return;
    }
    const requestId = ++memberRequestIdRef.current;
    let redirectingPage = false;
    setIsLoading(true);
    setPageFailed(false);
    try {
      // Only the most recent pending filter may start after the current page.
      if (pageInFlight.current) {
        await pageInFlight.current.catch(() => undefined);
        if (!isCurrent() || requestId !== memberRequestIdRef.current) return;
      }
      const s = settingsRef.current;
      const request = window.api.getMembersPage({
        page, limit, location: activeLocation,
        statusFilter: activeFilter, search: searchQuery,
        sortKey, sortDir,
        warningDays: s.warningDays, criticalDays: s.criticalDays,
      });
      pageInFlight.current = request;
      const pageData = await request.finally(() => {
        if (pageInFlight.current === request) pageInFlight.current = null;
      });
      if (!isCurrent() || requestId !== memberRequestIdRef.current) return;
      if (!pageData) throw new Error('회원 조회 결과가 없습니다.');
      // Dashboard moves to the last remaining page. Keep loading until that
      // request finishes instead of publishing an empty out-of-range page.
      if (pageData.totalPages > 0 && page > pageData.totalPages) {
        redirectingPage = true;
        setTotalCount(pageData.totalCount);
        setTotalPages(pageData.totalPages);
        return;
      }
      const latest = await window.api.getSmsHistory({
        latest: pageData.members.map(member => ({
          index: member.index, phone: getMemberPhone(member),
          source: member.source, mdbReceiveMemberId: member.mdbReceiveMemberId,
          위치명: member['위치명'], 인등위치: member['인등위치'],
          인등번호: member['인등번호'], 신도번호: member['신도번호'],
          name: String(member.name || member['동참자'] || member['대주'] || member['이름'] || '이름없음'),
        })),
      }).catch(() => [] as Array<string | null>);
      if (!isCurrent() || requestId !== memberRequestIdRef.current) return;
      setMembers(pageData.members.map((member, i) => ({
        ...member,
        [RECENT_SMS_DATE]: latest[i] ? formatDate(latest[i]) : '-',
      })));
      setTotalCount(pageData.totalCount);
      setTotalPages(pageData.totalPages);
    } catch (e) {
      if (isCurrent() && requestId === memberRequestIdRef.current) {
        // Never enable actions on the previous filter's rows after a failed read.
        setMembers([]);
        setTotalCount(0);
        setTotalPages(0);
        setPageFailed(true);
        console.error('회원 로딩 실패:', e);
        if (reportError) throw e;
      }
    } finally {
      if (isCurrent() && !redirectingPage && requestId === memberRequestIdRef.current) {
        setIsLoading(false);
      }
    }
  }, [page, limit, activeLocation, activeFilter, searchQuery, sortKey, sortDir, isCurrent]);

  // Invalidate older requests and lock actions before the new filter paints.
  useLayoutEffect(() => {
    reloadMembersRef.current = reloadMembers;
    if (!isInitialized.current) return;
    if (suppressEffect.current) {
      suppressEffect.current = false;
      return;
    }
    reloadMembers();
  }, [reloadMembers]);

  // A page retry alone cannot recover missing settings or location filters.
  const retryMembers = useCallback(() => {
    if (!isCurrent()) return;
    if (isInitialized.current) {
      void reloadMembersRef.current();
      return;
    }
    setPageFailed(false);
    setIsLoading(true);
    setInitAttempt(value => value + 1);
  }, [isCurrent]);

  useEffect(() => {
    let isMounted = true;
    mounted.current = true;
    // An init retry may be cancelled independently of the login session.
    const active = () => isMounted && isCurrent();

    const init = async () => {
      if (!window.api) { setIsLoading(false); return; }
      if (!active()) return;

      // 1) settings
      let currentSettings = DEFAULT_SETTINGS;
      if (window.api.loadSettings) {
        const data = await window.api.loadSettings();
        if (!active()) return;
        if (data) {
          currentSettings = { ...DEFAULT_SETTINGS, ...data };
          settingsRef.current = currentSettings;
          setSettings(currentSettings);
        }
      }
      // 2) stats
      const statsData = await window.api.getLocationStats({
        warningDays: currentSettings.warningDays,
        criticalDays: currentSettings.criticalDays,
      });
      if (!active()) return;
      if (statsData) setLocationStats(statsData);

      isInitialized.current = true;

      // Dashboard의 위치 자동 선택(setActiveLocation)이 React 배치 처리된 뒤
      // 최신 reloadMembers(올바른 activeLocation 포함)를 1회만 호출
      setTimeout(() => {
        if (active()) {
          suppressEffect.current = false;
          reloadMembersRef.current();
        }
      }, 0);
    };

    void init().catch(error => {
      if (active()) {
        console.error('회원 정보 초기화 실패', error);
        setPageFailed(true);
        setIsLoading(false);
      }
    });
    return () => { isMounted = false; mounted.current = false; };
  }, [initAttempt, isCurrent]);

  // ─── stats + SMS 리프레시 ────────────────────────────────────────────────
  const loadStats = useCallback(async () => {
    if (!isCurrent()) return;
    const requestId = ++statsRequestIdRef.current;
    const s = settingsRef.current;
    try {
      const statsData = await window.api.getLocationStats({
        warningDays: s.warningDays, criticalDays: s.criticalDays,
      });
      if (isCurrent() && statsData && requestId === statsRequestIdRef.current) setLocationStats(statsData);
    } catch (error) {
      if (isCurrent() && requestId === statsRequestIdRef.current) throw error;
    }

  }, [isCurrent]);

  const handleUpdateSettings = useCallback(async (newSettings: Settings) => {
    checkSession();
    settingsRef.current = newSettings;
    setSettings(newSettings);
    if (window.api?.saveSettings) await window.api.saveSettings(newSettings);
  }, [checkSession]);

  const handleUpload = useCallback(async (parsed: Member[]) => {
    checkSession();
    if (parsed.length === 0) throw new Error('회원 데이터가 없는 엑셀 파일입니다.');
    if (!window.api?.activateExcelSource) throw new Error('데스크톱 앱 환경에서만 엑셀 데이터를 저장할 수 있습니다.');
    const result = await window.api.activateExcelSource(parsed);
    checkSession();
    if (!result.ok) throw new Error(result.error || '엑셀 데이터를 저장하지 못했습니다.');
    setMemberRevision((value) => value + 1);
    if (result.warning) window.alert(result.warning);
    await loadStats();
    await reloadMembersRef.current();
    return parsed.length;
  }, [loadStats, checkSession]);

  const handleDeleteMembers = useCallback(async (targets: Member[]) => {
    checkSession();
    try {
      const result = await window.api!.deleteMembers(targets, { summaryOnly: true });
      if (!Array.isArray(result) && result.blocked) {
        if (isCurrent()) window.alert(result.message);
        return;
      }
      if (!isCurrent()) return;
      // Do not leave deleted rows selectable while the next page is being read.
      const removed = new Set(targets.map(member => member.index));
      setMembers(rows => rows.filter(member => !removed.has(member.index)));
    } catch (error) {
      if (!isCurrent()) return;
      window.alert(error instanceof Error ? error.message : '회원 삭제에 실패했습니다.');
    }
    if (!isCurrent()) return;
    setMemberRevision((value) => value + 1);
    const [, counts] = await Promise.allSettled([reloadMembersRef.current(), loadStats()]);
    if (!isCurrent()) return;
    if (counts.status === 'rejected') {
      window.alert('회원 통계 갱신에 실패했습니다. 다시 로그인해 최신 통계를 확인해 주세요.');
    }
  }, [loadStats, checkSession, isCurrent]);

  const stats = useMemo(() => {
    if (!locationStats) return { total: 0, expired: 0, twoWeeks: 0, oneMonth: 0 };
    const curr = locationStats[activeLocation === ALL_LOCATION ? '전체' : activeLocation]
      || { total: 0, expired: 0, twoWeeks: 0, oneMonth: 0 };
    return { total: curr.total, expired: curr.expired, twoWeeks: curr.twoWeeks, oneMonth: curr.oneMonth };
  }, [locationStats, activeLocation]);

  const handleExportExcel = useCallback(async () => {
    if (!window.api?.getMembersPage) throw new Error('데스크톱 앱 환경에서만 백업 파일을 만들 수 있습니다.');
    checkSession();
    const { exportToExcel } = await import('../service/excelService');
    checkSession();
    const s = settingsRef.current;
    const allData = await window.api.getMembersPage({
      page: 1, limit: 1000000,
      // 백업은 현재 카드/검색 필터와 무관하게 전체 회원 데이터를 대상으로 한다.
      location: ALL_LOCATION, statusFilter: '전체',
      search: '', sortKey: '신도번호', sortDir: 'asc',
      warningDays: s.warningDays, criticalDays: s.criticalDays,
    });
    checkSession();
    if (allData.members.length !== allData.totalCount) throw new Error('전체 회원 수와 조회 결과가 달라 백업을 중단했습니다.');
    if (!allData.members.length) throw new Error('내보낼 회원 데이터가 없습니다.');
    exportToExcel(allData.members);
    return allData.members.length;
  }, [checkSession]);

  const refreshAll = useCallback(async ({ clear = false, restored = false }: RefreshOptions = {}) => {
    if (!isCurrent()) return;
    setMemberRevision((value) => value + 1);
    if (clear || restored) {
      // DB 초기화가 성공한 직후에는 재조회 완료를 기다리지 않고 기존 행을 즉시 숨긴다.
      // 동시에 진행 중이던 이전 조회 결과도 무효화한다.
      memberRequestIdRef.current += 1;
      statsRequestIdRef.current += 1;
      setMembers([]);
      setTotalCount(0);
      setTotalPages(0);
      // 복원 중 임시 빈 상태를 실제 0건으로 클라우드에 기록하지 않는다.
      setLocationStats(restored ? {} : {
        [ALL_LOCATION]: { total: 0, active: 0, expired: 0, oneMonth: 0, twoWeeks: 0 },
      });
      setIsLoading(restored);
    }
    try {
      await loadStats();
      await reloadMembersRef.current(restored);
    } catch (error) {
      if (restored && isCurrent()) setIsLoading(false);
      throw error;
    }
  }, [loadStats, isCurrent]);

  useEffect(() => window.api?.onMdbSyncStatus?.((status) => {
    if (status.autoChanged) void refreshAll();
  }), [refreshAll]);

  return {
    members, memberRevision, totalCount, totalPages, isLoading, pageFailed,
    stats, locationStats,
    handleUpload, handleDeleteMembers, handleExportExcel,
    reloadMembers, retryMembers, refreshAll, settings, handleUpdateSettings,
  };
};
