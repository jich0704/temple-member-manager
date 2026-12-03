const { app, BrowserWindow, ipcMain, shell, screen, dialog } = require('electron');
const fs = require('node:fs');
const path = require('path');
const Store = require('electron-store').default;
const { autoUpdater } = require('electron-updater');
const { DropboxUpdateProvider } = require('./services/dropboxUpdateProvider.cjs');

const setupMemberService = require('./services/memberService.cjs');
const setupSmsService = require('./services/smsService.cjs');
const setupAutoSmsService = require('./services/autoSmsService.cjs');
const setupMdbService = require('./services/mdbService.cjs');
const createMemberRepository = require('./services/memberRepository.cjs');

let store;
let settingsStore;
let memberRepository;

const defaultWindowState = {
  width: 1400,
  height: 900,
  isMaximized: true,
};

const initStore = () => {
  store = new Store({
    name: 'members',
    cwd: app.getPath('userData'),
    fileExtension: 'json',
  });

  settingsStore = new Store({
    name: 'settings',
    cwd: app.getPath('userData'),
    fileExtension: 'json',
    defaults: {
      warningDays: 30,
      criticalDays: 14,
      warningColor: 'from-blue-500 to-blue-600',
      criticalColor: 'from-red-500 to-red-600',
      safeColor: 'from-green-500 to-emerald-500',
      memberListFontSize: 14,
      menuFontSize: 14,
    }
  });

  console.log('Store path:', store.path);
  console.log('Settings path:', settingsStore.path);

  memberRepository = createMemberRepository(app.getPath('userData'));
  const migration = memberRepository.migrateFromStore(store);
  if (migration.migrated) {
    console.log(`Migrated ${migration.count} legacy members to SQLite:`, memberRepository.dbPath);
  } else {
    console.log('SQLite member DB:', memberRepository.dbPath);
  }
};

console.log('dirname:', __dirname);
console.log('preload path:', path.join(__dirname, 'preload.cjs'));

function getSavedWindowState() {
  const savedState = settingsStore?.get('windowState');
  if (!savedState || typeof savedState !== 'object') {
    return defaultWindowState;
  }

  const nextState = {
    ...defaultWindowState,
    ...savedState,
  };

  const width = Number(nextState.width);
  const height = Number(nextState.height);
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    return defaultWindowState;
  }

  nextState.width = Math.max(800, Math.round(width));
  nextState.height = Math.max(800, Math.round(height));

  const hasPosition = Number.isFinite(Number(nextState.x)) && Number.isFinite(Number(nextState.y));
  if (hasPosition) {
    nextState.x = Math.round(Number(nextState.x));
    nextState.y = Math.round(Number(nextState.y));

    const savedBounds = {
      x: nextState.x,
      y: nextState.y,
      width: nextState.width,
      height: nextState.height,
    };
    const hasMatchingDisplay = screen.getAllDisplays().some((display) => {
      const { x, y, width: displayWidth, height: displayHeight } = display.workArea;
      return (
        savedBounds.x < x + displayWidth &&
        savedBounds.x + savedBounds.width > x &&
        savedBounds.y < y + displayHeight &&
        savedBounds.y + savedBounds.height > y
      );
    });

    if (!hasMatchingDisplay) {
      delete nextState.x;
      delete nextState.y;
    }
  }

  return nextState;
}

function saveWindowState(win) {
  if (!settingsStore || win.isDestroyed()) return;

  const bounds = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
  settingsStore.set('windowState', {
    ...bounds,
    isMaximized: win.isMaximized(),
  });
}

async function checkForAppUpdates() {
  const result = await autoUpdater.checkForUpdates();
  // electron-updater emits its error event before rejecting the download.
  result?.downloadPromise?.catch(() => {});
  return result;
}

function setupAutoUpdater() {
  if (!app.isPackaged || process.platform !== 'win32') return false;

  try {
    const configPath = path.join(process.resourcesPath, 'dropbox-update.json');
    const { manifestUrl } = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    autoUpdater.setFeedURL({
      provider: 'custom',
      updateProvider: DropboxUpdateProvider,
      manifestUrl,
    });
    autoUpdater.disableDifferentialDownload = true;
    autoUpdater.disableWebInstaller = true;
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('[AutoUpdater] Dropbox 업데이트 설정 오류:', error.message);
      return false;
    }
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('update-available', (info) => {
    console.log('[AutoUpdater] 새 버전 감지됨:', info.version);
  });

  autoUpdater.on('update-downloaded', (info) => {
    console.log('[AutoUpdater] 업데이트 다운로드 완료:', info.version);
    dialog
      .showMessageBox({
        type: 'info',
        title: '업데이트 준비 완료',
        message: `새로운 버전(v${info.version})이 다운로드되었습니다.\n지금 재시작하여 업데이트를 적용하시겠습니까?`,
        buttons: ['지금 재시작', '나중에 (종료 시 자동 적용)'],
        defaultId: 0,
        cancelId: 1,
      })
      .then((result) => {
        if (result.response === 0) {
          autoUpdater.quitAndInstall(false, true);
        }
      });
  });

  autoUpdater.on('error', (err) => {
    console.warn('[AutoUpdater] 업데이트 확인 중 오류:', err?.message || err);
  });

  setTimeout(() => {
    checkForAppUpdates().catch((err) => {
      console.warn('[AutoUpdater] 초기 업데이트 체크 실패:', err?.message || err);
    });
  }, 3000);
  return true;
}

