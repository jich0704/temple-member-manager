// Isolated, local demonstration. No credentials, native dialogs, sender or updater.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'temple-demo-'));
const output = process.env.TEMPLE_DEMO_FRAMES;
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.setPath('userData', root);
app.setPath('sessionData', root);
app.disableHardwareAcceleration();
process.env.VITE_FIREBASE_API_KEY = '';
process.env.VITE_ENABLE_LOCAL_AUTH_BYPASS = 'true';
globalThis.fetch = () => { throw Error('External access disabled for demo'); };
const createRepository = require('../electron/services/memberRepository.cjs');
const { initializeStorage, mountTemple } = require('../electron/services/templeServices.cjs');
const { registerTempleSessions, verifyAccount } = require('../electron/services/templeSession.cjs');
const { prepareStorage } = require('../electron/services/templeStorage.cjs');
const recorder = require('./demoRecorder.cjs');

const temple = '연화사 (시연)';
const rows = ['김가영','한별','박서윤','이서준','송여름','정세은','신하늘','배수아'].map((name,i)=>({
  name, source:'mdb', mdbReceiveMemberId:i+1, mdbReceiveId:1, mdbMemberId:i+1, mdbLocId:1,
  위치명:'대웅전', 동참자:name, 인등번호:String(i+1), 신도번호:String(3001+i), mdbHasLampNumber:true, 최종납부월:'2027-12', DM:'미동의',
}));
const initial = path.join(root,'update-test.mdb');
function seed(){
  prepareStorage(root,'local-'+temple,true,'empty',stage=>{
    const db=createRepository(stage);
    db.upsertMdbRows(rows,{fullSync:true});db.close();
    fs.writeFileSync(path.join(stage,'settings.json'),JSON.stringify({
      mdbSync:{filePath:initial,enabled:false},solapiApiKey:'DEMO-OFFLINE',solapiApiSecret:'DEMO-ONLY',solapiSenderNumber:'0200000000'
    }));
    fs.writeFileSync(path.join(stage,'sms-history.json'),JSON.stringify([true,false].map((ok,i)=>({
      id:'test'+i,date:new Date(Date.now()-(1+4*i)*3600000).toISOString(),template:'{동참자}님, 인등 납부월 안내입니다. (시연)',
      success:ok,deliveryStatus:ok?'success':'failed',successCount:ok?1:0,failedCount:ok?0:1,
      targets:[{name:rows[i].name,phone:'0100000000'+i}],failedTargets:ok?[]:[{name:rows[i].name,phone:'0100000000'+i,error:'번호 확인 필요 (예시)'}],
    }))));
  });
}

