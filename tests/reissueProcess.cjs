// Offline Electron worker. No network or production directory. Only profiles read by the emulator test are supplied.
const {app,BrowserWindow,ipcMain,session}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const vm=require('node:vm');
const {createRequire}=require('node:module');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');

const {mode,fields,uid,templeId,cwd,memberToken}=JSON.parse(process.env.REISSUE_FIXTURE);
const rendererFlow=mode==='flow'||mode.startsWith('summary-');
const root=path.dirname(cwd);
assert.equal(path.dirname(root),fs.realpathSync(os.tmpdir()));
assert.match(path.basename(root),/^temple-reissue-[a-zA-Z0-9]+$/);
const resources=path.join(root,['original','retired'].includes(mode)?'old':'current','resources');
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
const localFetch=globalThis.fetch;
globalThis.fetch=blocked;
const sms=()=>{sends++;throw Error('Sender disabled');};
require.cache[require.resolve('solapi')]={exports:{SolapiMessageService:class {constructor(){sms();}}}};
const origHandle=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(ch,fn)=>origHandle(ch,ch==='set-solapi-session'?(()=>{}):
  ch==='get-solapi-balance'?((_,data)=>{
    assert.equal(data.apiKey,'demo-only');
    assert.equal(data.apiSecret,'fake-only');
    return {success:true,balance:77};
  }):ch==='send-sms'?sms:fn);

