const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');
const createMemberRepository = require('../electron/services/memberRepository.cjs');
const setupLabelService = require('../electron/services/labelService.cjs');

const first = { 위치명: '대웅전', 인등번호: '001', 동참자: '가온', 최종납부월: '2027-12', 대주: '대주명', phone: '01000001111' };
const second = { ...first, 위치명: '관음전', 동참자: '나래' };
const device = '00.00.10.02';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'temple-label-test-'));
  const repo = createMemberRepository(dir);
  const audit = new DatabaseSync(repo.dbPath);
  const handlers = {};
  const ipc = { handle: (channel, fn) => { handlers[channel] = fn; } };
  let enabled = true;
  let dispose;
  function restart() {
    dispose?.();
    dispose = setupLabelService(ipc, repo, () => enabled);
  }
  restart();
  t.after(() => {
    dispose();
    audit.close();
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    repo, audit, restart, enabled: value => { enabled = value; },
    page: (ids = repo.loadAll().map(r => r.index).reverse()) => handlers['get-labels-page-state'](null, ids),
    list: () => handlers['list-label-bindings'](),
    save: (item, deviceId = device) => handlers['save-label-binding'](null, { token: item.token, deviceId }),
    unlink: item => handlers['unlink-label-binding'](null, { token: item.token }),
  };
}

test('labels: reads leave durable schema untouched, saving and unlinking preserve current and previous rows', t => {
  const f = fixture(t);
  f.repo.replaceFromExcel([second]);
  f.repo.replaceFromExcel([first]);
  const before = () => ['members', 'previous_members', 'sync_meta', 'mdb_sync_logs']
    .map(table => [f.audit.prepare('PRAGMA table_info(' + table + ')').all(),
      f.audit.prepare('SELECT * FROM ' + table).all()]);
  const original = before();
  const [a] = f.page();
  assert.equal(a.name, first.동참자);
  assert.equal(a.lamp, '001');
  assert.equal(a.deviceId, null);
  assert.equal(a.issue, null);
  assert.equal(JSON.stringify(a).includes(first.phone), false);
  assert.equal(JSON.stringify(a).includes(first.대주), false);
  assert.deepEqual(f.list(), []);
  assert.equal(f.audit.prepare("SELECT 1 FROM sqlite_schema WHERE name='label_bindings'").get(), undefined);
  const saved = f.save(a, '  ' + device + ' ');
  assert.deepEqual(f.list(), [saved]);
  assert.equal(saved.deviceId, device);
  assert.equal(saved.changed, false);
  const persisted = f.audit.prepare('SELECT * FROM label_bindings').get();
  assert.equal(JSON.stringify(persisted).includes(first.동참자), false);
  f.restart();
  const [reopened] = f.list();
  assert.equal(reopened.deviceId, device);
  assert.notEqual(reopened.token, saved.token);
  assert.throws(() => f.unlink(saved), /변경/);
  const updated = f.save(reopened, '01');
  assert.equal(updated.deviceId, '01');
  assert.equal(f.unlink(updated), true);
  assert.deepEqual(f.list(), []);
  assert.deepEqual(before(), original);
});

test('labels: separate halls, padded numbers, uniqueness and failed changes do not disturb existing assignments', t => {
  const f = fixture(t);
  f.repo.replaceFromExcel([first, second, { ...first, 위치명: '', 인등위치: '대웅전', 인등번호: 1 }]);
  const [a, b, c] = f.page();
  f.save(a);
  assert.throws(() => f.save(b), /다른 자리/);
  f.save(b, '02');
  f.save(c, '03');
  assert.equal(c.lamp, '1');
  assert.deepEqual(f.page().map(item => item.deviceId), [device, '02', '03']);
  const [previous] = f.page();
  assert.throws(() => f.save(previous, '02'), /다른 자리/);
  assert.equal(f.page()[0].deviceId, device);
  const next = f.save(previous, '04');
  assert.throws(() => f.save(previous, '06'), /변경/);
  assert.throws(() => f.unlink(previous), /변경/);
  f.unlink(next);
  assert.equal(f.list().length, 2);
  assert.equal(f.page()[0].deviceId, null);
});

