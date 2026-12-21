const fs = require('fs');
const os = require('os');
const path = require('path');
const { SolapiMessageService } = require('solapi');
const { randomUUID } = require('node:crypto');
const { renderSms, isOptedOut, mergeOutcome, messageError, historyTarget } = require('./smsPolicy.cjs');
const { senderDigits, sendOnce, BATCH_LIMIT } = require('./smsTransport.cjs');
const createSmsHistory = require('./smsHistory.cjs');

const MAX_MMS_IMAGE_BYTES = 200 * 1024;
function createTemporaryMmsImage(imageBase64) {
  const normalized = String(imageBase64 || '')
    .replace(/^data:image\/jpeg;base64,/i, '')
    .replace(/\s/g, '');

  if (!normalized || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length % 4 !== 0) {
    throw new Error('MMS 이미지 데이터 형식이 올바르지 않습니다.');
  }

  const imageBuffer = Buffer.from(normalized, 'base64');
  if (imageBuffer.length === 0 || imageBuffer.length > MAX_MMS_IMAGE_BYTES) {
    throw new Error('MMS 이미지는 JPEG 형식의 200KB 이하 파일만 발송할 수 있습니다.');
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'temple-member-manager-mms-'));
  const filePath = path.join(tempDir, 'image.jpg');
  fs.writeFileSync(filePath, imageBuffer);
  return { tempDir, filePath };
}

function getSendOutcome(result, attemptedCount) {
  const groupInfo = result?.groupInfo || result || {};
  const count = groupInfo.count || result?.count || {};
  const failedMessageList = Array.isArray(result?.failedMessageList)
    ? result.failedMessageList
    : Array.isArray(groupInfo.failedMessageList)
      ? groupInfo.failedMessageList
      : [];
  const failedCount = count.registeredFailed ?? failedMessageList.length;
  const successCount = count.registeredSuccess ?? 0;
  const reliable = Number.isInteger(successCount) && successCount >= 0 &&
    Number.isInteger(failedCount) && failedCount >= failedMessageList.length &&
    (count.total == null || count.total === attemptedCount) &&
    successCount + failedCount === attemptedCount;
  const failedTargets = failedMessageList.map((item) => ({
    phone: String(item?.to || ''),
    error: String(item?.statusMessage || item?.errorMessage || '접수에 실패했습니다.'),
  }));
  if (!reliable) {
    const reported = Number.isInteger(failedCount) && failedCount <= attemptedCount ? failedCount : 0;
    return { deliveryStatus: 'unknown', successCount: 0, failedCount: Math.min(attemptedCount, Math.max(reported, failedTargets.length)), failedTargets };
  }
  const deliveryStatus = failedCount === 0
    ? 'success'
    : successCount > 0
      ? 'partial'
      : 'failed';

  return { deliveryStatus, successCount, failedCount, failedTargets };
}

// 구버전의 자동 발송은 상세 실패 목록이 없으면 집계 실패 건수를 무시했다.
// 원본 이력은 보관하고 저장된 응답의 집계가 완전할 때만 화면용 값을 보정한다.
function displayHistory(item) {
  const total = item.targets?.length;
  if (!total || !item.result || item.deliveryStatus !== 'success' ||
      !Number.isInteger(item.successCount) || item.successCount >= total) return item;
  const outcome = getSendOutcome(item.result, total);
  if (outcome.deliveryStatus === 'success') return item;
  const errorMsg = outcome.deliveryStatus === 'unknown'
    ? '기존 이력의 접수 결과를 확인해 주세요.'
    : `저장된 응답에서 ${outcome.failedCount}명 접수 실패를 확인했습니다.`;
  return { ...item, ...outcome, success: false, errorMsg };
}

function getFailedTargetsFromError(error) {
  const failedMessageList = Array.isArray(error?.failedMessageList) ? error.failedMessageList : [];
  return failedMessageList.map((item) => ({
    phone: String(item?.to || ''),
    error: String(item?.statusMessage || item?.errorMessage || error?.message || '접수에 실패했습니다.'),
  }));
}

