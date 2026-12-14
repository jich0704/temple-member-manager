import { useEffect, useState } from 'react';
import type { Member } from '../types/member';
import { labelLamp, type LabelItem } from '../types/label';

const empty = new Map<number, LabelItem>();

// 회원 JSON, 문자 발송 대상, 엑셀 백업에 라벨 속성이 섞이지 않도록 별도로 읽는다.
export function useLabelBindings(members: Member[], enabled: boolean) {
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<{
    source: Member[]; revision: number; items: Map<number, LabelItem>; failure?: 'lookup' | 'roster';
  }>();

  useEffect(() => {
    if (!enabled || !members.length) {
      setPage(undefined);
      return;
    }
    let cancelled = false;
    const visible = new Map(members.map(member => [member.index, member]));
    const ids = members.flatMap(m => m.index == null ? [] : [m.index]);
    async function load() {
      try {
        const rows = await window.api.getLabelsPageState(ids);
        if (cancelled) return;
        const items = new Map<number, LabelItem>();
        for (const row of rows) {
          if (row.memberId == null) continue;
          // 명단 조회와 명패 조회 사이에 MDB가 같은 행의 자리를 변경할 수 있다.
          const m = visible.get(row.memberId);
          if (!m) continue;
          const hall = String(m['위치명'] ?? '').trim() || String(m['인등위치'] ?? '').trim();
          const name = typeof m['동참자'] === 'string' ? m['동참자'].trim() : '';
          if (row.hall === hall && row.lamp === labelLamp(m) && row.name === name) {
            items.set(row.memberId, row);
          }
        }
        setPage({ source: members, revision, items, failure: items.size !== ids.length ? 'roster' : undefined });
      } catch {
        if (!cancelled) setPage({ source: members, revision, items: empty, failure: 'lookup' });
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [enabled, members, revision]);

  const current = page?.source === members && page.revision === revision ? page : undefined;
  return { items: current?.items ?? empty, failure: current?.failure, refresh: () => setRevision(n => n + 1) };
}
