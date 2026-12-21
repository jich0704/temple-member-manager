const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const createRepository = require('../electron/services/memberRepository.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'member-data-'));
  let db = createRepository(dir);
  t.after(() => {
    db.close();
    for (const name of ['members.db', 'members.db-shm', 'members.db-wal']) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
    fs.rmdirSync(dir);
  });
  return {
    db,
    reopen() {
      db.close();
      db = createRepository(dir);
      return db;
    },
  };
}

test('the first sync after v1.0.4 records lamp corrections without false member edits', t => {
  const { db } = fixture(t);
  const old = [1, 2].map(id => ({ mdbReceiveMemberId: id, 동참자: '가상' + id, 인등번호: String(id) }));
  db.upsertMdbRows(old, { fullSync:true });
  db.upsertMdbRows([{ ...old[0], mdbHasLampNumber:true }, { ...old[1], 인등번호:'', mdbHasLampNumber:false }]);
  const rows = db.loadAll();
  assert.equal(rows.find(r=>r.mdbReceiveMemberId===1).mdbHasLampNumber, true);
  assert.equal(rows.find(r=>r.mdbReceiveMemberId===2).mdbHasLampNumber, false);
  const { logs } = db.getMdbSyncLogs({ type: 'update' });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].source_key, 'mdb:receive-member:2');
  assert.deepEqual(logs[0].details, { 인등번호: {old:'2', new:''} });
});

// The tests never start Electron, PowerShell, or the bundled MDB executable.
function setupService(t, db, settings, readMdb) {
  const handlers = {};
  const events = [];
  const app = new EventEmitter();
  const filename = require.resolve('../electron/services/mdbService.cjs');
  const mod = {};
  function mockRequire(id) {
    if (id === 'electron') return { BrowserWindow: { getAllWindows: () => [{
      isDestroyed: () => false,
      webContents: { send: (_name, status) => events.push(status) },
    }] } };
    if (id === 'fs') return { existsSync: (name) => name === 'mock.mdb', statSync: () => ({ mtimeMs: 1 }) };
    if (id === 'child_process') return {
      execFile: (_exe, _args, _opts, callback) => readMdb(result => {
        callback(null, '__MDB_JSON__' + JSON.stringify(result), '');
      }),
    };
    return require(id);
  }
  vm.compileFunction(fs.readFileSync(filename, 'utf8'), ['module', 'require', '__dirname'], { filename })(
    mod, mockRequire, path.dirname(filename),
  );
  const store = {
    get: (key) => key.split('.').reduce((value, part) => value?.[part], settings),
    set(key, value) {
      if (settings.readOnly) throw new Error('settings write failed');
      const [root, field] = key.split('.');
      if (field) settings[root][field] = value;
      else settings[root] = value;
    },
  };
  const dispose = mod.exports({ handle: (key, fn) => { handlers[key] = fn; } }, db, store, app);
  t.after(dispose);
  return { app, handlers, events, dispose };
}

test('legacy date index is repaired without rewriting source JSON, IDs or MDB history', (t) => {
  const data = fixture(t);
  data.db.upsertMdbRows([{ mdbReceiveMemberId: 3, 납부만료월: '2020/1', name: 'A' }]);
  const raw = new DatabaseSync(data.db.dbPath);
  raw.exec("DELETE FROM sync_meta WHERE key = 'paymentMonthIndexV2'; UPDATE members SET last_payment_month = '2020/1'");
  const before = raw.prepare('SELECT id, data_json FROM members').get();
  const db = data.reopen();
  const after = raw.prepare('SELECT id, data_json FROM members').get();
  raw.close();
  assert.deepEqual(after, before);
  assert.equal(db.getMemberById(before.id)['최종납부월'], '2020-01');
  assert.equal(db.getMemberById(before.id)['납부만료월'], '2020/1');
  assert.equal(db.getMdbSyncLogs().totalCount, 1);
  assert.equal(db.getMembersPage({ statusFilter: '종료' }).totalCount, 1);
  assert.equal(db.getLocationStats()['전체'].expired, 1);
});

test('new Excel and staged MDB rows use the same canonical month for filters and auto SMS', (t) => {
  const { db } = fixture(t);
  const now = new Date();
  const currentMonth = now.getFullYear() + '.' + (now.getMonth() + 1);
  db.replaceFromExcel([{ name: 'A', 납부만료월: currentMonth }, { name: 'B', 최종납부월: '2020-02-20' }, { name: 'C', 최종납부월: '-' }]);
  assert.equal(db.getLocationStats()['전체'].active, 2);
  assert.equal(db.getLocationStats()['전체'].expired, 1);
  assert.equal(db.getAutoSmsCandidates().length, 1);
  db.beginMdbFullSync('sync');
  db.stageMdbRows('sync', [{ mdbReceiveMemberId: 1, 최종납부월: '2020.1.31' }]);
  assert.equal(db.count(), 3);
  db.commitMdbFullSync('sync');
  assert.equal(db.getMembersPage({ statusFilter: '종료' }).members[0]['최종납부월'], '2020-01');
});

