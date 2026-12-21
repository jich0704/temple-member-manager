// Operate the actual renderer with synthetic emulator accounts. Never capture a revealed password.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
module.exports=async(win,{login,password,admin,captures,templeId,mode},localFetch,faults)=>{
  const run=script=>win.webContents.executeJavaScript(script);
  const q=s=>'document.querySelector('+JSON.stringify(s)+')';
  const button=text=>'[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==='+JSON.stringify(text)+'&&!b.disabled)';
  async function wait(condition,label){
    for(let i=0;i<150;i++){
      if(await run('Boolean('+condition+')'))return;
      await sleep(100);
    }
    throw Error(label+' '+await run('document.body.innerText.replace(/\\s+/g," ").slice(-120)'));
  }
  const click=async(expr,label)=>{
    await wait(expr,label);
    await run('('+expr+').click()');
    await sleep(220);
  };
  async function shot(name){
    await sleep(420);
    assert.equal(await run('[...document.querySelectorAll("input")].some(x=>x.type==="text"&&x.readOnly&&x.value.length===24)'),false);
    await win.webContents.capturePage({},{stayAwake:true,stayHidden:true});
    await sleep(350);
    const bitmap=await win.webContents.capturePage({},{stayAwake:true,stayHidden:true});
    assert.ok(!bitmap.isEmpty());
    fs.writeFileSync(path.join(captures,name+'.png'),bitmap.toPNG(),{flag:'wx'});
  }
  async function sign(user,pw){
    await wait(q('input[placeholder="사찰 아이디를 입력하세요"]'),'login');
    for(const [type,value] of [['text',user],['password',pw]]){
      await run(`(()=>{const f=document.querySelector('input[type="${type}"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(f,${JSON.stringify(value)});
      f.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    }
    await click(q('button[type=submit]'),'submit login');
  }
  const roster=async()=>{
    await wait('document.body.innerText.includes("가상101")','roster');
    assert.equal(await run('window.api.loadMembers().then(rows=>rows.length)'),5);
    assert.equal(await run('window.api.getAutoSmsConfig().then(cfg=>cfg.enabled)'),false);
  };
  if (mode.startsWith('summary-')) {
    await wait('document.querySelector("input[type=password]") || document.body.innerText.includes("가상101")','initial screen');
    if(await run('!!document.querySelector("input[type=password]")')) await sign(login,password);
    await roster();
    await wait('window.fixtureSummaries.length===1','initial summary after startup');
    await sleep(500);
    const first=await run('window.fixtureSummaries[0].patch.mdbStatus.lastSyncAt');
    assert.equal(first,await run('window.api.getMdbSyncStatus().then(s=>s.syncedAt)'));
    if(mode==='summary-offline'){
      await run('window.fixtureNetwork(false)');
      await wait('document.body.innerText.includes("오프라인")','offline before closing');
    }
    const synced=await run('window.api.getMdbConfig().then(c=>window.api.syncMdbNow(c))');
    assert.ok(synced.ok && synced.syncedAt && synced.syncedAt!==first);
    assert.equal(await run('window.fixtureSummaries.length'),1);
    console.log('SUMMARY_TIMES '+JSON.stringify([first,synced.syncedAt]));
    return;
  }
  await sign(login,password);
  await roster();
  const registration=await run('window.api.autoSmsPc().then(s=>s.device)');
  assert.match(registration,/^[a-f0-9]{32}$/);
  await shot('01-before');
  await wait('window.fixtureSummaries.length===1','first coalesced summary');
  const firstSummary=await run('window.fixtureSummaries[0]');
  assert.equal(firstSummary.patch.mdbStatus.state,'idle');
  assert.ok(Object.keys(firstSummary.patch.locationStats).length);
  assert.ok(firstSummary.patch.appVersion);
  const profileUrl='http://127.0.0.1:18227/v1/projects/demo-reissue/databases/(default)/documents/temples/'+encodeURIComponent(firstSummary.uid);
  const profile=async()=> (await (await localFetch(profileUrl,{headers:{Authorization:'Bearer owner'}})).json()).fields;
  await sleep(500);
  const saved=await profile();
  assert.equal(saved.mdbStatus.mapValue.fields.state.stringValue,'idle');
  assert.ok(saved.locationStats.mapValue);
  assert.equal(saved.isActive.booleanValue,true);
  assert.equal(saved.templeId.stringValue,templeId);
  await run('window.fixtureNetwork(false)');
  await wait('document.body.innerText.includes("오프라인")','local mode');
  await roster();
  const lease=await run('window.api.sessionId()');
  assert.ok(lease);
  assert.equal(await run('window.api.getMdbConfig().then(c=>window.api.syncMdbNow(c)).then(r=>r.ok)'),true);
  await run('window.api.saveSettings({warningDays:44})');
  assert.equal(await run('window.api.loadSettings().then(s=>s.warningDays)'),44);
  await run('window.api.saveSettings({warningDays:43})');
  await shot('08-offline');
  await run('window.fixtureNetwork(true)');
  await wait('!document.body.innerText.includes("오프라인")','reconnected');
  assert.equal(await run('window.api.sessionId()'),lease);
  await roster();
  const syncedRows=await run('window.api.loadMembers()');
  await sleep(1800);
  assert.equal(await run('window.fixtureSummaries.length'),1);
  assert.deepEqual((await profile()).mdbStatus,saved.mdbStatus);
  console.log('PASS combined initial MDB and statistics write, no progress or reconnect burst');
  console.log('PASS offline MDB sync, settings write and same-session reconnect');
  await click(button('로그아웃'),'logout');
  const afterLogout=(await profile()).mdbStatus;
  assert.notEqual(afterLogout.mapValue.fields.lastSyncAt.stringValue,saved.mdbStatus.mapValue.fields.lastSyncAt.stringValue);
  assert.equal(await run('window.fixtureSummaries.length'),2);
  console.log('PASS logout saved pending summary before 30 min');
  await sign(admin.email,admin.password);
  const target=q('button[aria-label="'+login+' 계정 사용 종료"]');
  await wait(target,'account');
  const pcList='[...'+target+'.closest("section").querySelectorAll("button")].find(b=>b.innerText.includes("PC 현황"))';
  await click(pcList,'open PC list');
  await wait('document.querySelectorAll("[role=dialog] tbody tr").length===4','four installations');
  const pcRow=name=>'[...document.querySelectorAll("[role=dialog] tbody tr")].find(tr=>tr.innerText.includes('+JSON.stringify(name)+'))?.innerText';
  await wait(pcRow('OFFICE-03')+'.includes("접속 중")','active reply');
  assert.ok(await run(pcRow('OFFICE-04')+'.includes("확인 중")'));
  assert.ok(await run('document.querySelector("[role=dialog] button:last-child:not([aria-label])")?.disabled'));
  await wait(pcRow('OFFICE-04')+'.includes("응답 없음")','unanswered request');
  const statusText=await run('document.querySelector("[role=dialog]").innerText');
  for(const value of ['OFFICE-01','OFFICE-02',login,'v'+await run('window.api.getAppVersion()'),'접속 종료','접속 중','응답 없음','v1.0.8']){
    assert.ok(statusText.includes(value),'missing PC field: '+value);
  }
  await shot('11-pc-status');
  await click('[...document.querySelectorAll("[role=dialog] button")].find(b=>b.innerText.includes("새로고침"))','refresh');
  await wait(pcRow('OFFICE-03')+'.includes("접속 중")','new reply');
  assert.ok(await run(pcRow('OFFICE-04')+'.includes("확인 중")'));
  await run('window.fixtureNetwork(false)');
  await wait('document.querySelector("[role=dialog] [role=alert]")','admin connection failure');
  assert.equal(await run('document.querySelectorAll("[role=dialog] tbody tr").length'),0);
  await run('window.fixtureNetwork(true)');
  await click('[...document.querySelectorAll("[role=dialog] button")].find(b=>b.innerText.includes("새로고침"))','reconnect');
  await wait(pcRow('OFFICE-03')+'.includes("접속 중")','shared response on reconnect');
  await click(q('[role=dialog] button[aria-label="닫기"]'),'close PC list');
  console.log('PASS admin UI four installations: login, installed versions, logout and stale status');
  const pcButton='[...'+target+'.closest("section").querySelectorAll("button")].find(b=>b.innerText.includes("자동 발송 PC"))';
  await click(pcButton,'assign PC');
  await wait(q('input[name=device]'),'code');
  await shot('09-change-pc');
  await run(q('input[name=device]')+'.value='+JSON.stringify(registration));
  await run(q('input[name=pc]')+'.value="종무소 시험 PC"');
  await click(q('[role=dialog] input[type=checkbox]'),'confirm replacement');
  await click(q('[role=dialog] button[type=submit]'),'assign');
  await wait('document.body.innerText.includes("지정했습니다")','assignment');
  await click(button('닫기'),'close');
  await run(target+'.scrollIntoView({block:"center"})');
  await click(target,'retire');
  await shot('02-retire');
  const submit=q('[role=dialog] button[type=submit]');
  await click(submit,'retire submit');
  const detail='[...document.querySelectorAll("details")].find(d=>d.textContent.includes('+JSON.stringify(login)+'))?.querySelector("summary")';
  await click(detail,'retired list');
  await shot('03-retired');
  await click(button('동일 아이디 재발급'),'replace');
  const newPassword=await run(q('[role=dialog] input[type=password]')+'.value');
  assert.notEqual(newPassword,password);
  await shot('04-issue');
  await click(q('[role=dialog] input[type=checkbox]'),'confirm');
  await click(submit,'issue submit');
  await wait(target,'issued');
  await click(button('로그아웃'),'logout admin');
  await sign(login,password);
  await wait('document.body.innerText.includes("일치하지 않습니다")','reject');
  await shot('05-denied');
  await sign(login,newPassword);
  await roster();
  assert.deepEqual(await run('window.api.loadMembers()'),syncedRows);
  await shot('06-after');
  await wait('window.fixtureSummaries.length===3','new account summary');
  const restored=await run('window.fixtureSummaries[2]');
  assert.notEqual(restored.uid,firstSummary.uid);
  assert.equal(restored.patch.mdbStatus.lastSyncAt,await run('window.api.getMdbSyncStatus().then(s=>s.syncedAt)'));
  assert.deepEqual((await profile()).mdbStatus,afterLogout);
  console.log('PASS local summary recovered on new login without writing previous account');
  await click(button('자동 발송 설정'),'auto SMS');
  await wait('document.body.innerText.includes("자동 발송 활성화")','auto SMS status');
  await shot('07-sms');
  await click(button('이 PC로 복구').replace('&&!b.disabled','')+'.parentElement.querySelector("input[type=checkbox]")','restore backup checkbox');
  await click(button('이 PC로 복구'),'restore backup');
  await wait('document.body.innerText.includes("백업 확인 완료")','PC recovery');
  assert.equal(await run('window.api.getAutoSmsConfig().then(cfg=>cfg.enabled)'),false);
  await shot('10-restored');
  // Check the newly reissued user's actual dashboard -> preload -> main -> emulator path.
  const base='http://127.0.0.1:18227/v1/projects/demo-reissue/databases/(default)/documents/temples/'+encodeURIComponent(templeId);
  const headers={Authorization:'Bearer owner','Content-Type':'application/json'};
  async function signal(age=0) {
    const id=require('node:crypto').randomBytes(16).toString('hex');
    const response=await localFetch(base+'/config/pcCheck',{method:'PATCH',headers,
      body:JSON.stringify({fields:{id:{stringValue:id},at:{timestampValue:new Date(Date.now()-age).toISOString()}}})});
    assert.equal(response.status,200);
    return id;
  }
  async function latest(){
    const result=await (await localFetch(base+'/pcStatus',{headers})).json();
    return result.documents.find(d=>d.fields.name.stringValue==='OFFICE-01');
  }
  async function responded(id){
    for(let i=0;i<40;i++){
      await sleep(150);
      const row=await latest();
      if(row.fields.checkId?.stringValue===id)return row.updateTime;
    }
    throw Error('missing check response');
  }
  await run('window.fixtureNetwork(false)');
  const expired=await signal(20000);
  await run('window.fixtureNetwork(true)');
  await sleep(650);
  assert.notEqual((await latest()).fields.checkId?.stringValue,expired);
  await run('window.fixtureNetwork(false)');
  const live=await signal();
  await sleep(250);
  assert.notEqual((await latest()).fields.checkId?.stringValue,live);
  faults.dropBefore=true;
  faults.dropAfter=true;
  const before=faults.attempts;
  await run('window.fixtureNetwork(true)');
  const first=await responded(live);
  assert.ok(!faults.dropBefore && !faults.dropAfter);
  await sleep(2300);
  assert.ok(faults.attempts>=before+3);
  assert.equal((await latest()).updateTime,first,'duplicate write after lost acknowledgement');
  await responded(await signal());
  assert.deepEqual(await run('window.api.loadMembers()'),syncedRows);
  console.log('PASS reconnect, expired request, dropped write, dropped acknowledgement, no duplicates and next request');
  console.log('PASS admin UI assigned replacement, user restored with scheduling off');
  await click(button('로그아웃'),'logout final');
  await wait(q('input[type=password]'),'signed out');
};
