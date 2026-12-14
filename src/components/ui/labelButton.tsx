import { ChevronRight, CircleAlert, CircleCheck, Tag } from 'lucide-react';
import type { LabelItem } from '../../types/label';

interface Props {
  item?: LabelItem;
  onOpen: (item: LabelItem) => void;
}

export function LabelButton({ item, onOpen }: Props) {
  const needsReview = item?.issue || item?.changed;
  const configured = !!item?.deviceId;
  const Icon = needsReview ? CircleAlert : configured ? CircleCheck : Tag;
  const label = !item ? '조회 중' : needsReview ? '확인 필요' : configured ? '설정 완료' : '명패 설정';
  const colors = needsReview
    ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100'
    : configured
      ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
      : 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100';
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={item ? [item.hall, item.lamp, item.name, label].filter(Boolean).join(' ') : label}
      className={`inline-flex h-[34px] w-[116px] shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg border text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50 ${colors}`}
      data-label-member={item?.memberId}
      disabled={!item}
      title={item?.issue || (item?.changed ? '동참자가 변경되었습니다.' : configured ? '명패 설정 열기' : '새 라벨 연결')}
      onClick={event => { event.stopPropagation(); if (item) onOpen(item); }}
    >
      <Icon className="size-4 shrink-0" />
      {label}
      {configured && !needsReview && <ChevronRight className="size-3.5 shrink-0" />}
    </button>
  );
}