let solapiSession = null;

function createWindow() {
  const windowState = getSavedWindowState();
  const win = new BrowserWindow({
    x: windowState.x,
    y: windowState.y,
    width: windowState.width,
    height: windowState.height,
    icon: path.join(__dirname, '../public/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    autoHideMenuBar: true,
    minWidth: 800,
    minHeight: 800,
  });

  if (windowState.isMaximized) {
    win.maximize();
  }

  win.on('close', () => saveWindowState(win));
  win.on('closed', () => { solapiSession = null; });
  win.webContents.on('did-start-navigation', ({ isMainFrame, isInPlace }) => {
    if (isMainFrame && !isInPlace) solapiSession = null;
  });
  win.webContents.on('render-process-gone', () => { solapiSession = null; });

  if (app.isPackaged) {
    const indexPath = path.join(process.resourcesPath, 'app', 'dist', 'index.html');
    win.loadFile(indexPath);
  } else {
    win.loadURL('http://localhost:5173');
  }
}

app.whenReady().then(() => {
  initStore();
  
  // 각종 서비스 초기화 및 IPC 핸들러 등록
  setupMemberService(ipcMain, memberRepository);
  ipcMain.handle('set-solapi-session', (_event, credentials) => {
    solapiSession = credentials;
  });
  const getSolapiSession = () => solapiSession;
  const { saveSmsHistory, getSendOutcome, getFailedTargetsFromError } = setupSmsService(ipcMain, getSolapiSession, app);
  setupAutoSmsService(ipcMain, store, getSolapiSession, app, saveSmsHistory, memberRepository, getSendOutcome, getFailedTargetsFromError);
  setupMdbService(ipcMain, memberRepository, settingsStore, app);
  const updatesConfigured = setupAutoUpdater();

  ipcMain.handle('get-app-version', () => {
    return app.getVersion();
  });

  ipcMain.handle('get-dropbox-release-info', async () => {
    let manifestUrl = (process.env.DROPBOX_UPDATE_MANIFEST_URL || '').trim();
    if (!manifestUrl && app.isPackaged) {
      try {
        const configPath = path.join(process.resourcesPath, 'dropbox-update.json');
        const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        manifestUrl = String(parsed?.manifestUrl || '').trim();
      } catch {
        // ignore missing config
      }
    }
    if (!manifestUrl) {
      return { configured: false };
    }
    try {
      const { dropboxDownloadUrl } = require('./services/dropboxUpdateProvider.cjs');
      const downloadUrl = dropboxDownloadUrl(manifestUrl, '.json').href;
      const res = await fetch(downloadUrl, { cache: 'no-store' });
      if (!res.ok) {
        return { configured: true, error: `조회 실패 (HTTP ${res.status})` };
      }
      const data = await res.json();
      return {
        configured: true,
        version: typeof data?.version === 'string' ? data.version : '',
        size: typeof data?.size === 'number' ? data.size : null,
        installerUrl: typeof data?.installerUrl === 'string' ? data.installerUrl : '',
      };
    } catch (error) {
      return { configured: true, error: error?.message || 'Dropbox 버전 정보를 불러오지 못했습니다.' };
    }
  });

  ipcMain.handle('check-for-updates', async () => {
    if (!app.isPackaged || process.platform !== 'win32') {
      return { ok: false, message: '자동 업데이트 확인은 설치된 배포판(.exe)에서 동작합니다.' };
    }
    if (!updatesConfigured) {
      return { ok: false, message: 'Dropbox 자동 업데이트 설정을 확인할 수 없습니다.' };
    }
    try {
      const res = await checkForAppUpdates();
      return { ok: true, version: res?.updateInfo?.version || app.getVersion() };
    } catch (error) {
      return { ok: false, message: error?.message || '업데이트 확인 실패' };
    }
  });

  ipcMain.handle('open-external', async (_, url) => {
    await shell.openExternal(url);
    return true;
  });

  ipcMain.handle('load-settings', () => {
    if (!settingsStore) initStore();
    return settingsStore.store;
  });

  ipcMain.handle('save-settings', (_, newSettings) => {
    if (!settingsStore) initStore();
    settingsStore.set(newSettings);
    return true;
  });

  createWindow();

  app.on('before-quit', () => {
    if (memberRepository) memberRepository.close();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

