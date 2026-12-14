import { useRef, useState } from 'react';
import type { SendSMSPayload, SendSMSResponse } from '../types/member';

/*
 * SMS 발송 관련 + 외부API 연동
 */
export const useSMS = () => {
  const [isSending, setIsSending] = useState(false);
  const inFlight = useRef(false);

  const sendSMS = async (payload: SendSMSPayload): Promise<SendSMSResponse> => {
    if (!payload.targets.length) return { success: false, error: '대상이 없습니다.' };
    if (inFlight.current) return { success: false, error: '이미 문자 발송 중입니다.' };

    inFlight.current = true;
    setIsSending(true);
    try {
      return await window.api.sendSMS(payload);
    } catch {
      return { success: false, deliveryStatus: 'unknown', error: '접수 여부를 확인할 수 없습니다. 다시 보내기 전에 발송 이력을 확인해 주세요.' };
    } finally {
      // IPC 자체가 예외를 던져도 발송 버튼이 계속 비활성 상태로 남지 않게 한다.
      inFlight.current = false;
      setIsSending(false);
    }
  };

  const checkSolapiBalance = async (apiKey: string, apiSecret: string) => {
    return await window.api.getSolapiBalance({ apiKey, apiSecret });
  };

  return { sendSMS, isSending, checkSolapiBalance };
}
