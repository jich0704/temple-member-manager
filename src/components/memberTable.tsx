import { useState, useMemo, useEffect, useLayoutEffect, useRef, type CSSProperties } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Trash2,
  Settings2,
} from 'lucide-react';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Checkbox } from './ui/checkbox';
import { ConfirmModal } from './ui/confirmModal';
import { LabelButton } from './ui/labelButton';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui/select';
import type { Member, Settings } from '../types/member';
import { labelLamp, type LabelItem } from '../types/label';

// 표시 열이나 글자 크기가 달라져도 행별 작업은 오른쪽에 같은 너비로 고정한다.
function actionLayout(widths: number[]) {
  return {
    actionsWidth: widths.reduce((sum, width) => sum + width, 0),
    actionsStyle: { gridTemplateColumns: widths.map(width => `${width}px`).join(' ') },
  };
}
const standardLayout = actionLayout([64, 64]);
const labelLayout = actionLayout([140, 64, 64]);

function displayValue(member: Member, header: string) {
  return (header === '인등번호' ? labelLamp(member) : member[header]) || '-';
}

interface Props {
  members: Member[];
  totalCount: number;
  totalPages: number;
  currentPage: number;
  itemsPerPage: number;
  isLoading?: boolean;
  pageFailed: boolean;
  onRetry: () => void;
  sortConfig: { key: string; direction: 'asc' | 'desc' } | null;
  searchQuery?: string;
  searchResetId?: number;
  filterResetKey?: string;
  onPageChange: (page: number) => void;
  onItemsPerPageChange: (val: number) => void;
  onSortChange: (key: string, direction: 'asc' | 'desc' | null) => void;
  onSearchChange: (query: string) => void;
  onDeleteMembers: (members: Member[]) => void;
  onSendSelected?: (members: Member[]) => void;
  labelItems: Map<number, LabelItem>;
  onOpenLabel?: (item: LabelItem) => void;
  settings: Settings;
}

