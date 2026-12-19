// Child of upgradeFrom104.cjs. Each phase starts and exits a separate Electron process.
// Load the staged, unedited main and preload. Simulate only the package host and external services.
const {app,BrowserWindow,ipcMain,session}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const vm=require('node:vm');
const {createRequire}=require('node:module');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const phase=process.env.UPGRADE_PHASE;
const cwd=fs.realpathSync(process.env.UPGRADE_CWD);
const root=path.dirname(cwd), kind=path.basename(cwd);
assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));
assert.match(path.basename(root),/^temple-upgrade104-[A-Za-z0-9]+$/);
assert.ok(['seeded','empty','offline'].includes(kind));
assert.ok(['old','upgrade','recover','reopen','isolated'].includes(phase));
const old=phase==='old', empty=kind==='empty', offline=kind==='offline'&&phase==='upgrade';
const resources=path.join(root,old?'old':phase==='isolated'?'isolated':'current','resources');
const base=path.join(resources,'app');
const pkg=JSON.parse(fs.readFileSync(path.join(base,'package.json'),'utf8'));
const mainFile=path.join(base,'electron','main.cjs');
// Electron ignores NODE_PATH outside its own app. Resolve staged modules against the same locked dependencies.
const Module = require('node:module');
const paths = Module._nodeModulePaths;
Module._nodeModulePaths = function(directory) {
  const dirs = paths.call(this,directory);
  if (directory.startsWith(base + path.sep)) dirs.unshift(path.resolve(__dirname,'../node_modules'));
  return dirs;
};
const profile=path.join(cwd,'profile');
const mdb=path.join(cwd,'test.mdb');
assert.equal(fs.realpathSync(profile),profile);
app.setPath('userData',profile);
app.setPath('sessionData',profile);
app.setName(pkg.name);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-background-networking');
let stage='launch',network=0,sends=0;
function failure(e) {
  const frames=e.stack?.split('\n').filter(line=>/^\s+at /.test(line)).slice(0,3).map(x=>path.basename(x)).join(' / ');
  const message=String(e.message).split('\n')[0].replace(/(C:\\.*)/gi,'[path]').slice(0,140);
  console.error('UPGRADE_FAIL',stage,e.code||'ERROR',message,frames);
  app.exit(1);
}
process.on('uncaughtException',failure);
process.on('unhandledRejection',failure);
const blocked=()=>{network++; throw Error('Network disabled');};
globalThis.fetch=blocked;
const sms=()=>{sends++;throw Error('Sender disabled');};
require.cache[require.resolve('solapi')]={exports:{SolapiMessageService:class {constructor(){sms();}}}};
const origHandle=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(ch,fn)=>origHandle(ch,['set-solapi-session','get-solapi-balance','send-sms'].includes(ch)?sms:fn);
const history=[true,false].map((success,i)=>({id:'demo-'+i,date:new Date(Date.now()-i*86400000).toISOString(),
  success,template:'local sample '+i,targets:[],failedTargets:[],successCount:0,failedCount:0}));