test('an empty or failed Excel replacement leaves the old rows and MDB settings untouched', (t) => {
  const { db } = fixture(t);
  db.upsertMdbRows([{ mdbReceiveMemberId: 1, name: 'Original' }]);
  const existing = db.loadAll();
  const config = { enabled: true, filePath: 'mock.mdb', maxReceiveMemberId: 1 };
  const settings = { mdbSync: { ...config } };
  const { handlers, events } = setupService(t, db, settings);
  for (const rows of [[], [null], [{}], [{ name: ' ', status: '활동' }], [{ sourceKey: 'same' }, { sourceKey: 'same' }]]) {
    assert.equal(handlers['activate-excel-source'](null, rows).ok, false);
    assert.deepEqual(db.loadAll(), existing);
    assert.deepEqual(settings.mdbSync, config);
    assert.equal(db.getMeta('pendingMdbDisconnect'), null);
    assert.equal(events.length, 0);
  }
  assert.equal(handlers['activate-excel-source'](null, [{ name: 'Excel' }]).ok, true);
  assert.deepEqual(db.loadAll().map(row => row.name), ['Excel']);
  assert.equal(settings.mdbSync.filePath, '');
  assert.equal(settings.mdbSync.enabled, false);
});

test('an interrupted settings reset is completed before MDB can resume after restart', (t) => {
  const data = fixture(t);
  const settings = { mdbSync: { enabled: true, filePath: 'mock.mdb' }, readOnly: true };
  const first = setupService(t, data.db, settings);
  const result = first.handlers['activate-excel-source'](null, [{ name: 'Excel' }]);
  assert.ok(result.ok && result.warning);
  assert.equal(first.handlers['get-mdb-config']().enabled, false);
  first.dispose();
  assert.equal(first.app.listenerCount('before-quit'), 0);
  settings.readOnly = false;
  const db = data.reopen();
  setupService(t, db, settings);
  assert.equal(settings.mdbSync.enabled, false);
  assert.equal(db.getMeta('pendingMdbDisconnect'), '0');
  assert.equal(db.loadAll()[0].name, 'Excel');
});

test('empty, invalid and duplicate full MDB reads do not erase the current list', t => {
  const { db } = fixture(t);
  db.addMembers([{ name: 'Original' }]);
  const existing = db.loadAll();
  for (const rows of [[], [{}], [{ mdbReceiveMemberId: 1 }, { mdbReceiveMemberId: 1 }]]) {
    assert.throws(() => db.upsertMdbRows(rows, { fullSync: true }));
    db.beginMdbFullSync('test');
    assert.throws(() => {
      db.stageMdbRows('test', rows);
      db.commitMdbFullSync('test');
    });
    assert.deepEqual(db.loadAll(), existing);
  }
});

test('incomplete MDB responses and stale work cannot replace an Excel list or notify another session', async (t) => {
  const { db } = fixture(t);
  db.addMembers([{ name: 'Original' }]);
  const settings = { mdbSync: { filePath: 'mock.mdb' } };
  let finish;
  const service = setupService(t, db, settings, callback => { finish = callback; });
  const incomplete = service.handlers['sync-mdb-now']();
  finish({ ok: true, rows: [], total: 2 });
  assert.equal((await incomplete).ok, false);
  assert.equal(db.loadAll()[0].name, 'Original');
  const pending = service.handlers['sync-mdb-now']();
  service.handlers['activate-excel-source'](null, [{ name: 'Excel' }]);
  service.dispose();
  const eventCount = service.events.length;
  finish({ ok: true, rows: [{ mdbReceiveMemberId: 10 }], total: 1 });
  assert.equal((await pending).cancelled, true);
  assert.equal(db.loadAll()[0].name, 'Excel');
  assert.equal(service.events.length, eventCount);
});

test('a cancelled read releases the current Excel roster and its send status together', async t => {
  const { db } = fixture(t);
  const settings = { mdbSync: { filePath: 'mock.mdb' } };
  let finish;
  const service = setupService(t, db, settings, callback => { finish = callback; });
  const pending = service.handlers['sync-mdb-now']();
  assert.equal(service.handlers['activate-excel-source'](null, [{ name: 'Excel' }]).ok, true);
  assert.equal(service.dispose.canSend(), false);
  const count = service.events.length;
  finish({ ok: true, rows: [{ mdbReceiveMemberId: 1 }], total: 1 });
  assert.equal((await pending).cancelled, true);
  assert.equal(service.events.length, count + 1);
  assert.equal(service.events.at(-1).canSend, true);
  assert.equal(service.dispose.canSend(), true);
  assert.equal(db.loadAll()[0].name, 'Excel');
});

