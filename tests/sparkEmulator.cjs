// Opt-in. Only the local demo project; no ADC, deployed rules or production clients.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const path = require('node:path');
const {initializeApp} = require('firebase/app');
const {initializeAuth, inMemoryPersistence, connectAuthEmulator, signInWithEmailAndPassword, createUserWithEmailAndPassword} = require('firebase/auth');
const {getFirestore, connectFirestoreEmulator, doc, getDocFromServer, setDoc, getDocsFromServer, collection, updateDoc, onSnapshot,serverTimestamp,disableNetwork,enableNetwork} = require('firebase/firestore');
const projectId = 'demo-reissue';
const localPair = process.env.SPARK_TEST_PAIR === '2';
const authEndpoint = 'http://127.0.0.1:' + (localPair ? 19227 : 19127);
const options = {projectId,apiKey:'demo-key',appId:'demo',authDomain:'demo-reissue.firebaseapp.com'};
const configure = auth => connectAuthEmulator(auth, authEndpoint, {disableWarnings:true});
const sdk = {};
const ts = require('typescript');
const fs = require('node:fs');
const code = ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../src/service/sparkAccounts.ts'),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
require('node:vm').compileFunction(code,['require','exports'])(require,sdk);
function client() {
  const app = initializeApp(options,randomUUID());
  const auth = initializeAuth(app,{persistence:inMemoryPersistence});
  configure(auth);
  const db = getFirestore(app);
  connectFirestoreEmulator(db,'127.0.0.1',localPair ? 18227 : 18127);
  return {auth,db};
}
function loginService(legacy,connection=client()) {
  const config = {...connection, isFirebaseConfigured:true, sparkAccounts:!legacy,
    configureAuthPersistence:async()=>{},resetSignedOutStore:async()=>{
      const app=config.db.app;
      await require('firebase/firestore').terminate(config.db);
      config.db=getFirestore(app);
      connectFirestoreEmulator(config.db,'127.0.0.1',localPair?18227:18127);
    }};
  const source = legacy ? require('node:child_process').execFileSync('git',
    ['show','26cb589:src/service/firebaseSyncService.ts'],{cwd:path.resolve(__dirname,'..'),encoding:'utf8'})
    : fs.readFileSync(path.resolve(__dirname,'../src/service/firebaseSyncService.ts'),'utf8');
  const compiled = ts.transpileModule(source,
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const api = {};
  const events=new EventTarget();
  const firestore=require('firebase/firestore');
  api.transactions=0;
  const measured={...firestore,runTransaction(...args){
    api.transactions++;
    return firestore.runTransaction(...args);
  }};
  require('node:vm').compileFunction(compiled,['require','exports','window'])(
    name=>name==='./firebaseConfig'?config:name==='./sparkAccounts'?sdk:name==='firebase/firestore'?measured:require(name),api,events);
  api.setOnline=async value=>{
    await (value?enableNetwork:disableNetwork)(config.db);
    events.dispatchEvent(new Event(value?'online':'offline'));
  };
  return api;
}
async function adminClient() {
  const {auth,db} = client();
  const id = randomUUID().slice(0,12);
  const adminLogin={email:id+'@example.com',password:randomUUID()};
  const master = await createUserWithEmailAndPassword(auth, adminLogin.email,adminLogin.password);
  const response = await fetch(authEndpoint+'/identitytoolkit.googleapis.com/v1/projects/'+projectId+'/accounts:update',{
    method:'POST',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},
    body:JSON.stringify({localId:master.user.uid,customAttributes:JSON.stringify({masterAdmin:true})})
  });
  assert.equal(response.status,200);
  await master.user.getIdToken(true);
  return {auth,db,id,master,adminLogin};
}
async function test(hook=async()=>{}) {
  const {auth,db,id,master,adminLogin}=await adminClient();
  const admin = sdk.sparkAdmin(db,auth,sdk.isolatedSignup(options,configure));
  const templeId = 'temple-'+id;
  const input = {templeId,loginId:'trial'+id,password:randomUUID(),requestId:randomUUID()};
  await admin.createTemple('시험사찰',id);
  await admin.setTempleElectronicLabel(templeId,true);
  // A real legacy login used a fixed Auth address and had no routing documents.
  const signup=sdk.isolatedSignup(options,configure);
  const legacyUid=await signup.create(input.loginId+'@temple-manager.app',input.password);
  await setDoc(doc(db,'temples',legacyUid),{loginId:input.loginId,templeId,isActive:true,createdAt:serverTimestamp()});
  await assert.rejects(admin.createTempleAccount({...input,loginId:input.loginId.toUpperCase()}));
  const current = async ()=>(await admin.listTemples()).temples.find(t=>t.id===templeId);
  const oldUid = (await current()).accounts[0].uid;
  const old = client(), fresh=client();
  const login = input.loginId+'@temple-manager.app';
  const signin = (client,email,pw)=>signInWithEmailAndPassword(client.auth,email,pw);
  assert.equal((await signin(old,login,input.password)).user.uid,oldUid);
  const oldRef = doc(old.db,'temples',oldUid);
  const shared = doc(old.db,'temples',templeId,'config','solapiV2');
  const fixture={balance:77,solapiApiKey:'demo-only',solapiApiSecret:'fake-only',solapiSenderNumber:'00000000'};
  const activeSettings=loginService(false,old);
  await updateDoc(oldRef,{mdbStatus:{filePath:'test-only.mdb'},locationStats:{old:{total:5}}});
  await activeSettings.syncTempleSummary(oldUid,{mdbStatus:{state:'idle',rowCount:5},locationStats:{new:{total:5}}});
  const summary=(await getDocFromServer(oldRef)).data();
  assert.equal(summary.mdbStatus.filePath,'test-only.mdb');
  assert.equal(summary.mdbStatus.rowCount,5);
  assert.deepEqual(summary.locationStats,{new:{total:5}});
  assert.equal(summary.templeId,templeId);
  assert.equal(summary.isActive,true);
  console.log('PASS summary preserves existing metadata and removes obsolete derived counts');
  await activeSettings.saveTempleSolapi(templeId,fixture,null);
  await activeSettings.saveTempleSolapiBalance(templeId,fixture,77);
  const before=activeSettings.transactions;
  for(let n=0;n<600;n++)await activeSettings.saveTempleSolapiBalance(templeId,fixture,77,77);
  assert.equal(activeSettings.transactions,before);
  await setDoc(doc(oldRef,'config','settings'),{settings:{warningDays:47}});
  await assert.rejects(admin.deleteTemple(templeId));
  await assert.rejects(updateDoc(oldRef,{isActive:false}),{code:'permission-denied'});
  await assert.rejects(getDocsFromServer(collection(fresh.db,'loginRoutes')),{code:'permission-denied'});
  await assert.rejects(getDocsFromServer(collection(old.db,'loginOwners')),{code:'permission-denied'});
  await hook('before',{oldUid,templeId,input,old,login,adminDb:db});
  const until=async check=>{
    for(let i=0;i<160;i++){
      if(check())return;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    throw Error('Solapi session timeout');
  };
  let live;
  const stopSmsWatch=activeSettings.watchTempleSolapi(templeId,value=>{live=value;},()=>assert.fail('watch failed'));
  await until(()=>live?.balance===77);
  assert.deepEqual(live,fixture);
  await activeSettings.saveTempleSolapiBalance(templeId,fixture,0);
  await until(()=>live?.balance===0);
  await activeSettings.saveTempleSolapiBalance(templeId,fixture,77);
  await until(()=>live?.balance===77);
  await assert.rejects(activeSettings.saveTempleSolapi(templeId,fixture,null),{code:'sms-settings-changed'});
  await assert.rejects(activeSettings.saveTempleSolapi(templeId,fixture,{...fixture,solapiApiSecret:'outdated'}),{code:'sms-settings-changed'});
  assert.deepEqual((await getDocFromServer(shared)).data(),fixture);
  stopSmsWatch();
  console.log('PASS new setup, balance and concurrent edit protection');
  const previous=loginService(true), updated=loginService(false);
  for(const app of [previous,updated]){
    assert.equal((await app.loginTempleAccount(input.loginId,input.password)).account.uid,oldUid);
  }
  const listeners = [previous,updated].map(app=>{
    const ready=Promise.withResolvers(), closed=Promise.withResolvers();
    const unsubscribe=app.observeTempleAuthState(state=>{
      if(state.status==='authenticated')ready.resolve();
      if(state.status==='signed-out')closed.resolve();
    });
    return {ready:ready.promise,closed:closed.promise,unsubscribe};
  });
  await Promise.all(listeners.map(x=>x.ready));
  let stop;
  const inactive = new Promise((resolve,reject)=>{
    stop=onSnapshot(oldRef,s=>{if(s.get('isActive')===false)resolve()},reject);
  });
  await admin.deleteTempleAccount(oldUid);
  await inactive;
  await Promise.all(listeners.map(x=>x.closed));
  listeners.forEach(x=>x.unsubscribe());
  stop();
  assert.equal((await current()).retired[0].uid,oldUid);
  await assert.rejects(getDocFromServer(shared),{code:'permission-denied'});
  await assert.rejects(getDocFromServer(doc(oldRef,'config','settings')),{code:'permission-denied'});
  await assert.rejects(updateDoc(doc(db,'temples',oldUid),{isActive:true}),{code:'permission-denied'});
  await assert.rejects(sdk.resolveLogin(fresh.db,login));
  await assert.rejects(admin.createTempleAccount({...input,requestId:randomUUID()}));
  const next = {...input,requestId:randomUUID(),replaces:oldUid,password:randomUUID()};
  await assert.rejects(admin.createTempleAccount({...next,templeId:'another'}));
  await admin.createTempleAccount(next);
  await admin.createTempleAccount(next);
  await assert.rejects(admin.createTempleAccount({...next,requestId:randomUUID()}));
  const result=await current();
  assert.equal(result.accounts.length,1);
  assert.equal(result.retired.length,0);
  assert.equal(result.electronicLabel,true);
  assert.equal(result.solapiBalance,77);
  const alias=await sdk.resolveLogin(fresh.db,login.toUpperCase());
  assert.notEqual(alias,login);
  await assert.rejects(signin(fresh,alias,input.password));
  await assert.rejects(signin(fresh,login,next.password));
  const newUid=(await signin(fresh,alias,next.password)).user.uid;
  assert.equal(newUid,result.accounts[0].uid);
  assert.notEqual(oldUid,newUid);
  for(const app of [previous,updated]){
    assert.equal((await app.loginTempleAccount(input.loginId,input.password)).ok,false);
  }
  assert.equal((await previous.loginTempleAccount(input.loginId,next.password)).ok,false);
  assert.equal((await updated.loginTempleAccount(input.loginId,next.password)).account.uid,newUid);
  console.log('PASS 1.0.7 source and new login: session termination, retired password and replacement password');
  assert.equal((await getDocFromServer(doc(fresh.db,'temples',newUid))).get('templeId'),templeId);
  assert.equal((await getDocFromServer(doc(fresh.db,shared.path))).get('balance'),77);
  await assert.rejects(getDocFromServer(doc(fresh.db,oldRef.path,'config','settings')),{code:'permission-denied'});
  assert.equal((await signin(old,login,input.password)).user.uid,oldUid);
  assert.equal((await getDocFromServer(oldRef)).get('isActive'),false);
  await assert.rejects(updateDoc(oldRef,{isActive:true}),{code:'permission-denied'});
  assert.equal(auth.currentUser.uid,master.user.uid);
  await hook('after',{oldUid,templeId,input,old,fresh,newUid,next,login,adminLogin});
  await admin.deleteTempleAccount((await current()).accounts[0].uid);
  const issuance={...input,loginId:'new'+id,requestId:randomUUID()};
  let orphan;
  const broken=sdk.sparkAdmin(db,auth,{async create(email,pw){
    orphan={email,uid:await signup.create(email,pw)};
    throw Object.assign(new Error('lost Auth response'),{code:'auth/network-request-failed'});
  }});
  await assert.rejects(broken.createTempleAccount(issuance),/lost Auth response/);
  assert.equal((await current()).accounts.length,0);
  const denied=client();
  await signin(denied,orphan.email,issuance.password);
  await assert.rejects(getDocFromServer(doc(denied.db,shared.path)),{code:'permission-denied'});
  const retry={...issuance,password:randomUUID(),requestId:randomUUID()};
  await admin.createTempleAccount(retry);
  await admin.createTempleAccount(retry); // commit response lost
  const restored=(await current()).accounts;
  assert.equal(restored.length,1);
  assert.notEqual(restored[0].uid,orphan.uid);
  assert.equal((await updated.loginTempleAccount(retry.loginId,issuance.password)).ok,false);
  assert.equal((await updated.loginTempleAccount(retry.loginId,retry.password)).account.uid,restored[0].uid);
  assert.equal((await previous.loginTempleAccount(retry.loginId,retry.password)).ok,false);
  await hook('retry',{templeId,next:retry,old:denied,newUid:restored[0].uid,fresh:{db}});
  const ready=Promise.withResolvers(), offline=Promise.withResolvers(), revoked=Promise.withResolvers();
  const unsubscribe=updated.observeTempleAuthState(state=>{
    if(state.status==='authenticated') (state.account.offline?offline:ready).resolve();
    if(['signed-out','verification-error'].includes(state.status))revoked.resolve();
  });
  await ready.promise;
  await updated.setOnline(false);
  await offline.promise;
  await admin.deleteTempleAccount(restored[0].uid);
  await updated.setOnline(true);
  await revoked.promise;
  unsubscribe();
  console.log('PASS interrupted signup, safe same-ID retry, commit replay, unapproved UID denied, offline retirement detected');
  await admin.deleteTemple(templeId);
  const removed=doc(db,'temples',templeId);
  const deletion=(await getDocFromServer(removed)).get('templeDeletedAt');
  assert.ok(deletion);
  await admin.deleteTemple(templeId);
  assert.ok(deletion.isEqual((await getDocFromServer(removed)).get('templeDeletedAt')));
  await assert.rejects(admin.setTempleElectronicLabel(templeId,true));
  assert.equal(await current(),undefined);
  // Legacy documents double as both the account and the temple.
  const legacyId=String(parseInt(id.slice(0,8),16)+1000);
  const combined=client();
  const uid=(await createUserWithEmailAndPassword(combined.auth,legacyId+'@temple-manager.app',randomUUID())).user.uid;
  const seed=await fetch('http://127.0.0.1:'+(localPair?18227:18127)+'/v1/projects/demo-reissue/databases/(default)/documents/temples/'+uid,{
    method:'PATCH',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},
    body:JSON.stringify({fields:{loginId:{integerValue:legacyId},isActive:{booleanValue:true},templeName:{integerValue:'123'}}})
  });
  assert.equal(seed.status,200);
  const personal=doc(combined.db,'temples',uid,'config','settings');
  await setDoc(personal,{settings:{...fixture,unrelated:true}});
  assert.equal((await getDocFromServer(doc(combined.db,'temples',uid,'config','solapiV2'))).exists(),false);
  assert.equal((await getDocFromServer(personal)).data().settings.unrelated,true);
  console.log('PASS personal preferences remain separate from SMS config');
  const testUser=client();
  await admin.createTemple('상태 시험',id+'-flags');
  const flagGroup=templeId+'-flags';
  const pending=(await createUserWithEmailAndPassword(testUser.auth,'pending'+id+'@temple-manager.app',randomUUID())).user.uid;
  for(const flag of ['creationPending','deletionPending','retired']){
    const res=await fetch('http://127.0.0.1:'+(localPair?18227:18127)+'/v1/projects/demo-reissue/databases/(default)/documents/temples/'+pending,{
      method:'PATCH',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},
      body:JSON.stringify({fields:{templeId:{stringValue:flagGroup},isActive:{booleanValue:true},[flag]:{booleanValue:true}}})
    });
    assert.equal(res.status,200);
    await assert.rejects(getDocFromServer(doc(testUser.db,'temples',flagGroup,'config','solapiV2')),{code:'permission-denied'});
    await assert.rejects(setDoc(doc(testUser.db,'temples',pending,'config','settings'),{settings:{}}),{code:'permission-denied'});
  }
  console.log('PASS conflicting status flags denied');
  let replaces=uid;
  for(let i=0;i<2;i++){
    await admin.deleteTempleAccount(replaces);
    const race=await Promise.allSettled([1,2].map(()=>admin.createTempleAccount({
      templeId:uid,loginId:legacyId,replaces,password:randomUUID(),requestId:randomUUID()
    })));
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1,JSON.stringify(race));
    const entry=(await admin.listTemples()).temples.find(t=>t.id===uid);
    assert.equal(entry.accounts.length,1);
    assert.equal(entry.name,'123');
    replaces=entry.accounts[0].uid;
  }
  const raceId='temple-'+id+'-race';
  await admin.createTemple('동시 처리 시험',id+'-race');
  const competing=await Promise.allSettled([
    admin.createTempleAccount({templeId:raceId,loginId:'race'+id,password:randomUUID(),requestId:randomUUID()}),
    admin.deleteTemple(raceId)
  ]);
  assert.equal(competing.filter(r=>r.status==='fulfilled').length,1,JSON.stringify(competing));
  const group=(await getDocFromServer(doc(db,'temples',raceId))).data();
  assert.equal(!!group.templeDeletedAt,competing[1].status==='fulfilled');
  assert.equal(group.membershipVersion??0,competing[0].status==='fulfilled'?1:0);
  console.log('PASS competing temple deletion and issuance');
  console.log('PASS legacy combined profile, concurrent and repeated reissue');
  console.log('PASS Spark emulator: six actions, UID change, former session blocked, master retained, tenant and settings isolation');
}
module.exports=test;
module.exports.client=client;
module.exports.loginService=loginService;
module.exports.adminClient=adminClient;
if(require.main===module){
  const timer=setTimeout(()=>{console.error('emulator timeout');process.exit(1)},60000);
  test().then(()=>{clearTimeout(timer);process.exit(0)},e=>{console.error(e);process.exit(1)});
}