const mockDialog={showMessageBox:blocked};
const faults={dropBefore:false,dropAfter:false,attempts:0};
const auth={async fetch(url,options){
  assert.ok(url.startsWith('https://firestore.googleapis.com/v1/projects/demo-reissue/'));
  if(mode==='flow' && url.endsWith(':commit') && options.body.includes('/pcStatus/') && options.body.includes('"checkId"')){
    faults.attempts++;
    if(faults.dropBefore){faults.dropBefore=false;throw Error('lost request');}
    const result=await localFetch('http://127.0.0.1:18227'+new URL(url).pathname,options);
    if(faults.dropAfter && result.ok){faults.dropAfter=false;throw Error('lost acknowledgement');}
    return result;
  }
  if(rendererFlow||mode.startsWith('pc-'))return localFetch('http://127.0.0.1:18227'+new URL(url).pathname,options);
  const id=url.split('/').at(-1);
  assert.ok(fields[id]);
  return Response.json({fields:fields[id]});
}};
async function exercise(win) {
  const call=(name,...args)=>win.webContents.executeJavaScript('window.api.'+name+'(...'+JSON.stringify(args)+')');
  const account={uid,templeId,token:'demo.'+Buffer.from(JSON.stringify({sub:uid,aud:'demo-reissue'})).toString('base64url')+'.offline'};
  stage=mode;
  assert.equal(app.getPath('userData'),profile);
  if(mode.startsWith('pc-')){
    account.token=memberToken;
    assert.equal(await call('openTemple',account),true);
    if(mode==='pc-new'){
      assert.ok((await call('syncMdbNow',{filePath:mdb,enabled:false,keyword:''})).ok);
    }
    const state=await call('autoSmsPc');
    if(mode==='pc-code'||mode==='pc-new'){
      assert.equal(state.owner,false);
      if(mode==='pc-code')assert.equal((await call('getAutoSmsConfig')).enabled,false);
      fs.writeFileSync(path.join(cwd,'registration'),state.device,{flag:'wx'});
    }else if(mode==='pc-revoked'){
      assert.equal(state.owner,false);
      await assert.rejects(call('saveAutoSmsConfig',{enabled:true,rules:[]}));
    }else{
      assert.equal(state.owner,true);
      assert.equal(state.hasBackup,mode==='pc-recover');
      assert.equal((await call('restoreAutoSmsPc',state)).ready,true);
      assert.equal((await call('getAutoSmsConfig')).enabled,false);
      if(mode==='pc-init')await call('saveAutoSmsConfig',{enabled:false,time:'14:31',rules:[]});
      else assert.equal((await call('getAutoSmsConfig')).time,'14:31');
    }
    assert.equal((await call('loadMembers')).length,5);
    await call('closeTemple');
    assert.equal(network,0);assert.equal(sends,0);
    console.log('PASS '+mode+' external=0 sends=0');
    return app.quit();
  }
  if(rendererFlow){
    await require('./reissueScreens.cjs')(win,JSON.parse(process.env.REISSUE_FIXTURE),localFetch,faults);
    assert.equal(network,0);assert.equal(sends,0);
    if(mode.startsWith('summary-')){
      console.log('PASS '+mode+' external=0 sends=0');
      return mode==='summary-offline'?app.quit():win.close();
    }
    console.log('PASS Electron UI reissue, wrong password blocked, roster and SMS pause verified; external network=0 sends=0');
    return app.quit();
  }
  if(mode==='retired') {
    await assert.rejects(call('openTemple',account),/비활성화/);
    await assert.rejects(call('loadMembers'));
  } else {
    assert.equal(await call('openTemple',account),true);
    if(mode==='original') {
      const cfg={filePath:mdb,keyword:'',enabled:false,pollIntervalSeconds:17,updateScanIntervalSeconds:480};
      assert.ok((await call('testMdbConnection',cfg)).ok);
      assert.ok((await call('syncMdbNow',cfg)).ok);
      await call('saveSettings',{warningDays:43});
      await call('saveAutoSmsConfig',{enabled:true,time:'23:55',rules:[]});
      assert.equal((await call('getAutoSmsConfig')).enabled,true);
    } else {
      assert.equal((await call('getAutoSmsConfig')).enabled,false);
    }
    assert.equal((await call('loadSettings')).warningDays,43);
    assert.equal((await call('getMdbConfig')).filePath,mdb);
    const rows=await call('loadMembers');
    assert.equal(rows.length,5);
    assert.ok(rows.every(r=>!r.phone));
    await call('closeTemple');
  }
  assert.equal(network,0);assert.equal(sends,0);
  console.log('PASS '+mode+' network=0 sends=0');
  app.quit();
}
function TestWindow(options) {
  const win=new BrowserWindow({...options,show:false,webPreferences:{...options.webPreferences,backgroundThrottling:false}});
  win.maximize=()=>{};
  if(mode==='flow')win.setContentSize(1560,900);
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.once('did-finish-load',()=>{exercise(win).catch(failure)});
  return win;
}
TestWindow.getAllWindows=()=>BrowserWindow.getAllWindows();
app.whenReady().then(()=>{
  session.defaultSession.webRequest.onBeforeRequest((req,done)=>{
    if(rendererFlow && /^http:\/\/127\.0\.0\.1:(19227|18227)\//.test(req.url))return done({});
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
  if(id==='node:os')return {hostname:()=>cwd.endsWith('replacement')?'OFFICE-02':'OFFICE-01'};
  if(id==='electron')return {app:host,BrowserWindow:TestWindow,ipcMain,dialog:mockDialog,safeStorage:require('electron').safeStorage,screen:require('electron').screen,net:auth,shell:{openExternal:blocked}};
  if(id==='electron-updater')return {autoUpdater:Object.assign(new EventEmitter(),{setFeedURL:blocked,checkForUpdates:blocked,quitAndInstall:blocked})};
  return createRequire(mainFile)(id);
};
const packagedMain=vm.compileFunction(fs.readFileSync(mainFile,'utf8'),['require','__dirname','process','setTimeout'],{filename:mainFile});
// Disable the 3s automatic update check. No real updater, account, sender or network transport is supplied.
packagedMain(offlineRequire,path.dirname(mainFile),{resourcesPath:resources,platform:process.platform,env:{}},(fn,ms)=>ms===3000?null:setTimeout(fn,ms));
setTimeout(()=>failure(Error('timeout')),mode==='flow'?80000:45000).unref();
