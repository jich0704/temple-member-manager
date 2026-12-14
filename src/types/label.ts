import type { Member } from './member';

// 엑셀 숫자 서식은 화면과 명패에서만 사용한다. 문자의 기존 식별자는 원본 값을 유지한다.
export function labelLamp(member: Member): string {
  const lamp = member['인등번호'];
  const display = member.excelLampDisplay;
  if (member.source === 'excel' && typeof lamp === 'number' && Number.isSafeInteger(lamp) &&
    typeof display === 'string' && /^0\d+$/.test(display) && Number(display) === lamp) return display;
  return String(lamp ?? '').trim();
}

// 명패 설정은 회원 원본과 분리한다. 한 자리에 동참자가 없거나 여럿일 수도 있다.
export interface LabelItem {
  memberId: number | null;
  hall: string;
  lamp: string;
  name: string;
  deviceId: string | null;
  issue: string | null;
  changed: boolean;
  token: string;
  participants: { name: string; month: string }[];
}