async function demo(){
  seed();
  const {createServer}=await import('vite');
  const server=await createServer({root:path.resolve(__dirname,'..'),envFile:false,server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'error'});
  await server.listen();
  const url=server.resolvedUrls.local[0];
  const win=new BrowserWindow({show:false,width:1920,height:1080,useContentSize:true,
    webPreferences:{preload:path.resolve(__dirname,'../electron/preload.cjs'),contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
  const wc=win.webContents;
  wc.session.webRequest.onBeforeRequest((req,done)=>done({cancel:!req.url.startsWith(url)&&!req.url.startsWith('data:')&&!req.url.startsWith('blob:')}));
  wc.setWindowOpenHandler(()=>({action:'deny'}));
  let exported=false,sendAttempts=0;
  wc.session.on('will-download',(_,item)=>{
    const file=path.join(root,'demo-backup.xlsx');
    item.setSavePath(file);
    item.on('done',(_,state)=>{exported=state==='completed'&&fs.existsSync(file);});
  });
  ipcMain.handle('get-app-version',()=> '1.0.4 · 시연');
  const close=registerTempleSessions({root,ipcMain,initialize:initializeStorage,
    mount(ipc,dir){
      return mountTemple({...ipc,handle(k,f){
        if(k==='send-sms') f=()=>{sendAttempts++;throw Error('Sending disabled');};
        if(k==='set-solapi-session') f=()=>true;
        if(k==='get-solapi-balance') f=()=>({success:true,balance:{balance:50000,point:0}});
        if(k==='select-mdb-file') f=()=>({filePath:initial,enabled:false});
        ipc.handle(k,f);
      }},dir);
    },choose:()=>null,verify:creds=>verifyAccount(creds,{allowLocal:true}),trusted:e=>e.sender===wc&&e.senderFrame===wc.mainFrame});
  const run=code=>wc.executeJavaScript(code);
  const recording=recorder(win,output,run);
  const {step,sleep,chapter,aim}=recording;
  const str=JSON.stringify;
  async function wait(condition,hint) {
    for(let i=0;i<52;i++){
      if(await run(condition))return;
      await sleep(80);
    }
    throw Error('Missing '+hint);
  }
  const waitFor=sel=>wait('!!document.querySelector('+str(sel)+')',sel);
  const waitForText=(text,present=true)=>wait('document.body.innerText.includes('+str(text)+')==='+present,text);
  const select=sel=>'[...document.querySelectorAll('+str(sel)+')].find(e=>e.getClientRects().length&&!e.disabled)';
  const btn=text=>'[...document.querySelectorAll("button")].find(e=>e.getClientRects().length&&!e.disabled&&e.innerText.trim()==='+str(text)+')';
  async function point(expr) {
    await wait('!!('+expr+')',expr);
    await run('('+expr+').scrollIntoView({block:"nearest",inline:"nearest"})');
    await sleep(output?55:5);
    const pos=await run('(()=>{const el='+expr+';const r=el.getBoundingClientRect();return [r.left+r.width*.48,r.top+r.height*.52]})()');
    await aim(...pos);
    return pos;
  }
  async function press(expr,native=false){
    const pos=await point(expr);
    if(native){
      const at={x:Math.round(pos[0]*wc.getZoomFactor()),y:Math.round(pos[1]*wc.getZoomFactor())};
      for(const type of ['mouseMove','mouseDown','mouseUp'])wc.sendInputEvent({type,...at,button:'left',clickCount:1});
    } else await run('('+expr+').click()');
    await sleep(output?290:145);
  }
  const click=sel=>press(select(sel));
  const clickButton=text=>press(btn(text));
  const closeModal=()=>press('[...document.querySelectorAll("div.fixed button:has(svg.lucide-x)")].filter(b=>b.getClientRects().length).at(-1)');
  const fill=async (sel,value)=>{
    await point(select(sel));
    await run('(()=>{const el='+select(sel)+';el.focus();Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,'+str(value)+');el.dispatchEvent(new Event("input",{bubbles:true}))})()');
    await sleep(output?320:130);
  };
  const textItem=(sel,t)=>'[...document.querySelectorAll('+str(sel)+')].find(e=>e.innerText.trim()==='+str(t)+')';
  const tools={run,step,click,clickButton,closeModal,waitFor,waitForText,fill,chapter,press,select,textItem,sleep,win};
  let success=false;
  try{
    await win.loadURL(url);
    wc.setZoomFactor(1.2);
    await waitFor('form input[type=password]');
    await run(`window.confirm=(msg)=>msg.includes('명단을 교체할까요');window.alert=()=>{};document.addEventListener('click',e=>{if(e.target.matches('input[type=file]'))e.preventDefault();},true);true`);
    await recording.start();
    await fill('form input[type=text]',temple);
    await fill('form input[type=password]','demo-only');
    await clickButton('로그인');
    await waitForText('업데이트 검사 보류');
    await waitForText('1-8 표시');
    await chapter('자동 백업','원본에 연결할 수 없으면 기존 명단 8건을 그대로 두고 문자 발송을 보류합니다.');
    await step('',1700);
    require('./syntheticMdb.cjs')(root,rows);
    await step('연결을 복구한 뒤 다시 검사합니다. 업데이트 백업은 이미 만들어졌습니다.',1450);
    await clickButton('다시 검사');
    await waitForText('삭제된 동참자 1건 정정');
    await waitForText('1-7 표시');
    assert.equal((await run('api.loadMembers()')).length,7);
    await step('원본에서 개별 삭제가 확인된 1건만 보관하고, 나머지 7건은 유지합니다.',2550);
    await click('button[aria-label="업데이트 검사 안내 닫기"]');
    if (process.env.TEMPLE_DEMO_CLEANUP === '1') {
      const original = fs.readFileSync(initial);
      await chapter('명단 정리','회원 7명이 등록된 예시 명단에서 삭제와 초기화를 살펴봅니다.',10);
      await step('',2300);
      await clickButton('동기화 이력');
      await click('div.fixed button:has(svg.lucide-chevron-down)');
      await step('이력의 화살표를 눌러 정정한 신청의 상세 정보를 확인합니다.');
      await run("window.confirm=msg=>msg.includes('이력을 삭제')||msg.includes('모두 초기화');true");
      await clickButton('이력 비우기');
      await waitForText('해당 이력이 없습니다.');
      await step('동기화 이력을 비워도 회원 명단은 남아 있습니다.');
      await closeModal();
      await waitForText('1-7 표시');
      await click('.group.grid button:has(svg.lucide-trash-2)');
      await waitForText('이 회원을 삭제하시겠습니까?');
      await step('선택한 회원 한 명을 삭제합니다. 원본 MDB는 바뀌지 않습니다.');
      await clickButton('확인');
      await waitForText('1-6 표시');
      await click('.group.grid [role=checkbox]');
      await click('.group.grid [role=checkbox][aria-checked=false]');
      await clickButton('선택 삭제');
      await waitForText('선택한 2명의 회원');
      await step('두 명을 선택해 한 번에 삭제할 수도 있습니다.');
      await clickButton('확인');
      await waitForText('1-4 표시');
      await step('명단에는 네 명이 남았습니다.');
      await clickButton('MDB 연동');
      await waitForText('데이터 초기화');
      await step('데이터 초기화는 화면의 전체 명단을 지우고 MDB 연결도 해제합니다.',2400);
      await clickButton('데이터 초기화');
      await waitForText('화면 데이터가 초기화되고');
      await step('초기화하기 전에는 명단을 엑셀로 백업해 두세요.',2500);
      await closeModal();
      assert.equal((await run('api.loadMembers()')).length,0);
      assert.ok(original.equals(fs.readFileSync(initial)));
      await step('초기화하면 명단이 비워지고 원본 MDB는 그대로 유지됩니다.',2200);
      assert.equal(sendAttempts,0);
      success=true;console.log('PASS isolated cleanup. 0 sends. Test MDB unchanged.');
      return;
    }
    await require('./demoRoster.cjs')(tools);
    assert.ok(exported,'Missing workbook download');
    await chapter('문자와 설정','문자 연동부터 발송 이력 확인까지 살펴봅니다.');
    await require('./demoSms.cjs')(tools);
    await step('다른 계정으로 전환하려면 로그아웃을 누릅니다.',1200);
    await click('button[title="로그아웃"]');
    await waitFor('form input[type=password]');
    await chapter('관리자','관리자 화면에서는 사찰과 소속 계정을 관리합니다.');
    await require('./demoAdmin.cjs')(tools);
    assert.equal(sendAttempts,0);
    success=true;console.log('PASS isolated demo. 0 sends.');
  } catch(error) {
    console.error('Demo error',error.message,error.stack?.split('\n').slice(1,6));
    console.log('UI',await run('document.body.innerText.slice(-610)'));
    throw error;
  } finally {
    await recording.stop(success);
    close();win.destroy();await server.close();
  }
}
app.on('window-all-closed',()=>{});
app.whenReady().then(demo).then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