const schedule={enabled:true,time:'17:37',locationEnabled:{'검증당':true},rules:[{enabled:true,type:'1week',template:'{동참자} local sample'}]};
if(old) {
  assert.ok(!fs.existsSync(path.join(profile,'members.db')));
  for(const [file,value] of Object.entries({'sms-history.json':history,'auto-sms-log.json':{sample:{day:'2025-01-01'}},'members.json':{lastAutoSmsRunDate:'2025-01-01'}}))
    fs.writeFileSync(path.join(profile,file),JSON.stringify(value),{flag:'wx'});
}
const choices=phase==='upgrade'?[2,0,1,0,0]:[];
const prompts=[];
const mockDialog={async showMessageBox(win,opts){
  const owner=opts.title==='기존 자료의 소유 사찰 확인';
  assert.ok(owner||opts.title==='복사 확인');
  assert.equal(opts.buttons[0],owner?'이 사찰에 복사':'복사하기');
  assert.ok(choices.length>0,'unexpected dialog');
  prompts.push(opts.title);
  return {response:choices.shift()};
}};
const auth={async fetch(url){
  const id=String(url).split('/').at(-1);
  assert.ok(['staff','second','temple','other'].includes(id));
  const templeId=id==='other'?'other':'temple';
  return Response.json({fields:{templeId:{stringValue:templeId},templeName:{stringValue:'검증사'},isActive:{booleanValue:true}}});
}};
const fixtureAccount=uid=>({uid,templeId:uid==='other'?'other':'temple',token:'local.'+
  Buffer.from(JSON.stringify({sub:uid,aud:phase==='isolated'?'local-fixture':'temple-member-manager'})).toString('base64url')+'.offline'});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function exercise(win) {
  const run=code=>win.webContents.executeJavaScript(code);
  const call=(name,...args)=>run('window.api.'+name+'(...'+JSON.stringify(args)+')');
  const read=name=>JSON.parse(fs.readFileSync(path.join(profile,name),'utf8'));
  stage='verify packaged entry';
  assert.equal(await call('getAppVersion'),pkg.version);
  assert.equal(app.getPath('userData'),profile);
  const report={name:app.getName()};
  if(old){
    stage='v104 write settings';
    await call('saveSettings',{memberListFontSize:18,menuFontSize:16,warningDays:41});
    await call('saveAutoSmsConfig',schedule);
    const cfg={filePath:mdb,keyword:'',enabled:!empty && kind==='seeded',pollIntervalSeconds:17,updateScanIntervalSeconds:480};
    stage='v104 reader';
    const check=await call('testMdbConnection',cfg);
    assert.ok(check.ok,'old connection failed');
    const result=await call('syncMdbNow',cfg);
    assert.ok(result.ok,'old sync failed');
    const rows=await call('loadMembers');
    assert.equal(rows.length,empty?0:6);
    if(!empty){
      assert.deepEqual(rows.map(r=>r.mdbReceiveMemberId).sort(),[101,102,103,104,105,107]);
      assert.ok(rows.every(r=>r.최종납부월));
      assert.ok(rows.every(r=>!r.phone));
    }
    assert.equal((await call('getAutoSmsConfig')).enabled,true);
    assert.equal((await call('getSmsHistory')).length,2);
    report.rows=rows.length;
  }else if(phase==='isolated'){
    stage='independent project with identical temple ID';
    assert.equal(await call('openTemple',fixtureAccount('staff')),true);
    assert.equal(prompts.length,0);
    assert.equal((await call('loadMembers')).length,0);
    assert.equal((await call('getSmsHistory')).length,0);
    assert.notEqual((await call('getAutoSmsConfig'))?.enabled,true);
    assert.notEqual((await call('loadSettings')).warningDays,41);
    await call('saveSettings',{warningDays:9});
    await call('closeTemple');
    assert.equal(await call('openTemple',fixtureAccount('second')),true);
    assert.equal((await call('loadSettings')).warningDays,9);
    await call('closeTemple');
  }else{
    const open=uid=>call('openTemple',fixtureAccount(uid));
    const folder=path.join(profile,'temples','imported');
    if(phase==='upgrade'){
      stage='owner prompt cancellation';
      assert.equal(await open('staff'),false);
      assert.equal(fs.existsSync(folder),false);
      assert.equal(await open('staff'),false);
      assert.equal(fs.existsSync(folder),false);
    }
    stage='profile import';
    assert.equal(await open('staff'),true);
    assert.equal(choices.length,0);
    assert.equal(fs.existsSync(folder),true);
    stage='wait for backup and correction';
    let status;
    for(let i=0;i<200;i++){
      status=await call('getUpdateCheck');
      if(status.state!=='checking')break;
      assert.equal((await call('getMdbSyncStatus')).canSend,false);
      await delay(60);
    }
    if(status.state!==(offline?'waiting':'done'))throw Error(status.message);
    assert.equal(status.backup,true);
    assert.equal(status.corrected,empty||offline?0:1);
    const expected=empty?0:offline?6:5;
    stage='app data and IPC';
    const checkData=async()=>{
      const rows=await call('loadMembers');
      assert.equal(rows.length,expected);
      if(!empty)assert.ok(rows.every(r=>r.최종납부월&&r.동참자));
      assert.equal((await call('getLocationStats')).전체.total,expected);
      const archive=await call('getMdbSyncLogs',{type:'delete'});
      assert.equal(archive.totalCount,status.corrected);
      const config=await call('getMdbConfig');
      assert.equal(config.filePath,mdb);
      assert.equal(config.pollIntervalSeconds,17);
      assert.equal(config.updateScanIntervalSeconds,480);
      const settings=await call('loadSettings');
      assert.equal(settings.memberListFontSize,18);
      assert.equal(settings.menuFontSize,16);
      assert.equal(settings.warningDays,41);
      assert.deepEqual(await call('getAutoSmsConfig'),{...schedule,enabled:false});
      const items=await call('getSmsHistory');
      assert.deepEqual(items.map(i=>i.template),history.map(i=>i.template));
      const imported=JSON.parse(fs.readFileSync(path.join(folder,'members.json'),'utf8'));
      assert.equal(imported.lastAutoSmsRunDate,'2025-01-01');
      assert.equal(read('members.json').autoSmsConfig.enabled,true);
    };
    await checkData();
    let state;
    for(let i=0;i<160;i++){
      state=await call('getMdbSyncStatus');
      if(offline||state.canSend)break;
      await delay(60);
    }
    assert.equal(state.canSend,!offline);
    report.rows=expected;report.corrected=status.corrected;report.state=status.state;
    report.schedule=(await call('getAutoSmsConfig')).enabled;report.history=2;report.dialogs=prompts.length;
    stage='scope isolation';
    await call('closeTemple');
    assert.ok(await open('other'));
    assert.equal((await call('loadMembers')).length,0);
    assert.equal((await call('getSmsHistory')).length,0);
    await call('closeTemple');
    assert.ok(await open('second'));
    await checkData();
    await call('closeTemple');
  }
  assert.equal(network,0);assert.equal(sends,0);
  console.log('UPGRADE '+JSON.stringify({...report,sends,network}));
  app.quit();
}
function TestWindow(options) {
  const win=new BrowserWindow({...options,show:false,webPreferences:{...options.webPreferences,backgroundThrottling:false}});
  win.maximize=()=>{};
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.once('did-finish-load',()=>{exercise(win).catch(failure)});
  return win;
}
TestWindow.getAllWindows=()=>BrowserWindow.getAllWindows();
app.whenReady().then(()=>{
  session.defaultSession.webRequest.onBeforeRequest((req,done)=>{
    if(!req.url.startsWith('file:')) network++;
    done({cancel:!req.url.startsWith('file:')});
  });
});
const host=new Proxy(app,{get(obj,key){
  if(key==='isPackaged')return true;
  if(key==='getVersion')return ()=>pkg.version;
  const val=obj[key];return typeof val==='function'?val.bind(obj):val;
}});
const offlineRequire=id=>{
  if(id==='electron')return {app:host,BrowserWindow:TestWindow,ipcMain,dialog:mockDialog,screen:require('electron').screen,net:auth,shell:{openExternal:blocked}};
  if(id==='electron-updater')return {autoUpdater:Object.assign(new EventEmitter(),{setFeedURL:blocked,checkForUpdates:blocked,quitAndInstall:blocked})};
  return createRequire(mainFile)(id);
};
const packagedMain=vm.compileFunction(fs.readFileSync(mainFile,'utf8'),['require','__dirname','process','setTimeout'],{filename:mainFile});
// Disable the 3s automatic update check. No real updater, account, sender or network transport is supplied.
packagedMain(offlineRequire,path.dirname(mainFile),{resourcesPath:resources,platform:process.platform,env:{}},(fn,ms)=>ms===3000?null:setTimeout(fn,ms));
setTimeout(()=>failure(Error('timeout')),45000).unref();
