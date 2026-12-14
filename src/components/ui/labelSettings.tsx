import { useEffect, useState } from 'react';
import { Copy, Plug, Unplug, Search } from 'lucide-react';
import type { LabelConfig, LabelConnection } from '../../types/label';
import { LabelDialog } from './labelDialog';
import { Button } from './button';

export function LabelSettings({onClose}: {onClose:()=>void}) {
  const [info,setInfo] = useState<LabelConnection>();
  const [busy,setBusy] = useState(false);
  const [query,setQuery] = useState('');
  const [notice,setNotice] = useState('');
  const [error,setError] = useState('');
  const [confirm,setConfirm] = useState(false);
  useEffect(()=>{
    let closed = false;
    window.api.labelConfig().then(v=>{if (!closed) setInfo(v);})
      .catch(()=>setError('설정을 불러오지 못했습니다.'));
    return ()=>{closed=true;};
  },[]);
  const c = info?.config;
  const results = info?.ids.filter(id=>id.includes(query.trim())) || [];
  async function action(task:()=>Promise<LabelConnection>, message:string) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try { setInfo(await task()); setNotice(message); setConfirm(false); }
    catch (e) { setError(e instanceof Error ? e.message : '연동 설정 오류'); }
    finally { setBusy(false); }
  }
  function field(key:keyof LabelConfig,title:string,placeholder='') {
    if (!info || !c) return null;
    const number = typeof c[key]==='number';
    return <label className="block min-w-0 font-medium">{title}
      <input className="mt-1 h-10 w-full rounded-md border border-slate-300 px-3 disabled:bg-slate-100"
        id={'esls-'+key} type={number?'number':'text'} placeholder={placeholder} value={c[key] || ''}
        disabled={busy || info.active || !!info.pending.length || !!info.deferred.length} onChange={e=>{
          setNotice(''); setError('');
          setInfo({...info,ids:[],callback:'',config:{...c,[key]:number?Number(e.target.value):e.target.value.trim()}});
        }}/>
    </label>;
  }
  return <LabelDialog title="전자라벨 연동 설정" onClose={onClose} busy={busy}
    description="현재 사찰 · 이 PC에 저장 · 로그인 후 수동 연결"
    footer={<>
      <Button variant="outline" disabled={busy} onClick={onClose}>닫기</Button>
      {info && c && <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={()=>action(async()=>{
          const ids = await window.api.probeLabels(c);
          return {...info,ids};
        },'장비 조회 완료')}> <Search/>장비 조회</Button>
        <Button disabled={busy} onClick={()=>action(()=>window.api.configureLabels(info.active?null:c),
          info.active?'연동을 중지했습니다.':'장비 조회 및 결과 수신 대기 시작')}>
          {info.active?<><Unplug/>연동 중지</>:<><Plug/>저장 및 연결</>}
        </Button>
      </div>}
    </>}>
    <div className="space-y-4 overflow-y-auto p-6">
      {info && c && <>
        <div className="grid gap-3 sm:grid-cols-2">
          {field('base','ESLS 서버 기본 주소','http://192.168.0.100:8080/esls_new')}
          <div className="grid grid-cols-2 gap-2">{field('host','이 PC의 수신 IP','192.168.0.20')}{field('port','수신 포트')}</div>
        </div>
        <div className="space-y-1 rounded-md bg-slate-50 p-3 break-all">
          <strong>ESLS 템플릿 {c.style} · 매핑 {c.mapping}</strong>
          <p>법당명 {c.hall} · 인등번호 {c.lamp} · 동참자 {c.name}</p>
          {c.captionKey && <p>{c.captionKey} : {c.captionText}</p>}
          {c.imageKey && <p>{c.imageKey} : {c.imageName}</p>}
          <p className="text-xs text-slate-500">전송 항목 변경: 전자라벨 → 명패 디자인</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">{field('batch','한 번에 보낼 수량 (1~100)')}{field('timeout','응답 대기 (초)')}{field('onlineKey','온라인 상태 필드')}</div>
        {info.callback && <div className="rounded-md bg-blue-50 p-3">
          <strong>제조사에 등록할 결과 수신 URL</strong>
          <div className="flex items-center gap-2 break-all font-mono">{info.callback}
            <Button title="수신 URL 복사" size="icon-sm" variant="outline" onClick={async()=>{
              try { await navigator.clipboard.writeText(info.callback); setNotice('수신 주소를 복사했습니다.'); }
              catch { setError('수신 주소를 직접 복사해 주세요.'); }
            }}><Copy/></Button>
          </div></div>}
        {!!info.deferred.length && <div className="space-y-2 break-all bg-blue-50 p-3">
          <p>복귀 후 자동 전송 대기: {info.deferred.join(', ')}</p>
          <Button variant="outline" disabled={busy} onClick={()=>action(()=>window.api.cancelLabelRecovery(),'복귀 대기 취소 완료')}>복귀 대기 전체 취소</Button>
        </div>}
        {!!info.pending.length && <div className="space-y-2 break-all bg-amber-50 p-3 text-amber-900">
          <p>결과 대기 또는 미확인: {info.pending.join(', ')}</p>
          {!info.active && <>
            <label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> 실제 명패와 기존 대기 작업 종료를 확인했습니다.</label>
            <Button variant="outline" disabled={!confirm || busy} onClick={()=>action(()=>window.api.resetLabelReceiver(),
              '미확인 상태를 초기화했습니다. 새 수신 주소를 제조사 서버에 등록하세요.')}>보류 해제 및 수신 주소 재발급</Button>
          </>}
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <strong>{info.active?'수신 대기 중':'연동 꺼짐'} · 조회 장비 {info.ids.length.toLocaleString()}대</strong>
          <input className="rounded-md border px-3 py-2" placeholder="라벨 ID 검색" value={query} onChange={e=>setQuery(e.target.value)}/>
        </div>
        {!!info.ids.length && <div className="grid max-h-28 grid-cols-3 gap-2 overflow-auto break-all font-mono">
          {results.length ? results.map(id=><span key={id}>{id}</span>) : '검색 결과 없음'}
        </div>}
      </>}
      {error && <p role="alert" className="break-all text-red-700">{error}</p>}
      <p role="status" className="text-blue-800">{busy?'처리 중…':notice}</p>
    </div>
  </LabelDialog>;
}
