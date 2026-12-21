const { app, BrowserWindow, ipcMain, shell, screen, dialog, net } = require('electron');
const fs = require('node:fs');
const path = require('path');
const Store = require('electron-store').default;
const { autoUpdater } = require('electron-updater');
const { checkUpdateProject, DropboxUpdateProvider, dropboxDownloadUrl, compareSemver } = require('./services/dropboxUpdateProvider.cjs');

const { initializeStorage, mountTemple } = require('./services/templeServices.cjs');
const { registerTempleSessions, verifyAccount } = require('./services/templeSession.cjs');
const { readLegacyWindowState, projectStorageRoot } = require('./services/templeStorage.cjs');

let windowStore;
let mainWindow;
let quitting = false;
let closeTemple = () => {};
const defaultWindowState = {
  width: 1400,
  height: 900,
  isMaximized: true,
};

async function chooseLegacyOwner({ name }, emptyProfile) {
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    title: '기존 자료의 소유 사찰 확인',
    message: '이 PC에 저장된 이전 자료가 ‘' + name + '’의 자료인가요?',
    detail: (emptyProfile ? '현재 사찰에 등록한 회원이 없어 이전 선택을 변경할 수 있습니다.\n\n' : '') +
      '회원 명단, MDB 연결, 문자 설정과 이력을 한 사찰에만 복사할 수 있습니다. 원본은 그대로 보관합니다. 복사 후 자동 문자는 꺼집니다. 명단과 발신번호를 확인한 뒤 다시 켜 주세요.\n\n소유 사찰이 불확실하면 취소 후 확인해 주세요.',
    buttons: ['이 사찰에 복사', emptyProfile ? '현재 저장소 계속 사용' : '다른 사찰 자료입니다', '취소'],
    defaultId: 2, cancelId: 2,
  });
  if (result.response === 1) return 'empty';
  if (result.response !== 0) return null;
  const confirm = await dialog.showMessageBox(mainWindow, {
    type: 'warning', title: '복사 확인', message: '‘' + name + '’에 기존 자료를 연결할까요?',
    detail: (emptyProfile ? '현재 빈 명단과 설정, 문자 이력은 before-import 폴더에 별도 보관합니다. 복사 후에는 이전 버전의 자료가 표시됩니다.\n\n' : '') +
      '이 사찰의 다른 계정도 이 PC에서 같은 자료를 사용합니다. 이 작업은 처음 한 번만 가능합니다.',
    buttons: ['복사하기', '취소'], defaultId: 1, cancelId: 1,
  });
  return confirm.response === 0 ? 'copy' : null;
}

console.log('dirname:', __dirname);
console.log('preload path:', path.join(__dirname, 'preload.cjs'));

function getSavedWindowState() {
  const savedState = windowStore?.get('windowState') ?? readLegacyWindowState(app.getPath('userData'));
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
  if (!windowStore || win.isDestroyed()) return;

  const bounds = win.isMaximized() ? win.getNormalBounds() : win.getBounds();
  windowStore.set('windowState', {
    ...bounds,
    isMaximized: win.isMaximized(),
  });
}

function getDropboxManifestUrl() {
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
  return manifestUrl;
}

async function checkForMacDropboxUpdate({ silent = true } = {}) {
  const manifestUrl = getDropboxManifestUrl();
  if (!manifestUrl) {
    return { ok: false, message: 'Dropbox 업데이트 설정을 확인할 수 없습니다.' };
  }
  const downloadUrl = dropboxDownloadUrl(manifestUrl, '.json').href;
  const res = await fetch(downloadUrl, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`업데이트 정보 조회 실패 (HTTP ${res.status})`);
  }
  const data = await res.json();
  checkUpdateProject(data, require('../dist/temple-project.json'), 'mac');
  const macInfo = data?.mac;
  const remoteVersion = typeof macInfo?.version === 'string' ? macInfo.version : '';
  const currentVersion = app.getVersion();
  if (!remoteVersion || compareSemver(remoteVersion, currentVersion) <= 0) {
    return { ok: true, version: currentVersion, updated: false };
  }

  const targetLink = macInfo?.dmgUrl || macInfo?.zipUrl || '';
  if (!targetLink) {
    return { ok: false, message: 'macOS 설치 파일 링크가 등록되어 있지 않습니다.' };
  }
  const directDownloadUrl = dropboxDownloadUrl(targetLink, ['.dmg', '.zip']).href;

  const result = await dialog.showMessageBox({
    type: 'info',
    title: '새 버전 업데이트 안내',
    message: `새로운 macOS 버전(v${remoteVersion})이 출시되었습니다.\n지금 최신 설치 파일을 다운로드하시겠습니까?`,
    detail: '다운로드된 설치 파일(.dmg)을 열어 응용 프로그램 폴더에 덮어쓰면 기존 신도 데이터와 설정이 그대로 유지됩니다.',
    buttons: ['지금 다운로드', '나중에'],
    defaultId: 0,
    cancelId: 1,
  });
  if (result.response === 0) {
    await shell.openExternal(directDownloadUrl);
  }
  return { ok: true, version: remoteVersion, updated: true, silent };
}

