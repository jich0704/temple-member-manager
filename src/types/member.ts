export type MemberStatus = '활동' | '비활동';

export interface Member {
  name?: string;
  phone?: string;
  status: MemberStatus | string;
  index?: number;
  source?: string;
  sourceKey?: string;
  mdbReceiveMemberId?: number;
  mdbReceiveId?: number;
  mdbMemberId?: number;
  mdbLocId?: number;
  mdbUpdatedAt?: string;
  mdbDeleted?: boolean | string | number;
  [key: string]: string | number | boolean | undefined;
}

export interface SendSMSPayload {
  targets: Member[];
  /** Electron SMS IPC 서비스가 수신하는 발송 본문 */
  message: string;
  /** JPEG로 변환된 Base64 이미지. 있으면 MMS로 발송한다. */
  imageBase64?: string;
}

export interface SendSMSResponse {
  historyWarning?: string;
  success: boolean;
  deliveryStatus?: 'success' | 'partial' | 'failed' | 'unknown';
  error?: string;
  partial?: boolean;
  successCount?: number;
  failedCount?: number;
  failedTargets?: SmsFailedTarget[];
  result?: unknown;
}

export interface SmsHistoryTarget {
  memberIndex?: number;
  memberKey?: string;
  name: string;
  phone: string;
}

export interface SmsFailedTarget {
  phone: string;
  error: string;
}

type SmsCost = { balance?: number | string; point?: number | string };

export interface SmsHistoryItem {
  id: string;
  date: string;
  template: string;
  hasImage: boolean;
  imageBase64?: string;
  targets: SmsHistoryTarget[];
  success: boolean;
  deliveryStatus?: SendSMSResponse['deliveryStatus'];
  successCount?: number;
  failedCount?: number;
  failedTargets?: SmsFailedTarget[];
  errorMsg?: string;
  result?: { cost?: SmsCost; groupInfo?: { cost?: SmsCost } };
}

export interface Settings {
  warningDays: number;
  criticalDays: number;
  warningColor: string;
  criticalColor: string;
  expiredColor: string;
  safeColor: string;
  solapiApiKey?: string;
  solapiApiSecret?: string;
  solapiSenderNumber?: string;
  memberListFontSize?: number;
  menuFontSize?: number;
}
