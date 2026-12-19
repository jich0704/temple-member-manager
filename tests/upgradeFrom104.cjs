// Opt-in offline check: node tests/upgradeFrom104.cjs path/to/source.mdb
// Only a file copy and a SHA-256 read touch the supplied path. Jet receives a private second copy.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const root = path.resolve(__dirname, '..');
const release = '50a4f48038cf71a12d8fa170e839274c86be7128';
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const snapshot = file => {
  const info = fs.statSync(file, { bigint: true });
  return { sha: sha(file), size: info.size, mtime: info.mtimeNs };
};
const write = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data, { flag: 'wx' });
};
const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true });
function stageApp(tmp, old, isolated = false) {
  const base = path.join(tmp, old ? 'old' : isolated ? 'isolated' : 'current', 'resources', 'app');
  const file = name => old ? git('show', release + ':' + name) : fs.readFileSync(path.join(root, name));
  const files = old ? git('ls-tree', '-r', '--name-only', release, 'electron').toString().trim().split(/\r?\n/)
    : fs.readdirSync(path.join(root, 'electron'), { recursive: true }).map(f => 'electron/' + f.replaceAll('\\', '/'));
  for (const name of ['package.json', ...files.filter(f => /\.(cjs|cs|json)$/.test(f))]) write(path.join(base, name), file(name));
  const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework/v4.0.30319/csc.exe');
  execFileSync(compiler, ['/nologo','/target:exe','/platform:x86','/out:MdbReader.exe',
    '/reference:System.Data.dll','/reference:System.Web.Extensions.dll','MdbReader.cs'], { cwd:path.join(base,'electron/helpers'), windowsHide:true });
  // Real main process, preload and IPC. An inert local renderer replaces cloud login and the production dashboard.
  write(path.join(base,'dist/index.html'), '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src ' + "'none'" + '">');
  write(path.join(base,'dist/temple-project.json'), JSON.stringify(isolated ? 'local-fixture' : 'temple-member-manager'));
  return readJson(path.join(base, 'package.json'));
}

