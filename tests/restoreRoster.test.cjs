const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const createRepository = require('../electron/services/memberRepository.cjs');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roster-restore-'));
  let repo = createRepository(dir);
  const sql = new DatabaseSync(repo.dbPath);
  t.after(() => {
    sql.close();
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    repo, sql,
    rows: (table = 'members') => sql.prepare('SELECT * FROM ' + table + ' ORDER BY id').all(),
    reopen() {
      repo.close();
      repo = createRepository(dir);
      return repo;
    },
  };
}

function seed(repo) {
  repo.upsertMdbRows([
    { name: '보관1', phone: '01000000000', mdbReceiveMemberId: 101, 최종납부월: 202402, 인등번호: '01', DM: '미동의' },
    { name: '보관2', mdbReceiveMemberId: 102, 특이사항: '추가 열' },
  ]);
  repo.replaceFromExcel([{ name: '현재', 신도번호: 301, 납부만료월: '2024/3', 기타: ' test ' }]);
}

test('restore and undo exchange entire raw rosters, retaining IDs, logs and metadata across restart', t => {
  const { repo, sql, rows, reopen } = fixture(t);
  seed(repo);
  repo.setMeta('templeOwnerV1', 'temple-A');
  repo.setMeta('pendingMdbDisconnect', '0');
  const active = rows();
  const saved = rows('previous_members');
  const logs = rows('mdb_sync_logs');
  const indexes = () => sql.prepare("SELECT name FROM pragma_index_list('members') ORDER BY name").all();
  const beforeIndexes = indexes();
  const peek = repo.getRestorePreview();
  assert.deepEqual(peek.current, { count: 1, source: 'excel', names: ['현재'] });
  assert.deepEqual(peek.previous.names, ['보관1', '보관2']);
  assert.equal(peek.previous.source, 'mdb');
  assert.equal(peek.previous.count, 2);
  assert.ok(Number.isFinite(Date.parse(peek.previous.savedAt)));
  assert.ok(!JSON.stringify(peek).includes('01000000000'));
  assert.deepEqual(repo.restorePreviousMembers(peek.token), { count: 2 });
  assert.throws(() => repo.restorePreviousMembers(peek.token));
  assert.deepEqual(rows(), saved);
  assert.deepEqual(rows('previous_members'), active);
  assert.equal(repo.getMemberById(saved[0].id).DM, '미동의');
  assert.deepEqual(indexes(), beforeIndexes);
  const db = reopen();
  assert.equal(db.getMeta('templeOwnerV1'), 'temple-A');
  assert.equal(db.getMeta('pendingMdbConfig'), '');
  assert.equal(db.getMeta('pendingMdbDisconnect'), '1');
  assert.equal(db.getMeta('pendingRestoreSmsPause'), '1');
  assert.equal(db.getLocationStats().전체.expired, 1);
  const undo = db.getRestorePreview();
  assert.equal(undo.current.count, 2);
  assert.equal(undo.previous.source, 'excel');
  assert.deepEqual(db.restorePreviousMembers(undo.token), { count: 1 });
  assert.deepEqual(rows(), active);
  assert.deepEqual(rows('previous_members'), saved);
  assert.deepEqual(rows('mdb_sync_logs'), logs);
  assert.deepEqual(indexes(), beforeIndexes);
  assert.equal(sql.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  db.addMembers([{ name: '추가' }]);
  assert.ok(db.getLastIndex() > active[0].id);
});

test('legacy snapshot without metadata can be restored into an empty list without erasing its backup', t => {
  const { repo, sql, rows } = fixture(t);
  repo.addMembers([{ name: '확인용', source: 'legacy' }, { name: '엑셀' }]);
  const original = rows();
  sql.exec('CREATE TABLE previous_members AS SELECT * FROM members; DELETE FROM members');
  const peek = repo.getRestorePreview();
  assert.equal(peek.current.count, 0);
  assert.equal(peek.previous.savedAt, null);
  assert.equal(peek.previous.source, 'mixed');
  assert.deepEqual(repo.restorePreviousMembers(peek.token), { count: 2 });
  assert.deepEqual(rows(), original);
  assert.deepEqual(rows('previous_members'), original);
  assert.equal(repo.getRestorePreview().token, null);
  assert.equal(repo.getRestorePreview().previous.count, 2);
  assert.throws(() => repo.restorePreviousMembers(null));
  repo.deleteMembers([original[0].id]);
  assert.ok(repo.getRestorePreview().token);
});

test('missing or empty snapshots cannot erase a populated list', t => {
  const { repo, sql, rows } = fixture(t);
  repo.replaceFromExcel([{ name: '회원' }]);
  const before = rows();
  for (let i = 0; i < 2; i++) {
    if (i) sql.exec('CREATE TABLE previous_members AS SELECT * FROM members WHERE 0');
    const peek = repo.getRestorePreview();
    assert.equal(peek.token, null);
    assert.equal(peek.previous, null);
    assert.throws(() => repo.restorePreviousMembers(peek.token));
    assert.deepEqual(rows(), before);
  }
});

test('restore tokens are bound to the repository and account that issued them', t => {
  const a = fixture(t);
  const b = fixture(t);
  seed(a.repo);
  seed(b.repo);
  const active = b.rows();
  const token = a.repo.getRestorePreview().token;
  b.repo.getRestorePreview();
  assert.throws(() => b.repo.restorePreviousMembers(token), /다시 확인/);
  assert.deepEqual(b.rows(), active);
  const restarted = a.reopen();
  restarted.getRestorePreview();
  assert.throws(() => restarted.restorePreviousMembers(token), /다시 확인/);
});

test('same-count edits in the same connection or another connection invalidate a pending restore', t => {
  const { repo, sql, rows } = fixture(t);
  seed(repo);
  for (const change of [
    () => repo.addMembers([{ name: '새 이름', 신도번호: 301 }]),
    () => sql.exec("UPDATE members SET phone = 'new'"),
    () => sql.exec("UPDATE previous_members SET name = 'new'"),
    () => repo.replaceFromExcel([{ name: '새 파일', 신도번호: 301 }]),
  ]) {
    const { token } = repo.getRestorePreview();
    change();
    const active = rows();
    const saved = rows('previous_members');
    assert.throws(() => repo.restorePreviousMembers(token), /다시 확인/);
    assert.deepEqual(rows(), active);
    assert.deepEqual(rows('previous_members'), saved);
  }
});

test('invalid JSON, duplicate IDs, truncated backups or incompatible columns are refused', t => {
  for (const change of [
    "UPDATE previous_members SET data_json = '{'",
    "UPDATE previous_members SET data_json = '[]'",
    'UPDATE previous_members SET id = 1',
    'UPDATE previous_members SET source_key = 1',
    'DELETE FROM previous_members WHERE id = 1',
    'ALTER TABLE previous_members RENAME COLUMN phone TO invalid_phone',
  ]) {
    const { repo, sql, rows } = fixture(t);
    seed(repo);
    const active = rows();
    sql.exec(change);
    assert.throws(() => repo.getRestorePreview(), /직전 명단/);
    assert.deepEqual(rows(), active);
  }
});

test('a failure writing the final safety flag rolls back both rosters and all settings markers', t => {
  const { repo, sql, rows } = fixture(t);
  seed(repo);
  repo.setMeta('pendingMdbDisconnect', '0');
  const active = rows();
  const saved = rows('previous_members');
  const meta = () => sql.prepare('SELECT * FROM sync_meta ORDER BY key').all();
  const before = meta();
  sql.exec(`
    CREATE TRIGGER fail_restore BEFORE INSERT ON sync_meta WHEN NEW.key = 'pendingRestoreSmsPause'
    BEGIN SELECT RAISE(ABORT, 'forced rollback'); END;
  `);
  const peek = repo.getRestorePreview();
  assert.throws(() => repo.restorePreviousMembers(peek.token), /명단 복원/);
  assert.deepEqual(rows(), active);
  assert.deepEqual(rows('previous_members'), saved);
  assert.deepEqual(meta(), before);
  assert.equal(sql.prepare("SELECT name FROM sqlite_schema WHERE name='roster_restore_source'").get(), undefined);
  sql.exec('DROP TRIGGER fail_restore');
  repo.restorePreviousMembers(repo.getRestorePreview().token);
  assert.deepEqual(rows(), saved);
});

test('a wrong value written during restore aborts the swap even when both counts match', t => {
  const { repo, sql, rows } = fixture(t);
  seed(repo);
  const active = rows();
  const previous = rows('previous_members');
  sql.exec(`
    CREATE TRIGGER change_phone AFTER INSERT ON members
    BEGIN UPDATE members SET phone = 'incorrect' WHERE id = NEW.id; END;
  `);
  assert.throws(() => repo.restorePreviousMembers(repo.getRestorePreview().token), /복원 결과/);
  assert.deepEqual(rows(), active);
  assert.deepEqual(rows('previous_members'), previous);
});
