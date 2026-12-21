const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');
const XLSX = require('xlsx');
const createHistory = require('../electron/services/smsHistory.cjs');
const { historyKey } = require('../electron/services/smsPolicy.cjs');
const createRepository = require('../electron/services/memberRepository.cjs');

function directory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'temple-regression-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('history import retains order, duplicate IDs and source bytes across pages, filters and clear', t => {
  const dir = directory(t);
  const legacy = path.join(dir, 'sms-history.json');
  const rows = Array.from({ length: 105 }, (_, i) => ({
    id: 'duplicate', message: String(i), success: i % 2 === 0,
    result: { groupInfo: { cost: { balance: 10 }, messages: ['detail'] } },
  }));
  const original = JSON.stringify(rows, null, 2);
  fs.writeFileSync(legacy, original);
  const open = () => createHistory({ getPath: () => dir }, item => item);
  const history = open();
  const page = history.getSmsHistory({ page: 2, limit: 10 });
  assert.equal(page.totalCount, 105);
  assert.equal(page.items[0].message, '10');
  assert.deepEqual(page.items[0].result, { cost: { balance: 10 } });
  assert.equal(new Set(page.items.map(item => item.id)).size, 10);
  assert.equal(history.getSmsHistory({ filter: 'fail' }).totalCount, 52);
  assert.equal(history.getSmsHistory({ filter: 'success', limit: 1000 }).items.length, 50);
  assert.equal(history.saveSmsHistory({ message: 'new', success: true }), true);
  assert.equal(open().getSmsHistory({}).items[0].message, 'new');
  assert.deepEqual(open().getSmsHistory().slice(1), rows);
  history.clearSmsHistory();
  assert.equal(open().getSmsHistory({}).totalCount, 0);
  assert.equal(fs.readFileSync(legacy, 'utf8'), original);
});

test('recent SMS dates exclude ambiguous, rejected and unrelated recipients', t => {
  const dir = directory(t);
  const history = createHistory({ getPath: () => dir }, item => item);
  const a = { name: 'A', phone: '010-0000-0000', memberIndex: 12 };
  const b = { name: 'B', phone: '01000000001' };
  const latest = [ { ...a, index: 12 }, { ...a, name: 'C', index: 12 }, { ...a, index: 13 }, b ];
  const record = { date: '2026-10-01', deliveryStatus: 'partial', targets: [a, b],
    successCount: 1, failedCount: 1, failedTargets: [b] };
  for (const item of [record, { ...record, date: '2026-11-01', failedTargets: [] },
    { ...record, date: '2026-12-01', deliveryStatus: 'unknown' }]) {
    assert.ok(history.saveSmsHistory(item));
  }
  assert.deepEqual(history.getSmsHistory({ latest }), [record.date, null, null, null]);
  assert.ok(history.saveSmsHistory({ date: '2026-11-02', success: true, targets: [b] }));
  assert.deepEqual(history.getSmsHistory({ latest: [{ ...b, index: 43 }] }), ['2026-11-02']);
  history.clearSmsHistory();
  assert.deepEqual(history.getSmsHistory({ latest }), [null, null, null, null]);
});

test('failed history import rolls back, notifies the app and can recover from a repaired copy', t => {
  const dir = directory(t);
  const legacy = path.join(dir, 'sms-history.json');
  fs.writeFileSync(legacy, '[null,{"id":42}]');
  let failures = 0;
  const history = createHistory({ getPath: () => dir, historyWriteFailed: () => failures++ }, item => item);
  assert.equal(history.saveSmsHistory({}), false);
  assert.equal(failures, 1);
  assert.equal(fs.readFileSync(legacy, 'utf8'), '[null,{"id":42}]');
  fs.writeFileSync(legacy, '[{"id":42}]');
  assert.deepEqual(history.getSmsHistory(), [{ id: 42 }]);
});

function loadTs(file, imports, globals = {}) {
  const filename = require.resolve(file);
  const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  vm.compileFunction(js, ['exports', 'require', ...Object.keys(globals)], { filename })(
    exports, name => imports[name], ...Object.values(globals));
  return exports;
}

class Reader {
  readAsArrayBuffer(result) { this.onload({ target: { result } }); }
}
const excel = loadTs('../src/service/excelService.ts', { xlsx: XLSX }, { FileReader: Reader });
function parse(rows) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'test');
  return excel.parseExcel(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
}

function backup(rows) {
  let bytes;
  const writer = { ...XLSX, writeFile(wb) { bytes = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }); } };
  loadTs('../src/service/excelService.ts', { xlsx: writer }).exportToExcel(rows);
  return bytes;
}

