const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const createRepository = require('../electron/services/memberRepository.cjs');
const setupLabels = require('../electron/services/labelService.cjs');

const member = {
  위치명: '대웅전', 인등번호: '007', 동참자: '가온', 최종납부월: '2030-01',
  mdbReceiveMemberId: 1, mdbReceiveId: 11, mdbHasLampNumber: true,
};

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'label-cache-test-'));
  const repo = createRepository(dir);
  const external = new DatabaseSync(repo.dbPath);
  const handlers = {};
  const dispose = setupLabels({ handle: (key, fn) => { handlers[key] = fn; } }, repo, () => true);
  t.after(() => {
    dispose();
    external.close();
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // 동작 시간을 단언하는 대신 이 테스트 프로세스에서 전체 재색인 횟수를 직접 센다.
  const prepare = DatabaseSync.prototype.prepare;
  let builds = 0;
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql, ...args) {
    if (sql.includes('INSERT INTO temp.label_seats')) builds++;
    return prepare.call(this, sql, ...args);
  });
  return {
    repo, external, builds: () => builds,
    page: id => handlers['get-labels-page-state'](null, [id])[0],
    list: () => handlers['list-label-bindings'](),
    save: item => handlers['save-label-binding'](null, { token: item.token, deviceId: '007.19' }),
    unlink: item => handlers['unlink-label-binding'](null, { token: item.token }),
  };
}

test('label cache: no seat scan on empty list, metadata, staging, restore preview or empty polling', t => {
  const f = fixture(t);
  f.repo.upsertMdbRows([member], { fullSync: true });
  assert.deepEqual(f.list(), []);
  assert.equal(f.builds(), 0);
  const a = f.page(1);
  const generation = f.repo.getRosterRevision().local;
  assert.equal(f.builds(), 1);
  f.repo.setMeta('test', 'a');
  f.repo.beginMdbFullSync('test');
  f.repo.stageMdbRows('test', [{ ...member, 인등번호: '008' }]);
  assert.equal(f.page(1).lamp, '007');
  f.repo.discardMdbFullSync('test');
  f.repo.beginMdbDelta();
  f.repo.stageMdbPayments([[11, 203001]]);
  assert.equal(f.repo.commitMdbDelta(true), 0);
  f.repo.discardMdbDelta();
  f.repo.getRestorePreview();
  assert.equal(f.repo.getRosterRevision().local, generation);
  const linked = f.save(a);
  assert.equal(f.page(1).deviceId, linked.deviceId);
  assert.equal(f.builds(), 1);
  assert.equal(f.unlink(linked), true);
  f.repo.replaceFromExcel([{ ...member, 인등번호: '008' }]);
  assert.deepEqual(f.list(), []);
  assert.equal(f.builds(), 1);
  assert.equal(f.page(2).lamp, '008');
  assert.equal(f.builds(), 2);
});

test('label cache: third-party seat changes block stale saves and rolled-back index rebuilds are retried', t => {
  const f = fixture(t);
  f.repo.replaceFromExcel([member, { ...member, 동참자: '나래', 인등번호: '008' }]);
  const a = f.page(1);
  const before = f.repo.getRosterRevision();
  f.external.exec("UPDATE members SET data_json=json_set(data_json,'$.인등번호','007') WHERE id=2");
  assert.notEqual(f.repo.getRosterRevision().external, before.external);
  assert.equal(f.repo.getRosterRevision().local, before.local);
  assert.throws(() => f.save(a), /변경|여러 명/);
  assert.equal(f.builds(), 2);
  assert.equal(f.page(1).participants.length, 2);
  assert.equal(f.builds(), 3);
  f.repo.deleteMembers([2]);
  const clean = f.page(1);
  assert.equal(clean.issue, null);
  const linked = f.save(clean);
  f.repo.addMembers([{ ...member, 인등번호: '007', 동참자: '다른 사람' }]);
  assert.throws(() => f.unlink(linked), /변경/);
  assert.equal(f.list()[0].participants.length, 2);
});

test('label cache: full commit, restore, real delta and rollback each follow the committed roster', t => {
  const f = fixture(t);
  f.repo.upsertMdbRows([member], { fullSync: true });
  const saved = f.save(f.page(1));
  f.repo.beginMdbFullSync('test');
  f.repo.stageMdbRows('test', [{ ...member, 인등번호: '009' }]);
  f.repo.commitMdbFullSync('test');
  assert.equal(f.list()[0].memberId, null);
  f.repo.restorePreviousMembers(f.repo.getRestorePreview().token);
  assert.equal(f.page(1).deviceId, saved.deviceId);
  const before = f.repo.getRosterRevision().local;
  f.repo.beginMdbDelta();
  f.repo.stageMdbDelta([{ ...member, mdbDeleted: true }]);
  assert.throws(() => f.repo.commitMdbDelta(false), /모든 회원/);
  assert.equal(f.repo.getRosterRevision().local, before);
  assert.equal(f.page(1).deviceId, saved.deviceId);
  f.repo.beginMdbDelta();
  f.repo.stageMdbDelta([{ ...member, 인등번호: '011' }]);
  assert.equal(f.page(1).lamp, '007');
  f.repo.commitMdbDelta(false);
  assert.equal(f.page(1).lamp, '011');
  assert.equal(f.list()[0].memberId, null);
  f.repo.beginMdbDelta();
  f.repo.stageMdbPayments([[11, 203002]]);
  assert.equal(f.repo.commitMdbDelta(true), 1);
  assert.equal(f.page(1).participants[0].month, '2030-02');
  assert.equal(f.repo.getRosterRevision().local, before + 2);
});
