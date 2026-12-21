import { useEffect, useState } from 'react';
import { Dialog } from 'radix-ui';
import { Monitor, RefreshCw, X } from 'lucide-react';
import { collection, onSnapshot } from 'firebase/firestore';
import { requestPcCheck, checkWindow } from '../service/pcCheck';
import { db } from '../service/firebaseConfig';
import type { ManagedTemple } from '../service/firebaseSyncService';
import { Button } from './ui/button';

type Pc = { id:string; name:string; version:string; uid:string; online:boolean; checkId?:string; seen:number };
const stamp = new Intl.DateTimeFormat('ko-KR', {
  year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
});

function List({ temple, refresh }: {temple:ManagedTemple; refresh:()=>void}) {
  const [rows,setRows] = useState<Pc[]>();
  const [phase,setPhase] = useState<'checking'|'done'|'failed'>('checking');
  const [checkId,setCheckId] = useState('');
  const [checkedAt,setCheckedAt] = useState(0);
  useEffect(() => {
    const store = db;
    let disposed = false;
    let stop: (()=>void) | undefined;
    let confirmed = false;
    const finish = () => {
      if (disposed) return;
      disposed = true;
      stop?.();
      window.clearTimeout(timer);
      setPhase(confirmed ? 'done' : 'failed');
    };
    const disconnected = () => { confirmed = false; finish(); };
    window.addEventListener('offline', disconnected);
    let timer = window.setTimeout(finish, checkWindow);
    const begin = window.setTimeout(async () => {
      if (disposed || !store || !navigator.onLine) return finish();
      try {
        const check = await requestPcCheck(store, temple.id, () => disposed || !navigator.onLine);
        if (disposed) return;
        setCheckId(check.id);
        setCheckedAt(Date.now() - (checkWindow - check.remaining));
        window.clearTimeout(timer);
        timer = window.setTimeout(finish, Math.max(1000,check.remaining) + 300);
        stop = onSnapshot(collection(store,'temples',temple.id,'pcStatus'), {includeMetadataChanges:true}, result => {
          if (disposed) return;
          confirmed = !result.metadata.fromCache && !result.metadata.hasPendingWrites;
          if (!confirmed) { setRows(undefined); return; }
          setRows(result.docs.map(doc => {
            const data = doc.data();
            return {id:doc.id, name:data.name, version:data.version, uid:data.uid,
              online:data.online, checkId:data.checkId, seen:data.seen?.toMillis() ?? 0};
          }).sort((a,b) => b.seen - a.seen));
        }, () => { confirmed=false; finish(); });
      } catch { finish(); }
    }, 0);
    return () => {
      disposed=true;
      window.removeEventListener('offline', disconnected);
      window.clearTimeout(begin);
      window.clearTimeout(timer);
      stop?.();
    };
  }, [temple.id]);

  const content = () => {
    if (phase==='failed') return <p role="alert" className="py-6 text-red-700">접속 현황을 불러오지 못했습니다. 연결과 관리자 권한을 확인하세요.</p>;
    if (!rows) return <p className="py-6 text-slate-500">서버 연결을 확인하고 있습니다.</p>;
    if (!rows.length) return <p className="py-8 text-center text-slate-500">아직 접속 기록이 없습니다. 사찰 계정으로 로그인하면 PC가 표시됩니다.</p>;
    return <>
      <div className="my-4 text-sm font-medium text-slate-600">전체 {rows.length}대
        <span className="ml-3 text-slate-500">{phase==='checking'?'응답 확인 중…':stamp.format(checkedAt)+' 조회'}</span>
      </div>
      <div className="max-h-[50vh] overflow-auto rounded-lg border border-slate-200">
        <table className="w-full min-w-[650px] text-left text-sm">
          <thead className="sticky top-0 bg-slate-100 text-slate-700"><tr>
            {['PC 이름','마지막 계정','앱 버전','접속 상태','마지막 통신'].map(s=><th className="px-3 py-3 whitespace-nowrap font-semibold" key={s}>{s}</th>)}
          </tr></thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map(row=>{
              const account=temple.accounts.find(a=>a.uid===row.uid);
              const status=!row.online?'접속 종료':row.checkId===checkId?'접속 중':phase==='checking'?'확인 중':'응답 없음';
              const color=status==='접속 중'?'bg-emerald-50 text-emerald-800':status==='응답 없음'?'bg-amber-50 text-amber-900':'bg-slate-100 text-slate-600';
              return <tr key={row.id}>
                <td className="max-w-48 px-3 py-3 font-medium break-all">{row.name}<span className="block font-mono text-xs text-slate-500">{row.id.slice(0,8)}</span></td>
                <td className="max-w-40 px-3 py-3 break-all">{account?.loginId || '사용 종료'}</td>
                <td className="px-3 py-3 tabular-nums">v{row.version}</td>
                <td className="px-3 py-3"><span className={'rounded-md px-2 py-1 text-xs font-semibold whitespace-nowrap '+color}>{status}</span></td>
                <td className="px-3 py-3 whitespace-nowrap tabular-nums">{row.seen?stamp.format(row.seen):'—'}</td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
    </>;
  };
  return <>
    {content()}
    <div className="mt-5 flex justify-end"><Button size="sm" variant="outline" disabled={phase==='checking'} onClick={refresh}><RefreshCw/>새로고침</Button></div>
  </>;
}

export function PcStatusDialog({temple}:{temple:ManagedTemple}) {
  const [reload,setReload]=useState(0);
  return <Dialog.Root>
    <Dialog.Trigger asChild><Button size="sm" variant="outline"><Monitor/>PC 현황</Button></Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-950/45" />
      <Dialog.Content className="fixed top-1/2 left-1/2 z-50 max-h-[92vh] w-[94vw] max-w-4xl -translate-x-1/2 -translate-y-1/2 overflow-auto rounded-2xl bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between gap-3">
          <Dialog.Title className="text-lg font-bold break-all">{temple.name} · PC 접속 현황</Dialog.Title>
          <Dialog.Close asChild><Button size="sm" variant="ghost" aria-label="닫기"><X/></Button></Dialog.Close>
        </div>
        <Dialog.Description className="mt-2 text-sm text-slate-600">조회 시점부터 10초간 응답을 확인합니다. 응답이 없으면 전원이나 인터넷 연결을 확인하세요.</Dialog.Description>
        <List key={temple.id+':'+reload} temple={temple} refresh={()=>setReload(n=>n+1)}/>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