const MemberTable = ({ 
  members, totalCount, totalPages, currentPage, itemsPerPage, isLoading = false, pageFailed, onRetry, sortConfig,
  searchQuery = '', searchResetId = 0, filterResetKey = '',
  onPageChange, onItemsPerPageChange, onSortChange, onSearchChange,
  onDeleteMembers, onSendSelected, labelItems, onOpenLabel, settings
}: Props) => {
  // 페이지를 넘어 선택한 회원도 발송/삭제 대상에 포함하도록 회원 객체를 함께 유지한다.
  const [selectedMembers, setSelectedMembers] = useState<Map<string, Member>>(new Map());
  const [modalState, setModalState] = useState<{ isOpen: boolean; title: string; message: string; onConfirm: () => void } | null>(null);
  const [localSearch, setLocalSearch] = useState(searchQuery);
  const actionsDisabled = isLoading || pageFailed || localSearch !== searchQuery;
  const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scrollRef = useRef<HTMLDivElement>(null);

  // 검색어가 아직 부모에 전달되지 않았어도 카드 선택 시 예약된 조회를 취소한다.
  useEffect(() => {
    clearTimeout(searchTimer.current);
    setLocalSearch(searchQuery);
    return () => clearTimeout(searchTimer.current);
  }, [searchQuery, searchResetId]);

  // 페이지 이동은 선택을 유지하고, 명단 교체나 필터 변경 시 삭제 확인도 취소한다.
  useLayoutEffect(() => {
    setSelectedMembers(new Map());
    setModalState(null);
  }, [filterResetKey, pageFailed]);

  // 페이지/데이터 바뀔 때 스크롤 최상단으로
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [currentPage, itemsPerPage, isLoading]);

  function handleSearch(value: string) {
    clearTimeout(searchTimer.current);
    setLocalSearch(value);
    if (value !== searchQuery) {
      // Clear immediately, before the debounced query reaches the dashboard.
      setSelectedMembers(new Map());
      setModalState(null);
      searchTimer.current = setTimeout(() => onSearchChange(value), 160);
    }
  }

  // 컬럼 설정 (기본적으로 모든 키를 표시하되 관리에 필요한 이름, 전화번호 우선)
  // 실제 엑셀 데이터의 키 값들을 동적으로 추출
  const dynamicHeaders = useMemo(() => {
    if (!members || members.length === 0) return [];
    const allKeys = new Set<string>();
    // Since 'members' is just the paginated list (e.g. 50 items), we can safely iterate
    members.forEach((m) => {
      Object.keys(m).forEach((k) => {
        if (!['index', 'status', 'name', 'phone', 'mdbHasLampNumber', 'excelLampDisplay'].includes(k)) {
          allKeys.add(k);
        }
      });
    });
    // 엑셀의 열 순서가 달라도 두 값을 함께 대조할 수 있게 한다.
    const headers = Array.from(allKeys);
    if (allKeys.has('동참자') && allKeys.has('인등번호')) {
      headers.splice(headers.indexOf('인등번호'), 1);
      headers.splice(headers.indexOf('동참자'), 0, '인등번호');
    }
    return headers;
  }, [members]);

  const [activeColumns, setActiveColumns] = useState<string[]>([
    '위치명', '인등위치', '등록일', '신도번호', '대주',
    '영가여부', '인등번호', '동참자', '생일', '휴대폰', 'DM', '가족순서', '최종납부월', '최근발송일'
  ]);

  // 필터링 (activeFilter는 대시보드에서 이미 처리되어 내려오지만 추가적인 검색 등이 있다면 여기서 처리 가능)
  const handleSort = (key: string) => {
    if (sortConfig?.key === key) {
      if (sortConfig.direction === 'asc') onSortChange(key, 'desc');
      else onSortChange(key, null); // reset
    } else {
      onSortChange(key, 'asc');
    }
  };

  const paginatedMembers = members;
  const visibleHeaders = useMemo(
    () => dynamicHeaders.filter((header) => activeColumns.includes(header)),
    [dynamicHeaders, activeColumns]
  );
  const memberListFontSize = settings.memberListFontSize ?? 14;

  const { actionsWidth, actionsStyle } = onOpenLabel ? labelLayout : standardLayout;
  const tableGridStyle = useMemo(() => {
    const getTextUnits = (value: unknown) => {
      const text = String(value || '-');
      return Array.from(text).reduce((total, char) => {
        if (char === ' ') return total + 0.35;
        return total + (char.charCodeAt(0) > 127 ? 1 : 0.58);
      }, 0);
    };

    const getColumnWidth = (header: string) => {
      const maxUnits = Math.max(
        getTextUnits(header),
        ...paginatedMembers.map((member) => getTextUnits(displayValue(member, header)))
      );
      const contentWidth = Math.ceil(maxUnits * memberListFontSize + 32);
      const minWidth = ['휴대폰', '전화번호', 'phone'].includes(header) ? 138 : 72;
      const maxWidth = ['위치명', '동참자'].includes(header) ? 280 : 220;
      return Math.max(minWidth, Math.min(contentWidth, maxWidth));
    };
    const dataColumnWidths = visibleHeaders.map(getColumnWidth);
    const dynamicCols = dataColumnWidths
      .map((width) => `minmax(${width}px, ${width}fr)`)
      .join(' ');
    const statusWidth = dynamicCols ? '128px' : 'minmax(128px, 1fr)';
    return {
      gridTemplateColumns: `48px ${dynamicCols} ${statusWidth} ${actionsWidth}px`,
      minWidth: Math.max(
        48 + dataColumnWidths.reduce((total, width) => total + width, 0) + 128 + actionsWidth + 48,
        720
      ),
    };
  }, [visibleHeaders, paginatedMembers, memberListFontSize, actionsWidth]);
  const memberListStyle = {
    '--member-list-font-size': `${memberListFontSize}px`,
  } as CSSProperties;

  const isAllSelected = paginatedMembers.length > 0 && paginatedMembers.every((m) => selectedMembers.has(String(m.index)));

  const handleSelectAll = () => {
    setSelectedMembers((previous) => {
      const next = new Map(previous);
      if (isAllSelected) paginatedMembers.forEach((m) => next.delete(String(m.index)));
      else paginatedMembers.forEach((m) => next.set(String(m.index), m));
      return next;
    });
  };

  const handleSelectOne = (member: Member) => {
    const id = String(member.index);
    setSelectedMembers((previous) => {
      const next = new Map(previous);
      if (next.has(id)) next.delete(id);
      else next.set(id, member);
      return next;
    });
  };

  const handleDeleteSelected = () => {
    if (selectedMembers.size === 0) return;
    setModalState({
      isOpen: true,
      title: '회원 단체 삭제',
      message: `선택한 ${selectedMembers.size}명의 회원을 삭제하시겠습니까?`,
      onConfirm: () => {
        onDeleteMembers(Array.from(selectedMembers.values()));
        // A successful deletion changes filterResetKey. Keep the selection if the DB is busy.
        setModalState(null);
      }
    });
  };

  const handlePageChange = (page: number) => {
    onPageChange(page);
  };

  const handleItemsPerPageChange = (val: string) => {
    onItemsPerPageChange(Number(val));
  };

  return (
    <div className="flex h-full flex-col font-sans w-full min-w-0" style={memberListStyle}>
      {/* --- 테이블 상단 툴바 --- */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 lg:px-6 lg:py-4 border-b bg-white">
        <div className="flex flex-wrap items-center gap-2 lg:gap-4">
          <div className="flex items-center gap-2">
            <Checkbox disabled={actionsDisabled} checked={isAllSelected} onCheckedChange={handleSelectAll} />
            <span className="text-sm font-medium text-gray-500">전체 선택</span>
          </div>
          {selectedMembers.size > 0 && (
            <div className="flex items-center gap-2">
              <Button 
                variant="secondary" 
                size="sm" 
                disabled={actionsDisabled}
                onClick={() => {
                  if (onSendSelected) {
                    onSendSelected(Array.from(selectedMembers.values()));
                  }
                }} 
                className="gap-2 bg-blue-50 text-blue-600 hover:bg-blue-100 border-blue-200 border"
              >
                선택 회원 문자 발송
              </Button>
              <Button variant="destructive" size="sm" disabled={actionsDisabled} onClick={handleDeleteSelected} className="gap-2">
                <Trash2 className="h-4 w-4" /> 선택 삭제
              </Button>
            </div>
          )}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <input 
            type="text" 
            placeholder="이름 또는 전화번호 검색..." 
            value={localSearch}
            className="h-9 px-3 text-sm border rounded-md min-w-[200px]"
            onChange={(e) => handleSearch(e.target.value)}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" className="h-9 gap-2" disabled={!members || members.length === 0}>
                <Settings2 className="h-4 w-4" />
                컬럼 선택
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[180px] max-h-[300px] overflow-y-auto">
              {dynamicHeaders.map((header) => {
                return (
                  <DropdownMenuCheckboxItem
                    key={header}
                    checked={activeColumns.includes(header)}
                    onCheckedChange={(value) => {
                      if (value) {
                        // dynamicHeaders 순서대로 정렬을 유지하며 추가
                        setActiveColumns(prev => {
                          const next = new Set(prev);
                          next.add(header);
                          return dynamicHeaders.filter(h => next.has(h));
                        });
                      } else {
                        setActiveColumns(prev => prev.filter(h => h !== header));
                      }
                    }}
                  >
                    {header}
                  </DropdownMenuCheckboxItem>
                )
              })}
            </DropdownMenuContent>
          </DropdownMenu>

          <Select value={itemsPerPage.toString()} onValueChange={handleItemsPerPageChange}>
            <SelectTrigger className="w-20">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="10">10</SelectItem>
              <SelectItem value="50">50</SelectItem>
              <SelectItem value="100">100</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* --- 테이블 리스트 --- */}
      <div ref={scrollRef} className="flex-1 overflow-auto relative">
        {/* 로딩 오버레이 */}
        {isLoading && (
          <div role="status" className="absolute inset-0 z-20 flex items-center justify-center bg-white/80">
            <span className="text-sm font-medium text-slate-600">데이터 불러오는 중...</span>
          </div>
        )}
        <div className="w-full" style={{ minWidth: tableGridStyle.minWidth }}>
          {/* --- 동적 테이블 헤더 (Sticky) --- */}
          <div
            className="sticky top-0 z-10 grid min-h-12 items-stretch border-b bg-gray-50 px-6 font-semibold shadow-sm"
            style={tableGridStyle}
          >
            <div className="flex items-center"></div>
            {visibleHeaders.map((header) => {
              const isSorted = sortConfig?.key === header;
              return (
                <div
                  key={header}
                  onClick={() => handleSort(header)}
                  className="flex cursor-pointer items-center justify-center gap-1 px-2 py-3 text-center text-[length:var(--member-list-font-size)] text-gray-700 hover:text-blue-600 select-none group relative min-w-0 leading-snug"
                >
                  <span className="whitespace-normal break-keep">{header}</span>
                  {isSorted ? (
                    sortConfig.direction === 'asc' ? (
                      <ArrowUp className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    ) : (
                      <ArrowDown className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                    )
                  ) : (
                    <ArrowUpDown className="w-3.5 h-3.5 text-gray-300 opacity-0 group-hover:opacity-100 transition-opacity shrink-0" />
                  )}
                </div>
              );
            })}
            <div className="flex items-center justify-center text-center text-gray-700">상태</div>
            <div className="sticky right-0 z-[1] grid bg-gray-50 text-center text-gray-700" style={actionsStyle}>
              {onOpenLabel && <div className="flex items-center justify-center">전자라벨</div>}
              <div className="flex items-center justify-center">SMS</div>
              <div className="flex items-center justify-center">삭제</div>
            </div>
          </div>

          {pageFailed ? (
            <div role="alert" className="flex items-center justify-center gap-3 py-10 text-sm">
              회원 명단을 불러오지 못했습니다.
              <Button variant="outline" size="sm" onClick={onRetry} disabled={localSearch !== searchQuery}>다시 조회</Button>
            </div>
          ) : (!members || members.length === 0) ? (
            !isLoading && (
              <div className="flex h-[calc(100%-48px)] flex-col items-center justify-center text-muted-foreground bg-white">
                <p className="mt-20">등록된 회원이 없습니다.</p>
              </div>
            )
        ) : (
          <div className="bg-white">
            {paginatedMembers.map((m) => {
              const isSelected = selectedMembers.has(String(m.index));
              // 구버전은 빈 인등번호를 접수 ID로 대신했다. 일치만으로는 원본 여부를 확정할 수 없다.
              const uncertainLampNumber = !!String(m['인등번호 확인 필요'] ?? '').trim() ||
                (m.source === 'mdb' && m.mdbHasLampNumber !== true && !!String(m['인등번호'] ?? '').trim());
              return (
                <div
                  key={String(m.index)}
                  className={`group grid min-h-14 cursor-pointer items-stretch border-b border-gray-100 px-6 transition-colors duration-200 hover:bg-blue-50 ${isSelected ? 'bg-blue-50' : 'bg-white'}`}
                  style={tableGridStyle}
                >
                  <div className="flex items-center">
                    <Checkbox disabled={actionsDisabled} checked={isSelected} onCheckedChange={() => handleSelectOne(m)} />
                  </div>

                  {/* 동적 컬럼 데이터 렌더링 */}
                  {visibleHeaders.map((header) => (
                    <div
                      key={header}
                      className="flex min-w-0 items-center justify-center px-2 py-3 text-center text-[length:var(--member-list-font-size)] leading-snug text-gray-700"
                    >
                      <span className="whitespace-normal break-words">
                        {displayValue(m, header)}
                        {header === '인등번호' && uncertainLampNumber && (
                          <span className="block text-xs text-amber-700" title="원본 자료에서 실제 인등번호를 확인해 주세요.">
                            번호 확인
                          </span>
                        )}
                      </span>
                    </div>
                  ))}

                  {/* 상태 선택 및 디데이 뱃지 */}
                  <div className="flex items-center justify-center">
                    <StatusDisplay 
                        status={String(m.status)} 
                        lastPaymentMonth={String(m['최종납부월'] ?? '').trim() || String(m['납부만료월'] ?? '').trim()}
                        settings={settings}
                    />
                  </div>

                  <div className={`sticky right-0 z-[1] grid place-items-center group-hover:bg-blue-50 ${isSelected ? 'bg-blue-50' : 'bg-white'}`} style={actionsStyle}>
                    {onOpenLabel && <div className="flex items-center justify-center place-self-stretch bg-blue-50/40">
                      <LabelButton item={m.index == null ? undefined : labelItems.get(m.index)} onOpen={onOpenLabel} />
                    </div>}
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={actionsDisabled}
                      className="h-8 w-8 text-blue-500 hover:bg-blue-50"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (onSendSelected) onSendSelected([m]);
                      }}
                    >
                      💬
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      disabled={actionsDisabled}
                      className="h-8 w-8 text-red-400 hover:bg-red-50 hover:text-red-500"
                      onClick={(e) => {
                        e.stopPropagation();
                        setModalState({
                          isOpen: true,
                          title: '회원 삭제',
                          message: '이 회원을 삭제하시겠습니까?',
                          onConfirm: () => {
                            onDeleteMembers([m]);
                            setModalState(null);
                          }
                        });
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        </div>
      </div>

      {/* --- 페이지네이션 --- */}
      {totalPages > 0 && (
        <div className="px-3 py-2 lg:px-6 lg:py-4 border-t bg-gray-50/50 flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm text-gray-500">
            총 <span className="font-semibold text-gray-700">{totalCount}</span>명{!isLoading && currentPage <= totalPages && <> 중 {(currentPage - 1) * itemsPerPage + 1}-{Math.min(currentPage * itemsPerPage, totalCount)} 표시</>}
          </div>
          <div className="ml-auto flex items-center gap-2 lg:gap-4">
            <Button variant="outline" size="sm" onClick={() => handlePageChange(currentPage - 1)} disabled={currentPage === 1}>
              <ChevronLeft className="w-4 h-4" />
            </Button>

            <div className="flex items-center gap-1">
              {Array.from({ length: totalPages }, (_, i) => i + 1).map((page) => {
                if (page === 1 || page === totalPages || (page >= currentPage - 1 && page <= currentPage + 1)) {
                  return (
                    <Button key={page} variant={page === currentPage ? 'default' : 'outline'} size="sm" onClick={() => handlePageChange(page)} className="w-8 h-8">
                      {page}
                    </Button>
                  );
                } else if (page === currentPage - 2 || page === currentPage + 2) {
                  return (
                    <span key={page} className="px-2">
                      ...
                    </span>
                  );
                }
                return null;
              })}
            </div>

            <Button variant="outline" size="sm" onClick={() => handlePageChange(currentPage + 1)} disabled={currentPage === totalPages}>
              <ChevronRight className="w-4 h-4" />
            </Button>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={modalState?.isOpen || false}
        title={modalState?.title || ''}
        message={modalState?.message || ''}
        onConfirm={modalState?.onConfirm || (() => {})}
        onCancel={() => setModalState(null)}
      />
    </div>
  );
}

// ----------------------------------------------------
// 상태 및 날짜 표시 컴포넌트
// ----------------------------------------------------
const StatusDisplay = ({ status, lastPaymentMonth, settings }: { status: string; lastPaymentMonth?: string; settings: Settings }) => {
  if (!lastPaymentMonth || lastPaymentMonth === '-' || lastPaymentMonth.trim() === '') {
    return <StatusBadge text={status} colorClass={status === '비활동' || status === '종료' ? settings.expiredColor : settings.safeColor} />;
  }

  const match = /^(\d{4})-(\d{2})$/.exec(lastPaymentMonth);
  const year = Number(match?.[1]);
  const month = Number(match?.[2]);
  if (!match || year < 1000 || month < 1 || month > 12) {
    return <StatusBadge text="날짜 확인" colorClass={settings.expiredColor} />;
  }

  const targetDate = new Date(year, month, 0); // 월말 00:00:00
  targetDate.setHours(0, 0, 0, 0);

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const diffTime = targetDate.getTime() - today.getTime();
  const daysLeft = Math.round(diffTime / (1000 * 60 * 60 * 24));

  let resultText = '활동';
  let colorClass = '';

  if (daysLeft < 0) {
    resultText = '종료';
    colorClass = settings.expiredColor;
  } else if (daysLeft <= settings.criticalDays) {
    resultText = '활동';
    colorClass = settings.criticalColor;
  } else if (daysLeft <= settings.warningDays) {
    resultText = '활동';
    colorClass = settings.warningColor;
  } else {
    resultText = '활동';
    colorClass = settings.safeColor;
  }

  return (
    <div className="flex flex-col items-center gap-1">
      <StatusBadge text={resultText} colorClass={colorClass} />
      {daysLeft >= 0 && <span className="text-[10px] text-gray-400 font-mono">D-{daysLeft}</span>}
    </div>
  );
};

const StatusBadge = ({ text, colorClass }: { text: string; colorClass: string }) => {
  return <Badge className={`border-0 bg-gradient-to-r ${colorClass} text-white hover:opacity-90`}>{text}</Badge>;
};


export default MemberTable;
