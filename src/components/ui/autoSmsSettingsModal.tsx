import { X, Save, Clock, MessageSquare, AlertCircle, Info, Loader2 } from 'lucide-react';
import { useState, useEffect } from 'react';
import { Button } from './button';
import { template } from '../../../electron/services/smsDefaults.json';

export interface AutoSmsRule {
  type: '1month' | '2weeks' | '1week';
  enabled: boolean;
  template: string;
}

export interface AutoSmsConfig {
  enabled: boolean;
  time: string;
  rules: AutoSmsRule[];
  // 위치별 활성화 여부 (key: 위치명, value: true=발송, false=제외)
  locationEnabled?: Record<string, boolean>;
}

export type SmsPc = {device:string;owner:boolean;name?:string;ready:boolean;hasBackup?:boolean;missing?:boolean;
  date?:string;pending?:number;epoch?:string;head?:string};

interface AutoSmsSettingsModalProps {
  isOpen: boolean;
  updatePending?: boolean;
  onClose: () => void;
  locations?: string[];
}

const DEFAULT_CONFIG: AutoSmsConfig = {
  enabled: false,
  time: '10:00',
  rules: [
    { type: '1month', enabled: false, template },
    { type: '2weeks', enabled: false, template },
    { type: '1week',  enabled: false, template },
  ],
  locationEnabled: {},
};

function normalize(data:AutoSmsConfig|null, allow:boolean):AutoSmsConfig {
  return {...DEFAULT_CONFIG,...data, enabled:allow && !!data?.enabled,
    rules:data?.rules?.length ? data.rules : DEFAULT_CONFIG.rules, locationEnabled:data?.locationEnabled || {}};
}

const getLabel = (type: string) => {
  switch (type) {
    case '1month': return '만료 15~30일 전';
    case '2weeks': return '만료 8~14일 전';
    case '1week':  return '만료 7일 전~당일';
    default: return '';
  }
};

