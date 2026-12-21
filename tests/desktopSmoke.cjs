// Run with: electron tests/desktopSmoke.cjs. Only a temporary profile and local Vite are used.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'temple-desktop-smoke-'));
// Optional PNG output contains only the synthetic test tenant below.
const captureDir = process.env.TEMPLE_SMOKE_CAPTURES;
if (captureDir) fs.mkdirSync(captureDir, { recursive: true });
const updateCaptureDir = process.env.TEMPLE_UPDATE_SMOKE_CAPTURES || captureDir;
if (updateCaptureDir) fs.mkdirSync(updateCaptureDir, { recursive: true });
app.setPath('userData', root);
app.setPath('sessionData', root);
app.disableHardwareAcceleration();
globalThis.fetch = () => { throw new Error('External access disabled for smoke tests'); };
process.env.VITE_FIREBASE_API_KEY = '';
process.env.VITE_ENABLE_LOCAL_AUTH_BYPASS = 'true';
const createRepository = require('../electron/services/memberRepository.cjs');
const { verifyUpdateBackup } = require('../electron/services/updateBackup.cjs');
const { initializeStorage, mountTemple } = require('../electron/services/templeServices.cjs');
const { registerTempleSessions, verifyAccount } = require('../electron/services/templeSession.cjs');
const { prepareStorage } = require('../electron/services/templeStorage.cjs');

function checkLegacyImport() {
  const fixture = path.join(root, 'legacy');
  fs.mkdirSync(fixture);
  const file = path.join(fixture, 'members.json');
  const original = JSON.stringify({
    members: [{ index: 5, name: 'Sample' }],
    autoSmsConfig: { enabled: true, time: '12:34', rules: [] },
  });
  fs.writeFileSync(file, original);
  fs.writeFileSync(path.join(fixture, 'settings.json'), '{"mdbSync":{"enabled":false,"keyword":"sample"}}');
  const folder = prepareStorage(fixture, 'test-temple', false, 'copy', initializeStorage);
  const handlers = {};
  const dispose = mountTemple({ handle: (key, fn) => { handlers[key] = fn; } }, folder);
  try {
    assert.equal(handlers['load-members']()[0].index, 5);
    assert.equal(handlers['get-auto-sms-config']().enabled, false);
    assert.equal(handlers['get-auto-sms-config']().time, '12:34');
    handlers['save-settings'](null, { menuFontSize: 16, mdbSync: { keyword: 'stale' } });
    assert.equal(handlers['get-mdb-config']().keyword, 'sample');
    assert.equal(fs.readFileSync(file, 'utf8'), original);
  } finally {
    dispose();
  }
  console.log('PASS desktop: original JSON intact, members and settings copied, auto SMS paused');
}

const createUpdateMdb = rows => require('./syntheticMdb.cjs')(root, rows);