async function checkForAppUpdates() {
  if (process.platform === 'darwin') {
    return checkForMacDropboxUpdate({ silent: false });
  }
  const result = await autoUpdater.checkForUpdates();
  // electron-updater emits its error event before rejecting the download.
  result?.downloadPromise?.catch(() => {});
  return result;
}

function setupAutoUpdater() {
  if (!app.isPackaged) return false;

  if (process.platform === 'darwin') {
    const manifestUrl = getDropboxManifestUrl();
    if (!manifestUrl) return false;
    setTimeout(() => {
      checkForMacDropboxUpdate({ silent: true }).catch((err) => {
        console.warn('[AutoUpdater] macOS 초기 업데이트 체크 실패:', err?.message || err);
      });
    }, 3000);
    return true;
  }

  if (process.platform !== 'win32') return false;

  try {
    const configPath = path.join(process.resourcesPath, 'dropbox-update.json');
    const { manifestUrl, projectId } = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (!projectId || projectId !== require('../dist/temple-project.json')) return false;
    autoUpdater.setFeedURL({
      provider: 'custom',
      updateProvider: DropboxUpdateProvider,
      projectId,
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

function getAppIconPath() {
  const isMac = process.platform === 'darwin';
  const candidates = app.isPackaged
    ? isMac
      ? [path.join(__dirname, '../dist/icon.png')]
      : [
          path.join(__dirname, '../dist/icon.ico'),
          path.join(__dirname, '../dist/icon.png'),
        ]
    : isMac
    ? [path.join(__dirname, '../public/icon.png')]
    : [
        path.join(__dirname, '../public/icon.ico'),
        path.join(__dirname, '../public/icon.png'),
      ];
  return candidates.find((candidate) => fs.existsSync(candidate));
}



function createWindow() {
  const windowState = getSavedWindowState();
  const win = new BrowserWindow({
    x: windowState.x,
    y: windowState.y,
    width: windowState.width,
    height: windowState.height,
    icon: getAppIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    autoHideMenuBar: true,
    minWidth: 800,
    minHeight: 800,
  });

  mainWindow = win;
  if (windowState.isMaximized) {
    win.maximize();
  }

  const sender = win.webContents;
  // Give only the active dashboard a bounded chance to write its final summary.
  let subscribed, waiting, fallback;
  sender.ipc.on('summary-subscribe', (_, id) => { subscribed = id; });
  sender.ipc.on('summary-unsubscribe', (_, id) => {
    if (subscribed === id) subscribed = undefined;
  });
  function finishClose() {
    if (!waiting || win.isDestroyed()) return;
    clearTimeout(fallback);
    waiting = subscribed = undefined;
    if (quitting) app.quit();
    else win.close();
  }
  sender.ipc.on('summary-finished', (_, id) => {
    if (id === waiting) finishClose();
  });
  sender.on('did-start-navigation', ({ isMainFrame, isInPlace }) => {
    if (isMainFrame && !isInPlace) subscribed = undefined;
  });
  win.on('close', event => {
    saveWindowState(win);
    if (!waiting && (!subscribed || sender.isDestroyed() || sender.isCrashed())) return;
    event.preventDefault();
    if (waiting) return;
    waiting = subscribed;
    fallback = setTimeout(finishClose, 2000);
    try { sender.send('summary-close', waiting); }
    catch { setImmediate(finishClose); }
  });
  win.on('closed', () => closeTemple(sender));
  sender.on('did-start-navigation', ({ isMainFrame, isInPlace }) => {
    if (isMainFrame && !isInPlace) closeTemple(sender);
  });
  sender.on('render-process-gone', () => closeTemple(sender));

  if (app.isPackaged) {
    const indexPath = path.join(process.resourcesPath, 'app', 'dist', 'index.html');
    win.loadFile(indexPath);
  } else {
    win.loadURL('http://localhost:5173');
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(startApp);
}

async function startApp() {
  const root = app.getPath('userData');
  windowStore = new Store({ name: 'window', cwd: root });
  const env = app.isPackaged ? {} : (await import('vite')).loadEnv('development', app.getAppPath());
  const projectId = app.isPackaged ? require('../dist/temple-project.json') : env.VITE_FIREBASE_PROJECT_ID;
  const allowLocal = !app.isPackaged && env.VITE_ENABLE_LOCAL_AUTH_BYPASS === 'true';
  closeTemple = registerTempleSessions({
    smsTransport: { projectId, fetch:net.fetch.bind(net), safeStorage:require('electron').safeStorage,
      version:app.getVersion(), hostname:require('node:os').hostname() },
    ipcMain, root: app.isPackaged ? projectStorageRoot(root, projectId) : root,
    initialize: initializeStorage, mount: mountTemple, choose: chooseLegacyOwner,
    verify: account => verifyAccount(account, { projectId, allowLocal, fetch: net.fetch.bind(net) }),
    trusted: event => event.sender === mainWindow?.webContents && event.senderFrame === event.sender.mainFrame,
  });
  const updatesConfigured = setupAutoUpdater();

  ipcMain.handle('get-app-version', () => {
    return app.getVersion();
  });

  ipcMain.handle('get-dropbox-release-info', async () => {
    const manifestUrl = getDropboxManifestUrl();
    if (!manifestUrl) {
      return { configured: false };
    }
    try {
      const downloadUrl = dropboxDownloadUrl(manifestUrl, '.json').href;
      const res = await fetch(downloadUrl, { cache: 'no-store' });
      if (!res.ok) {
        return { configured: true, error: `조회 실패 (HTTP ${res.status})` };
      }
      const data = await res.json();
      const platformInfo =
        process.platform === 'darwin' && data?.mac
          ? data.mac
          : data?.win || data;
      return {
        configured: true,
        version: typeof platformInfo?.version === 'string'
          ? platformInfo.version
          : typeof data?.version === 'string'
          ? data.version
          : '',
        size: typeof platformInfo?.size === 'number'
          ? platformInfo.size
          : typeof data?.size === 'number'
          ? data.size
          : null,
        installerUrl:
          typeof platformInfo?.installerUrl === 'string'
            ? platformInfo.installerUrl
            : typeof platformInfo?.dmgUrl === 'string'
            ? platformInfo.dmgUrl
            : typeof data?.installerUrl === 'string'
            ? data.installerUrl
            : '',
      };
    } catch (error) {
      return { configured: true, error: error?.message || 'Dropbox 버전 정보를 불러오지 못했습니다.' };
    }
  });

  ipcMain.handle('check-for-updates', async () => {
    if (!app.isPackaged || (process.platform !== 'win32' && process.platform !== 'darwin')) {
      return { ok: false, message: '자동 업데이트 확인은 설치된 배포판(.exe / .app)에서 동작합니다.' };
    }
    if (!updatesConfigured) {
      return { ok: false, message: 'Dropbox 자동 업데이트 설정을 확인할 수 없습니다.' };
    }
    try {
      const res = await checkForAppUpdates();
      return { ok: true, version: res?.updateInfo?.version || res?.version || app.getVersion() };
    } catch (error) {
      return { ok: false, message: error?.message || '업데이트 확인 실패' };
    }
  });

  ipcMain.handle('open-external', async (_, url) => {
    await shell.openExternal(url);
    return true;
  });

  createWindow();

  app.on('before-quit', () => {
    quitting = true;
    closeTemple();
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
}
