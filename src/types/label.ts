import type { Member } from './member';

export interface LabelLayer {
  x: number; y: number; size: number; red: boolean; bold: boolean;
}
export interface LabelDesign {
  classic?: boolean;
  background?: {png:string; fit:'cover'|'contain'; opacity:number};
  hall: LabelLayer; lamp: LabelLayer; name: LabelLayer; caption: LabelLayer;
  text: string; line: number; mono: boolean;
}

export interface LabelConfig {
  onlineKey:string;
  captionKey:string; captionText:string; imageKey:string; imageName:string;
  base: string; host: string; port: number; style: number;
  name: string; lamp: string; hall: string; batch: number; timeout: number; mapping: number;
}
export interface LabelConnection {
  deferred: string[];
  config: LabelConfig; active: boolean; callback: string; ids: string[]; pending: string[];
}
export interface LabelStatus {
  deferred: string[];
  revision: number; active: boolean; tested: boolean; busy: boolean; states: Record<string,string>;
  pending: string[]; message: string;
}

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
