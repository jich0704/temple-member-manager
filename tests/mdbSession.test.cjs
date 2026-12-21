const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const createRepository = require('../electron/services/memberRepository.cjs');
const { prepareUpdate, createParticipantUpdate } = require('../electron/services/participantUpdate.cjs');
const { openQueue, assertReady } = require('../electron/services/memberJobs.cjs');

// Mock both the packaged reader and the file system it watches. Only the test SQLite DB is real.
function fixture(t, enabled = true, background = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdb-test-'));
  const writer = background ? openQueue(dir, 'write') : undefined;
  const db = createRepository(dir);
  db.upsertMdbRows([{ name: 'original', mdbReceiveMemberId: 5 }]);
  const settings = {
    mdbSync: {
      filePath: 'old.mdb', enabled, password: 'original', maxReceiveMemberId: 5,
      lastFullSyncAt: new Date().toISOString(), lastUpdateScanAt: new Date().toISOString(),
    },
  };
  const state = { mtime: 10, settings, events: [], calls: [], db, handlers: {}, payments: [] };
  const store = {
    get: key => key.split('.').reduce((data, field) => data?.[field], settings),
    set(key, value) {
      if (state.block === key) throw new Error('settings write failed');
      settings[key] = structuredClone(value);
    },
    delete(key) { delete settings[key]; },
  };
  const mockRequire = id => {
    if (id === 'fs') return {
      existsSync: file => file.endsWith('.exe') || !state.missing,
      statSync() {
        if (state.missing) throw new Error('missing');
        return { mtimeMs: state.mtime };
      },
    };
    if (id === 'electron') return {
      dialog: { showOpenDialog: async () => ({ filePaths: ['new.mdb'] }) },
      BrowserWindow: { getAllWindows: () => [{
        isDestroyed: () => false, webContents: { send: (_channel, status) => state.events.push(status) },
      }] },
    };
    if (id === 'child_process') return {
      spawn(_file, args) {
        state.calls.push(args);
        const child = Object.assign(new EventEmitter(), {
          stdout: new PassThrough(), stderr: new PassThrough(), kill() { this.killed = true; },
        });
        const correction = args.some(arg => arg.startsWith('--since='));
        const incremental = args.some(arg => arg.startsWith('--afterReceiveMemberId='));
        const rows = correction ? state.correction ?? [{ name: 'corrected', mdbReceiveMemberId: 5, DM: '미동의' }]
          : incremental ? state.incoming ?? [] : [{ name: 'new', mdbReceiveMemberId: 1 }];
        const total = state.incomplete || (correction && state.failCorrection) ? rows.length + 1 : rows.length;
        queueMicrotask(() => {
          child.stdout.write(JSON.stringify({ type: 'page', total, rows }) + '\n');
          if (correction) child.stdout.write(JSON.stringify({ type: 'payments', rows: state.payments }) + '\n');
          child.stdout.end(JSON.stringify({ type: 'complete', total, ok: true, processed: rows.length,
            paymentCount: state.payments.length }) + '\n');
          child.emit('close', 0);
        });
        return child;
      },
    };
    return require(id);
  };
  const file = require.resolve('../electron/services/mdbService.cjs');
  const mod = {};
  let poll, next;
  vm.compileFunction(fs.readFileSync(file, 'utf8'), [
    'module', 'require', '__dirname', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
  ])(mod, mockRequire, path.dirname(file),
    fn => (poll = fn), () => { poll = null; },
    (fn, ms) => ms > 10000 ? 'reader' : (next = fn), id => { if (id !== 'reader') next = null; });
  state.writer = writer;
  state.mount = () => {
    state.dispose?.();
    state.dispose = mod.exports({ handle(key, fn) { state.handlers[key] = fn; } }, db, store, new EventEmitter(), {
      isSending: () => Boolean(state.sending),
      pauseAutoSms() {
        if (state.block === 'autoSms') throw new Error('SMS settings write failed');
        state.autoSms = false;
      },
    }, state.update, writer);
  };
  state.tick = async () => {
    poll?.();
    const fn = next;
    next = null;
    fn?.();
    await new Promise(setImmediate);
  };
  state.mount();
  t.after(async () => {
    state.dispose();
    await writer?.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return state;
}

test('full sync returns the applied intervals without exposing the MDB password', async t => {
  const s = fixture(t, false);
  const result = await s.handlers['sync-mdb-now'](null, {
    filePath: 'new.mdb', enabled: false, password: 'fixture-only',
    pollIntervalSeconds: 1, updateScanIntervalSeconds: 2,
  });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.config, s.handlers['get-mdb-config']());
  assert.equal(result.config.pollIntervalSeconds, 3);
  assert.equal(result.config.updateScanIntervalSeconds, 30);
  assert.equal(result.config.hasPassword, true);
  assert.ok(!('password' in result.config));
});

test('background save includes commit time, blocks conflicting writes and preserves the restore point', async t => {
  const s = fixture(t, false, true);
  const revision = s.db.getRosterRevision().local;
  const run = s.writer.run.bind(s.writer);
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const saving = new Promise(resolve => { entered = resolve; });
  s.writer.run = async (method, ...args) => {
    if (method === 'commitMdbFullSync') { entered(); await gate; }
    return run(method, ...args);
  };
  const sync = s.handlers['sync-mdb-now'](null, { filePath: 'new.mdb', enabled: false });
  await saving;
  assert.equal(s.dispose.canSend(), false);
  assert.throws(s.dispose.assertWritable, /저장/);
  assert.equal(s.handlers['clear-mdb-data']().ok, false);
  assert.equal(s.handlers['activate-excel-source'](null, [{ name: 'other' }]).ok, false);
  assert.equal(s.db.loadAll()[0].name, 'original');
  await new Promise(resolve => setTimeout(resolve, 45));
  release();
  const result = await sync;
  assert.equal(result.ok, true, result.error);
  assert.ok(result.elapsedMs >= 40);
  assert.equal(s.settings.mdbSync.lastElapsedMs, result.elapsedMs);
  assert.equal(s.events.at(-1).elapsedMs, result.elapsedMs);
  assert.equal(s.db.getRosterRevision().local, revision + 1);
  assert.equal(s.db.loadAll()[0].name, 'new');
  const preview = s.db.getRestorePreview();
  assert.equal(s.handlers['restore-previous-members'](null, preview.token).ok, true);
  assert.equal(s.db.loadAll()[0].name, 'original');
});

test('cancel before background read starts keeps the replacement list', async t => {
  const s = fixture(t, false, true);
  const sync = s.handlers['sync-mdb-now'](null, { filePath: 'new.mdb' });
  assert.throws(s.dispose.assertWritable, /동기화/);
  assert.equal(s.handlers['activate-excel-source'](null, [{ name: 'replacement' }]).ok, true);
  assert.equal((await sync).cancelled, true);
  assert.doesNotThrow(s.dispose.assertWritable);
  assert.equal(s.db.loadAll()[0].name, 'replacement');
  assert.equal(s.calls.length, 0);
});

test('closing a writer drains the submitted commit before the same profile can reopen', async t => {
  const s = fixture(t, false, true);
  const cwd = path.dirname(s.db.dbPath);
  await s.writer.run('beginMdbFullSync', 'pending');
  await s.writer.run('stageMdbRows', 'pending', [{ name: 'next', mdbReceiveMemberId: 1 }]);
  const job = s.writer.run('commitMdbFullSync', 'pending', { pendingConfig: 'pending' });
  const closed = s.writer.close();
  assert.throws(() => assertReady(cwd));
  await assert.rejects(job, /세션/);
  await closed;
  assertReady(cwd);
  assert.equal(s.db.getMeta('pendingMdbConfig'), 'pending');
  assert.equal(s.db.loadAll()[0].name, 'next');
});

test('login catches existing edits before sending, corrections run without a second write', async t => {
  const s = fixture(t);
  assert.equal(s.dispose.canSend(), false);
  await s.tick();
  assert.equal(s.db.loadAll()[0].DM, '미동의');
  assert.equal(s.calls.length, 2);
  assert.equal(s.dispose.canSend(), true);
  s.mtime++;
  assert.equal(s.dispose.canSend(), false);
  await s.tick();
  assert.equal(s.calls.length, 3);
  assert.equal(s.dispose.canSend(), false);
  s.settings.mdbSync.lastUpdateScanAt = '2020-01-01';
  await s.tick();
  assert.equal(s.calls.length, 5);
  assert.equal(s.dispose.canSend(), true);
  s.missing = true;
  await s.tick();
  assert.equal(s.dispose.canSend(), false);
  s.missing = false;
  await s.tick();
  assert.equal(s.dispose.canSend(), true);
  s.dispose();
  assert.equal(s.dispose.canSend(), false);
});

async function heldUpdate(t) {
  const s = fixture(t, false);
  s.autoSms = true;
  s.settings.mdbSync.filePath = '';
  s.update = createParticipantUpdate(s.db, prepareUpdate(path.dirname(s.db.dbPath)));
  s.mount();
  await new Promise(setImmediate);
  assert.equal(s.update.status().state, 'waiting');
  assert.equal(s.dispose.canSend(), false);
  return s;
}

for (const action of ['activate-excel-source', 'sync-mdb-now', 'clear-mdb-data']) {
  test(action + ' during an update hold pauses the old SMS schedule even after a write failure', async t => {
    const s = await heldUpdate(t);
    s.block = 'autoSms';
    const result = await s.handlers[action](null, action === 'activate-excel-source' ? [{ name: 'Excel' }] : { filePath: 'new.mdb', enabled: false });
    assert.ok(result.ok && result.warning, result.error);
    assert.equal(s.db.getMeta('pendingRestoreSmsPause'), '1');
    assert.equal(s.dispose.canSend(), false);
    s.block = '';
    s.mount();
    await new Promise(setImmediate);
    assert.equal(s.autoSms, false);
    assert.equal(s.db.getMeta('pendingRestoreSmsPause'), '0');
    assert.equal(s.dispose.restorePending(), false);
  });
}

test('switching between a held roster and a newly synced MDB preserves the send guard per roster', async t => {
  const s = await heldUpdate(t);
  const result = await s.handlers['sync-mdb-now'](null, { filePath: 'new.mdb', enabled: false });
  assert.equal(result.ok, true, result.error);
  assert.equal(s.autoSms, false);
  assert.equal(s.dispose.canSend(), true);
  const restore = () => s.handlers['restore-previous-members'](null, s.handlers['get-restore-preview']().token);
  assert.ok(restore().warning);
  assert.equal(s.db.loadAll()[0].name, 'original');
  assert.equal(s.dispose.canSend(), false);
  assert.equal(s.update.status().needsConnection, true);
  assert.equal(restore().ok, true);
  assert.equal(s.db.loadAll()[0].name, 'new');
  assert.equal(s.dispose.canSend(), true);
});

test('restore refuses an active sender, a running MDB sync and an invalid confirmation', async t => {
  const s = fixture(t);
  s.autoSms = true;
  s.db.replaceFromExcel([{ name: 'Excel' }]);
  const token = s.handlers['get-restore-preview']().token;
  const restore = value => s.handlers['restore-previous-members'](null, value);
  s.sending = true;
  assert.match(restore(token).error, /문자 발송/);
  s.sending = false;
  assert.equal(restore('bogus').ok, false);
  assert.equal(s.settings.mdbSync.filePath, 'old.mdb');
  const job = s.handlers['sync-mdb-now'](null, { filePath: 'new.mdb' });
  assert.match(restore(token).error, /동기화/);
  assert.equal(s.autoSms, true);
  assert.equal(s.db.loadAll()[0].name, 'Excel');
  await job;
});

for (const blocked of ['autoSms', 'mdbSync']) {
  test('restore recovers on restart after ' + blocked + ' settings fail without restoring twice', t => {
    const s = fixture(t);
    s.autoSms = true;
    s.db.replaceFromExcel([{ name: 'Excel' }]);
    s.block = blocked;
    const { token } = s.handlers['get-restore-preview']();
    const result = s.handlers['restore-previous-members'](null, token);
    assert.equal(result.ok, true);
    assert.equal(result.count, 1);
    assert.ok(result.warning);
    assert.equal(s.dispose.canSend(), false);
    assert.equal(s.dispose.restorePending(), true);
    assert.equal(s.db.loadAll()[0].name, 'original');
    assert.equal(s.handlers['restore-previous-members'](null, token).ok, false);
    assert.equal(s.handlers['get-mdb-config']().enabled, false);
    s.mount();
    assert.equal(s.dispose.canSend(), false);
    s.block = null;
    s.mount();
    assert.equal(s.autoSms, false);
    assert.equal(s.settings.mdbSync.enabled, false);
    assert.equal(s.settings.mdbSync.filePath, '');
    assert.equal(s.dispose.restorePending(), false);
    assert.equal(s.dispose.canSend(), true);
    assert.equal(s.db.loadAll()[0].name, 'original');
    const after = s.handlers['get-restore-preview']();
    assert.deepEqual(after.previous.names, ['Excel']);
    assert.equal(s.handlers['restore-previous-members'](null, after.token).ok, true);
    assert.equal(s.db.loadAll()[0].name, 'Excel');
    assert.equal(s.autoSms, false);
  });
}

test('failed second stream leaves no partial writes and a retry advances only the incoming cursor', async t => {
  const s = fixture(t);
  const before = s.db.loadAll();
  const logs = s.db.getMdbSyncLogs().totalCount;
  s.incoming = [{ name: 'incoming', mdbReceiveMemberId: 6 }];
  s.correction = [{ name: 'corrected', mdbReceiveMemberId: 8 }, { mdbReceiveMemberId: 5, mdbDeleted: true }];
  s.failCorrection = true;
  await s.tick();
  assert.equal(s.dispose.canSend(), false);
  assert.deepEqual(s.db.loadAll(), before);
  assert.equal(s.db.getMdbSyncLogs().totalCount, logs);
  assert.equal(s.settings.mdbSync.maxReceiveMemberId, 5);
  s.failCorrection = false;
  await s.tick();
  assert.equal(s.dispose.canSend(), true, s.events.at(-1)?.error);
  assert.equal(s.settings.mdbSync.maxReceiveMemberId, 6);
  assert.deepEqual(s.db.loadAll().map(m => m.mdbReceiveMemberId).sort(), [6, 8]);
  s.mtime++;
  s.incoming = [{ name: 'skipped before', mdbReceiveMemberId: 7 }];
  await s.tick();
  assert.ok(s.calls.at(-1).includes('--afterReceiveMemberId=6'));
  assert.equal(s.db.count(), 3);
});

test('payment-only edits refresh displayed and indexed months without touching the member ID', async t => {
  const s = fixture(t);
  s.db.upsertMdbRows([{ name: 'paid', mdbReceiveMemberId: 5, mdbReceiveId: 12, 최종납부월: '2020-01' }]);
  const before = s.db.loadAll()[0];
  const logs = s.db.getMdbSyncLogs().totalCount;
  s.correction = [];
  s.payments = [[12, 209912]];
  await s.tick();
  assert.equal(s.dispose.canSend(), true, s.events.at(-1)?.error);
  assert.ok(s.calls.at(-1).includes('--includePayments=1'));
  assert.equal(s.events.at(-1).autoChanged, true);
  assert.equal(s.db.getMemberById(before.index).최종납부월, '2099-12');
  assert.equal(s.db.getLocationStats()['전체'].expired, 0);
  assert.equal(s.db.getMdbSyncLogs().totalCount, logs + 1);
  s.mount();
  s.payments = [];
  await s.tick();
  assert.equal(s.dispose.canSend(), false);
  assert.equal(s.db.getMemberById(before.index).최종납부월, '2099-12');
  s.incoming = [{ name: 'incoming', mdbReceiveMemberId: 6 }];
  s.payments = [[13, 202601]];
  await s.tick();
  assert.equal(s.dispose.canSend(), false);
  assert.equal(s.db.count(), 1);
  assert.equal(s.db.getMdbSyncLogs().totalCount, logs + 1);
  s.payments = [[12, 202001]];
  await s.tick();
  assert.equal(s.dispose.canSend(), true, s.events.at(-1)?.error);
  assert.equal(s.db.count(), 2);
  assert.equal(s.db.getLocationStats()['전체'].expired, 1);
});

test('automatic sync refuses to delete the entire existing roster', async t => {
  const s = fixture(t);
  const before = s.db.loadAll();
  s.correction = [{ mdbReceiveMemberId: 5, mdbDeleted: true }];
  await s.tick();
  assert.equal(s.dispose.canSend(), false);
  assert.deepEqual(s.db.loadAll(), before);
});

test('an incomplete corrected month is preserved, repeated errors back off until the source changes', async t => {
  const s = fixture(t);
  s.db.upsertMdbRows([{ name: 'paid', mdbReceiveMemberId: 5, mdbReceiveId: 12, 최종납부월: '2020-01' }]);
  const before = s.db.loadAll();
  s.correction = [{ name: 'edited', mdbReceiveMemberId: 5, mdbReceiveId: 12, 최종납부월: '' }];
  s.payments = [[13, 202601]];
  await s.tick();
  await s.tick();
  await s.tick();
  assert.equal(s.calls.length, 4);
  assert.equal(s.dispose.canSend(), false);
  assert.deepEqual(s.db.loadAll(), before);
  s.mtime++;
  s.payments = [[12, 202601]];
  s.correction[0].최종납부월 = '2026-01';
  await s.tick();
  assert.equal(s.calls.length, 6);
  assert.equal(s.dispose.canSend(), true, s.events.at(-1)?.error);
  assert.equal(s.db.loadAll()[0].최종납부월, '2026-01');
});

test('selection and failed full sync keep original file, password, cursor and rows', async t => {
  const s = fixture(t);
  const before = structuredClone(s.settings.mdbSync);
  const selected = await s.handlers['select-mdb-file']();
  assert.equal(selected.filePath, 'new.mdb');
  assert.equal(selected.hasPassword, false);
  assert.deepEqual(s.settings.mdbSync, before);
  assert.throws(() => s.handlers['save-mdb-config'](null, selected));
  s.incomplete = true;
  assert.equal((await s.handlers['sync-mdb-now'](null, selected)).ok, false);
  assert.equal(s.calls[0].includes('--password=original'), false);
  assert.deepEqual(s.settings.mdbSync, before);
  assert.equal(s.db.loadAll()[0].name, 'original');
  s.incomplete = false;
  s.block = 'mdbPending';
  assert.equal((await s.handlers['sync-mdb-now'](null, selected)).ok, false);
  assert.deepEqual(s.settings.mdbSync, before);
  assert.equal(s.db.loadAll()[0].name, 'original');
});

test('interrupted config promotion recovers new source without mixing or repeating the import', async t => {
  const s = fixture(t, false);
  s.block = 'mdbSync';
  const result = await s.handlers['sync-mdb-now'](null, { filePath: 'new.mdb' });
  assert.ok(result.ok && result.warning);
  assert.equal(s.dispose.canSend(), false);
  assert.equal(s.db.getMeta('pendingMdbConfig'), s.settings.mdbPending.id);
  assert.equal(s.db.loadAll()[0].name, 'new');
  s.block = null;
  s.mount();
  assert.equal(s.settings.mdbSync.filePath, 'new.mdb');
  assert.equal(s.settings.mdbSync.maxReceiveMemberId, 1);
  assert.equal(s.settings.mdbSync.password, '');
  assert.equal(s.settings.mdbPending, undefined);
  assert.equal(s.dispose.canSend(), true);
  assert.equal(s.calls.length, 1);
});

test('clear reports committed deletion and keeps the old watcher disabled when settings write fails', async t => {
  const s = fixture(t);
  s.block = 'mdbSync';
  const result = await s.handlers['clear-mdb-data']();
  assert.ok(result.ok && result.warning);
  assert.equal(s.db.count(), 0);
  assert.equal(s.db.getMeta('pendingMdbDisconnect'), '1');
  assert.equal(s.dispose.canSend(), false);
  await s.tick();
  assert.equal(s.calls.length, 0);
  s.block = null;
  s.mount();
  assert.equal(s.settings.mdbSync.enabled, false);
  assert.equal(s.settings.mdbSync.filePath, '');
  assert.equal(s.dispose.canSend(), true);
});

test('same file and filter keep the schedule, switching filter or file pauses it only on commit',async t=>{
  const s=fixture(t,false);
  const sync=opts=>s.handlers['sync-mdb-now'](null,{enabled:false,...opts});
  s.autoSms=true;
  assert.equal((await sync({filePath:'old.mdb',keyword:''})).ok,true);
  assert.equal(s.autoSms,true);
  s.incomplete=true;
  assert.equal((await sync({filePath:'new.mdb'})).ok,false);
  assert.equal(s.autoSms,true);
  assert.equal(s.settings.mdbSync.filePath,'old.mdb');
  s.incomplete=false;
  assert.equal((await sync({filePath:'old.mdb',keyword:'second'})).ok,true);
  assert.equal(s.autoSms,false);
  s.autoSms=true;
  assert.equal((await sync({filePath:'old.mdb',keyword:'second'})).ok,true);
  assert.equal(s.autoSms,true);
  assert.equal((await sync({filePath:'new.mdb',keyword:'second'})).ok,true);
  assert.equal(s.autoSms,false);
});

test('manual operations cannot change the roster during a send or a send starting mid-read',async t=>{
  const s=fixture(t,false);
  const before=s.db.loadAll();
  s.autoSms=true;
  const sync=()=>s.handlers['sync-mdb-now'](null,{filePath:'new.mdb',enabled:false});
  const reading=sync();
  s.sending=true;
  for (const op of [reading,sync(),s.handlers['activate-excel-source'](null,[{name:'unsafe'}]),s.handlers['clear-mdb-data']()]){
    assert.equal((await op).ok,false);
  }
  assert.deepEqual(s.db.loadAll(),before);
  assert.equal(s.autoSms,true);
});

for(const op of ['sync-mdb-now','activate-excel-source']){
  test(op+' resumes failed schedule cleanup on next login without reapplying roster',async t=>{
    const s=fixture(t,false);
    s.autoSms=true;
    s.block='autoSms';
    const result=await s.handlers[op](null,op==='sync-mdb-now'?{filePath:'second.mdb',enabled:false}:[{name:'new'}]);
    assert.ok(result.ok && result.warning);
    assert.equal(s.dispose.canSend(),false);
    const after=s.db.loadAll();
    assert.equal(s.db.getMeta('pendingRestoreSmsPause'),'1');
    s.block=null;
    s.mount();
    assert.deepEqual(s.db.loadAll(),after);
    assert.equal(s.db.getMeta('pendingRestoreSmsPause'),'0');
    assert.equal(s.autoSms,false);
  });
}
test('an empty Excel import keeps the source, schedule and members',async t=>{
  const s=fixture(t,false);
  const before=s.db.loadAll();
  s.autoSms=true;
  assert.equal((await s.handlers['activate-excel-source'](null,[])).ok,false);
  assert.equal(s.autoSms,true);
  assert.deepEqual(s.db.loadAll(),before);
  assert.equal(s.settings.mdbSync.filePath,'old.mdb');
});
