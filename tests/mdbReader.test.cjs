const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { prepareUpdate, createParticipantUpdate } = require('../electron/services/participantUpdate.cjs');

const reader = path.join(__dirname, '../electron/helpers/MdbReader.exe');
const options = { encoding: 'utf8', windowsHide: true, timeout: 30000 };

// Build a fresh Jet database with just the columns read by the real helper.
function fixture(t, withDeleted) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mdb-reader-'));
  const file = path.join(dir, 'fixture.mdb');
  t.after(() => {
    for (const name of ['fixture.ldb', 'fixture.mdb', 'members.db', 'members.db-wal', 'members.db-shm', 'members.db-journal']) {
      const target = path.join(dir, name);
      if (fs.existsSync(target)) fs.unlinkSync(target);
    }
    fs.rmdirSync(dir);
  });
  const wow64 = path.join(process.env.SystemRoot, 'SysWOW64');
  const powershell = path.join(fs.existsSync(wow64) ? wow64 : path.join(process.env.SystemRoot, 'System32'),
    'WindowsPowerShell/v1.0/powershell.exe');
  const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$catalog = New-Object -ComObject ADOX.Catalog
$null = $catalog.Create("Provider=Microsoft.Jet.OLEDB.4.0;Data Source=$env:TEST_MDB;Jet OLEDB:Engine Type=5;")
$db = $catalog.ActiveConnection
try {
  $null = $db.Execute('CREATE TABLE [ReceiveMember] (ReceiveMemberID LONG, ReceiveID LONG, MemberID LONG,
    LocID LONG, LocCategory TEXT, LocLocation TEXT, LocNum LONG, GrpNum LONG, RowIndex LONG, MemberName TEXT,
    IsYoungga BIT, Ganji TEXT, [Relation] TEXT, [Comment] TEXT, Createdt DATETIME, Updatedt DATETIME
    ${withDeleted ? ', [Deleted] BIT' : ''})')
  $null = $db.Execute('CREATE TABLE [Receive] (ReceiveID LONG, FamilyInfoID LONG, ReceiveName TEXT,
    Category TEXT, SubCategory TEXT, Createdt DATETIME, Updatedt DATETIME, Startdt TEXT, Enddt TEXT,
    [Comment] TEXT, [Deleted] BIT)')
  $null = $db.Execute('CREATE TABLE [Member] (MemberID LONG, MemberNo LONG, MemberNumber TEXT, MemberName TEXT,
    BuddhistName TEXT, Gender TEXT, BirthDate TEXT, BirthLunar BIT, MobilePhone TEXT, IsSms BIT, [Deleted] BIT,
    UpdateDt DATETIME, CreateDt DATETIME)')
  $null = $db.Execute('CREATE TABLE [FamilyInfo] (FamilyInfoID LONG, FamilyNumber TEXT, FamilyHolderName TEXT,
    FamilyPhone TEXT, FamilyAddrZip TEXT, FamilyAddrCity TEXT, FamilyAddrGu TEXT, FamilyAddrDong TEXT,
    FamilyAddrBunji TEXT, UpdateDt DATETIME, CreateDt DATETIME)')
  $null = $db.Execute('CREATE TABLE [ReceiveCollectMonth] (ReceiveID LONG, ReceiveYr LONG, ReceiveMon LONG)')
  $null = $db.Execute('INSERT INTO [Receive] (ReceiveID, [Deleted]) VALUES (1, False)')
  $null = $db.Execute('INSERT INTO [Receive] (ReceiveID, [Deleted]) VALUES (2, True)')
  $null = $db.Execute('INSERT INTO [Member] (MemberID, [Deleted]) VALUES (3, True)')
  foreach ($id in 1..4) {
    $receipt = if ($id -eq 4) { 2 } else { 1 }
    $null = $db.Execute("INSERT INTO [ReceiveMember] (ReceiveMemberID, MemberID, ReceiveID, LocNum, MemberName, Updatedt)
      VALUES ($id, $id, $receipt, 11, 'Test$id', Now())")
  }
  ${withDeleted ? "$null = $db.Execute('UPDATE [ReceiveMember] SET [Deleted] = True WHERE ReceiveMemberID = 2')" : ''}
} finally { $db.Close() }
`;
  execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { ...options, env: { ...process.env, TEST_MDB: file } });
  return file;
}

// Simulate an installation without the helper. Only the UI and settings are in memory.
function loadService(fallback) {
  const service = require.resolve('../electron/services/mdbService.cjs');
  const mod = {};
  const localRequire = id => {
    if (id === 'electron') return { BrowserWindow: { getAllWindows: () => [] } };
    if (id === 'fs' && fallback) return { ...fs, existsSync: p => p !== reader && fs.existsSync(p) };
    return require(id);
  };
  vm.compileFunction(fs.readFileSync(service, 'utf8'), ['module', 'require', '__dirname'])(mod, localRequire, path.dirname(service));
  return mod.exports;
}

async function checkFallback(file, withDeleted) {
  const db = require('../electron/services/memberRepository.cjs')(path.dirname(file));
  const settings = new Map();
  const handlers = {};
  const dispose = loadService(true)({ handle(key, fn) { handlers[key] = fn; } }, db, settings, new EventEmitter());
  try {
    const config = { filePath: file, enabled: false };
    const check = await handlers['test-mdb-connection'](null, config);
    assert.equal(check.ok, true, check.error);
    assert.match(check.driver, /32-bit/);
    const sync = await handlers['sync-mdb-now'](null, config);
    assert.equal(sync.ok, true, sync.error);
    assert.equal(sync.sourceRows, 4);
    assert.deepEqual(db.loadAll().map(row => row.mdbReceiveMemberId).sort(), withDeleted ? [1] : [1, 2]);
  } finally {
    dispose();
    db.close();
  }
}

for (const fallback of [false, true]) {
  test(`upgrade with ${fallback ? 'ADODB' : 'Jet helper'} holds sending while offline and corrects on retry`,
    { skip: process.platform !== 'win32' }, async t => {
      const file = fixture(t, true);
      const before = fs.readFileSync(file);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-jet-'));
      const repository = require('../electron/services/memberRepository.cjs');
      const old = repository(dir);
      old.upsertMdbRows([1, 2].map(id => ({
        mdbReceiveMemberId: id, mdbMemberId: id, mdbReceiveId: 1, mdbLocId: 0, 인등번호: '11', 동참자: 'Test' + id,
      })), { fullSync: true });
      old.close();
      const status = prepareUpdate(dir);
      const db = repository(dir);
      const settings = new Map([['mdbSync', { filePath: path.join(dir, 'not-found.mdb'), enabled: true }]]);
      const handlers = {};
      const update = createParticipantUpdate(db, status);
      const dispose = loadService(fallback)({ handle(k, fn) { handlers[k] = fn; } }, db, settings, new EventEmitter(), null, update);
      try {
        await new Promise(setImmediate);
        assert.equal(handlers['get-update-check']().state, 'waiting');
        assert.equal(dispose.canSend(), false);
        assert.equal(db.count(), 2);
        settings.set('mdbSync', { filePath: file, enabled: false });
        const retry = handlers['retry-update-check']();
        assert.equal(handlers['get-update-check']().state, 'checking');
        assert.equal(dispose.canSend(), false);
        assert.equal((await handlers['clear-mdb-data']()).ok, false);
        assert.equal((await handlers['sync-mdb-now']()).ok, false);
        const result = await retry;
        assert.equal(result.state, 'done', result.message);
        assert.equal(result.corrected, 1);
        assert.equal(dispose.canSend(), true);
        assert.deepEqual(db.loadAll().map(row => row.mdbReceiveMemberId), [1]);
        assert.deepEqual(await handlers['retry-update-check'](), result);
        assert.ok(fs.readFileSync(file).equals(before));
      } finally {
        dispose();
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
}

for (const withDeleted of [true, false]) {
  test(`Jet readers preserve the file and handle deletions ${withDeleted ? 'with' : 'without'} ReceiveMember.Deleted`,
    { skip: process.platform !== 'win32' }, async t => {
      const file = fixture(t, withDeleted);
      const before = fs.readFileSync(file);
      const mtime = fs.statSync(file, { bigint: true }).mtimeNs;
      const unchanged = () => {
        assert.ok(fs.readFileSync(file).equals(before), 'MDB bytes changed while reading');
        assert.equal(fs.statSync(file, { bigint: true }).mtimeNs, mtime);
      };
      for (const args of [['test'], ['sync'], ['sync-stream'], ['sync-stream', '--since=01/01/2000 00:00:00']]) {
        const output = execFileSync(reader, [...args, '--path=' + file], options);
        const messages = output.trim().split(/\r?\n/).map(JSON.parse);
        for (const entry of messages) assert.equal(entry.ok, true, entry.error);
        unchanged();
        if (args[0] === 'test') continue;
        const rows = messages.flatMap(entry => entry.rows || []);
        assert.equal(rows.length, 4);
        assert.deepEqual(Object.fromEntries(rows.map(r => [r.mdbReceiveMemberId, r.mdbDeleted])),
          { 1: false, 2: withDeleted, 3: true, 4: true });
      }
      await checkFallback(file, withDeleted);
      unchanged();
    });
}

for(const fallback of [false,true]){
  test('non-ANSI MDB filename keeps the original source and schedule on reread '+(fallback?'ADO':'helper'),
    { skip: process.platform!=='win32' },async t=>{
    const file=fixture(t,true);
    const copy=path.join(path.dirname(file),'명단-🪷.mdb');
    fs.copyFileSync(file,copy);
    const db=require('../electron/services/memberRepository.cjs')(path.dirname(file));
    const settings=new Map();
    const h={};
    let enabled=true;
    const dispose=loadService(fallback)({handle(k,fn){h[k]=fn;}},db,settings,new EventEmitter(),{
      isSending:()=>false,pauseAutoSms:()=>{enabled=false;}
    });
    try{
      const config={filePath:copy,enabled:false};
      const check=await h['test-mdb-connection'](null,config);
      assert.equal(check.ok,true,check.error);
      for(let i=0;i<2;i++){
        const result=await h['sync-mdb-now'](null,config);
        assert.equal(result.ok,true,result.error);
        assert.equal(enabled,i===1);
        assert.equal(settings.get('mdbSync').filePath,copy);
        assert.equal(db.count(),1);
        enabled=true;
      }
      assert.deepEqual(fs.readFileSync(file),fs.readFileSync(copy));
    }finally{
      dispose();db.close();
      fs.rmSync(copy,{force:true});
      fs.rmSync(copy.replace('.mdb','.ldb'),{force:true});
    }
  });
}
