import { Settings2, Palette } from 'lucide-react';
import { LabelDesigner } from './ui/labelDesigner';
import { LabelSettings } from './ui/labelSettings';
import { CalendarClock, Check, Clock, Database, FileDown, FileUp, History, LogOut, PanelsTopLeft, ShieldCheck, User, X } from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent, type CSSProperties } from 'react';
import type { Settings, Member } from '../types/member';
import type { UpdateCheck } from '../hooks/useUpdateCheck';
import type { TempleAccount } from '../service/firebaseSyncService';
import { AutoSmsSettingsModal } from './ui/autoSmsSettingsModal';
import { Button } from './ui/button';
import { ConfirmModal } from './ui/confirmModal';
import { MdbSyncModal } from './ui/mdbSyncModal';
import { MdbSyncLogsModal } from './ui/mdbSyncLogsModal';
import { RestoreRosterModal } from './ui/restoreRosterModal';

interface Props {
  settings: Settings;
  onUpdateSettings: (settings: Settings) => void;
  hasMembers: boolean;
  onOpenSolapiSetup: () => void;
  onOpenSmsHistory: () => void;
  onOpenLabels?: () => void;
  solapiBalance?: number | null;
  onMdbSynced: (options?: { clear?: boolean }) => void | Promise<void>;
  updateCheck: UpdateCheck;
  onRestored: () => Promise<void>;
  onUploadExcel: (rows: Member[]) => Promise<number>;
  onExportExcel: () => Promise<number>;
  locations?: string[];
  account?: TempleAccount | null;
  onLogout?: () => void;
}

const colorOptions = [
  { name: '파랑', value: 'from-blue-500 to-blue-600' },
  { name: '빨강', value: 'from-red-500 to-red-600' },
  { name: '초록', value: 'from-green-500 to-emerald-500' },
  { name: '노랑', value: 'from-amber-400 to-amber-500' },
  { name: '보라', value: 'from-purple-500 to-purple-600' },
  { name: '오렌지', value: 'from-orange-500 to-orange-600' },
  { name: '분홍', value: 'from-pink-500 to-pink-600' },
  { name: '그레이', value: 'from-slate-500 to-slate-600' },
];

const fontSizeOptions = [
  { label: '작게', value: 14 },
  { label: '보통', value: 16 },
  { label: '크게', value: 18 },
  { label: '아주크게', value: 20 },
];

