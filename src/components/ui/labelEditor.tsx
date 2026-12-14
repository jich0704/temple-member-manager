import { useEffect, useRef, useState } from 'react';
import { useLabelStatus } from '../../hooks/useLabelStatus';
import { CheckCircle2, CircleAlert, Info, LayoutTemplate, Link2, Send, Unlink } from 'lucide-react';
import type { LabelItem, LabelDesign } from '../../types/label';
import { LabelFace, ClassicLabel } from './labelFace';
import { Button } from './button';
import { LabelDialog } from './labelDialog';

type Mode = 'edit' | 'view' | 'unlink';

interface Props {
  initial: LabelItem;
  templeName?: string;
  onChanged: () => void;
  onClose: () => void;
}

function Preview({ item }: { item: LabelItem }) {
  const [design,setDesign] = useState<LabelDesign | null>(null);
  const [warning,warn] = useState('');
  useEffect(()=>{
    let closed = false;
    window.api.getLabelDesign().then(value=>{if(!closed) setDesign(value);}).catch(()=>{});
    return ()=>{closed=true;};
  },[]);
  return (
    <section className="min-w-0">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-base font-bold text-slate-900">명패 미리보기</h3>
        {design && <span className="text-xs text-slate-500">저장한 시안 · 장비는 ESLS 양식 적용</span>}
      </div>
      {!design || (design.classic && !design.background && !design.text && !design.mono) ? <ClassicLabel item={item}/> :
      <div className="rounded-xl border border-slate-200 bg-slate-100 p-4">
        <div className="mx-auto max-w-[334px] rounded-[14px] border border-stone-400 bg-gradient-to-b from-white to-stone-200 p-3 shadow-lg">
          <LabelFace design={design} item={item} onWarning={warn}/>
        </div>
      </div>}
      {warning && <p className="mt-2 text-amber-800">{warning}</p>}
      <p className="mt-2 flex items-center gap-1.5 text-sm text-slate-500">
        <LayoutTemplate className="size-4 shrink-0" />법당명 · 인등번호 · 동참자
      </p>
    </section>
  );
}

