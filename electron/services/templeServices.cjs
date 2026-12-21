const { app, BrowserWindow } = require('electron');
const Store = require('electron-store').default;
const setupMemberService = require('./memberService.cjs');
const setupSmsService = require('./smsService.cjs');
const setupAutoSmsService = require('./autoSmsService.cjs');
const { pauseSchedule } = require('./smsPolicy.cjs');
const setupMdbService = require('./mdbService.cjs');
const setupLabelService = require('./labelService.cjs');
const createMemberRepository = require('./memberRepository.cjs');
const { openQueue, assertReady } = require('./memberJobs.cjs');
const { key, none, prepareUpdate, createParticipantUpdate } = require('./participantUpdate.cjs');

// 회원·MDB·문자 설정은 사찰별로 관리한다. 창 위치만 기기 전체에서 공유한다.
const preferenceKeys = ['warningDays', 'criticalDays', 'warningColor', 'criticalColor',
  'expiredColor', 'safeColor', 'memberListFontSize', 'menuFontSize',
  'solapiApiKey', 'solapiApiSecret', 'solapiSenderNumber'];
function preferences(settings) {
  return Object.fromEntries(preferenceKeys.filter(key => settings[key] !== undefined)
    .map(key => [key, settings[key]]));
}

function initializeStorage(cwd, fromJson, importing) {
  const store = new Store({ name: 'members', cwd });
  const repository = createMemberRepository(cwd);
  try {
    if (fromJson) repository.migrateFromStore(store);
    repository.setMeta(key, importing ? 'pending' : JSON.stringify(none));
    // 소유자가 없던 설정은 새 사찰에서 명단과 발신 정보를 확인한 뒤 다시 활성화한다.
    if (pauseSchedule(store)) {
      repository.setMeta('updateAutoPausedV1', '1');
    }
  } finally {
    repository.close();
  }
}

function mountTemple(ipc, cwd) {
  assertReady(cwd);
  const updateStatus = prepareUpdate(cwd);
  const store = new Store({ name: 'members', cwd });
  const settings = new Store({ name: 'settings', cwd });
  const repository = createMemberRepository(cwd);
  const reader = openQueue(cwd, 'read');
  const writer = openQueue(cwd, 'write');
  const scopedApp = {
    getPath: key => key === 'userData' ? cwd : app.getPath(key),
    historyWriteFailed() {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('sms-history-error', ipc.sessionId);
      }
    },
  };
  let credentials = null;
  let stopSms;
  let stopMdb;
  let stopLabels;
  function dispose() {
    credentials = null;
    stopSms?.();
    stopMdb?.();
    stopLabels?.();
    reader.close();
    writer.close();
    repository.close();
  }
  try {
    ipc.handle('load-settings', () => preferences(settings.store));
    ipc.handle('save-settings', (_, value) => {
      settings.set(preferences(value));
      return true;
    });
    ipc.handle('set-solapi-session', (_, value) => { credentials = value; });
    const getSession = () => credentials;
    const scheduled = () => store.get('autoSmsConfig.enabled');
    let pausedForUpdate = updateStatus.state === 'checking' && repository.getMeta('updateAutoPausedV1') === '1'
      && !scheduled();
    const update = createParticipantUpdate(repository, updateStatus, () => pausedForUpdate && !scheduled());
    const { validateTargets } = setupMemberService(ipc, repository, () => {
      stopMdb?.assertWritable();
      if (restoreSafety.isSending()) throw new Error('문자 발송이 끝난 뒤 명단을 변경해 주세요.');
      update.beforeChange();
    }, reader);
    const restoreSafety = {
      isSending: () => sms.isSending() || stopSms.isRunning(),
      pauseAutoSms: () => {
        if (pauseSchedule(store)) {
          if (update.pending()) pausedForUpdate = true;
        }
      },
    };
    stopMdb = setupMdbService(ipc, repository, settings, app, restoreSafety, update, writer);
    const canSend = () => stopMdb.canSend();
    const labelChannels = new Set();
    const labelIpc = {
      handle(channel, handler) {
        ipc.handle(channel, handler);
        labelChannels.add(channel);
      },
    };
    function changeLabels(enabled) {
      if (!enabled) {
        for (const channel of labelChannels) ipc.removeHandler(channel);
        labelChannels.clear();
        stopLabels?.();
        stopLabels = undefined;
      } else if (!stopLabels) {
        try {
          stopLabels = setupLabelService(labelIpc, repository, canSend, new Store({ name: 'labels', cwd }));
        } catch (error) {
          changeLabels(false);
          throw error;
        }
      }
    }
    ipc.onLabelChange?.(changeLabels);
    changeLabels(ipc.electronicLabel === true);
    const sms = setupSmsService(ipc, getSession, scopedApp, validateTargets, canSend);
    stopSms = setupAutoSmsService(ipc, store, getSession, scopedApp, sms.saveSmsHistory, repository,
      sms.getSendOutcome, sms.getFailedTargetsFromError, canSend, stopMdb.restorePending, update.pending);
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}

module.exports = { initializeStorage, mountTemple };