test('Excel preserves only exact zero-padded lamp IDs across skipped blank rows', async () => {
  const sheet = XLSX.utils.aoa_to_sheet([
    ['동참자', ' 인등번호 ', '신도번호'],
    ['A', 7, 7],
    [],
    ['B', 7, 7],
    ['C', 7, 7],
    ['D', ' 0007 ', 7],
    ['E', 7.25, 7],
    ['F', -7, 7],
    ['G', 7, 7],
    ['H', 0, 7],
  ]);
  sheet.B2.z = '000';
  sheet.C2.z = '000';
  sheet.B5.z = '0000';
  sheet.B7.z = '000';  // 표시값이 반올림돼도 원래 숫자를 유지한다.
  sheet.B8.z = '000;000';
  sheet.B9.z = '"01"0'; // 017은 원래 값 7과 다른 번호다.
  sheet.B10.z = '000';
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'test');
  const rows = await excel.parseExcel(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
  assert.deepEqual(rows.map(row => row.인등번호), [7, 7, 7, ' 0007 ', 7.25, -7, 7, 0]);
  assert.deepEqual(rows.map(row => row.excelLampDisplay), ['007', undefined, '0007', undefined, undefined, undefined, undefined, '000']);
  assert.ok(rows.every(row => row.신도번호 === 7));
  const original = { 위치명: '대웅전', 인등번호: 7, 신도번호: 7 };
  const padded = { ...rows[0], 위치명: '대웅전' };
  assert.equal(historyKey(padded), historyKey(original));
  assert.notEqual(historyKey(padded), historyKey({ ...original, 인등번호: '007' }));
  const bytes = backup([padded, ...rows.slice(1)]);
  const sheetOut = XLSX.read(bytes, { type: 'array', cellNF: true }).Sheets['회원목록'];
  const [head] = XLSX.utils.sheet_to_json(sheetOut, { header: 1 });
  assert.ok(!head.includes('excelLampDisplay'));
  const cell = sheetOut[XLSX.utils.encode_cell({ r: 1, c: head.indexOf('인등번호') })];
  assert.equal(cell.t, 'n');
  assert.equal(cell.v, 7);
  assert.equal(cell.z, '000');
  const restored = await excel.parseExcel(bytes);
  assert.equal(historyKey(restored[0]), historyKey(original));
  assert.deepEqual(restored.map(r => [r.인등번호, r.excelLampDisplay]), rows.map(r => [r.인등번호, r.excelLampDisplay]));
  await assert.rejects(parse([{ 이름: 'A', 인등번호: 7, ' excelLampDisplay ': '사용자 작성' }]), /excelLampDisplay/);
});

test('Excel backup carries legacy MDB lamp warnings without overwriting original numbers or notes', async () => {
  const legacy = { source: 'mdb', 동참자: 'A', 인등번호: '003', mdbReceiveMemberId: 3 };
  const rows = [
    legacy, { ...legacy, mdbHasLampNumber: false, 인등번호: 3 },
    { ...legacy, '인등번호 확인 필요': '담당자 메모' },
    { ...legacy, mdbHasLampNumber: true }, { ...legacy, 인등번호: '' }, { ...legacy, source: 'excel' },
  ];
  const restored = await excel.parseExcel(backup(rows));
  assert.deepEqual(restored.map(row => row.인등번호), rows.map(row => row.인등번호));
  assert.deepEqual(restored.map(row => row['인등번호 확인 필요']), ['MDB 원본 확인', 'MDB 원본 확인', '담당자 메모', '', '', '']);
  assert.ok(restored.every(row => !('mdbReceiveMemberId' in row) && !('mdbHasLampNumber' in row)));
  assert.equal(legacy['인등번호 확인 필요'], undefined);
  assert.equal(legacy.mdbReceiveMemberId, 3);
});