export const AutoSmsSettingsModal = ({ isOpen, onClose, locations = [], updatePending = false }: AutoSmsSettingsModalProps) => {
  const [config, setConfig] = useState<AutoSmsConfig>(DEFAULT_CONFIG);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [showKeys, setShowKeys] = useState(false);
  const [pc,setPc]=useState<SmsPc|null>(null);
  const [notice,setNotice]=useState('');
  const [confirmed,setConfirmed]=useState(false);
  const locked=!!pc && !pc.ready;
  const [activeTab, setActiveTab] = useState<'global' | 'location'>('global');

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    const read = async () => {
      setIsLoading(true); setLoadFailed(false); setSaveFailed(false);
      setPc(null); setNotice(''); setConfirmed(false);
      try {
        const [data,info] = await Promise.all([window.api.getAutoSmsConfig(), window.api.autoSmsPc?.()]);
        if (!cancelled) {
          setPc(info || null);
          setConfig(normalize(data,!info || info.ready));
        }
      } catch {
        if (!cancelled) setLoadFailed(true);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };
    void read();
    return () => { cancelled = true; };
  }, [isOpen]);

  if (!isOpen) return null;

  const recover=async()=>{
    if(!pc?.owner || !pc.epoch || pc.head===undefined || !confirmed || isSaving) return;
    setIsSaving(true);setNotice('');
    try {
      const info=await window.api.restoreAutoSmsPc({epoch:pc.epoch,head:pc.head});
      const restored=await window.api.getAutoSmsConfig();
      setConfig(normalize(restored,false));
      setPc(info);
      setNotice('백업 확인 완료 · 명단과 위치별 설정을 확인한 뒤 자동 발송을 직접 켜 주세요.');
    } catch {setNotice('백업을 확인할 수 없어 발송을 보류했습니다. 창을 다시 열고 연결과 담당 PC를 확인하세요.');}
    finally {setIsSaving(false);}
  };
  const handleSave = async () => {
    if (locked || isLoading || loadFailed || isSaving || (updatePending && config.enabled)) return;
    setIsSaving(true);
    setSaveFailed(false);
    try {
      if (await window.api.saveAutoSmsConfig(config)) onClose();
      else setSaveFailed(true);
    } catch {
      setSaveFailed(true);
    } finally {
      setIsSaving(false);
    }
  };

  const updateRule = (index: number, updates: Partial<AutoSmsRule>) => {
    const newRules = [...config.rules];
    newRules[index] = { ...newRules[index], ...updates };
    setConfig({ ...config, rules: newRules });
  };

  const toggleLocation = (loc: string, val: boolean) => {
    setConfig(prev => ({
      ...prev,
      locationEnabled: { ...(prev.locationEnabled || {}), [loc]: val },
    }));
  };

  // 기본값: 설정 없는 위치는 false(미발송)
  const isLocEnabled = (loc: string) =>
    config.locationEnabled?.[loc] === true;

  const MACRO_KEYS = ['{대주}', '{위치명}', '{신도번호}', '{휴대폰}', '{최종납부월}', '{만료일}', '{남은일수}', '{생일}'];

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[500] flex items-center justify-center p-4 animate-in fade-in duration-200">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-200">

        {/* Header */}
        <div className="px-6 py-5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-indigo-100 flex items-center justify-center text-indigo-600">
              <Clock className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-800">문자 자동 발송 설정</h2>
              <p className="text-sm text-slate-500">매일 지정된 시간에 조건에 맞는 회원에게 문자를 자동 전송합니다.</p>
            </div>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose} disabled={isSaving} className="hover:bg-slate-200">
            <X className="w-5 h-5 text-slate-500" />
          </Button>
        </div>

        {pc && <div className="space-y-2 overflow-auto border-y bg-slate-50 px-6 py-3 text-sm">
          <div className="flex items-center justify-between gap-3">
            <strong>{pc.owner ? '담당 PC · '+pc.name : '이 PC는 자동 발송 담당이 아닙니다.'}</strong>
            <Button variant="outline" size="sm" onClick={async()=>{
              try{await navigator.clipboard.writeText(pc.device);setNotice('등록 코드를 복사했습니다. 마스터 관리자에게만 전달하세요.');}
              catch{setNotice('복사에 실패했습니다. 창을 활성화한 뒤 다시 시도하세요.');}
            }}>등록 코드 복사</Button>
          </div>
          {!pc.owner && <p>마스터 관리자의 사찰 목록에서 담당 PC를 지정하세요. 아래는 이 PC의 로컬 설정입니다.</p>}
          {pc.date && <p>중복 방지 기록 백업 · {new Date(pc.date).toLocaleString('ko-KR')}</p>}
          {!!pc.pending && <p className="text-amber-800">결과 미확인 {pc.pending}건은 재발송하지 않습니다. 솔라피에서 확인하세요.</p>}
          {pc.missing && <p role="alert">최근 자동 발송 흔적이 있지만 중복 방지 기록이 없습니다. 기존 PC의 기록을 복원한 후 다시 확인하세요.</p>}
          {pc.owner && !pc.ready && !pc.missing && <>
            <label className="block"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> {pc.hasBackup
              ? '기존 PC 기록을 보존하고 최신 백업에서 설정과 중복 방지 기록을 복구합니다.'
              : '클라우드 백업이 없습니다. 기존 발송 기록이 있는 원래 PC 또는 최초 설치임을 확인했습니다.'}</label>
            <Button size="sm" disabled={!confirmed || isSaving || updatePending} onClick={recover}>
              {isSaving?'처리 중…':pc.hasBackup?'이 PC로 복구':'최초 백업 만들기'}
            </Button>
          </>}
          {notice && <p role="status">{notice}</p>}
        </div>}
        {/* 탭 */}
        <div className="flex border-b border-slate-100 bg-white shrink-0 px-4">
          {([['global', '발송 설정'], ['location', '위치별 설정']] as const).map(([key, label]) => (
            <button
              key={key}
              onClick={() => setActiveTab(key)}
              className={`px-4 py-2.5 text-sm font-medium border-b-2 transition-colors ${
                activeTab === key
                  ? 'border-indigo-500 text-indigo-600'
                  : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Content */}
        {loadFailed ? (
          <div className="p-6 space-y-3 text-sm">
            <p role="alert" className="text-red-700">자동 발송 설정이나 백업을 확인할 수 없습니다. 연결이 복구되면 예약 발송이 재개될 수 있습니다.</p>
            <Button disabled={isSaving} onClick={async () => {
              setIsSaving(true);
              try {
                await window.api.pauseAutoSms();
                setNotice('이 PC의 자동 발송을 껐습니다. 이미 접수된 문자는 취소되지 않습니다.');
              } catch { setNotice('자동 발송 중지 실패. 잠시 후 다시 시도하세요.'); }
              finally { setIsSaving(false); }
            }}>이 PC 자동 발송 끄기</Button>
            <p role="status">{notice}</p>
          </div>
        ) : isLoading ? (
          <div className="flex-1 flex items-center justify-center">
            <div className="relative w-10 h-10">
              <div className="absolute inset-0 rounded-full border-4 border-slate-200" />
              <div className="absolute inset-0 rounded-full border-4 border-indigo-500 border-t-transparent animate-spin" />
            </div>
          </div>
        ) : (
          <fieldset disabled={locked || isSaving} className="min-h-0 min-w-0 flex-1 p-6 overflow-y-auto space-y-5 custom-scrollbar bg-slate-50/30 disabled:opacity-60">

            {/* ── 발송 설정 탭 ── */}
            {activeTab === 'global' && (
              <>
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-start gap-3">
                  <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                  <div className="text-sm text-amber-800 leading-relaxed">
                    <strong>자동 발송은 지정된 PC에서만 실행됩니다.</strong> 다른 PC에서도 수동 발송은 가능합니다.<br/>
                    예약 시간이 지나 로그인하면 당일 발송을 시작합니다. 수신 미동의 회원은 제외합니다.<br/>
                    접수 실패 대상이 확인되면 당일 15분 후 한 번 재시도합니다. 결과가 불분명하면 다시 보내지 않습니다.
                  </div>
                </div>

                {/* 자동 발송 활성화 토글 */}
                <div className="flex items-center justify-between p-4 bg-white border border-slate-200 rounded-xl shadow-sm">
                  <div>
                    <h3 className="font-bold text-slate-800">자동 발송 활성화</h3>
                    <p className="text-sm text-slate-500">이 기능을 켜면 매일 정해진 시간에 문자가 자동으로 나갑니다.</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      className="sr-only peer"
                      checked={config.enabled}
                      disabled={updatePending && !config.enabled}
                      onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
                    />
                    <div className="w-14 h-7 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-6 after:w-6 after:transition-all peer-checked:bg-indigo-600"></div>
                  </label>
                </div>

                {config.enabled && (
                  <div className="space-y-5 animate-in slide-in-from-top-4 duration-300">
                    {/* 발송 시간 */}
                    <div className="p-4 bg-white border border-slate-200 rounded-xl shadow-sm">
                      <h3 className="font-bold text-slate-800 mb-3 flex items-center gap-2">
                        <Clock className="w-4 h-4 text-slate-400" /> 발송 시간 설정
                      </h3>
                      <input
                        type="time"
                        value={config.time}
                        onChange={(e) => setConfig({ ...config, time: e.target.value })}
                        className="px-3 py-2 border border-slate-300 rounded-lg shadow-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
                      />
                      <span className="ml-3 text-sm text-slate-500">각 기간에 한 번씩 발송합니다.</span>
                    </div>

                    {/* 조건별 메시지 */}
                    <div className="space-y-4">
                      <div className="flex items-center gap-2 px-1">
                        <h3 className="font-bold text-slate-800 flex items-center gap-2">
                          <MessageSquare className="w-4 h-4 text-slate-400" /> 조건별 발송 메시지
                        </h3>
                        <button
                          onClick={() => setShowKeys(!showKeys)}
                          className={`p-1 rounded-full transition-colors ${showKeys ? 'bg-blue-100 text-blue-600' : 'text-slate-400 hover:bg-slate-200'}`}
                          title="치환 변수 보기"
                        >
                          <Info className="w-4 h-4" />
                        </button>
                      </div>

                      {showKeys && (
                        <div className="bg-blue-50 border border-blue-100 rounded-xl p-4 animate-in slide-in-from-top-2 duration-200">
                          <div className="font-bold text-blue-800 mb-2 text-sm flex items-center gap-1.5">
                            <Info className="w-4 h-4" /> 사용 가능한 치환 변수
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {MACRO_KEYS.map(k => (
                              <code key={k} className="bg-white px-2 py-1 rounded-md text-xs font-mono text-indigo-700 border border-blue-200 shadow-sm">{k}</code>
                            ))}
                          </div>
                          <p className="text-xs text-blue-700 mt-2">변수를 메시지에 입력하면 발송 시 각 회원 정보로 자동 변환됩니다.</p>
                        </div>
                      )}

                      {config.rules.map((rule, idx) => (
                        <div key={rule.type} className={`p-4 border rounded-xl transition-all ${rule.enabled ? 'bg-white border-indigo-200 shadow-sm' : 'bg-slate-50 border-slate-200'}`}>
                          <div className="flex items-center justify-between mb-3">
                            <div className="font-semibold text-slate-700">{getLabel(rule.type)}</div>
                            <label className="relative inline-flex items-center cursor-pointer">
                              <input
                                type="checkbox"
                                className="sr-only peer"
                                checked={rule.enabled}
                                onChange={(e) => updateRule(idx, { enabled: e.target.checked })}
                              />
                              <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-600"></div>
                            </label>
                          </div>
                          {rule.enabled && (
                            <textarea
                              value={rule.template}
                              onChange={(e) => updateRule(idx, { template: e.target.value })}
                              rows={3}
                              className="w-full text-sm p-3 border border-slate-300 rounded-lg shadow-sm focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none resize-none"
                              placeholder="전송할 메시지 내용을 입력하세요..."
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}

            {/* ── 위치별 설정 탭 ── */}
            {activeTab === 'location' && (
              <div className="space-y-3">
                <p className="text-sm text-slate-500 px-1">위치명별로 자동 발송 대상을 설정합니다. 기본값은 <strong>미발송</strong>이며, 발송할 위치만 직접 켜주세요.</p>
                {locations.length === 0 ? (
                  <div className="text-center text-slate-400 py-10">위치 정보가 없습니다.</div>
                ) : (
                  locations.map(loc => (
                    <div key={loc} className="flex items-center justify-between p-4 bg-white border border-slate-200 rounded-xl shadow-sm">
                      <div>
                        <span className="font-semibold text-slate-800">{loc}</span>
                        <span className={`ml-2 text-xs px-2 py-0.5 rounded-full font-medium ${isLocEnabled(loc) ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                          {isLocEnabled(loc) ? '발송 포함' : '발송 제외'}
                        </span>
                      </div>
                      <label className="relative inline-flex items-center cursor-pointer">
                        <input
                          type="checkbox"
                          className="sr-only peer"
                          checked={isLocEnabled(loc)}
                          onChange={(e) => toggleLocation(loc, e.target.checked)}
                        />
                        <div className="w-11 h-6 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-indigo-600"></div>
                      </label>
                    </div>
                  ))
                )}
              </div>
            )}
          </fieldset>
        )}

        {/* Footer */}
        {updatePending && <p role="status" className="px-6 py-3 text-sm text-amber-900">명단 검사 중에는 자동 문자 발송을 보류합니다. 지금은 자동 발송을 끈 상태로만 저장할 수 있습니다.</p>}
        {saveFailed && <p role="alert" className="px-6 py-3 text-sm text-red-700">설정을 저장하지 못했습니다. 다시 시도해 주세요.</p>}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2 shrink-0">
          <Button variant="ghost" onClick={onClose} disabled={isSaving || isLoading}>취소</Button>
          <Button onClick={handleSave} disabled={locked || isSaving || isLoading || loadFailed || (updatePending && config.enabled)} className="bg-indigo-600 hover:bg-indigo-700 w-24">
            {isSaving
              ? <><Loader2 className="w-4 h-4 mr-1.5 animate-spin" /> 저장 중</>
              : <><Save className="w-4 h-4 mr-1.5" /> 저장</>
            }
          </Button>
        </div>

      </div>
    </div>
  );
};