test('회원 검색의 %, _, !는 입력한 문자만 찾는다', t => {
  const { db } = fixture(t);
  db.replaceFromExcel([
    { 동참자: '회원_1', 대주: '가정!1' },
    { 동참자: '회원21', 대주: '가정%1' },
    { 동참자: '회원31', 대주: '가정31' },
  ]);
  const matches = search => db.getMembersPage({ search }).members.map(row => row.동참자);
  assert.deepEqual(matches('회원_1'), ['회원_1']);
  assert.deepEqual(matches('%'), ['회원21']);
  assert.deepEqual(matches('!1'), ['회원_1']);
  assert.deepEqual(matches('회원%1'), []);
});

test('대주, 동참자, 전화번호 검색 및 납부월 누락 표시는 원본 행을 바꾸지 않는다', t => {
  const { db } = fixture(t);
  db.replaceFromExcel([
    { 동참자:'가온', 대주:'우리집', phone:'010-1111-2233', 최종납부월:'', status:'활동' },
    { 동참자:'나래', 대주:'새집', phone:'01033334444', 최종납부월:'', status:'보류' },
    { 동참자:'다솜', 대주:'다른집', 최종납부월:'2028-12', status:'활동' },
  ]);
  const before = db.loadAll();
  const ipc = {};
  const service = require('../electron/services/memberService.cjs')({handle:(k,fn)=>ipc[k]=fn}, db);
  const find = search => ipc['get-members-page'](null, {search}).members;
  const [row] = find('우리집');
  assert.equal(row.동참자, '가온');
  assert.equal(row.status, '납부월 확인');
  for (const term of ['가온','01011112233','010 1111 2233']) assert.deepEqual(find(term),[row]);
  assert.equal(find('010-3333-4444')[0].status, '보류');
  assert.equal(find('다솜')[0].status, '활동');
  service.validateTargets([row]);
  assert.throws(() => service.validateTargets([{...row,phone:'010-0000-0000'}]));
  assert.deepEqual(db.loadAll(), before);
});

test('worker paging keeps indexed order, filters, delta rollback and session boundaries', async t => {
  const { openQueue } = require('../electron/services/memberJobs.cjs');
  const { db } = fixture(t);
  const rows = [
    { mdbReceiveMemberId: 1, 신도번호: '02', 동참자: '첫째', 대주: '하늘', phone: '(000) 123-456', 위치명: 'A' },
    { mdbReceiveMemberId: 2, 신도번호: '2', 동참자: '둘째', 위치명: 'A' },
    { mdbReceiveMemberId: 3, 신도번호: '2', 동참자: '셋째', 위치명: 'A' },
    { mdbReceiveMemberId: 4, 신도번호: '10', 동참자: '넷째', 최종납부월: '2020-02' },
  ];
  db.upsertMdbRows(rows, { fullSync: true });
  const cwd = path.dirname(db.dbPath);
  const writer = openQueue(cwd, 'write');
  const reader = openQueue(cwd, 'read');
  const page = options => reader.run('getMembersPage', options);
  try {
    assert.deepEqual((await page({})).members.map(m => m.동참자), ['넷째', '셋째', '둘째', '첫째']);
    assert.deepEqual((await page({ location: 'A', sortDir: 'asc' })).members.map(m => m.동참자), ['첫째', '셋째', '둘째']);
    assert.equal((await page({ location: '미지정', statusFilter: '종료' })).totalCount, 1);
    assert.equal((await page({ page: 2, limit: 2 })).members[0].동참자, '둘째');
    assert.equal((await page({ search: '0012345' })).totalCount, 1);
    await writer.run('beginMdbDelta');
    await writer.run('stageMdbDelta', rows.map(row => ({ ...row, mdbDeleted: true })));
    await assert.rejects(writer.run('commitMdbDelta', false), /모든 회원/);
    assert.equal((await page({})).totalCount, 4);
    await writer.run('beginMdbDelta');
    await writer.run('stageMdbDelta', [{ ...rows[0], 대주: '바다' }]);
    assert.equal((await page({ search: '하늘' })).totalCount, 1);
    await writer.run('commitMdbDelta', false);
    assert.equal((await page({ search: '하늘' })).totalCount, 0);
    assert.equal((await page({ search: '바다' })).totalCount, 1);
    const pending = page({});
    const closed = reader.close();
    await assert.rejects(pending, /세션/);
    await closed;
    await assert.rejects(page({}), /세션/);
  } finally {
    await Promise.all([reader.close(), writer.close()]);
  }
});