async function smoke() {
  checkLegacyImport();
  const { createServer } = await import('vite');
  const server = await createServer({
    root: path.resolve(__dirname, '..'), envFile: false, server: { host: '127.0.0.1', port: 0, hmr: false },
    logLevel: 'error',
  });
  await server.listen();
  const url = server.resolvedUrls.local[0];
  const win = new BrowserWindow({
    show: false, width: 1520, height: 944, useContentSize: true,
    webPreferences: {
      preload: path.resolve(__dirname, '../electron/preload.cjs'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
    },
  });
  win.webContents.session.webRequest.onBeforeRequest((request, done) => {
    done({ cancel: !request.url.startsWith(url) && !request.url.startsWith('data:') });
  });
  ipcMain.handle('get-app-version', () => 'test');
  let failLabelRead = false;
  let simulateBusy = false;
  let failNextStats = false;
  let failNextPage = false;
  let holdNextPage;
  let cancelPicker;
  const close = registerTempleSessions({
    root, ipcMain, initialize: initializeStorage,
    mount(ipc, dir) {
      return mountTemple({
        ...ipc,
        handle(channel, handler) {
          if (channel === 'select-mdb-file') {
            return ipc.handle(channel, () => new Promise(resolve => { cancelPicker = () => resolve(null); }));
          }
          if (channel === 'get-members-page') {
            return ipc.handle(channel, (...args) => {
              if (holdNextPage) {
                const hold = holdNextPage;
                holdNextPage = undefined;
                return Promise.resolve(handler(...args)).then(hold);
              }
              if (!failNextPage) return handler(...args);
              failNextPage = false;
              throw new Error('Simulated page failure');
            });
          }
          if (channel === 'get-location-stats') {
            return ipc.handle(channel, (...args) => {
              if (!failNextStats) return handler(...args);
              failNextStats = false;
              throw new Error('Simulated statistics failure');
            });
          }
          if (channel === 'delete-members') {
            return ipc.handle(channel, (...args) => {
              if (!simulateBusy) return handler(...args);
              return { blocked: true, message: 'MDB 동기화가 끝난 뒤 회원을 변경해 주세요.' };
            });
          }
          ipc.handle(channel, channel !== 'get-labels-page-state' ? handler : (...args) => {
            if (failLabelRead) {
              failLabelRead = false;
              throw new Error('Simulated label lookup failure');
            }
            return handler(...args);
          });
        },
      }, dir);
    },
    verify: async creds => ({
      ...await verifyAccount(creds, { allowLocal: true }),
      electronicLabel: creds.uid === 'local-예시사 (시연)',
    }),
    trusted: event => event.sender === win.webContents && event.senderFrame === event.sender.mainFrame,
  });
  const run = code => win.webContents.executeJavaScript(code);
  async function capture(filename, destination = captureDir) {
    if (!destination) return;
    await run('document.fonts.ready.then(() => Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})))).then(() => true)');
    // Hidden windows can still hold the previous frame when the next dialog first mounts.
    await win.webContents.capturePage();
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    await new Promise(resolve => setTimeout(resolve, 650));
    const shot = await win.webContents.capturePage();
    assert.ok(!shot.isEmpty());
    fs.writeFileSync(path.join(destination, filename + '.png'), shot.toPNG(), { flag: 'wx' });
  }
  async function waitFor(selector) {
    for (let i = 0; i < 150; i++) {
      if (await run('!!document.querySelector(' + JSON.stringify(selector) + ')')) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Missing ' + selector + ': ' + await run('document.body.innerText.slice(0, 400)'));
  }
  async function waitForText(text, present = true) {
    for (let i = 0; i < 100; i++) {
      if (await run('document.body.innerText.includes(' + JSON.stringify(text) + ')') === present) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error((present ? 'Missing text ' : 'Unexpected text ') + text);
  }
  async function clickButton(text) {
    await run('Array.from(document.querySelectorAll("button")).find(b => !b.disabled && b.innerText.trim() === ' +
      JSON.stringify(text) + ').click()');
  }
  async function chooseExcel(rows) {
    const XLSX = require('xlsx');
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), 'sample');
    const file = XLSX.write(book, { bookType: 'xlsx', type: 'base64' });
    await run(`{
      const bytes = Uint8Array.from(atob('${file}'), ch => ch.charCodeAt(0));
      const selector = document.querySelector('input[accept*=".xlsx"]');
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'test.xlsx'));
      selector.files = transfer.files;
      selector.dispatchEvent(new Event('change', { bubbles: true }));
    }`);
  }
  async function login(id) {
    await waitFor('form input[type=password]');
    await run(`{
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      for (const field of document.querySelectorAll('form input[type=text], form input[type=password]')) {
        setter.call(field, ${JSON.stringify(id)});
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
      document.querySelector('form').requestSubmit();
    }`);
    await waitFor('button[title="로그아웃"]');
  }
  const logout = () => run('document.querySelector(\'button[title="로그아웃"]\').click()');
  async function verifyUpdate() {
    const tenant = '연화사 (시연)';
    const rows = ['김가영', '한별', '박서윤', '이서준', '송여름', '정세은', '신하늘', '배수아'].map((name, i) => ({
      name, source: 'mdb', mdbReceiveMemberId: i + 1, mdbReceiveId: 1, mdbMemberId: i + 1, mdbLocId: 1,
      위치명: '대웅전', 동참자: name, 인등번호: String(i + 1), 신도번호: String(3001 + i),
      mdbHasLampNumber: true, 최종납부월: ['2027-06', '2027-12', '2027-09'][i % 3], DM: '미동의',
    }));
    // Simulate an existing profile with no update marker. Never load credentials or a real app profile.
    const folder = prepareStorage(root, 'local-' + tenant, true, 'empty', stage => {
      const repo = createRepository(stage);
      try { repo.upsertMdbRows(rows, { fullSync: true }); } finally { repo.close(); }
      fs.writeFileSync(path.join(stage, 'settings.json'), JSON.stringify({
        mdbSync: { enabled: false, filePath: path.join(root, 'update-test.mdb') },
      }), { flag: 'wx' });
    });
    await logout();
    await login(tenant);
    await waitForText('업데이트 검사 보류');
    await waitForText('1-8 표시');
    assert.equal((await run('api.getUpdateCheck()')).state, 'waiting');
    assert.equal((await run('api.getMdbSyncStatus()')).canSend, false);
    assert.equal(verifyUpdateBackup(folder), true);
    const before = await run('api.loadMembers()');
    assert.equal(before.length, 8);
    await capture('01-update-waiting', updateCaptureDir);
    await clickButton('자동 발송 설정');
    await waitForText('자동 발송을 끈 상태로만 저장할 수 있습니다.');
    await waitFor('div.fixed input[type=checkbox]:disabled');
    await clickButton('취소');
    await waitForText('자동 발송 활성화', false);
    const mdb = createUpdateMdb(rows);
    const bytes = fs.readFileSync(mdb);
    await clickButton('다시 검사');
    await waitForText('삭제된 동참자 1건 정정');
    await waitForText('1-7 표시');
    await waitForText('박서윤', false);
    const result = await run('api.getUpdateCheck()');
    assert.equal(result.state, 'done');
    assert.equal(result.corrected, 1);
    assert.ok(result.backup && result.checkedAt);
    const after = before.filter(row => row.mdbReceiveMemberId !== 3);
    assert.deepEqual(await run('api.loadMembers()'), after);
    assert.equal((await run('api.getMdbSyncStatus()')).canSend, true);
    await capture('02-update-corrected', updateCaptureDir);
    await clickButton('MDB 연동');
    await waitForText('update-backups/mdb-participant-v1');
    await waitForText('별도로 보관했습니다');
    await waitFor('div.fixed input[type=number]:enabled');
    await clickButton('선택');
    await waitFor('div.fixed input[type=number]:disabled');
    assert.equal(await run('document.querySelectorAll("div.fixed input:not([readonly]):enabled").length'), 0);
    cancelPicker();
    await waitFor('div.fixed input[type=number]:enabled');
    console.log('PASS desktop: MDB edits locked while picker is open, unlocked on cancel');
    await run('document.querySelector("div.fixed button svg.lucide-x").closest("button").click()');
    await logout();
    await login(tenant);
    assert.deepEqual(await run('api.getUpdateCheck()'), result);
    assert.deepEqual(await run('api.loadMembers()'), after);
    assert.equal((await run('api.getSmsHistory({page:1,limit:10,filter:"all"})')).totalCount, 0);
    assert.equal(verifyUpdateBackup(folder), true);
    assert.ok(fs.readFileSync(mdb).equals(bytes));
    console.log('PASS desktop: existing MDB backup, missing source holds SMS, retry corrects 8 -> 7, update survives login');
  }
  async function verifyLabels() {
    const tenant = '예시사 (시연)';
    const rows = [
      ['대웅전', '김가영 이서준 한지우 윤도현 최유진 박선우 정세은 신하늘 홍민우 배수아'],
      ['관음전', '박서윤 권하연 송여름 이지호'],
      ['지장전', '조민재 허지안 류수민'],
      ['극락전', '이수현 박은하'],
      ['약사전', '김보람'],
    ].flatMap(([hall, names], h) => names.split(' ').map((name, i) => ({
      위치명: hall, 인등번호: 'ABCDE'[h] + '-' + String(name === '최유진' ? 4 : i + 1).padStart(3, '0'),
      동참자: name, 신도번호: String(5000 - 100 * h - i), 최종납부월: ['2027-12', '2027-06', '2027-03'][i % 3],
      name,
    })));
    // The workbook parser keeps the raw value for SMS and the displayed value for labels.
    const formatted = rows.find(row => row.동참자 === '신하늘');
    formatted.인등번호 = 8;
    formatted.excelLampDisplay = '008';
    await logout();
    await login(tenant);
    assert.ok((await run('api.activateExcelSource(' + JSON.stringify(rows) + ')')).ok);
    const original = await run('api.loadMembers()');
    const memberId = name => original.find(m => m.name === name).index;
    for (const [name, deviceId] of [['이서준', '99.99.33.36'], ['박서윤', '99.99.25.33'],
      ['조민재', '99.99.21.32'], ['이수현', '99.99.55.17']]) {
      const [item] = await run('api.getLabelsPageState([' + memberId(name) + '])');
      await run('api.saveLabelBinding(' + JSON.stringify({ token: item.token, deviceId }) + ')');
    }
    await logout();
    await login(tenant);
    const openLabel = async name => {
      const selector = 'button[data-label-member="' + memberId(name) + '"]';
      await waitFor(selector);
      await run('document.querySelector(' + JSON.stringify(selector) + ').click()');
      await waitFor('[data-label-dialog]');
    };
    const fill = (id, value) => run(`{
      const field = document.getElementById(${JSON.stringify(id)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }`);
    // The initial hall is chosen alphabetically. Switch to the ten-row demo hall.
    await waitForText('1-4 표시');
    await run(`Array.from(document.querySelectorAll('h3')).find(h => h.innerText.trim() === '대웅전').click()`);
    await waitForText('1-10 표시');
    await waitFor('button[data-label-member="' + memberId('김가영') + '"]');
    const buttons = await run(`Array.from(document.querySelectorAll('button[data-label-member]'),
      b => [b.innerText.trim(), b.offsetWidth, b.offsetHeight])`);
    assert.equal(buttons.length, 10);
    assert.deepEqual(new Set(buttons.map(b => b[0])), new Set(['명패 설정', '설정 완료', '확인 필요']));
    assert.ok(buttons.every(([, width, height]) => width === 116 && height === 34));
    const formattedId = memberId('신하늘');
    assert.equal((await run('api.getLabelsPageState([' + formattedId + '])'))[0].lamp, '008');
    assert.ok(await run(`document.querySelector('button[data-label-member="${formattedId}"]').closest('.group').innerText.includes('008')`));
    assert.equal(original.find(m => m.name === '신하늘').인등번호, 8);
    await capture('11-label-roster');
    // Keep the action column visible while the data columns scroll.
    for (const width of [1366, 1024]) {
      win.setContentSize(width, 800);
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
      assert.ok(await run(`Array.from(document.querySelectorAll('button[data-label-member]')).every(b => {
        const r = b.getBoundingClientRect();
        return r.width === 116 && r.height === 34 && r.right <= innerWidth && r.left >= 0;
      })`), 'Label column must stay visible at width ' + width);
    }
    win.setContentSize(1520, 944);
    await openLabel('김가영');
    await waitFor('#label-device-id');
    await fill('label-device-id', '0'.repeat(129));
    assert.equal(await run('document.querySelector("#label-confirm").disabled'), true);
    await fill('label-device-id', '99.99.33.35');
    await run('document.querySelector("#label-confirm").click()');
    await capture('12-label-connect');
    await clickButton('연결 저장');
    await waitForText('연결 변경');
    await capture('13-label-saved');
    await clickButton('닫기');
    assert.equal((await run('api.listLabelBindings()')).length, 5);
    await clickButton('전체 명패 목록');
    await waitFor('[data-label-list]');
    await waitForText('99.99.33.35');
    await waitForText('99.99.33.36');
    await capture('14-label-list');
    await fill('label-search', '김가영');
    await waitForText('99.99.33.36', false);
    await waitForText('99.99.33.35');
    await fill('label-search', '99.99.33.36');
    await waitForText('99.99.33.35', false);
    await waitForText('99.99.33.36');
    await run('document.querySelector("[data-label-list] button[data-label-member]").click()');
    await waitFor('[data-label-dialog]');
    await clickButton('연결 변경');
    await waitFor('#label-device-id');
    // A failed change cannot steal the existing ID or clear either binding.
    await fill('label-device-id', '99.99.33.35');
    await run('document.querySelector("#label-confirm").click()');
    await clickButton('연결 저장');
    await waitForText('이미 다른 자리에 연결된 라벨');
    await fill('label-device-id', '00.99.33.36');
    assert.equal(await run('document.querySelector("#label-confirm").checked'), false);
    await run('document.querySelector("#label-confirm").click()');
    await clickButton('연결 저장');
    await waitForText('라벨 연결을 저장했습니다.');
    await run(`Array.from(document.querySelectorAll('[data-label-dialog] button')).find(b => b.innerText === '닫기').click()`);
    await waitForText('조건에 맞는 명패가 없습니다.');
    await fill('label-search', '');
    await waitForText('00.99.33.36');
    await clickButton('닫기');
    await openLabel('윤도현');
    assert.ok(await run(`!document.querySelector('[data-label-dialog] #label-device-id')`));
    await capture('15-label-conflict');
    await clickButton('닫기');
    await openLabel('김가영');
    await clickButton('연결 해제');
    await waitForText('해제 확정');
    await capture('16-label-unlink');
    await clickButton('해제 확정');
    assert.equal((await run('api.listLabelBindings()')).length, 4);
    assert.deepEqual(await run('api.loadMembers()'), original);
    // Check the previously changed device against a new household, then restore the roster.
    const replaced = rows.map(row => row.name === '이서준' ? { ...row, name: '김민준', 동참자: '김민준' } : row);
    assert.ok((await run('api.activateExcelSource(' + JSON.stringify(replaced) + ')')).ok);
    await logout();
    await login(tenant);
    await clickButton('전체 명패 목록');
    await waitForText('김민준');
    await run(`Array.from(document.querySelectorAll('[data-label-list] tbody tr')).find(r =>
      r.innerText.includes('김민준')).querySelector('button').click()`);
    await waitForText('연결 후 동참자가 변경되었습니다.');
    await capture('17-label-changed');
    const binding = async () => (await run('api.listLabelBindings()')).find(label => label.lamp === 'A-002');
    assert.equal((await binding()).changed, true);
    assert.equal((await binding()).deviceId, '00.99.33.36');
    await run(`document.querySelector('[data-label-dialog] button[aria-label="창 닫기"]').click()`);
    await waitForText('연결 후 동참자가 변경되었습니다.', false);
    await clickButton('닫기');
    const token = (await run('api.getRestorePreview()')).token;
    assert.ok((await run('api.restorePreviousMembers(' + JSON.stringify(token) + ')')).ok);
    assert.deepEqual(await run('api.loadMembers()'), original);
    assert.equal((await binding()).deviceId, '00.99.33.36');
    assert.equal((await binding()).changed, false);
    assert.equal((await binding()).name, '이서준');
    const lease = await run('api.sessionId()');
    assert.equal(await run('api.refreshLabelAccess(null)'), false);
    assert.equal(await run('api.labelConfig().then(() => true, () => false)'), false);
    assert.equal(await run('api.refreshLabelAccess("test")'), true);
    assert.equal(await run('api.sessionId()'), lease);
    assert.equal((await run('api.listLabelBindings()')).length, 4);
    // Largest supported font and smallest desktop window. No credentials or SMS requests.
    await run('api.saveSettings({ menuFontSize:20, memberListFontSize:20 })');
    await logout();
    win.setContentSize(800, 800);
    await login(tenant);
    await waitForText('1-4 표시');
    await run(`Array.from(document.querySelectorAll('h3')).find(h => h.innerText.trim() === '대웅전').click()`);
    await waitForText('1-10 표시');
    await waitFor('button[data-label-member="' + memberId('김가영') + '"]');
    await run(`document.querySelector('button[data-label-member]').closest('.group').querySelector('[role=checkbox]').click()`);
    await waitForText('선택 회원 문자 발송');
    await openLabel('김가영');
    await fill('label-device-id', '00.01');
    await run('document.querySelector("#label-confirm").click()');
    failLabelRead = true;
    await clickButton('연결 저장');
    await waitForText('명패 다시 조회');
    await clickButton('닫기');
    await clickButton('명패 다시 조회');
    await waitForText('명패 다시 조회', false);
    await waitFor('button[data-label-member]');
    assert.ok(await run(`!!document.querySelector('.group [role=checkbox][aria-checked=true]')`));
    await waitForText('선택 회원 문자 발송');
    await run(`document.querySelector('button[data-label-member]').scrollIntoView({block:'center'})`);
    await capture('18-compact-selected');
    const metrics = await run(`(() => {
      const btn = document.querySelector('button[data-label-member]');
      const table = btn.closest('.overflow-auto');
      const before = btn.getBoundingClientRect();
      table.scrollLeft = table.scrollWidth;
      const after = btn.getBoundingClientRect();
      return {viewport: table.clientHeight, width:after.width, x:after.x, right:after.right,
        top:before.top, bottom:before.bottom, menuFont:getComputedStyle(document.querySelector('.menu-font-scope button')).fontSize};
    })()`);
    assert.ok(metrics.viewport >= 105 && metrics.width === 116 && metrics.right <= 800 && metrics.x > 0 &&
      metrics.top >= 0 && metrics.bottom <= 800, JSON.stringify(metrics));
    await clickButton('선택 삭제');
    await waitForText('선택한 1명의 회원을 삭제하시겠습니까?');
    await clickButton('취소');
    simulateBusy = true;
    await run('window.savedAlert=window.alert; window.alert=message=>{window.busyAlert=message}; true');
    await clickButton('선택 삭제');
    await clickButton('확인');
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.match(await run('window.busyAlert'), /동기화/);
    assert.ok(await run('!!document.querySelector(\'.group [role=checkbox][aria-checked=true]\')'));
    simulateBusy = false;
    await run('window.alert=window.savedAlert; true');
    console.log('PASS desktop: busy delete preserved selection');
    assert.deepEqual(await run('api.loadMembers()'), original);
    assert.equal((await run('api.getSmsHistory({page:1,limit:10,filter:"all"})')).totalCount, 0);
    console.log('PASS desktop: compact profile, selection survives label failure and retry, cancelled deletion', metrics);
    console.log('PASS desktop: persistent label links, 116x34 buttons, preview, list, conflicts, unlink, roster intact');
    failNextStats = true;
    await run('window.alert=message=>{window.statsAlert=message}; true');
    await clickButton('선택 삭제');
    await clickButton('확인');
    await waitForText('선택 회원 문자 발송', false);
    await waitForText('1-9 표시');
    assert.match(await run('window.statsAlert'), /통계/);
    await run('window.alert=window.savedAlert; true');
    console.log('PASS desktop: deleting refreshes the member list despite a failed stats query');
    assert.equal((await run('api.loadMembers()')).length, original.length - 1);
    console.log('PASS desktop: retry after sync deletes exactly one fixture and clears selection');
  }
  async function verifyPagedDelete() {
    const tenant = '다중선택사 (시연)';
    const rows = Array.from({ length: 51 }, (_, i) => ({
      name: '회원' + (i + 1), 신도번호: String(i + 1), 위치명: '시험당', DM: '미동의',
    }));
    await logout();
    await login(tenant);
    assert.ok((await run('api.activateExcelSource(' + JSON.stringify(rows) + ')')).ok);
    await logout();
    failNextStats = true;
    await login(tenant);
    await waitForText('회원 명단을 불러오지 못했습니다.');
    await waitForText('등록된 회원이 없습니다.', false);
    await clickButton('다시 조회');
    await waitForText('51명 중 1-50 표시');
    await waitForText('시험당');
    console.log('PASS desktop: retry after initial statistics failure restores filters and members');
    const selectFirst = () => run('document.querySelector(".group [role=checkbox]").click()');
    await selectFirst();
    const changeSearch = value => run(`{
      const input = document.querySelector('input[placeholder*="검색"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', {bubbles:true}));
      !document.body.innerText.includes('선택 삭제') && document.querySelector('.group [role=checkbox]').disabled;
    }`);
    failNextPage = true;
    assert.equal(await changeSearch('회원1'), true);
    await waitForText('회원 명단을 불러오지 못했습니다.');
    assert.equal(await run('document.querySelectorAll(".group [role=checkbox]").length'), 0);
    await waitForText('선택 삭제', false);
    await clickButton('다시 조회');
    await waitForText('11명 중 1-11 표시');
    console.log('PASS desktop: failed search hides old rows, retry loads only matching members');
    await changeSearch('');
    await waitForText('51명 중 1-50 표시');
    await selectFirst();
    await clickButton('2');
    await waitForText('51명 중 51-51 표시');
    await selectFirst();
    await clickButton('선택 삭제');
    await waitForText('선택한 2명의 회원을 삭제하시겠습니까?');
    failNextPage = true;
    await run('window.savedPageAlert=window.alert; window.pageAlerts=[]; window.alert=m=>window.pageAlerts.push(m); true');
    await clickButton('확인');
    await waitForText('회원 명단을 불러오지 못했습니다.');
    assert.equal((await run('api.loadMembers()')).length, 49);
    await waitForText('선택 삭제', false);
    await clickButton('다시 조회');
    await waitForText('49명 중 1-49 표시');
    assert.deepEqual(await run('window.pageAlerts'), []);
    await run('window.alert=window.savedPageAlert; true');
    assert.equal(await run('document.querySelectorAll(".group [role=checkbox]").length'), 49);
    assert.equal(await run('document.querySelectorAll(".group [aria-checked=true]").length'), 0);
    const remaining = await run('api.loadMembers()');
    assert.deepEqual(remaining.map(row => Number(row.신도번호)).sort((a, b) => a - b),
      Array.from({ length: 49 }, (_, i) => i + 2));
    console.log('PASS desktop: cross-page deletion lands on a populated last page');

    // Deliver the previous account's retry only after the other dashboard is ready.
    failNextPage = true;
    await changeSearch('회원2');
    await waitForText('회원 명단을 불러오지 못했습니다.');
    const lease = await run('api.sessionId()');
    let release;
    holdNextPage = page => new Promise(resolve => { release = () => resolve(page); });
    await clickButton('다시 조회');
    for (let i = 0; !release && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(release);
    await logout();
    await login('testA');
    await waitForText('1명 중 1-1 표시');
    assert.notEqual(await run('api.sessionId()'), lease);
    release();
    await new Promise(resolve => setTimeout(resolve, 300));
    await waitForText('1명 중 1-1 표시');
    await waitForText('시험당', false);
    await waitForText('회원 명단을 불러오지 못했습니다.', false);
    assert.equal((await run('api.loadMembers()'))[0].name, 'sample');
    await logout();
    await login(tenant);
    await waitForText('49명 중 1-49 표시');
    assert.deepEqual(await run('api.loadMembers()'), remaining);
    console.log('PASS desktop: previous tenant retry cannot replace the active roster');
  }
  async function verifyRestore() {
    const demo = '연등사 (시연)';
    const values = (names, start) => names.map((name, i) => ({
      위치명: '대웅전', 신도번호: String(start + i), 동참자: name, 인등번호: String(i + 1).padStart(2, '0'),
      DM: i % 4 === 0 ? '미동의' : '수신동의', 최종납부월: ['2027-05', '2025-11', '2027-04', '2027-03'][i % 4],
      name, status: '활동',
    }));
    const original = values(['김하늘', '이봄', '정가온', '한별', '강다온', '송윤슬', '오나래', '신초롱', '문새봄', '장해솔', '백여름', '박이든'], 1001);
    const current = values(['윤지우', '유민서', '서한결', '박가람', '최단비', '배산들', '이도담', '김소담'], 2001);
    const replace = async rows => assert.equal((await run('api.activateExcelSource(' + JSON.stringify(rows) + ')')).ok, true);
    await logout();
    await login(demo);
    await clickButton('명단 복원');
    await waitFor('[data-stage=empty]');
    await clickButton('닫기');
    await replace(original);
    const before = await run('api.loadMembers()');
    await replace(current);
    const after = await run('api.loadMembers()');
    const oldToken = (await run('api.getRestorePreview()')).token;
    await logout();
    await login('testB');
    assert.equal((await run('api.restorePreviousMembers(' + JSON.stringify(oldToken) + ')')).ok, false);
    assert.equal((await run('api.loadMembers()')).length, 0);
    await logout();
    await login(demo);
    await waitForText('윤지우');
    assert.equal((await run('api.restorePreviousMembers(' + JSON.stringify(oldToken) + ')')).ok, false);
    await capture('01-dashboard');
    await chooseExcel(original.map(row => ({ '동참자': row.name, '신도번호': row.신도번호 })));
    await waitForText('김하늘');
    await capture('02-excel');
    await clickButton('취소');
    await clickButton('자동 발송 설정');
    await waitForText('자동 발송 활성화');
    await run('document.querySelector("div.fixed input[type=checkbox].peer").click()');
    await waitFor('input[type=time]');
    await capture('03-sms');
    await clickButton('취소');
    // There are no credentials, network, or enabled rules in this isolated profile.
    await run('api.saveAutoSmsConfig({enabled:true,time:"09:45",rules:[]})');
    await clickButton('명단 복원');
    await waitFor('[data-stage=preview]');
    await waitForText('김하늘');
    await capture('04-compare');
    await clickButton('복원 전 확인');
    await waitFor('[data-stage=confirm]');
    await capture('05-confirm');
    await clickButton('취소');
    assert.deepEqual(await run('api.loadMembers()'), after);
    assert.equal((await run('api.getAutoSmsConfig()')).enabled, true);
    await run(`{
      const field = document.querySelector('input[placeholder^="이름"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '윤지우');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }`);
    await waitForText('1-1 표시');
    await clickButton('명단 복원');
    await waitFor('[data-stage=preview]');
    await clickButton('복원 전 확인');
    await waitFor('[data-stage=confirm]');
    await clickButton('복원 실행');
    await waitFor('[data-stage=success]');
    await capture('06-success');
    assert.deepEqual(await run('api.loadMembers()'), before);
    assert.equal((await run('api.getAutoSmsConfig()')).enabled, false);
    assert.equal((await run('api.getAutoSmsConfig()')).time, '09:45');
    assert.equal((await run('api.getMdbConfig()')).enabled, false);
    await clickButton('닫기');
    await waitForText('김하늘');
    assert.equal(await run('document.querySelector(\'input[placeholder^="이름"]\').value'), '');
    await waitForText('1-12 표시');
    await capture('07-restored');
    await logout();
    await login(demo);
    await waitForText('김하늘');
    await clickButton('명단 복원');
    await waitFor('[data-stage=preview]');
    await capture('08-reverse');
    await clickButton('복원 전 확인');
    await waitFor('[data-stage=confirm]');
    await clickButton('복원 실행');
    await waitFor('[data-stage=success]');
    await clickButton('닫기');
    await waitForText('윤지우');
    assert.deepEqual(await run('api.loadMembers()'), after);
    console.log('PASS desktop: restore empty state, cross-account replay rejection, cancel, 8 -> 12, SMS off, re-login and 12 -> 8 with all original fields');
  }
  try {
    await win.loadURL(url + '?preview=admin');
    const toggle = '[role="switch"][aria-label="연화사 전자라벨"]';
    await waitFor(toggle + '[aria-checked="false"]');
    await run(`document.querySelector('${toggle}').click()`);
    await waitFor(toggle + '[aria-checked="true"]');
    await waitFor('[role="switch"][aria-label="보현사 전자라벨"][aria-checked="false"]');
    await capture('admin-label-switch', process.env.TEMPLE_ADMIN_CAPTURE || captureDir);
    await run(`document.querySelector('${toggle}').click()`);
    await waitFor(toggle + '[aria-checked="false"]');
    console.log('PASS desktop: admin toggles labels for one temple only');
    await win.loadURL(url);
    await login('testA');
    const firstLease = await run('api.sessionId()');
    assert.ok(firstLease);
    assert.equal((await run('api.activateExcelSource([{name:"sample",status:"활동",납부만료월:"2020/01"}])')).ok, true);
    assert.equal((await run('api.activateExcelSource([{상품:"A",수량:1}])')).ok, false);
    assert.equal((await run('api.getMdbSyncStatus()')).canSend, true);
    assert.equal((await run('api.getSmsHistory({page:1,limit:10,filter:"all"})')).totalCount, 0);
    assert.deepEqual(await run('api.getSmsHistory({latest:[{name:"sample",phone:"01000000000",index:1}]})'), [null]);
    await run('api.saveAutoSmsConfig({enabled:false,time:"09:45",rules:[]})');
    await run('document.querySelector(\'button[title="로그아웃"]\').click()');
    await login('testB');
    assert.equal(await run('api.electronicLabelEnabled()'), false);
    assert.equal(await run('document.body.innerText.includes("전자라벨")'), false);
    assert.equal(await run('api.labelConfig().then(() => true, () => false)'), false);
    assert.notEqual(await run('api.sessionId()'), firstLease);
    assert.equal((await run('api.loadMembers()')).length, 0);
    assert.equal(await run('api.getAutoSmsConfig()'), null);
    await clickButton('MDB 연동');
    await waitFor('div.fixed input[type=password]:enabled');
    await clickButton('선택');
    await waitFor('div.fixed input[type=password]:disabled');
    assert.equal(await run('document.body.innerText.includes("데이터 양에 따라")'), false);
    cancelPicker();
    await waitFor('div.fixed input[type=password]:enabled');
    await run('document.querySelector("div.fixed button svg.lucide-x").closest("button").click()');
    console.log('PASS desktop: choosing a file does not start the sync progress screen');
    await run('document.querySelector(\'button[title="로그아웃"]\').click()');
    await login('testA');
    assert.notEqual(await run('api.sessionId()'), firstLease);
    assert.equal((await run('api.getMembersPage({statusFilter:"종료"})')).members[0].name, 'sample');
    assert.equal((await run('api.getAutoSmsConfig()')).time, '09:45');
    console.log('PASS desktop: isolated login A -> B -> A, rows, filters and SMS config');
    await waitFor('input[placeholder*="검색"]');
    await waitForText('총인원');
    // Reset the filter while the typed value has not yet reached the page query.
    for (const badge of ['만료', '총인원', '총인원']) {
      await run(`{
        const input = document.querySelector('input[placeholder*="검색"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'no-match');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        Array.from(document.querySelectorAll('button')).find(b => b.innerText.trim().startsWith('${badge}')).click();
      }`);
      await new Promise(resolve => setTimeout(resolve, 350));
      assert.equal(await run('document.querySelector(\'input[placeholder*="검색"]\').value'), '');
      await waitForText('1명 중');
    }
    console.log('PASS desktop: changing or reselecting a filter cancels pending search');
    await chooseExcel([{ 상품: 'A', 수량: 1 }]);
    await waitForText('회원 명단인지 확인해 주세요');
    await clickButton('취소');
    await chooseExcel([{ 이름: '이전확인용회원', 납부만료월: 202501 }]);
    await waitForText('이전확인용회원');
    await clickButton('취소');
    assert.equal((await run('api.loadMembers()'))[0].name, 'sample');
    await clickButton('자동 발송 설정');
    await waitForText('자동 발송 활성화');
    await run('document.querySelector("div.fixed input[type=checkbox].peer").click()');
    await waitFor('input[type=time]');
    assert.equal(await run('document.querySelector("input[type=time]").value'), '09:45');
    await clickButton('취소');
    assert.equal((await run('api.getAutoSmsConfig()')).enabled, false);
    await clickButton('동기화 이력');
    await waitForText('해당 이력이 없습니다.');
    await run('document.querySelector("div.fixed button svg.lucide-x").closest("button").click()');
    await clickButton('발송 이력');
    await waitForText('기록된 문자 발송 이력이 없습니다.');
    await clickButton('실패 및 확인 필요');
    await waitForText('기록된 문자 발송 이력이 없습니다.');
    console.log('PASS desktop: invalid workbook rejected, preview cancel preserves data, automatic settings and log tabs render');
    await run('document.querySelector("div.fixed button svg.lucide-x").closest("button").click()');
    if (process.platform === 'win32') await verifyUpdate();
    await verifyRestore();
    await verifyPagedDelete();
    await verifyLabels();
  } finally {
    close();
    win.destroy();
    await server.close();
  }
}

app.on('window-all-closed', () => {});
app.whenReady().then(smoke).then(() => app.exit(0), err => { console.error(err); app.exit(1); });