test('labels: full roster beats paginated search, including trimmed duplicates and identical names', t => {
  const f = fixture(t);
  f.repo.replaceFromExcel([first, ...Array.from({ length: 170 }, (_, i) => ({ ...second, 인등번호: String(i+1) }))]);
  const [initial] = f.page([1]);
  f.repo.addMembers([{ ...first, 인등번호: ' 001\u3000', 위치명: ' 대웅전', 동참자: '중복' }]);
  assert.throws(() => f.save(initial), /변경/);
  const [a, b] = f.page([172, 1]);
  assert.equal(a.name, '중복');
  assert.equal(b.name, first.동참자);
  assert.deepEqual(a.participants, [{ name: first.동참자, month: '2027-12' }, { name: '중복', month: '2027-12' }]);
  assert.match(b.issue, /여러 명/);
  assert.throws(() => f.save(a), /여러 명/);
  f.repo.replaceFromExcel([first, first]);
  assert.ok(f.page().every(item => item.issue));
  assert.deepEqual(f.page([1, 4]), []);
  assert.equal(f.page([]).length, 0);
});

test('labels: explicit participant and valid lamp required, legacy MDB receipt values blocked', t => {
  const f = fixture(t);
  f.repo.replaceFromExcel([
    { ...first, 동참자: '', name: first.대주 },
    { ...first, 위치명: '미지정' }, { ...first, 위치명: '' },
    { ...first, 인등번호: '0' }, { ...first, 인등번호: '-' },
    { ...first, 인등번호: undefined }, { ...second, 인등번호: null },
  ]);
  for (const item of f.page()) {
    assert.ok(item.issue);
    assert.equal(item.participants.length, 1);
    assert.throws(() => f.save(item));
  }
  assert.equal(f.page()[0].name, '');
  f.repo.upsertMdbRows([
    { ...first, 인등번호: '10', mdbReceiveMemberId: 10 },
    { ...first, 인등번호: '11', mdbReceiveMemberId: 11, mdbHasLampNumber: false },
    { ...first, 인등번호: '12', mdbReceiveMemberId: 12, mdbHasLampNumber: true },
  ], { fullSync: true });
  const [legacy, empty, real] = f.page();
  assert.match(legacy.issue, /MDB/);
  assert.match(empty.issue, /MDB/);
  assert.equal(f.save(real).lamp, '12');
});

test('labels: reassignment, MDB refresh, roster restore and orphaned rows keep the binding, require revalidation', t => {
  const f = fixture(t);
  f.repo.replaceFromExcel([first]);
  const a = f.save(f.page()[0]);
  f.repo.upsertMdbRows([{ ...first, 동참자: '변경', mdbReceiveMemberId: 88, mdbHasLampNumber: true }], { fullSync: true });
  const [changed] = f.list();
  assert.equal(changed.name, '변경');
  assert.equal(changed.deviceId, a.deviceId);
  assert.equal(changed.changed, true);
  assert.throws(() => f.unlink(a), /변경/);
  const confirmed = f.save(changed);
  assert.equal(confirmed.changed, false);
  const preview = f.repo.getRestorePreview();
  assert.equal(f.page()[0].deviceId, device);
  f.repo.restorePreviousMembers(preview.token);
  const [restored] = f.list();
  assert.equal(restored.name, first.동참자);
  assert.equal(restored.changed, true);
  assert.throws(() => f.save(confirmed), /변경/);
  f.repo.addMembers([{ ...first, 동참자: '다른 사람' }]);
  const [duplicate] = f.list();
  assert.equal(duplicate.memberId, null);
  assert.match(duplicate.issue, /여러 명/);
  assert.throws(() => f.save(duplicate), /여러 명/);
  f.repo.deleteMembers(f.repo.loadAll());
  const [orphan] = f.list();
  assert.equal(orphan.memberId, null);
  assert.equal(orphan.name, '');
  assert.equal(orphan.deviceId, device);
  assert.ok(orphan.issue);
  assert.throws(() => f.unlink(duplicate), /변경/);
  assert.throws(() => f.save(orphan), /없습니다/);
  f.repo.replaceFromExcel([first]);
  assert.throws(() => f.unlink(orphan), /변경/);
  f.repo.clearMdbMembers();
  assert.equal(f.unlink(f.list()[0]), true);
  assert.equal(f.list().length, 0);
});

