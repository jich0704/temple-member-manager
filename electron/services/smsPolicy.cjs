const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { optOutValues, template } = require('./smsDefaults.json');

function isOptedOut(member) {
  return optOutValues.includes(String(member?.DM ?? '').replace(/\s/g, '').toLowerCase());
}

// 기존 기본 문구만 읽을 때 교체한다. 사용자가 편집한 문구와 원본 파일은 유지한다.
const oldDefaults = {
  '1month': '[만료 1개월 전 안내]\n{대주}님, 인등 만료가 한 달 남았습니다.',
  '2weeks': '[만료 2주 전 안내]\n{대주}님, 인등 만료가 2주 남았습니다.',
  '1week': '[만료 1주 전 안내]\n{대주}님, 인등 만료가 1주 남았습니다.',
};

function pauseSchedule(store) {
  const raw = store.get('autoSmsConfig');
  if (!raw?.enabled) return false;
  store.set('autoSmsConfig', { ...raw, enabled: false });
  return true;
}

function getConfig(store) {
  const config = store.get('autoSmsConfig');
  if (!config) return null;
  return {
    ...config,
    rules: (config.rules || []).map(rule =>
      rule.template === oldDefaults[rule.type] ? { ...rule, template } : rule),
  };
}

// 같은 디렉터리에 기록을 끝낸 후에만 교체해 기존 이력과 중복 방지 기록을 보호한다.
function writeJson(file, data) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(data), { flag: 'wx', flush: true });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function mergeOutcome(outcome, invalidTargets) {
  const failedCount = outcome.failedCount + invalidTargets.length;
  const failedTargets = [...invalidTargets, ...outcome.failedTargets];
  const deliveryStatus = outcome.deliveryStatus === 'unknown'
    ? 'unknown'
    : failedCount === 0 ? 'success' : outcome.successCount > 0 ? 'partial' : 'failed';
  return { deliveryStatus, successCount: outcome.successCount, failedCount, failedTargets };
}

function messageError(text) {
  if (!text.trim()) return '매크로 치환 후 메시지 내용이 비어 있습니다.';
  let length = 0;
  for (const char of text) length += char.codePointAt(0) <= 0x7f ? 1 : 2;
  if (length > 2000) return '매크로 치환 후 메시지가 2,000바이트를 초과했습니다.';
}

// 수신자 이름과 연락처는 별도로 비교한다. 행 번호가 바뀌어도 같은 인등을
// 식별할 수 없는 경우에는 임의로 다른 행에 최근 발송일을 연결하지 않는다.
function historyKey(member) {
  const clean = value => String(value ?? '').trim().normalize('NFC');
  const location = clean(member['위치명']) || clean(member['인등위치']);
  const lamp = clean(member['인등번호']);
  if (member.source === 'mdb' && clean(member.mdbReceiveMemberId)) {
    return JSON.stringify(['mdb', clean(member.mdbReceiveMemberId), location, lamp]);
  }
  if (location && lamp) return JSON.stringify(['excel', location, lamp, clean(member['신도번호'])]);
  return '';
}

function historyTarget(member) {
  return {
    memberIndex: member.index,
    memberKey: historyKey(member),
    name: member.name || member['동참자'] || member['대주'] || member['이름'] || '이름없음',
    phone: String(member.phone || member['휴대폰'] || member['전화번호'] || member['연락처'] || '').replace(/\D/g, ''),
  };
}

function renderSms(template, fields) {
  let missing;
  const text = template.replace(/\{([^{}]+)\}/g, (match, key) => {
    let value = Object.hasOwn(fields, key) ? fields[key] : undefined;
    if (key === '위치명' && !String(value ?? '').trim()) value = fields['인등위치'];
    if (key === '최종납부월' && !String(value ?? '').trim()) value = fields['납부만료월'] ?? value;
    if (value == null) missing ??= match;
    return value == null ? match : String(value);
  });
  return { text, error: missing && ('명단에 ' + missing + ' 항목이 없습니다. 문자 내용을 확인해 주세요.') };
}

module.exports = { renderSms, getConfig, pauseSchedule, isOptedOut, mergeOutcome, writeJson, messageError, historyTarget, historyKey };