function Issue({ item }: { item: LabelItem }) {
  return (
    <section>
      <h3 className="mb-2 text-base font-bold text-slate-900">{item.issue}</h3>
      <p>신청자 원본을 확인해 주세요. 자리가 확인될 때까지 새 연결과 변경을 보류합니다.</p>
      {item.participants.length > 0 && (
        <div className="mt-5 max-h-60 overflow-auto rounded-xl border border-slate-200">
          <table className="w-full table-fixed break-all text-center">
            <thead className="sticky top-0 bg-slate-50 text-slate-600">
              <tr>{['법당명', '인등번호', '동참자', '최종납부월'].map(title => <th key={title} className="p-3">{title}</th>)}</tr>
            </thead>
            <tbody>
              {item.participants.map((p, i) => (
                <tr key={i} className="border-t border-slate-100">
                  <td className="p-3">{item.hall || '—'}</td><td>{item.lamp || '—'}</td>
                  <td className="font-semibold">{p.name || '—'}</td><td>{p.month || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {item.deviceId && <p className="mt-4 break-all font-semibold">저장된 라벨 ID <span className="ml-1">{item.deviceId}</span></p>}
    </section>
  );
}

function describeError(error: unknown) {
  if (!(error instanceof Error)) return '저장 상태를 확인할 수 없습니다. 목록을 다시 열어 주세요.';
  return error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

export function LabelEditor({ initial, templeName, onChanged, onClose }: Props) {
  const [item, setItem] = useState(initial);
  const [mode, setMode] = useState<Mode>(initial.deviceId || initial.issue ? 'view' : 'edit');
  const [input, setInput] = useState(initial.deviceId ?? '');
  const [checked, setChecked] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const delivery = useLabelStatus();
  const queued = delivery?.deferred.includes(item.deviceId ?? '');
  const pending = queued || delivery?.pending.includes(item.deviceId ?? '');
  const status = queued ? '복귀 대기' : delivery?.states[item.token] ?? (pending ? '결과 미확인' : '미전송');
  async function transmit() {
    if (!delivery?.active || delivery.busy || busy || pending || item.changed || item.issue) return;
    setBusy(true);
    setError('');
    try { await window.api.sendLabels([item.token]); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '명패 전송 오류'); }
    finally { setBusy(false); }
  }
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const [session] = useState(() => window.api.sessionId());
  const editing = mode === 'edit';
  const [ids,setIds] = useState<string[]>([]);
  useEffect(()=>{
    if (!editing || !delivery?.active) return;
    let cancelled = false;
    window.api.labelConfig().then(info=>{ if(!cancelled) setIds(info.ids); }).catch(()=>setIds([]));
    return ()=>{cancelled=true;};
  },[editing,delivery?.active]);
  const unlinking = mode === 'unlink';
  const deviceId = input.trim();
  const invalidId = deviceId.length > 128 || /[\s\p{Cc}\p{Cf}]/u.test(deviceId);
  const canSave = editing && checked && !item.issue && deviceId.length > 0 && !invalidId
    && (item.changed || item.deviceId !== deviceId);
  const title = unlinking ? '명패 연결 해제' : item.issue ? '명패 설정 보류' :
    editing && item.deviceId ? '명패 연결 변경' : '명패 설정';
  const subtitle = [templeName || '현재 사찰', item.hall || '위치 미지정', item.lamp || '번호 없음'].join(' / ');

  function changeMode(next: Mode) {
    setInput(item.deviceId ?? '');
    setSaved(false);
    setError('');
    setChecked(false);
    setMode(next);
  }

  async function submit() {
    if (submitting.current || (!unlinking && !canSave)) return;
    if (!session || session !== window.api.sessionId()) {
      setError('로그인 계정이 바뀌었습니다. 창을 다시 열어 주세요.');
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      if (unlinking) {
        if (!await window.api.unlinkLabelBinding({ token: item.token })) throw new Error('연결을 해제하지 못했습니다.');
        onChanged();
        onClose();
      } else {
        const updated = await window.api.saveLabelBinding({ token: item.token, deviceId });
        setItem(updated);
        setMode('view');
        setSaved(true);
        setChecked(false);
        onChanged();
      }
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <LabelDialog title={title} description={subtitle} onClose={onClose} busy={busy}
      variant={item.issue || unlinking ? 'warning' : undefined}
      footer={<>
        {mode === 'view' && item.deviceId ? (
          <button className="inline-flex items-center gap-1.5 rounded p-1 font-medium text-red-700 hover:bg-red-50" onClick={() => changeMode('unlink')}>
            <Unlink className="size-4" />연결 해제
          </button>
        ) : <span className="text-slate-500">{unlinking ? '회원 명단과 직전 명단은 유지됩니다.' :
          item.issue ? '명단과 명패를 변경하지 않았습니다.' : '현재 사찰의 이 PC에만 저장됩니다.'}</span>}
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          {mode !== 'view' && item.deviceId
            ? <Button variant="outline" disabled={busy} onClick={() => changeMode('view')}>취소</Button>
            : <Button variant="outline" disabled={busy} onClick={onClose}>닫기</Button>}
          {unlinking ? (
            <Button className="bg-red-700 hover:bg-red-800" disabled={busy} onClick={submit}>해제 확정</Button>
          ) : editing ? (
            <Button className="bg-blue-700 hover:bg-blue-800" disabled={busy || !canSave} onClick={submit}>
              <Link2 />{busy ? '저장 중…' : '연결 저장'}
            </Button>
          ) : !item.issue && (
            <Button disabled={!delivery?.active || delivery.busy || busy || pending || item.changed} onClick={transmit}><Send />명패 전송</Button>
          )}
        </div>
      </>}>
      <div className="overflow-y-auto p-6">
        {unlinking ? (
          <div className="space-y-3 break-all">
            <h3 className="text-base font-bold text-slate-900">라벨 {item.deviceId}의 연결을 해제할까요?</h3>
            <p>이 자리와 라벨 ID의 연결만 삭제합니다. 기존 명패 화면은 그대로 남습니다.</p>
          </div>
        ) : item.issue ? <Issue item={item} /> : (
          <>
            <div className="grid items-start gap-7 md:grid-cols-2">
              <div className="min-w-0">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <label className="text-base font-bold text-slate-900" htmlFor={editing ? 'label-device-id' : undefined}>
                    {editing ? '라벨 ID' : '연결된 라벨 ID'}
                  </label>
                  {editing ? <span className="text-slate-500">{delivery?.active && ids.length ? '등록 장비 '+ids.length+'대' : '직접 입력'}</span> :
                    <span className="flex items-center gap-1 text-emerald-700"><CheckCircle2 className="size-4" />설정 완료</span>}
                </div>
                {editing ? (
                  <>
                    {item.deviceId && <p className="mb-2 break-all text-slate-600">현재 ID {item.deviceId}</p>}
                    <input id="label-device-id" list="label-devices" className="h-12 w-full rounded-lg border border-blue-200 bg-blue-50/30 px-3 font-mono text-base font-semibold outline-blue-600"
                      placeholder="라벨에 적힌 ID 입력" autoComplete="off" spellCheck={false} aria-invalid={invalidId} disabled={busy}
                      value={input} onChange={e => { setInput(e.target.value); setChecked(false); setError(''); }} />
                    {delivery?.active && <datalist id="label-devices">{ids.map(id=><option value={id} key={id}/>)}</datalist>}
                    <p className={`mt-2 text-[13px] ${invalidId ? 'text-red-700' : 'text-slate-500'}`}>
                      {invalidId ? 'ID는 공백 없이 128자 이내로 입력해 주세요.' : '앞자리 0과 구분 기호를 그대로 입력해 주세요.'}
                    </p>
                  </>
                ) : (
                  <div className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <strong className="break-all font-mono text-base">{item.deviceId}</strong>
                    <button className="shrink-0 font-semibold text-blue-700 hover:underline" onClick={() => changeMode('edit')}>
                      {item.changed ? '다시 확인' : '연결 변경'}
                    </button>
                  </div>
                )}
                <dl className="mt-3 divide-y divide-slate-100">
                  {[['법당명 · 인등번호', item.hall + ' / ' + item.lamp], ['동참자', item.name], ...(!editing ? [['전송 상태', item.changed ? '보류' : status]] : [])]
                    .map(([key, value]) => <div key={key} className="flex justify-between gap-2 py-2.5">
                      <dt className="shrink-0 text-slate-500">{key}</dt>
                      <dd className="break-all text-right font-semibold">{value}</dd>
                    </div>)}
                </dl>
                {editing && (
                  <label className="mt-2 flex items-start gap-2 border-t border-slate-100 pt-3 font-medium">
                    <input id="label-confirm" type="checkbox" className="mt-0.5 size-4 shrink-0 accent-blue-700" disabled={busy || !deviceId || invalidId}
                      checked={checked} onChange={e => setChecked(e.target.checked)} />
                    이 자리의 라벨 ID와 동참자 이름을 확인했습니다.
                  </label>
                )}
              </div>
              <Preview item={item} />
            </div>
            {item.changed && (
              <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-900">
                연결 후 동참자가 변경되었습니다. 현재 자리에 표시할 이름을 확인하고 같은 ID로 다시 저장할 수 있습니다.
              </p>
            )}
            <div role="status" className={`mt-5 flex gap-3 rounded-xl border p-4 ${saved ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-blue-200 bg-blue-50 text-blue-900'}`}>
              {saved ? <CheckCircle2 className="size-5 shrink-0" /> : <Info className="size-5 shrink-0" />}
              {delivery?.active ? <div>{editing ? '저장 후 별도로 전송해 주세요.' : '전자라벨 연동 중 · '+status}</div> : <div>
                <p className="mb-1 font-bold">{saved ? '라벨 연결을 저장했습니다.' : editing ? '신청자가 바뀌어도 이 자리의 라벨 연결은 유지됩니다.' : '장비 미연동'}</p>
                <p>{editing ? '법당과 인등번호를 기준으로 저장합니다. 저장해도 실제 명패 화면은 바뀌지 않습니다.' :
                  '아직 장비 서버와 연결되지 않아 실제 명패에 전송할 수 없습니다.'}</p>
              </div>}
            </div>
          </>
        )}
        {error && <p role="alert" className="mt-3 flex gap-2 rounded-lg bg-red-50 p-3 text-red-800"><CircleAlert className="size-5 shrink-0" />{error}</p>}
      </div>
    </LabelDialog>
  );
}
