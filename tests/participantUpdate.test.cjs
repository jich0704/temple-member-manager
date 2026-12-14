const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const createRepository = require('../electron/services/memberRepository.cjs');
const { prepareStorage } = require('../electron/services/templeStorage.cjs');
const { key, none, prepareUpdate, createParticipantUpdate } = require('../electron/services/participantUpdate.cjs');

function directory(t, close = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'participant-update-'));
  t.after(() => {
    close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function row(id, deleted = false) {
  return {
    source: 'mdb', mdbReceiveMemberId: id, mdbReceiveId: 10, mdbMemberId: id + 100,
    mdbLocId: 14, 위치명: '시험당', 인등번호: String(id), 동참자: '가상' + id,
    최종납부월: '2027-01', mdbDeleted: deleted, mdbParticipantDeleted: deleted,
  };
}

function fixture(t) {
  const dir = directory(t, () => { inspect.close(); repo.close(); });
  const filePath = path.join(dir, 'source.mdb');
  fs.writeFileSync(filePath, 'synthetic');
  const legacy = createRepository(dir);
  legacy.replaceFromExcel([{ 동참자: '이전' }]);
  legacy.upsertMdbRows([row(1), row(2)].map(({ mdbParticipantDeleted, ...item }) => item), { fullSync: true });
  legacy.addMembers([{ source: 'excel', 동참자: '유지' }]);
  legacy.setMeta('pendingMdbDisconnect', '0');
  legacy.close();

  const db = new DatabaseSync(path.join(dir, 'members.db'));
  db.exec(`CREATE TABLE label_bindings (value TEXT);
    INSERT INTO label_bindings VALUES ('keep');
    INSERT INTO mdb_sync_logs (type) VALUES ('new');`);
  db.close();
  const status = prepareUpdate(dir);
  const repo = createRepository(dir);
  const update = createParticipantUpdate(repo, status);
  const inspect = new DatabaseSync(repo.dbPath);
  const read = rows => async (_, stage) => {
    for (const item of rows) stage([item]);
    return rows.length;
  };
  const run = (fn, current = () => true) => update.run({ filePath }, fn, current);
  const snapshot = () => ['members', 'previous_members', 'label_bindings', 'mdb_sync_logs'].map(
    table => inspect.prepare('SELECT * FROM ' + table).all());
  const before = snapshot();
  const backup = path.join(dir, 'update-backups', 'mdb-participant-v1');
  return { dir, repo, inspect, update, run, read, filePath, before, snapshot, backup };
}

test('one-time correction preserves manual rows, other fields, previous roster, history and labels', async t => {
  const f = fixture(t);
  const original = fs.readFileSync(path.join(f.backup, 'members.db'));
  await f.run(f.read([{ ...row(1), 동참자: '정상수정', 최종납부월: '2027-11' }, row(2, true), row(3)]));
  const after = f.snapshot();
  const target = f.before[0].find(item => item.source_key === 'mdb:receive-member:2');
  assert.equal(f.update.status().state, 'done');
  assert.equal(f.update.status().corrected, 1);
  assert.deepEqual(after[0], f.before[0].filter(item => item.id !== target.id));
  assert.deepEqual(after.slice(1, 3), f.before.slice(1, 3));
  assert.deepEqual(after[3].slice(0, 1), f.before[3]);
  assert.equal(after[3][1].type, 'delete');
  assert.deepEqual(f.inspect.prepare('SELECT * FROM corrected_participants_v1').get(), target);
  const again = createParticipantUpdate(f.repo, prepareUpdate(f.dir));
  assert.equal(again.pending(), false);
  assert.equal(again.status().corrected, 1);
  assert.deepEqual(fs.readFileSync(path.join(f.backup, 'members.db')), original);
});

test('prior archives cannot remove an active row with a reused ID or cause repeat logs', async t => {
  const f = fixture(t);
  f.inspect.exec(`CREATE TABLE corrected_participants_v1 AS SELECT * FROM members WHERE source_key='mdb:receive-member:1'`);
  const prior = f.inspect.prepare('SELECT * FROM corrected_participants_v1').get();
  await f.run(f.read([row(1), row(2, true)]));
  assert.equal(f.update.status().corrected, 1);
  const after = f.snapshot();
  assert.deepEqual(after[0].find(r => r.id === prior.id), prior);
  assert.equal(after[3].length, f.before[3].length + 1);
  assert.equal(after[3].at(-1).source_key, 'mdb:receive-member:2');
  assert.equal(f.inspect.prepare('SELECT COUNT(*) n FROM corrected_participants_v1').get().n, 2);
});

test('a match elsewhere does not identify a deletion candidate with only numeric IDs', async t => {
  const f = fixture(t);
  const blank = { ...row(2), 동참자: '', 위치명: '', 인등번호: '' };
  f.repo.upsertMdbRows([blank]);
  const before = f.snapshot();
  await f.run(f.read([row(1), { ...blank, mdbDeleted: true, mdbParticipantDeleted: true }]));
  assert.equal(f.update.status().state, 'waiting');
  assert.deepEqual(f.snapshot(), before);
});

test('missing, partial, corrupt or mismatched evidence must preserve every row and allow retry', async t => {
  const f = fixture(t);
  const archived = row(2, true);
  for (const bad of [
    [], [row(1)], [row(1), archived, archived], [row(1, true), archived],
    [row(1), { ...archived, mdbReceiveId: 77 }], [row(1), { ...archived, mdbMemberId: 88 }],
    [row(1), { ...archived, 동참자: '다른사람' }], [row(1), { ...archived, 인등번호: '99' }],
    [row(1), { ...archived, mdbParticipantDeleted: undefined }],
    [1, 2].map(id => ({ ...row(id), 위치명: '다른 사찰', 동참자: '동명이인' + id })),
  ]) {
    await f.run(f.read(bad));
    assert.equal(f.update.status().state, 'waiting');
    assert.deepEqual(f.snapshot(), f.before);
    assert.equal(f.repo.getMeta(key), 'pending');
  }
  const good = f.read([row(1), archived]);
  await f.run(async (...args) => (await good(...args)) + 1);
  assert.deepEqual(f.snapshot(), f.before);
  await f.run(async (...args) => { await good(...args); throw Error('failed page'); });
  assert.deepEqual(f.snapshot(), f.before);
  await f.run(async (...args) => { fs.appendFileSync(f.filePath, 'changed'); return good(...args); });
  assert.deepEqual(f.snapshot(), f.before);
  await f.run(good);
  assert.equal(f.update.status().corrected, 1);
});

test('a change elsewhere in the session, logout, or damaged backup stops the correction', async t => {
  const f = fixture(t);
  const read = f.read([row(1), row(2, true)]);
  await f.run(async (...args) => { f.inspect.exec("UPDATE sync_meta SET value=value || 'changed' WHERE key='paymentMonthIndexV2'"); return read(...args); });
  assert.equal(f.update.status().state, 'waiting');
  assert.deepEqual(f.snapshot(), f.before);
  await f.run(read, () => false);
  assert.deepEqual(f.snapshot(), f.before);
  fs.appendFileSync(path.join(f.backup, 'members.db'), 'corrupt');
  await f.run(read);
  assert.equal(f.update.status().state, 'waiting');
  assert.deepEqual(f.snapshot(), f.before);
  assert.equal(f.update.status().backup, false);
  const reopened = createParticipantUpdate(f.repo, prepareUpdate(f.dir));
  await reopened.run({ filePath: f.filePath }, read, () => true);
  assert.equal(reopened.status().state, 'waiting');
  assert.equal(reopened.status().backup, false);
  assert.throws(() => reopened.beforeChange(), /백업/);
  assert.deepEqual(f.snapshot(), f.before);
});

test('replacing an unchecked MDB with Excel and restoring it reinstates the check even after login', async t => {
  const f = fixture(t);
  await f.run(f.read([]));
  assert.equal(f.update.pending(), true);
  f.update.beforeChange();
  f.repo.replaceFromExcel([{ 동참자: '대체' }]);
  f.update.replaced();
  assert.equal(f.update.pending(), false);
  f.repo.restorePreviousMembers(f.repo.getRestorePreview().token);
  f.update.replaced(true);
  assert.equal(f.update.status().state, 'waiting');
  assert.equal(f.repo.getMeta(key), 'pending');
  assert.deepEqual(f.snapshot()[0], f.before[0]);
  const reopened = createParticipantUpdate(f.repo, prepareUpdate(f.dir));
  await reopened.run({ filePath: '' }, f.read([]), () => true);
  assert.equal(reopened.pending(), true);
  assert.equal(reopened.status().needsConnection, true);
  f.repo.restorePreviousMembers(f.repo.getRestorePreview().token);
  reopened.replaced(true);
  assert.equal(reopened.pending(), false);
  assert.equal(f.repo.loadAll()[0].동참자, '대체');
});

test('restore uses the saved MDB check flag, retains unmarked legacy holds, and verifies the backup before commit', async t => {
  const f = fixture(t);
  await f.run(f.read([]));
  f.repo.upsertMdbRows([row(3)], { fullSync: true });
  f.update.replaced();
  const checked = f.snapshot();
  const restore = () => {
    f.repo.restorePreviousMembers(f.repo.getRestorePreview().token, f.update.verifyRestoreBackup);
    f.update.replaced(true);
  };
  const moved = f.backup + '-moved';
  fs.renameSync(f.backup, moved);
  assert.throws(restore, /백업/);
  assert.equal(f.update.pending(), false);
  assert.deepEqual(f.snapshot(), checked);
  fs.renameSync(moved, f.backup);
  f.inspect.exec("DELETE FROM sync_meta WHERE key='previousMdbUnverifiedV1'");
  restore();
  assert.equal(f.update.pending(), true);
  assert.deepEqual(f.snapshot()[0], f.before[0]);
  restore();
  assert.equal(f.update.pending(), false);
  assert.deepEqual(f.snapshot(), checked);
  restore();
  assert.equal(f.update.pending(), true);
});

test('a failure writing completion rolls back the archive, roster and deletion log together', async t => {
  const f = fixture(t);
  f.inspect.exec(`CREATE TRIGGER fail_mark BEFORE UPDATE ON sync_meta WHEN NEW.key='${key}'
    BEGIN SELECT RAISE(ABORT,'test write failure'); END`);
  await f.run(f.read([row(1), row(2, true)]));
  assert.deepEqual(f.snapshot(), f.before);
  assert.equal(f.repo.getMeta(key), 'pending');
  assert.equal(f.inspect.prepare("SELECT 1 FROM sqlite_schema WHERE name='corrected_participants_v1'").get(), undefined);
  f.inspect.exec('DROP TRIGGER fail_mark');
  assert.equal(prepareUpdate(f.dir).state, 'checking');
  await f.run(f.read([row(1), row(2, true)]));
  assert.equal(f.update.status().corrected, 1);
});

test('deleted parents are never silently removed or cleared for texting, including old schemas', async t => {
  for (const flag of [false, null]) {
    const f = fixture(t);
    await f.run(f.read([{ ...row(1), mdbParticipantDeleted: flag }, { ...row(2, true), mdbParticipantDeleted: flag }]));
    assert.equal(f.update.status().state, 'waiting');
    assert.match(f.update.status().message, /접수 또는 회원/);
    assert.deepEqual(f.snapshot(), f.before);
    await f.run(f.read([1, 2].map(id => ({ ...row(id), mdbParticipantDeleted: flag }))));
    assert.equal(f.update.status().state, 'done');
    assert.equal(f.update.status().corrected, 0);
    assert.deepEqual(f.snapshot(), f.before);
  }
});

test('new profiles skip update work, and legacy copies are backed up before initialization', t => {
  const root = directory(t);
  const initialize = (cwd, fromJson, importing) => {
    const repo = createRepository(cwd);
    if (importing) {
      assert.equal(fromJson, true);
      const file = path.join(cwd, 'update-backups', 'mdb-participant-v1', 'members.json');
      assert.equal(JSON.parse(fs.readFileSync(file)).autoSmsConfig.enabled, true);
      fs.writeFileSync(path.join(cwd, 'members.json'), '{}');
    }
    repo.setMeta(key, importing ? 'pending' : JSON.stringify(none));
    repo.close();
  };
  const fresh = prepareStorage(root, 'new', false, 'empty', initialize);
  assert.equal(prepareUpdate(fresh).state, 'none');
  assert.equal(fs.existsSync(path.join(fresh, 'update-backups')), false);
  fs.writeFileSync(path.join(root, 'members.json'), '{"autoSmsConfig":{"enabled":true}}');
  const copied = prepareStorage(root, 'legacy', false, 'copy', initialize);
  assert.equal(prepareUpdate(copied).state, 'checking');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'members.json'))).autoSmsConfig.enabled, true);
});

test('a corrupt WAL is rejected before opening the copy of legacy members.db', t => {
  const root = directory(t);
  createRepository(root).close();
  const wal = path.join(root, 'members.db-wal');
  fs.writeFileSync(wal, 'truncated');
  assert.throws(() => prepareStorage(root, 'legacy', false, 'copy', () => assert.fail('must not initialize')), /백업/);
  assert.equal(fs.readFileSync(wal, 'utf8'), 'truncated');
});
