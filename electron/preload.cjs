const { contextBridge, ipcRenderer } = require('electron');

let pending;
let lease;
async function invoke(channel, ...args) {
  const id = lease;
  if (!id) throw new Error('로그인 상태를 확인해 주세요.');
  const result = await ipcRenderer.invoke(channel, id, ...args);
  if (lease !== id) throw new Error('로그인 세션이 변경되어 요청을 취소했습니다.');
  return result;
}

contextBridge.exposeInMainWorld('api', {
  electronicLabelEnabled: () => invoke('electronic-label-enabled'),
  refreshLabelAccess: token => invoke('refresh-label-access', token),
  replyPcCheck: checkId => invoke('reply-pc-check', checkId),
  refreshSmsToken: token => invoke('refresh-sms-token', token),
  labelConfig: () => invoke('label-config'),
  getLabelDesign: () => invoke('label-design'),
  saveLabelDesign: (design,template) => invoke('save-label-design',design,template),
  validateLabelTemplate: template => invoke('validate-label-template',template),
  probeLabels: config => invoke('probe-labels', config),
  configureLabels: config => invoke('configure-labels', config),
  sendLabels: tokens => invoke('send-labels', tokens),
  labelStatus: revision => invoke('label-status', revision),
  resetLabelReceiver: () => invoke('reset-label-receiver'),
  stopLabelQueue: () => invoke('stop-label-queue'),
  cancelLabelRecovery: () => invoke('cancel-label-recovery'),
  sessionId: () => lease,
  onSummaryClose: finish => {
    const id = lease;
    const listener = async (_event, session) => {
      if (!id || session !== id || id !== lease) return;
      try { await finish(); }
      finally { ipcRenderer.send('summary-finished', id); }
    };
    ipcRenderer.on('summary-close', listener);
    ipcRenderer.send('summary-subscribe', id);
    return () => {
      ipcRenderer.removeListener('summary-close', listener);
      ipcRenderer.send('summary-unsubscribe', id);
    };
  },
  openTemple: async (account) => {
    const id = crypto.randomUUID();
    pending = id;
    lease = undefined;
    try {
      const opened = await ipcRenderer.invoke('open-temple', id, account);
      if (pending !== id || !opened) return false;
      lease = id;
      return true;
    } finally {
      if (pending === id) pending = undefined;
    }
  },
  closeTemple: () => {
    const id = pending ?? lease;
    pending = undefined;
    lease = undefined;
    return id ? ipcRenderer.invoke('close-temple', id) : Promise.resolve();
  },
  addMembers: (data) => invoke('add-members', data), // 멤버 추가
  deleteMembers: (data, options) => invoke('delete-members', data, options), // 멤버 삭제
  loadMembers: () => invoke('load-members'), // 멤버 불러오기
  sendSMS: (payload) => invoke('send-sms', payload), // SMS 발송처리(?)
  setSolapiSession: (credentials) => invoke('set-solapi-session', credentials),
  getSolapiBalance: (keys) => invoke('get-solapi-balance', keys), // 솔라피 잔액 조회
  openExternal: (url) => ipcRenderer.invoke('open-external', url), // 외부 브라우저 열기
  loadSettings: () => invoke('load-settings'), // 설정 불러오기
  saveSettings: (settings) => invoke('save-settings', settings), // 설정 저장하기
  getSmsHistory: (options) => invoke('get-sms-history', options),
  onHistoryWriteFailed: callback => {
    const id = lease;
    const listener = (_event, senderLease) => {
      if (id && lease === id && senderLease === id) callback();
    };
    ipcRenderer.on('sms-history-error', listener);
    return () => ipcRenderer.removeListener('sms-history-error', listener);
  },
  clearSmsHistory: () => invoke('clear-sms-history'),
  getAutoSmsConfig: () => invoke('get-auto-sms-config'),
  autoSmsPc: () => invoke('auto-sms-pc'),
  pauseAutoSms: () => invoke('pause-auto-sms'),
  restoreAutoSmsPc: expected => invoke('restore-auto-sms-pc',expected),
  saveAutoSmsConfig: (config) => invoke('save-auto-sms-config', config),
  selectMdbFile: () => invoke('select-mdb-file'),
  getMdbConfig: () => invoke('get-mdb-config'),
  saveMdbConfig: (config) => invoke('save-mdb-config', config),
  testMdbConnection: (config) => invoke('test-mdb-connection', config),
  syncMdbNow: (config) => invoke('sync-mdb-now', config),
  getMdbSyncStatus: () => invoke('get-mdb-sync-status'),
  getUpdateCheck: () => invoke('get-update-check'),
  retryUpdateCheck: () => invoke('retry-update-check'),
  onMdbSyncStatus: (callback) => {
    const id = lease;
    const listener = (_event, status, senderLease) => {
      if (id && lease === id && senderLease === id) callback(status);
    };
    ipcRenderer.on('mdb-sync-status', listener);
    return () => ipcRenderer.removeListener('mdb-sync-status', listener);
  },
  clearMdbData: () => invoke('clear-mdb-data'),
  activateExcelSource: members => invoke('activate-excel-source', members),
  getRestorePreview: () => invoke('get-restore-preview'),
  restorePreviousMembers: token => invoke('restore-previous-members', token),
  getMembersPage: (options) => invoke('get-members-page', options),
  getLabelsPageState: memberIds => invoke('get-labels-page-state', memberIds),
  listLabelBindings: () => invoke('list-label-bindings'),
  saveLabelBinding: binding => invoke('save-label-binding', binding),
  unlinkLabelBinding: binding => invoke('unlink-label-binding', binding),
  getLocationStats: (options) => invoke('get-location-stats', options),
  getMdbSyncLogs: (options) => invoke('get-mdb-sync-logs', options),
  clearMdbSyncLogs: () => invoke('clear-mdb-sync-logs'),
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  getDropboxReleaseInfo: () => ipcRenderer.invoke('get-dropbox-release-info'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
});