module.exports = function setupSmsService(ipcMain, getSolapiSession, app, validateTargets, canSend = () => true) {
  const { saveSmsHistory, getSmsHistory, clearSmsHistory, closeHistory } = createSmsHistory(app, displayHistory);
  ipcMain.handle('get-sms-history', (_event, options) => getSmsHistory(options));
  ipcMain.handle('clear-sms-history', () => clearSmsHistory());
  ipcMain.handle('get-solapi-balance', async (_, { apiKey, apiSecret }) => {
    try {
      if (ipcMain.authorizeSms && !await ipcMain.authorizeSms()) {
        return { success: false, error: '인터넷 연결과 사찰 권한을 확인해 주세요.' };
      }
      const messageService = new SolapiMessageService(apiKey, apiSecret);
      const result = await messageService.getBalance();
      return { success: true, balance: result };
    } catch (error) {
      console.error('Solapi 인증 실패:', error);
      return { success: false, error: error.message };
    }
  });

  let sending = false;
  ipcMain.handle('send-sms', async (_, payload) => {
    if (sending) return { success: false, error: '이미 문자 발송 중입니다.' };
    const { targets, message, imageBase64 } = payload || {};
    if (!Array.isArray(targets) || !targets.length) return { success: false, error: '발송 대상이 없습니다.' };
    if (typeof message !== 'string' || !message.trim()) return { success: false, error: '메시지 내용을 입력해 주세요.' };
    const settings = getSolapiSession();
    const ensureCurrent = selected => {
      if (getSolapiSession() !== settings) throw new Error('로그인 또는 발송 설정이 변경되어 발송을 중단했습니다.');
      if (!canSend()) throw new Error('명단을 동기화하고 있습니다. 완료 후 다시 시도해 주세요.');
      validateTargets(selected);
    };

    let temporaryImageDir;
    let historyWarning;
    let successCount = 0;
    let failedCount = 0;
    let unknown = false;
    let processed = 0;
    const failedTargets = [];
    const errors = new Set();
    const record = (selected, outcome, errorMsg, result) => {
      processed += selected.length;
      successCount += outcome.successCount;
      failedCount += outcome.failedCount;
      if (outcome.deliveryStatus === 'unknown') unknown = true;
      if (errorMsg) errors.add(errorMsg);
      for (const failure of outcome.failedTargets) failedTargets.push(failure);
      try {
        const saved = saveSmsHistory({
          id: randomUUID(), date: new Date().toISOString(), template: message,
          hasImage: !!imageBase64, imageBase64: imageBase64 || undefined,
          targets: selected.map(historyTarget),
          success: outcome.deliveryStatus === 'success', ...outcome, errorMsg, result,
        });
        if (saved === false) throw new Error('history');
      } catch {
        historyWarning = '발송 이력을 저장하지 못했습니다. 다시 보내기 전에 솔라피에서 접수 내역을 확인해 주세요.';
      }
    };

    sending = true;
    try {
      if (!settings?.solapiApiKey || !settings.solapiApiSecret) throw new Error('솔라피 계정 정보를 확인해 주세요.');
      const from = senderDigits(settings.solapiSenderNumber);
      ensureCurrent(targets);
      let fileId;
      for (let offset = 0; offset < targets.length; offset += BATCH_LIMIT) {
        const selected = targets.slice(offset, offset + BATCH_LIMIT);
        const invalid = [];
        const messages = [];
        for (const target of selected) {
          const { text, error: templateError } = renderSms(message, target);
          const { phone } = historyTarget(target);
          const error = isOptedOut(target) ? '문자 수신 미동의로 발송에서 제외했습니다.'
            : !phone ? '전화번호가 비어 있습니다.' : templateError || messageError(text);
          if (error) invalid.push({ phone, error });
          else messages.push({ to: phone, from, text });
        }
        let result;
        let errorMsg;
        let outcome = { deliveryStatus: 'failed', successCount: 0, failedCount: 0, failedTargets: [] };
        if (messages.length) {
          if (ipcMain.authorizeSms) {
            if (!await ipcMain.authorizeSms()) throw new Error('발송 보류 · 인터넷 연결과 사찰 권한을 확인해 주세요.');
            ensureCurrent(selected);
          }
          if (imageBase64) {
            if (!fileId) {
              const image = createTemporaryMmsImage(imageBase64);
              temporaryImageDir = image.tempDir;
              const service = new SolapiMessageService(settings.solapiApiKey, settings.solapiApiSecret);
              fileId = (await service.uploadFile(image.filePath, 'MMS'))?.fileId;
              if (!fileId) throw new Error('이미지 업로드에 실패했습니다.');
              if (ipcMain.authorizeSms && !await ipcMain.authorizeSms()) throw new Error('발송 보류 · 인터넷 연결과 사찰 권한을 확인해 주세요.');
            }
            for (const msg of messages) Object.assign(msg, { imageId: fileId, subject: '\u200B', type: 'MMS' });
          }
          // 첫 검증 뒤 업로드 또는 앞 묶음의 응답을 기다린 사이 명단이 바뀔 수 있다.
          if (offset || imageBase64) ensureCurrent(selected);
          try {
            result = await sendOnce(settings, messages);
            outcome = getSendOutcome(result, messages.length);
          } catch (error) {
            outcome = {
              deliveryStatus: error.rejected ? 'failed' : 'unknown', successCount: 0,
              failedCount: error.rejected ? messages.length : 0, failedTargets: [],
            };
            if (error.rejected) errorMsg = error.message;
          }
        }
        const summary = mergeOutcome(outcome, invalid);
        if (summary.deliveryStatus === 'unknown') {
          errorMsg = '접수 결과가 불분명합니다. 다시 보내기 전에 솔라피에서 접수 내역을 확인해 주세요.';
        } else if (summary.failedCount && !errorMsg) {
          errorMsg = summary.failedCount + '명 접수 실패 ' + (summary.failedTargets[0]?.error || '');
        }
        record(selected, summary, errorMsg, result);
        if (unknown || (messages.length && !result)) {
          if (processed < targets.length) throw new Error('앞 묶음의 접수 오류로 남은 대상에게 전송하지 않았습니다.');
          break;
        }
      }
    } catch (error) {
      const remaining = targets.slice(processed);
      if (remaining.length) record(remaining, {
        deliveryStatus: 'failed', successCount: 0, failedCount: remaining.length, failedTargets: [],
      }, error.message);
    } finally {
      if (temporaryImageDir) {
        try { fs.rmSync(temporaryImageDir, { recursive: true, force: true }); }
        catch (error) { console.warn('임시 MMS 이미지 삭제 실패', error); }
      }
      sending = false;
    }
    const deliveryStatus = unknown ? 'unknown' : !failedCount ? 'success' : successCount ? 'partial' : 'failed';
    if (unknown) errors.add('접수 ' + successCount + '건, 실패 ' + failedCount + '건, 확인 필요 ' + (targets.length - successCount - failedCount) + '건');
    return {
      success: !unknown && successCount > 0, partial: deliveryStatus === 'partial',
      deliveryStatus, successCount, failedCount, failedTargets, historyWarning,
      error: [...errors].join('\n') || undefined,
    };
  });

  return { saveSmsHistory, getSendOutcome, getFailedTargetsFromError, closeHistory, isSending: () => sending };
};