test('labels: original labels remain intact after a failed transaction, disabled session or invalid input', t => {
  const f = fixture(t);
  f.repo.replaceFromExcel([first]);
  const [a] = f.page();
  for (const invalid of ['', '  ', '00 01', 'A\0B', 1, '1'.repeat(129), {}, null]) {
    assert.throws(() => f.save(a, invalid), /라벨 ID/);
  }
  for (const ids of [null, '1', [0], [1.2], [-1], Array(1001).fill(2)]) {
    assert.throws(() => f.page(ids));
  }
  f.enabled(false);
  assert.throws(() => f.save(a), /동기화/);
  f.enabled(true);
  assert.throws(() => f.save({ token: 'bad' }), /변경/);
  const saved = f.save(a);
  f.enabled(false);
  assert.throws(() => f.unlink(saved), /동기화/);
  f.enabled(true);
  f.audit.exec("CREATE TRIGGER reject_label AFTER UPDATE ON label_bindings BEGIN SELECT RAISE(ABORT,'blocked'); END;");
  assert.throws(() => f.save(saved, 'new'));
  assert.equal(f.list()[0].deviceId, device);
  assert.equal(f.repo.loadAll()[0].동참자, first.동참자);
});

test('labels: same device ID and seat are isolated by temple and preview tokens cannot cross sessions', t => {
  const a = fixture(t), b = fixture(t);
  a.repo.replaceFromExcel([first]);
  b.repo.replaceFromExcel([first]);
  const [preview] = a.page();
  assert.throws(() => b.save(preview), /변경/);
  a.save(preview);
  assert.deepEqual(b.list(), []);
  b.save(b.page()[0]);
  a.unlink(a.list()[0]);
  assert.equal(b.list()[0].deviceId, device);
});

test('labels: format-only zeros never change the member record or merge different seats', t => {
  const f = fixture(t);
  const padded = { ...first, 인등번호: 7, excelLampDisplay: '007' };
  const raw = { ...first, 인등번호: 7 };
  const suspect = { ...first, 인등번호: '201', '인등번호 확인 필요': 'MDB 원본 확인' };
  f.repo.replaceFromExcel([padded, raw, suspect, { ...first, 인등번호: 0, excelLampDisplay: '000' }]);
  const [a, b, c, d] = f.page();
  assert.equal(f.save(a, '01').lamp, '007');
  assert.equal(f.save(b, '02').lamp, '7');
  assert.throws(() => f.save(c), /MDB/);
  assert.throws(() => f.save(d), /인등번호/);
  assert.equal(f.repo.getMemberById(a.memberId).인등번호, 7);
  f.repo.replaceFromExcel([padded, raw, { ...first, 인등번호: '007' }]);
  assert.match(f.page()[0].issue, /여러 명/);
  assert.equal(f.page()[1].deviceId, '02');
});

test('labels: old previews cannot be replayed after unlink or full replacement and restore', t => {
  const f = fixture(t);
  f.repo.replaceFromExcel([first]);
  const [original] = f.page();
  f.unlink(f.save(original));
  assert.throws(() => f.save(original), /변경/);
  const saved = f.save(f.page()[0]);
  f.repo.replaceFromExcel([second]);
  f.repo.restorePreviousMembers(f.repo.getRestorePreview().token);
  assert.throws(() => f.unlink(saved), /변경/);
  assert.equal(f.list()[0].deviceId, device);
});

test('labels: incremental MDB reassignment invalidates an open editor and never follows the old applicant', t => {
  const f = fixture(t);
  const firstMdb = { ...first, mdbReceiveMemberId: 21, mdbHasLampNumber: true };
  const secondMdb = { ...second, mdbReceiveMemberId: 22, mdbHasLampNumber: true };
  f.repo.upsertMdbRows([firstMdb, secondMdb], { fullSync: true });
  const initial = f.save(f.page()[0]);
  f.repo.beginMdbDelta();
  f.repo.stageMdbDelta([
    { ...firstMdb, 인등번호: '002' },
    { ...secondMdb, 위치명: '대웅전' },
  ]);
  f.repo.commitMdbDelta(false);
  assert.throws(() => f.save(initial, 'changed'), /변경/);
  const [moved, next] = f.page();
  assert.equal(moved.deviceId, null);
  assert.equal(next.deviceId, device);
  assert.equal(next.changed, true);
  assert.equal(next.name, second.동참자);
  assert.equal(f.list().length, 1);
});

test('label result identity survives unrelated edits while the original editor is rejected', t=>{
  const f=fixture(t);
  f.repo.replaceFromExcel([first]);
  const saved=f.save(f.page()[0]);
  assert.ok(saved.statusKey);
  f.repo.addMembers([second],'append');
  const current=f.list()[0];
  assert.equal(saved.statusKey,current.statusKey);
  assert.notEqual(saved.token,current.token);
  assert.throws(()=>f.unlink(saved));
  const rebound=f.save(current,'00.00.10.04');
  assert.notEqual(rebound.statusKey,current.statusKey);
});
