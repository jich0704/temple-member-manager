const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const createMemberRepository = require('../electron/services/memberRepository.cjs');
const setupMemberService = require('../electron/services/memberService.cjs');

function fixture(t, beforeChange) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'member-selection-'));
  const db = createMemberRepository(dir);
  t.after(() => {
    db.close();
    for (const name of ['members.db', 'members.db-shm', 'members.db-wal']) {
      fs.rmSync(path.join(dir, name), { force: true });
    }
    fs.rmdirSync(dir);
  });
  const handlers = {};
  const { validateTargets } = setupMemberService({ handle: (name, fn) => { handlers[name] = fn; } }, db, beforeChange);
  const original = { mdbReceiveMemberId: 10, phone: '000', 동참자: 'A', 납부만료월: '2030/03', 메모: 'a' };
  db.upsertMdbRows([original, { mdbReceiveMemberId: 20, phone: '001', 동참자: 'B' }]);
  const selected = [1, 2].map(page => ({
    ...db.getMembersPage({ page, limit: 1 }).members[0],
    최근발송일: '-',
  }));
  return { db, handlers, original, selected, validateTargets };
}

test('a blocked deletion is reported even if sync ends immediately, and retry revalidates', t => {
  let busy = true;
  const { handlers, selected, db } = fixture(t, () => {
    if (busy) throw Error('동기화 중');
  });
  const result = handlers['delete-members'](null, selected);
  busy = false;
  assert.deepEqual(result, { blocked: true, message: '동기화 중' });
  assert.equal(db.count(), 2);
  assert.throws(() => handlers['delete-members'](null, [{ ...selected[0], phone: '111' }]), /변경/);
  handlers['delete-members'](null, selected);
  assert.equal(db.count(), 0);
});

test('paged delete returns only a count and legacy delete still returns the roster', t => {
  const { handlers, selected, db } = fixture(t);
  const load = db.loadAll;
  db.loadAll = () => { throw Error('unexpected full read'); };
  const result = handlers['delete-members'](null, [selected[0]], { summaryOnly: true });
  assert.deepEqual(result, { blocked: false, deleted: 1 });
  assert.equal(db.count(), 1);
  db.loadAll = load;
  assert.deepEqual(handlers['delete-members'](null, [selected[1]]), []);
});

test('multi-page snapshots ignore only the local SMS history display field', (t) => {
  const { validateTargets, selected, db, handlers } = fixture(t);
  assert.doesNotThrow(() => validateTargets(selected));
  assert.throws(() => validateTargets([selected[0], selected[0]]), /다시 선택/);
  assert.throws(() => validateTargets([{ ...selected[0], phone: '111' }]), /변경/);
  handlers['delete-members'](null, selected);
  assert.equal(db.count(), 0);
});

test('MDB changes while composing a message prevent stale sends and bulk deletion', (t) => {
  const { validateTargets, selected, db, handlers, original } = fixture(t);
  for (const change of [{ phone: '111' }, { 메모: 'b' }, { DM: '미동의' }]) {
    db.upsertMdbRows([{ ...original, ...change }]);
    assert.throws(() => validateTargets(selected), /변경/);
    assert.throws(() => handlers['delete-members'](null, selected), /변경/);
    assert.equal(db.count(), 2);
  }
  db.upsertMdbRows([{ ...original, mdbDeleted: true }]);
  assert.throws(() => validateTargets(selected), /삭제/);
  assert.throws(() => handlers['delete-members'](null, selected), /삭제/);
  assert.equal(db.count(), 1);
});

test('a rejected selection cannot delete a reimported MDB row until reselected', t => {
  let syncing = true;
  const { db, handlers, original, selected } = fixture(t, () => {
    if (syncing) throw Error('동기화 중');
  });
  const remove = rows => handlers['delete-members'](null, rows, { summaryOnly: true });
  const previous = selected.find(row => row.mdbReceiveMemberId === original.mdbReceiveMemberId);
  assert.ok(previous);
  db.beginMdbFullSync('repeat');
  db.stageMdbRows('repeat', [original]);
  assert.equal(remove([previous]).blocked, true);
  db.commitMdbFullSync('repeat');
  syncing = false;
  assert.throws(() => remove([previous]), /변경|삭제/);
  assert.equal(db.count(), 1);
  assert.deepEqual(remove(db.getMembersPage({ limit: 1 }).members), { blocked: false, deleted: 1 });
  assert.equal(db.count(), 0);
});

test('old row IDs and snapshots cannot act on a replaced Excel list', (t) => {
  const { validateTargets, selected, db, handlers } = fixture(t);
  db.replaceFromExcel([{ name: 'New' }]);
  assert.throws(() => validateTargets(selected), /삭제/);
  assert.throws(() => handlers['delete-members'](null, selected.map(row => row.index)), /다시 선택/);
  assert.throws(() => handlers['add-members'](null, { mode: 'overwrite', data: [] }), /엑셀/);
  assert.deepEqual(db.loadAll().map(row => row.name), ['New']);
});
