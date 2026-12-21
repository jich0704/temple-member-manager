const fs = require('fs');
const path = require('path');
const { randomUUID } = require('node:crypto');
const { BATCH_LIMIT, senderDigits, sendOnce } = require('./smsTransport.cjs');
const { renderSms, getConfig, pauseSchedule, isOptedOut, mergeOutcome, historyTarget, messageError, writeJson } = require('./smsPolicy.cjs');

const RETRY_DELAY = 15 * 60 * 1000;

function localDay(date) {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function readLog(logPath) {
  if (!fs.existsSync(logPath)) return {};
  const log = JSON.parse(fs.readFileSync(logPath, 'utf8'));
  if (!log || typeof log !== 'object' || Array.isArray(log)) {
    throw new Error('기존 발송 기록을 읽지 못해 자동 발송을 중지했습니다.');
  }
  return log;
}

// 실패가 확인된 수신자만 재시도한다. 동일 번호에 여러 명패가 있는 등 대상을 특정할 수 없으면 보류한다.
function confirmedFailures(outcome, batch) {
  if (outcome.deliveryStatus === 'failed') return new Set(batch.map(t => t.key));
  if (outcome.deliveryStatus !== 'partial' || outcome.failedCount !== outcome.failedTargets.length) return new Set();
  const byPhone = new Map();
  for (const target of batch) byPhone.set(target.phone, byPhone.has(target.phone) ? null : target.key);
  const keys = outcome.failedTargets.map(t => byPhone.get(t.phone.replace(/\D/g, '')));
  return keys.every(Boolean) && new Set(keys).size === keys.length ? new Set(keys) : new Set();
}

module.exports = function setupAutoSmsService(ipcMain, store, getSolapiSession, app, saveSmsHistory, memberRepository, getSendOutcome, getFailedTargetsFromError, canSend = () => true, restorePending = () => false, updatePending = () => false) {
  const logPath = path.join(app.getPath('userData'), 'auto-sms-log.json');
  let disposed = false;
  let running = false;
  let configVersion = 0;
  let emptyRun;
  let changing = false;
  const cloud = ipcMain.smsCloud && require('./autoSmsCloud.cjs').cloud(ipcMain.smsCloud,store,logPath,readLog);
  const busy = () => running || changing || disposed;
  ipcMain.handle('auto-sms-pc', () => cloud ? cloud.status() : null);
  ipcMain.handle('pause-auto-sms', () => {
    if (changing || disposed) throw Error('설정 처리가 끝나면 다시 시도하세요.');
    pauseSchedule(store);
    configVersion++;
    return true;
  });
  ipcMain.handle('restore-auto-sms-pc', async (_, expected) => {
    if (!cloud || busy() || restorePending() || updatePending()) throw Error('작업이 끝난 뒤 다시 시도하세요.');
    changing = true;
    try {
      configVersion++;
      return await cloud.restore(expected);
    } finally { changing = false; }
  });
  // Scope consent to this PC and replacement UID, without clearing other users' schedules.
  const requiresReview = () => ipcMain.reissuedUid && store.get('reviewedSmsUid') !== ipcMain.reissuedUid;

  ipcMain.handle('get-auto-sms-config', () => {
    const config = getConfig(store);
    return config && (restorePending() || requiresReview() || (cloud && !cloud.initialized())) ? { ...config, enabled: false } : config;
  });
  ipcMain.handle('save-auto-sms-config', (_, config) => {
    if (config?.enabled && updatePending()) throw new Error('업데이트 검사가 끝난 뒤 자동 문자를 켜 주세요.');
    if (restorePending()) throw new Error('명단 복원 후 설정 정리가 끝나지 않았습니다. 앱을 다시 열어 주세요.');
    const save = () => {
      store.set('autoSmsConfig', config);
      if (ipcMain.reissuedUid) store.set('reviewedSmsUid', ipcMain.reissuedUid);
      configVersion++;
      return true;
    };
    if (!cloud) return save();
    if (busy()) throw Error('백업 또는 발송 중입니다.');
    changing = true;
    // Stopping an existing schedule must be effective even if the network just failed.
    return Promise.resolve().then(async ()=>{
      if (!config.enabled) pauseSchedule(store);
      await cloud.checkpoint(readLog(logPath),config);
      if (disposed || restorePending() || (config.enabled && updatePending())) return false;
      return save();
    }).finally(()=>{changing=false;});
  });

  async function run() {
    if (changing || requiresReview() || (cloud && !cloud.initialized())) return;
    const settings = getSolapiSession();
    if (!settings?.solapiApiKey || !settings.solapiApiSecret || !canSend()) return;
    const config = getConfig(store);
    if (!config?.enabled || !/^([01]\d|2[0-3]):[0-5]\d$/.test(config.time)) return;
    // An incomplete schedule must not consume today's run before a location/rule is enabled.
    if (!config.rules?.some(rule => rule.enabled && rule.template) ||
        !Object.values(config.locationEnabled ?? {}).includes(true)) return;
    const version = configVersion;
    const now = new Date();
    const day = localDay(now);
    const [hour, minute] = config.time.split(':').map(Number);
    if (now.getHours() * 60 + now.getMinutes() < hour * 60 + minute) return;
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const retry = store.get('lastAutoSmsRunDate') === day;
    const retryAt = store.get('autoSmsRetryAt');
    if (retry && (!retryAt || now.getTime() < retryAt)) return;
    const revision = memberRepository.getRosterRevision?.();
    if (!retry && revision && emptyRun?.day === day && emptyRun.version === version &&
        emptyRun.local === revision.local && emptyRun.external === revision.external) return;
    const stillCurrent = () => !disposed && version === configVersion && getSolapiSession() === settings
      && localDay(new Date()) === day && canSend();
    let from;
    try {
      from = senderDigits(settings.solapiSenderNumber);
    } catch (error) {
      if (store.get('invalidSenderDate') !== day) {
        saveSmsHistory({
          id: randomUUID(), date: now.toISOString(), template: '[자동 발송 보류]', hasImage: false,
          targets: [], deliveryStatus: 'failed', success: false, successCount: 0, failedCount: 0,
          failedTargets: [], errorMsg: error.message,
        });
        store.set('invalidSenderDate', day);
      }
      return; // 설정을 수정하면 당일에도 정상 실행할 수 있다.
    }
    // 접수 직후 동기화·로그아웃으로 이후 규칙을 처리하지 못해도 예약은 이력에 남는다.
    // 첫 실행이 중단된 경우에는 남은 규칙을 먼저 처리하고 같은 날의 예약을 복구한다.
    let nextRetryAt = 0;
    let hadTargets = false;
    if (!retry) {
      for (const entry of Object.values(readLog(logPath))) {
        if (entry?.retryDay === day) {
          nextRetryAt = Math.max(nextRetryAt, Number(entry.retryAt) || retryAt || Date.now() + RETRY_DELAY);
        }
      }
    }
    for (const rule of config.rules) {
      if (!stillCurrent()) return;
      if (!rule.enabled || !rule.template) continue;
      let expectedHead = store.get('smsBackupCursor')?.head;
      const log = readLog(logPath);
      const rows = memberRepository.getAutoSmsCandidates({ warningDays: 30 });
      const candidates = collectTargets(rows, rule, config, today, log, day, retry);
      if (candidates.length) hadTargets = true;
      for (let offset = 0; offset < candidates.length; offset += BATCH_LIMIT) {
        if (!stillCurrent()) return;
        const page = candidates.slice(offset, offset + BATCH_LIMIT);
        // 앞 묶음을 처리하는 동안 바뀐 회원에게 이전 내용이 발송되지 않도록 다시 읽는다.
        if (offset && memberRepository.getMemberById) {
          const stale = page.some(({ member }) => {
            const current = memberRepository.getMemberById(member.index);
            return !current || JSON.stringify(current) !== JSON.stringify(member);
          });
          if (stale) return;
        }
        const batch = page.filter(t => !t.error);
        const invalid = page.filter(t => t.error).map(t => ({ phone: t.phone, error: t.error }));
        let result;
        let outcome = { deliveryStatus: 'failed', successCount: 0, failedCount: 0, failedTargets: [] };
        let errorMsg;
        let backupFailure;
        if (batch.length) {
          // On an outage, leave the batch unreserved so the next tick can retry after verification.
          if (ipcMain.authorizeSms) {
            if (!await ipcMain.authorizeSms() || !stillCurrent()) return;
            if (memberRepository.getMemberById && batch.some(({member}) =>
              JSON.stringify(memberRepository.getMemberById(member.index)) !== JSON.stringify(member))) return;
          }
          // 요청 전에 기록한다. 응답 유실·앱 종료 시에도 같은 요청을 다시 보내지 않는다.
          const reserving = readLog(logPath);
          for (const { key } of batch) reserving[key] = { pending: true };
          // The successor must already know which recipients to hold even if this PC dies in sendOnce.
          const reservation = cloud && await cloud.checkpoint(reserving,config,expectedHead);
          writeJson(logPath, reserving);
          if (cloud && (!await cloud.confirm(reservation) || !stillCurrent() ||
            (memberRepository.getMemberById && batch.some(({member}) =>
              JSON.stringify(memberRepository.getMemberById(member.index)) !== JSON.stringify(member))))) return;
          let rejected = false;
          try {
            // 중복 행과 충돌은 이미 걸렀다. 가족 번호를 공유하는 다른 인등도 각각 접수한다.
            result = await sendOnce(settings, batch.map(t => ({ to: t.phone, from, text: t.text })), true);
            outcome = getSendOutcome(result, batch.length);
          } catch (error) {
            rejected = error.rejected === true;
            const failedTargets = getFailedTargetsFromError(error);
            outcome = {
              deliveryStatus: rejected || failedTargets.length === batch.length ? 'failed' : 'unknown',
              successCount: 0, failedCount: rejected ? batch.length : failedTargets.length, failedTargets,
            };
            if (rejected) errorMsg = error.message;
          }
          const failed = confirmedFailures(outcome, batch);
          const latestLog = readLog(logPath);
          for (const { key, phone } of batch) {
            if (failed.has(key)) {
              if (retry || rejected) {
                latestLog[key] = { exhausted: day };
              } else {
                const due = Date.now() + RETRY_DELAY;
                latestLog[key] = { retryDay: day, phone, retryAt: due };
                nextRetryAt = Math.max(nextRetryAt, due);
              }
            } else if (outcome.deliveryStatus === 'success' || failed.size > 0) {
              latestLog[key] = new Date().toISOString();
            }
          }
          writeJson(logPath, latestLog);
          if (cloud && !disposed) {
            // A failed result upload must never discard a local provider receipt.
            try { expectedHead = (await cloud.finish(reservation,latestLog,config)).head; }
            catch (error) { backupFailure = error; }
          }
          if (outcome.deliveryStatus === 'unknown' || (outcome.deliveryStatus === 'partial' && !failed.size)) {
            errorMsg = '접수 대상이 불분명하여 자동 재시도를 보류했습니다. 솔라피에서 결과를 확인해 주세요.';
          }
        }

        const summary = mergeOutcome(outcome, invalid);
        const success = summary.deliveryStatus === 'success';
        saveSmsHistory({
          id: randomUUID(), date: new Date().toISOString(),
          template: '[자동 발송' + (retry ? ' 재시도' : '') + ']\n' + rule.template,
          hasImage: false, targets: page.map(t => historyTarget(t.member)), success, ...summary, result,
          errorMsg: backupFailure ? '접수 결과는 로컬에 저장됐습니다. 자동 발송 설정에서 백업을 확인하세요.'
            : success ? undefined : errorMsg || invalid[0]?.error || summary.failedCount + '명 접수 실패',
        });
        if (backupFailure) throw backupFailure;
      }
    }
    if (disposed) return;
    // No work: avoid scanning every minute but allow a corrected schedule today.
    if (!retry && !hadTargets && !nextRetryAt) {
      emptyRun = { day, version, ...revision };
      return;
    }
    store.set('autoSmsRetryAt', nextRetryAt);
    store.set('lastAutoSmsRunDate', day);
    if (cloud) await cloud.checkpoint(readLog(logPath),config);
    if (!retry && nextRetryAt && nextRetryAt <= Date.now() && stillCurrent()) await run();
  }

  async function tick() {
    if (running || disposed) return;
    running = true;
    try {
      await run();
    } catch (error) {
      if (cloud && !disposed && [403,404].includes(error.status)) {
        pauseSchedule(store);
      }
      console.error('자동 발송 중단', error);
    } finally {
      running = false;
    }
  }

  void tick();
  const timer = setInterval(tick, 60_000);
  const dispose = () => {
    disposed = true;
    clearInterval(timer);
  };
  dispose.isRunning = () => running || changing;
  return dispose;
};

const clean = value => String(value ?? '').trim().normalize('NFC');

function collectTargets(rows, rule, config, today, log, day, retry) {
  const groups = new Map();
  for (const member of rows) {
    const oldLocation = clean(member['위치명']) || '미지정';
    const location = clean(member['위치명']) || clean(member['인등위치']) || '미지정';
    if (config.locationEnabled?.[location] !== true) continue;
    const { phone, name } = historyTarget(member);
    const month = clean(member['최종납부월'] || member['납부만료월']);
    const [year, mm] = month.split(/[-./]/).map(Number);
    if (!year || !mm || mm < 1 || mm > 12) continue;
    const expiry = new Date(year, mm, 0);
    const days = Math.round((expiry.getTime() - today.getTime()) / 86400000);
    const type = days > 14 ? '1month' : days > 7 ? '2weeks' : '1week';
    if (days < 0 || days > 30 || type !== rule.type) continue;
    const paymentMonth = year + '-' + String(mm).padStart(2, '0');
    const lamp = clean(member['인등번호']);
    const rawSuffix = [member['신도번호'] || '', member['대주'] || '', member['동참자'] || '', type, paymentMonth];
    const suffix = rawSuffix.map(clean);
    const slot = lamp ? ['lamp', lamp] : member.mdbReceiveMemberId ? ['mdb', member.mdbReceiveMemberId] : ['user', phone];
    const key = JSON.stringify([location, ...slot, clean(name), ...suffix]);
    const groupKey = lamp || member.mdbReceiveMemberId ? JSON.stringify([location, ...slot, type, paymentMonth]) : key;
    // 구버전은 인등위치 열을 무시하고 위치명만 사용했다. 이전 키와 정규화된 키 모두 검사한다.
    const oldLamp = member['인등번호'] || member.index || phone;
    const records = [log[key], log[[oldLocation, oldLamp, ...rawSuffix].join('_')],
      log[[location, lamp || member.mdbReceiveMemberId || member.index || phone, ...suffix].join('_')],
      !lamp && log[JSON.stringify([location, phone, name, ...rawSuffix])]];
    const macros = { ...member, '대주': member['대주'] || name, '최종납부월': paymentMonth, '만료일': paymentMonth + '-' + expiry.getDate(), '남은일수': days };
    const { text, error: templateError } = renderSms(rule.template, macros);
    const target = { key, member, phone, name, text, error: !phone ? '전화번호가 비어 있습니다.' : templateError || messageError(text) };
    const identity = JSON.stringify([phone, clean(name), ...suffix, clean(text)]);
    const group = groups.get(groupKey) || { members: new Map(), location, lamp };
    if (isOptedOut(member)) group.optedOut = true;
    else group.members.set(identity, target);
    // A retry under a different spelling must never override a receipt or uncertain request.
    for (const entry of records) {
      if (!entry) continue;
      const rank = entry.pending || (!entry.retryDay && !entry.exhausted) ? 4
        : entry.exhausted === day ? 3 : entry.retryDay === day ? 2 : 1;
      if (rank > (group.rank || 0)) { group.rank = rank; group.prior = entry; }
    }
    groups.set(groupKey, group);
  }

  const targets = [];
  for (const { members, prior, optedOut, location, lamp } of groups.values()) {
    if (!members.size) continue;
    const conflict = members.size > 1 || optedOut;
    if (!conflict && !retry && prior && ((!prior.retryDay && !prior.exhausted) || prior.retryDay === day || prior.exhausted === day)) continue;
    for (const target of members.values()) {
      if (retry && (prior?.retryDay !== day || prior.phone !== target.phone)) continue;
      if (conflict) {
        target.error = location + ' ' + lamp + '의 수신자 정보 또는 수신 동의가 일치하지 않아 자동 발송을 보류했습니다.';
      }
      targets.push(target);
    }
  }
  return targets;
}