function records(file, table) {
  const db = new DatabaseSync(file, {readOnly: true});
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    return db.prepare('SELECT * FROM ' + table + ' ORDER BY id').all();
  } finally { db.close(); }
}
const equal = (a, b, note) => assert.ok(require('node:util').isDeepStrictEqual(a,b), note);
const hashes = (dir, names) => Object.fromEntries(names.map(name => [name,sha(path.join(dir,name))]));
const jsonFiles = ['members.json','settings.json','sms-history.json','auto-sms-log.json'];
function runTest(tmp, kind, mdb) {
  const cwd = path.join(tmp, kind);
  const profile = path.join(cwd, 'profile');
  const imported = path.join(profile,'temples','imported');
  const backup = path.join(imported,'update-backups','mdb-participant-v1');
  fs.mkdirSync(profile,{recursive:true});
  const mdbCopy = path.join(cwd, 'test.mdb');
  fs.copyFileSync(mdb,mdbCopy,fs.constants.COPYFILE_EXCL);
  assert.equal(sha(mdbCopy), sha(mdb));
  const oldInput = snapshot(mdbCopy);
  function start(phase) {
    const result = spawnSync(require('electron'), [
      path.join(__dirname,'upgradeProcess.cjs'), '--user-data-dir='+profile,
    ], { timeout:60000, windowsHide:true, encoding:'utf8',cwd:root, env:{
      ...process.env, NODE_PATH:path.join(root,'node_modules'), UPGRADE_CWD:cwd, UPGRADE_PHASE:phase,
      DROPBOX_UPDATE_MANIFEST_URL:'', ELECTRON_RUN_AS_NODE:undefined, VITE_FIREBASE_API_KEY:'',
    } });
    const msg = result.stdout?.split(/\r?\n/).find(s => s.startsWith('UPGRADE '));
    if(result.status!==0 || !msg) {
      const diagnostic = (result.stderr+'\n'+result.stdout).split(/\r?\n/).filter(line =>
        /UPGRADE_FAIL|Error:|Cannot find module|ERR_/.test(line)).join(' ').slice(0,400);
      throw Error([kind,phase,'process failed',result.status,diagnostic || result.error?.code || 'no test output'].join(' '));
    }
    const report = JSON.parse(msg.slice('UPGRADE '.length));
    console.log(kind,phase,JSON.stringify(report));
    assert.equal(report.sends,0);
    assert.equal(report.network,0);
    return report;
  }
  const previous = start('old');
  const legacy = () => hashes(profile,['members.db', ...jsonFiles]);
  const frozen = legacy();
  const oldRows = records(path.join(profile,'members.db'),'members');
  const expected = kind === 'empty' ? 0 : 6;
  assert.equal(oldRows.length,expected);
  const afterOld = snapshot(mdbCopy);
  console.log(kind,'old reader kept copy bytes:',afterOld.sha===oldInput.sha);
  const plain = path.join(cwd,'offline.mdb');
  if(kind === 'offline') fs.renameSync(mdbCopy,plain);
  // Unclaimed legacy records may only be offered to the original deployment.
  start('isolated');
  equal(frozen,legacy(),'a new project changed legacy data');
  assert.ok(!fs.existsSync(imported));
  const current = start('upgrade');
  start('isolated');
  if(kind === 'offline') fs.renameSync(plain,mdbCopy);
  assert.equal(current.name,previous.name);
  equal(frozen,legacy(),'old data changed during migration');
  equal(records(path.join(backup,'members.db'),'members'),oldRows,'backup row or field mismatch');
  equal(hashes(backup,jsonFiles),hashes(profile,jsonFiles),'missing or altered backup settings/history');
  assert.equal(readJson(path.join(backup,'members.json')).autoSmsConfig.enabled,true);
  assert.equal(readJson(path.join(imported,'members.json')).autoSmsConfig.enabled,false);
  assert.equal(sha(path.join(imported,'auto-sms-log.json')),frozen['auto-sms-log.json']);
  const stableBackup = hashes(backup,['members.db','manifest.json','owner',...jsonFiles]);
  const validate = () => {
    const db = path.join(imported,'members.db');
    const active = records(db,'members');
    const keep = oldRows.filter(row=>row.source_key!=='mdb:receive-member:107');
    assert.equal(active.length,keep.length);
    for (const [i,row] of active.entries()) {
      const original=keep[i];
      if(kind!=='seeded') {
        equal(row,original,'inactive watcher must preserve all original fields');
        continue;
      }
      // With polling enabled a normal delta refresh follows the upgrade check.
      // v1.0.4 substituted ReceiveMemberID when LocNum=0. The new reader marks it as absent.
      const before=JSON.parse(original.data_json), after=JSON.parse(row.data_json);
      const missing=before.mdbReceiveMemberId===103;
      if(missing)assert.equal(before.인등번호,'103');
      if(after.mdbHasLampNumber!==undefined) {
        before.mdbHasLampNumber=!missing;
        if(missing)before.인등번호='';
      }
      equal(after,before,'unexpected field changed in a surviving application');
      const {data_json: prior,synced_at: previousTime,...columns}=original;
      const {data_json: next,synced_at: nextTime,...updated}=row;
      assert.ok(previousTime && nextTime);
      equal(columns,updated,'unexpected database column changed');
    }
    if(expected) {
      equal(records(db,'corrected_participants_v1'),oldRows.filter(row=>!keep.includes(row)),'archive mismatch');
      const logs = records(db,'mdb_sync_logs').filter(row=>row.type==='delete');
      assert.equal(logs.length,1);assert.equal(logs[0].source_key,'mdb:receive-member:107');
      const updates=records(db,'mdb_sync_logs').filter(row=>row.type==='update');
      assert.ok(updates.every(row=>row.source_key==='mdb:receive-member:103' &&
        Object.keys(JSON.parse(row.details_json)).join()==='인등번호'),'unexpected update event');
      assert.equal(updates.length,active.some(r=>JSON.parse(r.data_json).mdbHasLampNumber===false)?1:0);
      console.log(kind,'lamp corrections',updates.length,'metadata-only events 0');
    }
    assert.equal(sha(mdbCopy),afterOld.sha);
    equal(snapshot(mdbCopy),afterOld,'new version changed MDB');
    equal(frozen,legacy(),'old storage modified after restart');
    equal(hashes(backup,['members.db','manifest.json','owner',...jsonFiles]),stableBackup,'backup was replaced');
  };
  if(kind==='offline'){
    equal(records(path.join(imported,'members.db'),'members'),oldRows,'offline should hold all rows');
    start('recover');
  }
  validate();
  start('reopen');
  validate();
  console.log('PASS',kind,'source data, archived rows, survivor fields, payment, history, settings, recovery and reopen');
}
function main() {
  if(process.platform!=='win32'||!process.argv[2]) throw Error('Supply a Windows MDB for an offline copy test.');
  const input=fs.realpathSync(process.argv[2]);
  assert.equal(path.extname(input).toLowerCase(),'.mdb');
  assert.ok(!fs.existsSync(input.slice(0,-4)+'.ldb'),'Close the source MDB before the test.');
  const original=snapshot(input);
  const parent=fs.realpathSync(os.tmpdir());
  const tmp=fs.mkdtempSync(path.join(parent,'temple-upgrade104-'));
  const id=fs.statSync(tmp,{bigint:true}).ino;
  try {
    const copy=path.join(tmp,'copy.mdb');
    fs.copyFileSync(input,copy,fs.constants.COPYFILE_EXCL);
    assert.equal(sha(copy),original.sha);
    const seeded=require('./upgradeMdbFixture.cjs')(tmp);
    assert.equal(sha(copy),original.sha);
    const old=stageApp(tmp,true);
    const current=stageApp(tmp,false);
    stageApp(tmp,false,true);
    assert.equal(old.version,'1.0.4');
    assert.equal(old.name,current.name);
    assert.equal(old.build.appId,current.build.appId);
    assert.equal(old.build.productName,current.build.productName);
    console.log('Staged v1.0.4',release.slice(0,7),'and working sources with freshly compiled readers');
    runTest(tmp,'empty',copy);
    runTest(tmp,'seeded',seeded);
    runTest(tmp,'offline',seeded);
    assert.equal(sha(copy),original.sha);
  } finally {
    if(path.dirname(tmp)===parent && fs.realpathSync(tmp)===tmp && path.basename(tmp).startsWith('temple-upgrade104-') &&
        fs.statSync(tmp,{bigint:true}).ino===id) fs.rmSync(tmp,{recursive:true,maxRetries:5,retryDelay:250});
    assert.ok(!fs.existsSync(tmp));
    equal(snapshot(input),original,'original file changed');
    console.log('Original MDB hash, length and mtime unchanged. Test copies removed.');
  }
}
main();
