import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Info, PanelsTopLeft, RefreshCw, Search } from 'lucide-react';
import type { LabelItem } from '../../types/label';
import { LabelDialog } from './labelDialog';
import { LabelEditor } from './labelEditor';
import { LabelButton } from './labelButton';
import { Button } from './button';

interface Props {
  templeName?: string;
  revision: number;
  onChanged: () => void;
  onClose: () => void;
}

const pageSize = 30;

export function LabelList({ templeName, revision, onChanged, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [hall, setHall] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<LabelItem | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [response, setResponse] = useState<{ key: string; rows: LabelItem[]; error?: boolean }>();
  const key = revision + ':' + refresh;
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const rows = await window.api.listLabelBindings();
        if (!cancelled) setResponse({ key, rows });
      } catch {
        if (!cancelled) setResponse({ key, rows: [], error: true });
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [key]);

  const loading = key !== response?.key;
  const rows = response?.rows;
  const halls = useMemo(() => Array.from(new Set(rows?.map(item => item.hall))).sort((a, b) => a.localeCompare(b, 'ko')), [rows]);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (rows ?? []).filter(item =>
      (!hall || item.hall === hall) && (!term ||
        [item.lamp, item.name, item.deviceId, ...item.participants.map(p => p.name)]
          .some(field => field?.toLowerCase().includes(term))));
  }, [rows, hall, query]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages);
  const first = (current - 1) * pageSize;
  const reload = () => setRefresh(n => n + 1);

  return (
    <>
      <LabelDialog variant="list" title="전체 명패 목록"
        description={`${templeName || '현재 사찰'} / 이 PC에 저장된 명패 ${rows?.length.toLocaleString() ?? '—'}건`}
        onClose={onClose}
        footer={<>
          <p className="flex items-center gap-2 text-slate-600"><Info className="size-4 shrink-0" />
            설정 완료는 라벨 ID가 저장된 상태입니다. 현재 장비 전송은 지원하지 않습니다.
          </p>
          <Button variant="outline" onClick={onClose}>닫기</Button>
        </>}>
        <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 px-6 py-4">
          <select aria-label="법당 선택" className="h-10 max-w-56 rounded-lg border border-slate-200 bg-white px-3"
            value={hall} onChange={e => { setHall(e.target.value); setPage(1); }}>
            <option value="">전체 법당</option>
            {hall && !halls.includes(hall) && <option value={hall}>{hall}</option>}
            {halls.map(h => <option key={h} value={h}>{h}</option>)}
          </select>
          <div className="relative w-full max-w-80">
            <Search className="absolute left-3 top-3 size-4 text-slate-400" />
            <input id="label-search" type="search" aria-label="명패 검색"
              placeholder="인등번호, 동참자 또는 라벨 ID 검색" value={query}
              onChange={e => { setQuery(e.target.value); setPage(1); }}
              className="h-10 w-full rounded-lg border border-slate-200 pl-9 pr-2 outline-blue-600" />
          </div>
          <Button className="ml-auto" variant="outline" disabled={loading} onClick={reload}>
            <RefreshCw className={loading ? 'animate-spin' : ''} />새로고침
          </Button>
        </div>
        <div className="min-h-0 overflow-auto">
          {loading || response?.error || !filtered.length ? (
            <div className="flex flex-col items-center gap-3 px-6 py-14 text-center" role="status">
              <PanelsTopLeft className="size-9 text-slate-400" />
              {loading ? '명패 목록을 불러오고 있습니다.' : response?.error ? '목록을 불러오지 못했습니다. 새로고침을 눌러 주세요.' :
                rows?.length ? '조건에 맞는 명패가 없습니다.' : '저장된 명패가 없습니다. 신청자 명단에서 ‘명패 설정’을 눌러 라벨을 연결하세요.'}
            </div>
          ) : (
            <table className="w-full min-w-[820px] table-fixed break-all text-center">
              <thead className="sticky top-0 z-10 bg-slate-100 text-sm text-slate-600">
                <tr>{['법당명', '인등번호', '동참자', '라벨 ID', '전송 상태', '명패 설정'].map(title =>
                  <th key={title} className="px-2 py-3 font-semibold">{title}</th>)}</tr>
              </thead>
              <tbody>
                {filtered.slice(first, first + pageSize).map(row => (
                  <tr key={row.deviceId} className="border-b border-slate-100 hover:bg-slate-50">
                    <td className="p-3">{row.hall}</td>
                    <td className="p-3 tabular-nums">{row.lamp}</td>
                    <td className="p-3 font-semibold text-slate-900">
                      {row.name || (row.participants.length > 1 ? `${row.participants.length}명 중복` : '미확인')}
                    </td>
                    <td className="p-3 font-mono">{row.deviceId}</td>
                    <td className="p-3">
                      <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-medium ${row.issue || row.changed ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-600'}`}>
                        <span className="size-1.5 rounded-full bg-current" />{row.issue || row.changed ? '보류' : '미전송'}
                      </span>
                    </td>
                    <td className="p-3"><LabelButton item={row} onOpen={setSelected} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {!!filtered.length && !response?.error && (
          <div className="flex items-center justify-between gap-2 px-6 py-3 text-slate-500">
            <span>총 {filtered.length.toLocaleString()}건 중 {first + 1}–{Math.min(current * pageSize, filtered.length)} 표시</span>
            <div className="flex items-center gap-3">
              <Button variant="outline" size="icon-sm" aria-label="이전 페이지" disabled={current === 1} onClick={() => setPage(current - 1)}><ChevronLeft /></Button>
              <span className="tabular-nums">{current} / {pages}</span>
              <Button variant="outline" size="icon-sm" aria-label="다음 페이지" disabled={current === pages} onClick={() => setPage(current + 1)}><ChevronRight /></Button>
            </div>
          </div>
        )}
      </LabelDialog>
      {selected && (
        <LabelEditor initial={selected} templeName={templeName} onClose={() => setSelected(null)} onChanged={() => { reload(); onChanged(); }} />
      )}
    </>
  );
}