test('actual Excel parsing rejects unrelated sheets and sorts both date columns on one valid month', async t => {
  await assert.rejects(parse([{ 상품: 'A', 수량: 4 }]), /회원 명단/);
  const duplicate = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(duplicate, XLSX.utils.aoa_to_sheet([
    ['이름', 'DM', 'DM'], ['A', 'Checked', 'Unchecked'],
  ]), 'test');
  await assert.rejects(excel.parseExcel(XLSX.write(duplicate, { type: 'array', bookType: 'xlsx' })), /중복된 열/);
  const rows = await parse([
    { ' 성명 ': 'A', 납부만료월: 202501 }, { ' 성명 ': 'B', 최종납부월: '2024-02-29' },
    { ' 성명 ': 'C', 최종납부월: '2026-12-99' }, { ' 성명 ': 'D', 납부만료월: '2025/3' },
    { ' 성명 ': 'E', 최종납부월: 20250228 }, { ' 성명 ': 'F', 최종납부월: 20250229 },
  ]);
  const repo = createRepository(directory(t));
  try {
    repo.replaceFromExcel(rows);
    for (const sortKey of ['최종납부월', '납부만료월']) {
      const page = repo.getMembersPage({ sortKey, sortDir: 'asc' });
      assert.deepEqual(page.members.slice(0, 4).map(row => row.name), ['B', 'A', 'E', 'D']);
      assert.equal(page.members.find(row => row.name === 'C').최종납부월, '2026-12-99');
    }
    const stats = repo.getLocationStats().전체;
    assert.equal(stats.active + stats.expired, 4);
    assert.ok(!repo.getAutoSmsCandidates({ warningDays: 3650 }).some(row => ['C','F'].includes(row.name)));
  } finally { repo.close(); }
});

test('failed Excel replacement restores both the current list and the previous snapshot', t => {
  const repo = createRepository(directory(t));
  const reader = new DatabaseSync(repo.dbPath);
  try {
    repo.upsertMdbRows([{ name: 'A', mdbReceiveMemberId: 1 }]);
    const original = reader.prepare('SELECT * FROM members').all();
    repo.replaceFromExcel([{ name: 'B' }]);
    const previous = () => reader.prepare('SELECT * FROM previous_members').all();
    assert.deepEqual(previous(), original);
    const current = reader.prepare('SELECT * FROM members').all();
    assert.throws(() => repo.replaceFromExcel([{ name: 'C', sourceKey: 'same' }, { name: 'D', sourceKey: 'same' }]), /UNIQUE/);
    assert.deepEqual(reader.prepare('SELECT * FROM members').all(), current);
    assert.deepEqual(previous(), original);
    repo.replaceFromExcel([{ name: 'E' }]);
    assert.deepEqual(previous(), current);
  } finally { reader.close(); repo.close(); }
});

test('full MDB replacement refuses an empty first import and retains the last list after successful replacement', t => {
  const repo = createRepository(directory(t));
  const reader = new DatabaseSync(repo.dbPath);
  try {
    repo.beginMdbFullSync('empty');
    assert.throws(() => repo.commitMdbFullSync('empty'), /가져올 MDB 회원/);
    repo.replaceFromExcel([{ name: 'A', phone: '01012340000' }]);
    const original = reader.prepare('SELECT * FROM members').all();
    repo.beginMdbFullSync('valid');
    repo.stageMdbRows('valid', [{ name: 'B', mdbReceiveMemberId: 10 }]);
    repo.commitMdbFullSync('valid');
    repo.upsertMdbRows([{ name: 'C', mdbReceiveMemberId: 10 }]);
    assert.equal(repo.loadAll()[0].name, 'C');
    assert.deepEqual(reader.prepare('SELECT * FROM previous_members').all(), original);
  } finally { reader.close(); repo.close(); }
});

test('backup stops on an account change during either module loading or the member query', async () => {
  const react = {
    useRef: current => ({ current }), useState: v => [typeof v === 'function' ? v() : v, () => {}],
    useCallback: fn => fn, useEffect: fn => { fn(); }, useLayoutEffect: fn => { fn(); }, useMemo: fn => fn(),
  };
  for (const phase of ['import', 'query', 'incomplete', 'normal']) {
    let session = 'A', reads = 0, saves = 0;
    const api = {
      sessionId: () => session,
      loadSettings: () => new Promise(() => {}),
      async getMembersPage() {
        reads++;
        if (phase === 'query') session = 'B';
        return { members: [{ name: session }], totalCount: phase === 'incomplete' ? 2 : 1 };
      },
    };
    const hooks = loadTs('../src/hooks/useMembers.ts', {
      react, '../service/excelService': { exportToExcel: () => saves++ },
    }, { window: { api } });
    const job = hooks.useMembers().handleExportExcel();
    if (phase === 'import') session = 'B';
    if (phase === 'normal') assert.equal(await job, 1);
    else await assert.rejects(job, phase === 'incomplete' ? /전체 회원 수/ : /로그인/);
    assert.equal(reads, phase === 'import' ? 0 : 1);
    assert.equal(saves, phase === 'normal' ? 1 : 0);
  }
});