const Header = ({ settings, onUpdateSettings, hasMembers, onOpenSolapiSetup, onOpenSmsHistory, onOpenLabels, solapiBalance, onMdbSynced, updateCheck, onRestored, onUploadExcel, onExportExcel, locations = [], account, onLogout }: Props) => {
  const [isColorModalOpen, setIsColorModalOpen] = useState(false);
  const [labelSettings, setLabelSettings] = useState(false);
  useEffect(() => {
    if (!onOpenLabels) {
      setLabelSettings(false);
      setDesignOpen(false);
    }
  }, [onOpenLabels]);
  const [designOpen, setDesignOpen] = useState(false);
  const [isFontModalOpen, setIsFontModalOpen] = useState(false);
  const [isAutoSmsModalOpen, setIsAutoSmsModalOpen] = useState(false);
  const [isMdbModalOpen, setIsMdbModalOpen] = useState(false);
  const [isMdbLogsModalOpen, setIsMdbLogsModalOpen] = useState(false);
  const [isRestoreOpen, setIsRestoreOpen] = useState(false);
  const [pendingExcelFile, setPendingExcelFile] = useState<File | null>(null);
  const [previewRows, setPreviewRows] = useState<Member[] | null>(null);
  const [isExcelImportModalOpen, setIsExcelImportModalOpen] = useState(false);
  const [isExcelImporting, setIsExcelImporting] = useState(false);
  const [excelImportError, setExcelImportError] = useState('');
  const [appVersion, setAppVersion] = useState('1.0.0');
  const excelInputRef = useRef<HTMLInputElement>(null);

  const [editSettings, setEditSettings] = useState<Settings>(settings);
  const [modalState, setModalState] = useState<{ isOpen: boolean; title: string; message: string; isAlert?: boolean; onConfirm: () => void } | null>(null);

  useEffect(() => {
    window.api?.getAppVersion?.().then((v) => {
      if (v) setAppVersion(v);
    }).catch(() => {});
  }, []);

  // 현재 설정값을 편집용 상태에 동기화
  useEffect(() => {
    setEditSettings(settings);
  }, [settings]);

  const handleSaveSettings = () => {
    onUpdateSettings(editSettings);
    setIsColorModalOpen(false);
    setIsFontModalOpen(false);
  };

  const openColorModal = () => {
    setEditSettings(settings);
    setIsColorModalOpen(true);
  };

  const openFontModal = () => {
    setEditSettings(settings);
    setIsFontModalOpen(true);
  };

  const handleCancelSettings = () => {
    setEditSettings(settings);
    setIsColorModalOpen(false);
    setIsFontModalOpen(false);
  };

  const handleExcelFileSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!/\.(xlsx|xls)$/i.test(file.name)) {
      setModalState({
        isOpen: true,
        title: '파일 형식 오류',
        message: '엑셀 파일(.xlsx 또는 .xls)만 불러올 수 있습니다.',
        isAlert: true,
        onConfirm: () => setModalState(null),
      });
      return;
    }
    setPendingExcelFile(file);
    setExcelImportError('');
    setPreviewRows(null);
    setIsExcelImportModalOpen(true);
    setIsExcelImporting(true);
    try {
      const { parseExcel } = await import('../service/excelService');
      setPreviewRows(await parseExcel(file));
    } catch (error) {
      setExcelImportError(error instanceof Error ? error.message : '엑셀 명단을 확인할 수 없습니다.');
    } finally {
      setIsExcelImporting(false);
    }
  };

  const handleExcelImport = async () => {
    if (!previewRows || isExcelImporting) return;
    setIsExcelImporting(true);
    setExcelImportError('');
    try {
      const count = await onUploadExcel(previewRows);
      setIsExcelImportModalOpen(false);
      setPendingExcelFile(null); setPreviewRows(null);
      setModalState({
        isOpen: true,
        title: '엑셀 가져오기 완료',
        message: `${count.toLocaleString()}건의 회원 데이터를 화면에 반영했습니다.`,
        isAlert: true,
        onConfirm: () => setModalState(null),
      });
    } catch (error) {
      setExcelImportError(error instanceof Error ? error.message : '엑셀 데이터를 가져오지 못했습니다.');
    } finally {
      setIsExcelImporting(false);
    }
  };

  const handleExcelExport = async () => {
    try {
      const count = await onExportExcel();
      setModalState({
        isOpen: true,
        title: '엑셀 백업 완료',
        message: `${count.toLocaleString()}명의 회원 데이터를 엑셀 파일로 저장했습니다.`,
        isAlert: true,
        onConfirm: () => setModalState(null),
      });
    } catch (error) {
      setModalState({
        isOpen: true,
        title: '엑셀 백업 실패',
        message: error instanceof Error ? error.message : '엑셀 파일을 만들지 못했습니다.',
        isAlert: true,
        onConfirm: () => setModalState(null),
      });
    }
  };

  const menuFontStyle = {
    '--menu-font-size': `${settings.menuFontSize ?? 14}px`,
  } as CSSProperties;

  const editMenuFontStyle = {
    '--menu-font-size': `${editSettings.menuFontSize ?? 14}px`,
  } as CSSProperties;

  const renderFontSizeOptions = (key: 'memberListFontSize' | 'menuFontSize') => {
    const selectedValue = editSettings[key] ?? 14;
    return (
      <div className="grid grid-cols-4 gap-2">
        {fontSizeOptions.map((option) => {
          const isSelected = selectedValue === option.value;
          return (
            <button
              key={`${key}-${option.value}`}
              onClick={() => setEditSettings({ ...editSettings, [key]: option.value })}
              className={`flex flex-col items-center justify-center gap-1 rounded-xl border-2 p-3 transition-all ${
                isSelected
                  ? 'border-blue-500 bg-blue-50 text-blue-700 shadow-sm scale-[1.02]'
                  : 'border-slate-100 text-slate-600 hover:border-blue-200 hover:bg-slate-50'
              }`}
            >
              <span className="font-bold" style={{ fontSize: option.value }}>
                가
              </span>
              <span className="text-xs font-semibold">{option.label}</span>
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div className="menu-font-scope relative" style={menuFontStyle}>
      {/* 우측 상단 솔라피 잔액, 로그인 계정 및 버전 표시 */}
      <div className="mb-1.5 lg:mb-3 flex flex-wrap items-center justify-end gap-2">
        <span
          className="text-[11px] font-semibold text-slate-400 bg-slate-100/80 border border-slate-200/80 rounded-full px-2.5 py-1 select-none"
          title={`현재 버전: v${appVersion}`}
        >
          v{appVersion}
        </span>
        {solapiBalance !== undefined && solapiBalance !== null && (
          <div className="flex items-center justify-center bg-blue-50 border border-blue-200 rounded-full px-4 py-1.5 shadow-sm">
            <span className="text-sm font-extrabold text-blue-700 tracking-tight">문자 잔액: {solapiBalance.toLocaleString()}원</span>
          </div>
        )}
        {account && (
          <div className="flex max-w-full items-center gap-2 bg-white border border-slate-200 rounded-full pl-3 pr-2 py-1 shadow-sm">
            <User className="w-3.5 h-3.5 shrink-0 text-slate-500" />
            <span className="truncate text-xs font-semibold text-slate-700" title={account.templeName}>{account.templeName}</span>
            {onLogout && (
              <button
                type="button"
                onClick={onLogout}
                className="flex shrink-0 items-center gap-1 px-2 py-0.5 rounded-full text-xs text-slate-500 hover:text-red-600 hover:bg-red-50 transition-colors"
                title="로그아웃"
              >
                <LogOut className="w-3 h-3" />
                <span>로그아웃</span>
              </button>
            )}
          </div>
        )}
      </div>


      {/* 헤더 메뉴바 영역 */}
      <div className="flex flex-wrap items-center justify-start w-full gap-4 pb-2 mb-2 border-b border-slate-100
        max-[1500px]:gap-2 max-[1500px]:[&_button]:px-2 max-[1367px]:[&_button]:px-1.5
        max-lg:mb-1 max-lg:pb-1 max-lg:[&>div]:gap-0.5 max-lg:[&_button]:py-1 max-lg:[&_button]:gap-1">
        
        {/* 데이터 관리 박스 */}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-bold text-slate-500 px-1">데이터 관리</span>
          <div className="flex flex-wrap items-center bg-white border border-slate-200 rounded-lg shadow-sm p-1">
            <button
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-md transition-colors group"
              onClick={() => setIsMdbModalOpen(true)}
            >
              <Database className="w-3.5 h-3.5 text-slate-500 group-hover:scale-110 transition-transform" />
              <span>MDB 연동</span>
            </button>
            <div className="w-px h-4 bg-slate-200 mx-1"></div>
            <button
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-md transition-colors group"
              onClick={() => excelInputRef.current?.click()}
            >
              <FileUp className="w-3.5 h-3.5 text-emerald-600 group-hover:scale-110 transition-transform" />
              <span>엑셀 불러오기</span>
            </button>
            <div className="w-px h-4 bg-slate-200 mx-1"></div>
            <button
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-md transition-colors group disabled:opacity-50"
              onClick={handleExcelExport}
              disabled={!hasMembers}
            >
              <FileDown className="w-3.5 h-3.5 text-emerald-600 group-hover:scale-110 transition-transform" />
              <span>엑셀 백업</span>
            </button>
            <div className="w-px h-4 bg-slate-200 mx-1"></div>
            <button
              type="button"
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-md transition-colors group"
              aria-haspopup="dialog"
              onClick={() => setIsRestoreOpen(true)}
            >
              <History className="w-3.5 h-3.5 text-blue-600 group-hover:scale-110 transition-transform" />
              <span>명단 복원</span>
            </button>
            <input
              ref={excelInputRef}
              type="file"
              accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
              className="hidden"
              onChange={handleExcelFileSelected}
            />
            <div className="w-px h-4 bg-slate-200 mx-1"></div>
            <button
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-md transition-colors group"
              onClick={() => setIsMdbLogsModalOpen(true)}
            >
              <Clock className="w-3.5 h-3.5 text-slate-500 group-hover:scale-110 transition-transform" />
              <span>동기화 이력</span>
            </button>
          </div>
        </div>

        {/* 문자 관리 박스 */}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-bold text-slate-500 px-1 flex items-center gap-2">
            문자 관리
          </span>
          <div className="flex flex-wrap items-center bg-white border border-slate-200 rounded-lg shadow-sm p-1">
            <button
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-md transition-colors group"
              onClick={() => setIsAutoSmsModalOpen(true)}
            >
              <Clock className="w-3.5 h-3.5 text-indigo-500 group-hover:scale-110 transition-transform" />
              <span>자동 발송 설정</span>
            </button>
            <div className="w-px h-4 bg-slate-200 mx-1"></div>
            <button
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-md transition-colors group"
              onClick={onOpenSolapiSetup}
            >
              <ShieldCheck className="w-3.5 h-3.5 text-indigo-500 group-hover:scale-110 transition-transform" />
              <span>문자 연동 설정</span>
            </button>
            <div className="w-px h-4 bg-slate-200 mx-1"></div>
            <button
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-md transition-colors group"
              onClick={onOpenSmsHistory}
            >
              <Clock className="w-3.5 h-3.5 text-indigo-500 group-hover:scale-110 transition-transform" />
              <span>발송 이력</span>
            </button>
          </div>
        </div>

        {/* 시스템 설정 박스 */}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-bold text-slate-500 px-1">시스템 설정</span>
          <div className="flex flex-wrap items-center bg-white border border-slate-200 rounded-lg shadow-sm p-1">
            <button
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-md transition-colors group"
              onClick={openColorModal}
            >
              <CalendarClock className="w-3.5 h-3.5 text-blue-500 group-hover:scale-110 transition-transform" />
              <span>색상 설정</span>
            </button>
            <div className="w-px h-4 bg-slate-200 mx-1"></div>
            <button
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 rounded-md transition-colors group"
              onClick={openFontModal}
            >
              <CalendarClock className="w-3.5 h-3.5 text-blue-500 group-hover:scale-110 transition-transform" />
              <span>폰트 설정</span>
            </button>
          </div>
        </div>

        {onOpenLabels && <div className="flex flex-col gap-1.5">
          <span className="text-xs font-bold text-blue-700 px-1">전자라벨</span>
          <div className="flex items-center bg-blue-50 border border-blue-200 rounded-lg shadow-sm p-1">
            <button
              type="button"
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 rounded-md transition-colors group"
              aria-haspopup="dialog"
              onClick={onOpenLabels}
            >
              <PanelsTopLeft className="w-3.5 h-3.5 group-hover:scale-110 transition-transform" />
              <span>전체 명패 목록</span>
            </button>
            <button type="button" title="명패 디자인" aria-label="명패 디자인"
              className="rounded-md p-1.5 text-blue-700 hover:bg-blue-100" onClick={() => setDesignOpen(true)}>
              <Palette className="size-4" />
            </button>
            <button type="button" title="전자라벨 연동 설정" aria-label="전자라벨 연동 설정"
              className="rounded-md p-1.5 text-blue-700 hover:bg-blue-100" onClick={() => setLabelSettings(true)}>
              <Settings2 className="size-4" />
            </button>
          </div>
        </div>}

      </div>

      {onOpenLabels && labelSettings && <LabelSettings onClose={() => setLabelSettings(false)} />}
      {onOpenLabels && designOpen && <LabelDesigner onClose={() => setDesignOpen(false)} />}
      {isColorModalOpen && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-200">
            <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                <CalendarClock className="w-5 h-5 text-blue-500" />
                상태 표시 색상 설정
              </h2>
              <button onClick={handleCancelSettings} className="text-slate-400 hover:text-slate-600 transition-colors p-1 rounded-full hover:bg-slate-200">
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="p-6 space-y-6 max-h-[60vh] overflow-y-auto custom-scrollbar">
              {([
                { key: 'safeColor', label: '사용중 (안전)', desc: '만료가 한 달 이상 남은 상태' },
                { key: 'warningColor', label: '1달 전 (주의)', desc: '만료가 1개월 이내로 남은 상태' },
                { key: 'criticalColor', label: '2주 전 (위험)', desc: '만료가 2주 이내로 임박한 상태' },
                { key: 'expiredColor', label: '종료 (만료)', desc: '이미 기간이 만료된 상태' }
              ] as const).map((setting) => (
                <div key={setting.key} className="space-y-3">
                  <div>
                    <div className="font-semibold text-slate-800">{setting.label}</div>
                    <div className="text-xs text-slate-500">{setting.desc}</div>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    {colorOptions.map(color => (
                      <button
                        key={color.value}
                        onClick={() => setEditSettings({ ...editSettings, [setting.key]: color.value })}
                        className={`flex flex-col items-center gap-1.5 p-2 rounded-xl border-2 transition-all ${
                          editSettings[setting.key] === color.value
                            ? 'border-blue-500 bg-blue-50 shadow-sm scale-[1.02]' 
                            : 'border-slate-100 hover:border-blue-200 hover:bg-slate-50'
                        }`}
                      >
                        <div className={`w-6 h-6 rounded-full bg-gradient-to-br ${color.value} shadow-sm flex items-center justify-center`}>
                          {editSettings[setting.key] === color.value && <Check className="w-3 h-3 text-white" />}
                        </div>
                        <span className={`text-[10px] font-semibold ${editSettings[setting.key] === color.value ? 'text-blue-700' : 'text-slate-600'}`}>
                          {color.name}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            
            <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
              <Button variant="ghost" onClick={handleCancelSettings}>
                취소
              </Button>
              <Button className="bg-slate-900 hover:bg-slate-800 text-white" onClick={handleSaveSettings}>
                저장하기
              </Button>
            </div>
          </div>
        </div>
      )}

      {isFontModalOpen && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden animate-in zoom-in-95 duration-200">
            <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <h2 className="text-lg font-bold text-slate-800 flex items-center gap-2">
                <CalendarClock className="w-5 h-5 text-blue-500" />
                폰트 설정
              </h2>
              <button onClick={handleCancelSettings} className="text-slate-400 hover:text-slate-600 transition-colors p-1 rounded-full hover:bg-slate-200">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-6 max-h-[60vh] overflow-y-auto custom-scrollbar" style={editMenuFontStyle}>
              <div className="space-y-3">
                <div>
                  <div className="font-semibold text-slate-800">리스트 폰트 크기</div>
                  <div className="text-xs text-slate-500">회원 리스트의 글자 크기를 조정합니다.</div>
                </div>
                {renderFontSizeOptions('memberListFontSize')}
              </div>

              <div className="space-y-3 border-t border-slate-100 pt-6">
                <div>
                  <div className="font-semibold text-slate-800">메뉴 폰트 크기</div>
                  <div className="text-xs text-slate-500">상단 메뉴, 설정 모달, 카드 섹션의 글자 크기를 조정합니다.</div>
                </div>
                {renderFontSizeOptions('menuFontSize')}
              </div>
            </div>

            <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
              <Button variant="ghost" onClick={handleCancelSettings}>
                취소
              </Button>
              <Button className="bg-slate-900 hover:bg-slate-800 text-white" onClick={handleSaveSettings}>
                저장하기
              </Button>
            </div>
          </div>
        </div>
      )}

      {isExcelImportModalOpen && pendingExcelFile && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[300] flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-6 py-5 border-b border-slate-100 bg-slate-50 flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-slate-800">엑셀 회원 데이터 가져오기</h2>
                <p className="text-xs text-slate-500 mt-1 truncate max-w-[320px]">{pendingExcelFile.name}</p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                disabled={isExcelImporting}
                onClick={() => { setIsExcelImportModalOpen(false); setPendingExcelFile(null); setPreviewRows(null); }}
              >
                <X className="w-5 h-5 text-slate-500" />
              </Button>
            </div>
            <div className="p-6 space-y-4 text-sm text-slate-600">
              <p>첫 번째 시트의 첫 행을 컬럼명으로 읽습니다. 엑셀과 MDB 데이터는 함께 사용하지 않으며, 이 파일을 가져오면 현재 화면의 회원 데이터가 교체됩니다.</p>
              {previewRows && (
                <div className="rounded-lg bg-slate-50 p-3">
                  <p className="font-semibold">가져올 명단 {previewRows.length.toLocaleString()}건</p>
                  <p className="mt-1 break-words">첫 3행 · {previewRows.slice(0, 3).map(row =>
                    row.name || row['신도번호'] || row['인등번호'] || (row.phone ? '연락처 끝 ' + row.phone.slice(-4) : '이름 없음')
                  ).join(' / ')}</p>
                </div>
              )}
              {hasMembers && <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-800">현재 명단을 교체하고 MDB 연동을 해제합니다. 교체 직전 명단 하나만 보관하며 ‘명단 복원’에서 되돌릴 수 있습니다. 엑셀과 MDB 원본 파일은 수정하지 않습니다.</p>}
              {excelImportError && <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-700">{excelImportError}</p>}
            </div>
            <div className="px-6 py-4 border-t bg-slate-50 flex justify-end gap-2">
              <Button variant="ghost" disabled={isExcelImporting} onClick={() => { setIsExcelImportModalOpen(false); setPendingExcelFile(null); setPreviewRows(null); }}>
                취소
              </Button>
              <Button className="bg-slate-900 text-white hover:bg-slate-800" disabled={isExcelImporting || !previewRows} onClick={handleExcelImport}>
                {isExcelImporting ? (previewRows ? '가져오는 중...' : '명단 확인 중...') : hasMembers ? '기존 데이터를 교체' : '가져오기'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {isRestoreOpen && <RestoreRosterModal
        account={account}
        onClose={() => setIsRestoreOpen(false)}
        onRestored={onRestored}
      />}
      {isAutoSmsModalOpen && <AutoSmsSettingsModal
        isOpen
        updatePending={updateCheck.pending}
        onClose={() => setIsAutoSmsModalOpen(false)}
        locations={locations.filter(l => l !== '전체')}
      />}

      <MdbSyncModal
        isOpen={isMdbModalOpen}
        onClose={() => setIsMdbModalOpen(false)}
        onSynced={onMdbSynced}
        updateCheck={updateCheck}
        hasMembers={hasMembers}
      />
      {isMdbLogsModalOpen && <MdbSyncLogsModal
        isOpen
        onClose={() => setIsMdbLogsModalOpen(false)}
      />}
      <ConfirmModal
        isOpen={modalState?.isOpen || false}
        title={modalState?.title || ''}
        message={modalState?.message || ''}
        onConfirm={modalState?.onConfirm || (() => {})}
        onCancel={() => setModalState(null)}
        isAlert={modalState?.isAlert}
      />
    </div>
  );
}


export default Header;
