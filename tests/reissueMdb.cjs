// Opt-in only. Arguments: extracted 1.0.7 resources/app, source MDB.
// No installed app is launched. Stage the shipped main, preload and reader in a fresh profile.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const { spawnSync } = require('node:child_process');
const { getDocFromServer, doc, getDocsFromServer, collection, setDoc } = require('firebase/firestore');
const { DatabaseSync } = require('node:sqlite');
const root = path.resolve(__dirname,'..');
const sha = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const snapshot = file => [sha(file),fs.statSync(file).size,fs.statSync(file).mtimeMs];
function stage(tmp,name,from) {
  const dir = path.join(tmp,name,'resources','app');
  fs.mkdirSync(path.join(dir,'dist'),{recursive:true});
  fs.copyFileSync(path.join(from,'package.json'),path.join(dir,'package.json'));
  fs.cpSync(path.join(from,'electron'),path.join(dir,'electron'),{recursive:true});
  fs.writeFileSync(path.join(dir,'dist/index.html'),'<meta http-equiv="Content-Security-Policy" content="default-src '+ "'none'" +'">');
  fs.writeFileSync(path.join(dir,'dist/temple-project.json'),JSON.stringify('demo-reissue'));
  if(name==='old'){
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'package.json'))).version,'1.0.7');
    for(const file of ['main.cjs','preload.cjs','services/templeSession.cjs','helpers/MdbReader.exe']){
      assert.equal(sha(path.join(dir,'electron',file)),sha(path.join(from,'electron',file)));
    }
  } else {
    const compiler=path.join(process.env.SystemRoot,'Microsoft.NET/Framework/v4.0.30319/csc.exe');
    const result=spawnSync(compiler,['/nologo','/target:exe','/platform:x86','/out:MdbReader.exe',
      '/reference:System.Data.dll','/reference:System.Web.Extensions.dll','MdbReader.cs'],
      {cwd:path.join(dir,'electron/helpers'),windowsHide:true});
    assert.equal(result.status,0);
  }
}
function rows(profile) {
  profile = require('../electron/services/templeStorage.cjs').projectStorageRoot(profile,'demo-reissue');
  const names=fs.readdirSync(path.join(profile,'temples'));
  assert.equal(names.length,1);
  const db=new DatabaseSync(path.join(profile,'temples',names[0],'members.db'),{readOnly:true});
  try{
    assert.equal(db.prepare('pragma integrity_check').get().integrity_check,'ok');
    return db.prepare('select * from members order by id').all();
  }finally{db.close()}
}
async function main(){
  assert.equal(process.platform,'win32');
  const release=fs.realpathSync(process.argv[2]),source=fs.realpathSync(process.argv[3]);
  assert.equal(path.extname(source).toLowerCase(),'.mdb');
  assert.ok(!fs.existsSync(source.slice(0,-4)+'.ldb'));
  const original=snapshot(source);
  const parent=fs.realpathSync(os.tmpdir());
  const tmp=fs.mkdtempSync(path.join(parent,'temple-reissue-'));
  const cwd=path.join(tmp,'work'), profile=path.join(cwd,'profile');
  try{
    fs.mkdirSync(profile,{recursive:true});
    const copy=path.join(tmp,'copy.mdb');
    fs.copyFileSync(source,copy,fs.constants.COPYFILE_EXCL);
    assert.equal(sha(copy),original[0]);
    const fixture=require('./upgradeMdbFixture.cjs')(tmp);
    fs.copyFileSync(fixture,path.join(cwd,'test.mdb'),fs.constants.COPYFILE_EXCL);
    stage(tmp,'old',release);
    stage(tmp,'current',root);
    const captures=process.env.SPARK_TEST_PAIR==='2' && process.argv[4] && fs.realpathSync(process.argv[4]);
    if(captures) await (await import('./reissueRenderer.mjs')).buildFixture(path.join(tmp,'renderer'));
    let baseline;
    await require('./sparkEmulator.cjs')(async(phase,info)=>{
      async function start(mode,client,uid,folder=cwd){
        const fields={};
        for(const id of [uid,info.templeId]){
          const data=(await getDocFromServer(doc(client.db,'temples',id))).data();
          fields[id]=Object.fromEntries(Object.entries(data).filter(([,v])=>['string','boolean'].includes(typeof v))
            .map(([k,v])=>[k,{[typeof v+'Value']:v}]));
          if(!data.isActive && id===uid)break;
        }
        const memberToken=mode.startsWith('pc-')?await client.auth.currentUser.getIdToken():undefined;
        const result=await execFile(require('electron'),[path.join(__dirname,'reissueProcess.cjs'),'--user-data-dir='+path.join(folder,'profile')],
          {timeout:90000,windowsHide:true,encoding:'utf8',cwd:root,env:{
            ...process.env,REISSUE_FIXTURE:JSON.stringify({mode,fields,uid,templeId:info.templeId,cwd:folder,memberToken,
              ...(mode==='flow'||mode.startsWith('summary-')?{captures,admin:info.adminLogin,login:info.next.loginId,password:info.next.password}:{})}),
            DROPBOX_UPDATE_MANIFEST_URL:'',ELECTRON_RUN_AS_NODE:undefined,VITE_FIREBASE_API_KEY:''}});
        if(!result.stdout.includes('PASS ')) throw Error(mode+' '+(result.stderr+' '+result.stdout).slice(-650));
        console.log(result.stdout.trim());
        const times=result.stdout.match(/SUMMARY_TIMES (\[.+\])/);
        if(times)return JSON.parse(times[1]);
      }
      if(phase==='before'){
        await start('original',info.old,info.oldUid);
        baseline=rows(profile);
        assert.ok(baseline.length>0);
        if(process.env.SPARK_TEST_PAIR==='2'){
          const {owner,failover}=require('./smsFailover.cjs');
          const {adminDb,templeId,old,oldUid}=info;
          const directory=folder=>{
            const base=require('../electron/services/templeStorage.cjs').projectStorageRoot(path.join(folder,'profile'),'demo-reissue');
            const parent=path.join(base,'temples');
            return path.join(parent,fs.readdirSync(parent)[0]);
          };
          const log=folder=>path.join(directory(folder),'auto-sms-log.json');
          const claim=async folder=>owner.assignOwner(adminDb,templeId,(await owner.readOwner(adminDb,templeId)).epoch,
            fs.readFileSync(path.join(folder,'registration'),'utf8'),'시험 PC');
          const records=Object.fromEntries(baseline.map((row,i)=>[row.source_key,i?new Date().toISOString():{pending:true}]));
          fs.writeFileSync(log(cwd),JSON.stringify(records),{flag:'wx'});
          await start('pc-code',old,oldUid);
          await claim(cwd);
          await start('pc-init',old,oldUid);
          const replacement=path.join(tmp,'replacement');
          fs.mkdirSync(path.join(replacement,'profile'),{recursive:true});
          fs.copyFileSync(fixture,path.join(replacement,'test.mdb'),fs.constants.COPYFILE_EXCL);
          await start('pc-new',old,oldUid,replacement);
          assert.ok(!fs.existsSync(log(replacement)));
          await claim(replacement);
          await start('pc-recover',old,oldUid,replacement);
          assert.deepEqual(JSON.parse(fs.readFileSync(log(replacement))),records);
          assert.deepEqual(rows(path.join(replacement,'profile')).map(r=>r.data_json),baseline.map(r=>r.data_json));
          await start('pc-revoked',old,oldUid);
          const devices=await getDocsFromServer(collection(adminDb,'temples',templeId,'pcStatus'));
          assert.equal(devices.size,2);
          for(const pc of devices.docs){
            assert.equal(pc.get('uid'),oldUid);
            assert.equal(pc.get('online'),false);
            assert.ok(pc.get('seen').toMillis()>0);
            assert.equal(pc.get('version'),require('../package.json').version);
          }
          await assert.rejects(getDocsFromServer(collection(old.db,'temples',templeId,'pcStatus')),{code:'permission-denied'});
          await assert.rejects(setDoc(doc(old.db,'temples',templeId,'pcStatus',devices.docs[0].id),
            {...devices.docs[0].data(),uid:'other'}),{code:'permission-denied'});
          const {serverTimestamp,getDocFromServer}=require('firebase/firestore');
          const activeRef=doc(old.db,'temples',templeId,'pcStatus',devices.docs[0].id);
          const active={...devices.docs[0].data(),online:true,session:'e'.repeat(32),seen:serverTimestamp()};
          await setDoc(activeRef,active);
          await assert.rejects(setDoc(activeRef,{...devices.docs[0].data(),seen:serverTimestamp()}),{code:'permission-denied'});
          const requestRef=doc(old.db,'temples',templeId,'config','pcCheck');
          await assert.rejects(setDoc(requestRef,{id:'a'.repeat(32),at:serverTimestamp()}),{code:'permission-denied'});
          await assert.rejects(getDocFromServer(doc(old.db,'temples','other','config','pcCheck')),{code:'permission-denied'});
          await assert.rejects(setDoc(doc(old.db,'temples',templeId,'pcStatus',devices.docs[0].id),
            {...active,checkId:'b'.repeat(32)}),{code:'permission-denied'});
          const expired='b'.repeat(32);
          const oldRequest=await fetch('http://127.0.0.1:18227/v1/projects/demo-reissue/databases/(default)/documents/temples/'+templeId+'/config/pcCheck',{
            method:'PATCH',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},
            body:JSON.stringify({fields:{id:{stringValue:expired},at:{timestampValue:new Date(Date.now()-20000).toISOString()}}})});
          assert.equal(oldRequest.status,200);
          await assert.rejects(setDoc(doc(old.db,'temples',templeId,'pcStatus',devices.docs[0].id),
            {...active,checkId:expired}),{code:'permission-denied'});
          await setDoc(activeRef,{...active,online:false});
          console.log('PASS expired and missing checks and previous session logout denied');
          console.log('PASS master sees two PCs, member list and forged status denied');
          await failover(adminDb,templeId,old.auth.currentUser,baseline.map(r=>JSON.parse(r.data_json)),
            path.join(release,'electron/services/autoSmsService.cjs'));
        }
      }else if(phase==='retry'){
        await start('retry',info.fresh,info.newUid);
        assert.ok(require('node:util').isDeepStrictEqual(baseline,rows(profile)),'retry changed roster');
        if(captures){
          const profileDoc=doc(info.fresh.db,'temples',info.newUid);
          const lastSync=async()=> (await getDocFromServer(profileDoc)).get('mdbStatus.lastSyncAt');
          const [initial,offline]=await start('summary-offline',info.fresh,info.newUid);
          assert.equal(await lastSync(),initial);
          const [recovered,online]=await start('summary-online',info.fresh,info.newUid);
          assert.equal(recovered,offline);
          assert.equal(await lastSync(),online);
          assert.deepEqual(rows(profile).map(r=>r.data_json),baseline.map(r=>r.data_json));
          console.log('PASS real offline quit, restart, cloud recovery, online window close, member payloads preserved');
        }
      }else{
        await start('retired',info.old,info.oldUid);
        await start('reissued',info.fresh,info.newUid);
        await start('reopened',info.fresh,info.newUid);
        assert.deepEqual(rows(profile),baseline,'roster changed before manual sync');
        if(captures){
          fs.cpSync(path.join(tmp,'renderer'),path.join(tmp,'current/resources/app/dist'),{recursive:true});
          const extra=require('./smsFailover.cjs').machine(tmp,info.templeId,info.fresh.auth.currentUser);
          const presence=require('../electron/services/pcPresence.cjs').startPresence(extra.api,info.newUid,'1.0.8','OFFICE-03');
          const check={};
          const ts=require('typescript');
          const js=ts.transpileModule(fs.readFileSync(path.join(root,'src/service/pcCheck.ts'),'utf8'),
            {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
          require('node:vm').compileFunction(js,['require','exports'])(require,check);
          const replies=[];
          const stop=check.watchPcChecks(info.fresh.db,info.templeId,async id=>{
            replies.push(id);
            return presence.reply(id);
          });
          try{
            await presence.ready;
            // A fresh login without a reply must still time out.
            const url='http://127.0.0.1:18227/v1/projects/demo-reissue/databases/(default)/documents/temples/'+info.templeId+'/pcStatus/'+'a'.repeat(64);
            const stale=await fetch(url,{method:'PATCH',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},
              body:JSON.stringify({fields:{uid:{stringValue:info.newUid},name:{stringValue:'OFFICE-04'},version:{stringValue:'1.0.7'},
                online:{booleanValue:true},seen:{timestampValue:new Date(Date.now()).toISOString()}}})});
            assert.equal(stale.status,200);
            await start('flow',info.fresh,info.newUid);
            assert.equal(new Set(replies).size,2);
            assert.equal(replies.length,2);
          }finally{stop();await presence.close();}
          const after=rows(profile);
          const changed=Object.keys(baseline[0]).filter(k=>after.some((r,i)=>r[k]!==baseline[i]?.[k]));
          console.log('manual MDB resync changed columns',changed);
          // commitMdbFullSync replaces the rows. Only SQLite row identities and insert times are regenerated.
          assert.equal(after.length,baseline.length);
          assert.ok(changed.every(k=>['id','created_at','synced_at'].includes(k)),'manual sync changed member data');
          baseline=after;
        }
        console.log('PASS SQLite account switch and manual sync member data:',baseline.length);
      }
    });
    assert.equal(sha(copy),original[0]);
  }finally{
    if(path.dirname(tmp)===parent && fs.realpathSync(tmp)===tmp && /^temple-reissue-[a-zA-Z0-9]+$/.test(path.basename(tmp)))
      fs.rmSync(tmp,{recursive:true,maxRetries:5,retryDelay:250});
    assert.deepEqual(snapshot(source),original);
    console.log('Original MDB SHA-256, size, mtime unchanged');
  }
}
main().then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});
