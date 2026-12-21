// Local Firebase demo only. No Solapi client is constructed; the scheduler uses a stub transport.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomBytes,randomUUID}=require('node:crypto');
const {doc,getDocFromServer,setDoc}=require('firebase/firestore');
const ts=require('typescript');
const {cloud}=require('../electron/services/autoSmsCloud.cjs');
const owner={};
const compiled=ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/service/autoSmsOwner.ts'),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
require('node:vm').compileFunction(compiled,['require','exports'])(require,owner);
const id=()=>randomBytes(16).toString('hex');
const port=process.env.SPARK_TEST_PAIR==='2'?18227:18127;
function machine(root,templeId,user,device=id()){
  const dir=fs.mkdtempSync(path.join(root,'pc-'));
  const logPath=path.join(dir,'auto-sms-log.json');
  const readLog=()=>fs.existsSync(logPath)?JSON.parse(fs.readFileSync(logPath,'utf8')):{};
  const data={};
  const store={get:k=>data[k],set:(k,v)=>{data[k]=v},delete:k=>{delete data[k]}};
  let online=true;
  const api={projectId:'demo-reissue',templeId,code:()=>device,active:()=>true,request:async(url,options)=>{
    assert.ok(url.startsWith('https://firestore.googleapis.com/v1/projects/demo-reissue/'));
    if(!online)throw Error('power failure');
    const result=await fetch('http://127.0.0.1:'+port+new URL(url).pathname,{...options,
      headers:{Authorization:'Bearer '+await user.getIdToken(),'Content-Type':'application/json'}});
    if (!result.ok && result.status!==403) console.log('local REST',result.status,(await result.clone().text()).slice(0,180));
    return result;
  }};
  const remote=cloud({...api,request:(...args)=>api.request(...args)},store,logPath,readLog);
  return {device,dir,api,store,data,readLog,logPath,remote,setOnline:value=>{online=value}};
}
async function failover(db,templeId,user,rows,legacy){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'sms-pc-test-'));
  try{
    const a=machine(root,templeId,user), b=machine(root,templeId,user), c=machine(root,templeId,user);
    const claim=async pc=>owner.assignOwner(db,templeId,(await owner.readOwner(db,templeId)).epoch,pc.device,'시험 PC');
    await claim(a);
    a.data.lastAutoSmsRunDate='2030-1-30';
    const incomplete=await a.remote.status();
    if (!incomplete.hasBackup) {
      assert.equal(incomplete.missing,true);
      await assert.rejects(a.remote.restore(incomplete),/누락/);
      console.log('PASS missing legacy log blocked at first backup');
    }
    assert.equal(fs.existsSync(a.logPath),false);
    delete a.data.lastAutoSmsRunDate;
    assert.equal((await b.remote.status()).owner,false);
    const config={time:'00:00',enabled:true,rules:[{type:'1month',enabled:true,template:'시험'}],locationEnabled:{'검증당':true}};
    a.store.set('autoSmsConfig',config);
    const log={};
    for (let i=0;i<110000;i++)log['test-'+i+'-'+randomBytes(12).toString('hex')]='2026-01-01';
    fs.writeFileSync(a.logPath,JSON.stringify(log));
    const status=await a.remote.restore(await a.remote.status());
    Object.assign(log,a.readLog());
    assert.ok(status.ready);
    const info=await getDocFromServer(doc(db,'temples',templeId,'smsNodes',a.device));
    const n=JSON.parse(info.get('manifest'))[status.head].count;
    assert.ok(n>1);
    console.log('PASS 110000 synthetic log entries, compressed encrypted chunks:',n);
    const originalEpoch=status.epoch;
    const request=a.api.request;
    a.api.request=(url,options)=>{
      if(options.body?.includes('bytesValue'))throw Error('interrupted upload');
      return request(url,options);
    };
    await assert.rejects(a.remote.checkpoint(log,config),/interrupted upload/);
    a.api.request=request;
    assert.equal((await a.remote.status()).head,status.head);
    const started=await a.remote.checkpoint({...log,'unknown':{pending:true}},config);
    a.setOnline(false);
    await claim(b);
    await assert.rejects(owner.assignOwner(db,templeId,originalEpoch,c.device,'stale'));
    assert.equal(fs.existsSync(b.logPath),false);
    const good=b.api.request;
    b.api.request=async(url,opts)=>url.includes('/parts/0')?
      Response.json({fields:{payload:{bytesValue:Buffer.alloc(64).toString('base64')}}}):good(url,opts);
    await assert.rejects(b.remote.restore(await b.remote.status()));
    assert.equal(fs.existsSync(b.logPath),false);
    b.api.request=good;
    console.log('PASS interrupted upload left snapshot intact; damaged download rejected before local write');
    await b.remote.restore(await b.remote.status());
    assert.equal(b.data.autoSmsConfig.enabled,false);
    assert.deepEqual(b.readLog(),{...log,'unknown':{pending:true}});
    a.setOnline(true);
    assert.equal((await a.remote.status()).owner,false);
    await assert.rejects(a.remote.finish(started,log,config));
    await assert.rejects(a.remote.checkpoint(log,config));
    assert.equal((await b.remote.status()).pending,status.pending+1);
    await b.remote.checkpoint(b.readLog(),config);
    await b.remote.checkpoint(b.readLog(),config);
    console.log('PASS change during pending request, 3-generation rotation, old PC denied');
    if(rows) await exerciseScheduler({rows,b,c,claim,legacy});
  }finally{fs.rmSync(root,{recursive:true,force:true})}
}
async function exerciseScheduler({rows,b,c,claim,legacy}){
  const filename=require.resolve('../electron/services/autoSmsService.cjs');
  const calls=[];
  const transport={BATCH_LIMIT:4,senderDigits:()=> '000',sendOnce:async(_,messages)=>{
    calls.push(messages.map(m=>m.to));return {};
  }};
  class FixedDate extends Date{constructor(...args){super(...(args.length?args:[2030,0,30,12]));}}
  const session={solapiApiKey:'mock',solapiApiSecret:'mock'};
  const candidates=rows.map((r,i)=>({...r,phone:'0000'+i,DM:'',위치명:'시험',인등번호:String(i+1),최종납부월:'2030-01'}));
  const schedule={enabled:true,time:'00:00',rules:[{type:'1week',enabled:true,template:'fixture'}],locationEnabled:{시험:true}};
  const attach=async (pc,file)=>{
    let tick;
    const mod={exports:{}},local=require('node:module').createRequire(file);
    require('node:vm').compileFunction(fs.readFileSync(file,'utf8'),
      ['module','require','Date','setInterval','clearInterval'])(mod,
        name=>name==='./smsTransport.cjs'?transport:local(name),FixedDate,fn=>{tick=fn;},()=>{});
    const handlers={};
    const ipc={smsCloud:file===legacy?null:pc.api,authorizeSms:async()=>true,handle(k,v){handlers[k]=v}};
    let enabled=false;
    const stop=mod.exports(ipc,pc.store,()=>enabled?session:null,{getPath:()=>pc.dir},()=>true,
      {getAutoSmsCandidates:()=>candidates},(_,n)=>({deliveryStatus:file===legacy && n===1?'unknown':'success',
        successCount:n,failedCount:0,failedTargets:[]}),()=>[]);
    await Promise.resolve();
    enabled=true;
    // Force a due scan, so only the per-recipient record can suppress the batch.
    pc.store.set('lastAutoSmsRunDate','');
    return {tick,stop,pause:handlers['pause-auto-sms'],save:()=>handlers['save-auto-sms-config'](null,schedule),
      get:handlers['get-auto-sms-config'],recover:async()=>handlers['restore-auto-sms-pc'](null,await pc.remote.status())};
  };
  assert.equal(require(path.resolve(legacy,'../../../package.json')).version,'1.0.7');
  const initial=b.readLog();
  let app=await attach(b,filename);
  await app.save();
  await app.tick();
  app.stop();
  assert.deepEqual(calls.map(a=>a.length),[4,1]);
  assert.equal(Object.keys(b.readLog()).length,Object.keys(initial).length+5);
  app=await attach(b,filename);
  assert.equal(app.get().enabled,true);
  await app.tick();
  assert.equal(calls.length,2);
  candidates.push({...candidates[0],인등번호:'999',phone:'0000999'});
  await app.tick();
  app.stop();
  assert.deepEqual(calls.slice(2),[['0000999']]);
  console.log('PASS managed schedule survives restart and sends only new fixture');
  b.setOnline(false);
  await claim(c);
  c.data.lastAutoSmsRunDate='2030-1-9';
  await c.remote.restore(await c.remote.status());
  assert.equal(c.data.lastAutoSmsRunDate,'2030-1-30');
  assert.equal(c.data.autoSmsConfig.enabled,false);
  candidates.forEach((row,i)=>{row.index=9000+i;});
  app=await attach(c,filename);
  await app.save();
  await app.tick();
  c.setOnline(false);
  assert.ok(app.pause());
  assert.equal(app.get().enabled,false);
  c.setOnline(true);
  candidates.push({...candidates[0],인등번호:'998',phone:'0000998'});
  await app.tick();
  assert.equal(calls.length,3);
  await app.save();
  await app.tick();
  assert.deepEqual(calls.slice(3),[['0000998']]);
  app.stop();
  console.log('PASS replacement with changed indexes: 0 duplicates, offline stop retained until explicit reactivation');
}
module.exports={failover,owner,machine};
if(require.main===module){
  const {client,adminClient,loginService}=require('./sparkEmulator.cjs');
  const {createUserWithEmailAndPassword}=require('firebase/auth');
  const {serverTimestamp}=require('firebase/firestore');
  (async()=>{
    const {db}=await adminClient();
    const member=client();
    const {user}=await createUserWithEmailAndPassword(member.auth,id()+'@example.com',randomUUID());
    const templeId='temple-'+id();
    if(process.env.SMS_TEST_LEGACY==='1'){
      for(const [key,fields] of [[templeId,{kind:{stringValue:'temple'}}],
        [user.uid,{templeId:{stringValue:templeId},isActive:{booleanValue:true}}]]){
        const r=await fetch('http://127.0.0.1:'+port+'/v1/projects/demo-reissue/databases/(default)/documents/temples/'+key,{
          method:'PATCH',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify({fields})
        });
        assert.equal(r.status,200);
      }
    }else{
      await setDoc(doc(db,'temples',templeId),{kind:'temple',templeName:'시험',createdAt:serverTimestamp()});
      await setDoc(doc(db,'temples',user.uid),{templeId,isActive:true,createdAt:serverTimestamp()});
    }
    await assert.rejects(owner.assignOwner(member.db,templeId,'',id(),'blocked'));
    const current=doc(member.db,'temples',templeId,'config','solapiV2');
    const demo={solapiApiKey:'demo-only',solapiApiSecret:'fake-only',solapiSenderNumber:'00000000',balance:null};
    await loginService(false,member).saveTempleSolapi(templeId,demo,null);
    assert.deepEqual((await getDocFromServer(current)).data(),demo);
    console.log('PASS first setup on empty config');
    await failover(db,templeId,user);
  })().then(()=>process.exit(0),e=>{console.error(e.message.slice(0,320),e.stack.split('\n').slice(-4));process.exit(1)});
}
