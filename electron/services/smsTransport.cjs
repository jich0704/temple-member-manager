const { createHmac, randomBytes } = require('node:crypto');

// solapi 6.0.1의 send()는 503 및 연결 끊김에도 같은 POST를 최대 3회 다시 보낸다.
// 발송만 SDK와 동일한 v4 요청으로 직접 접수한다. 잔액 조회와 파일 업로드는 SDK를 유지한다.
const BATCH_LIMIT = 10_000;
const ENDPOINT = 'https://api.solapi.com/messages/v4/send-many/detail';

function senderDigits(value) {
  const number = String(value ?? '').replace(/[\s()-]/g, '');
  if (!/^\d{8,12}$/.test(number)) throw new Error('솔라피에 등록된 발신번호를 확인해 주세요.');
  return number;
}

async function sendOnce(settings, messages, allowDuplicates = false) {
  if (!messages.length || messages.length > BATCH_LIMIT) throw new Error('발송 요청 건수를 확인해 주세요.');
  const date = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const salt = randomBytes(16).toString('hex');
  const signature = createHmac('sha256', settings.solapiApiSecret).update(date + salt).digest('hex');
  const auth = 'HMAC-SHA256 apiKey=' + settings.solapiApiKey + ', date=' + date + ', salt=' + salt + ', signature=' + signature;
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(60_000),
    headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages, showMessageList: true, allowDuplicates }),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    const error = new Error(detail?.errorMessage || '솔라피 접수 오류 (HTTP ' + response.status + ')');
    // 명백한 요청 거절과 접수 여부를 알 수 없는 장애를 구분한다.
    error.rejected = [400, 401, 403, 404, 413, 422].includes(response.status);
    throw error;
  }
  return response.json();
}

module.exports = { BATCH_LIMIT, sendOnce, senderDigits };
