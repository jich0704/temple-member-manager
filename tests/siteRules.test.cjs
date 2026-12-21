const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const rules = import('../scripts/site-rules.mjs');
const release = import('../scripts/publish-site.mjs');
const sites = import('../scripts/release-sites.mjs');
const pause = async () => {};
const source = content => ({files:[{name:'firestore.spark.rules',content}]});

async function example(project, fault = '') {
  const {rulesClient,publishSite} = await rules;
  const root = 'projects/'+project, release = root+'/releases/cloud.firestore';
  const before=root+'/rulesets/old', after=root+'/rulesets/new';
  const state={active:before, feed:{version:'1.0.7'}, rev:1, patches:[], writes:[], tests:0, snapshots:[]};
  const client = rulesClient(project,'fake', async (url,options) => {
    const prefix='https://firebaserules.googleapis.com/v1/';
    assert.ok(url.startsWith(prefix+root));
    const key=url.slice(prefix.length);
    const json=options.body && JSON.parse(options.body);
    assert.equal(options.headers.Authorization,'Bearer fake');
    if (key===release && options.method==='GET') return Response.json({name:key,rulesetName:state.active});
    if (key===before || key===after) {
      const content=key===before ? 'old' : fault==='wrong-source' ? 'wrong' : 'new';
      return Response.json({name:key,source:source(content)});
    }
    if (key===root+':test') {
      assert.deepEqual(json.source,source('new'));
      state.tests++;
      return Response.json({issues:[{severity:fault==='compile'?'ERROR':'WARNING'}]});
    }
    if (key===root+'/rulesets') return Response.json({name:fault==='foreign'?'projects/another/rulesets/x':after});
    assert.equal(key,release);
    assert.equal(options.method,'PATCH');
    const target=json.release.rulesetName;
    assert.equal(json.release.name,release);
    assert.ok(state.snapshots.length);
    state.patches.push(target);
    if (fault==='denied') return new Response('',{status:403});
    if (fault==='retry' && target===before && state.patches.length===2) throw Error('network');
    state.active=target;
    if (fault==='lost-patch' && target===after) throw Error('lost response');
    return Response.json({name:key,rulesetName:target});
  });
  const feed={
    read:async()=>({data:state.feed,rev:state.rev}),
    async write(data,rev) {
      assert.equal(rev,state.rev);
      if (fault==='conflict') { state.feed={version:'external'}; throw Error('conflict'); }
      state.writes.push(data.version);
      state.feed=data;
      state.rev++;
      if (data.version==='1.0.8' && fault==='lost-upload') throw Error('lost response');
    },
    async verify(next) {
      assert.deepEqual(next,state.feed);
      if (fault==='concurrent') state.active=root+'/rulesets/other';
      if (['public','retry','concurrent'].includes(fault)) throw Error('broken link');
    },
  };
  const options={rules:client,feed,content:'new',pause,compose:()=>({version:'1.0.8'}),
    save:s=>state.snapshots.push(structuredClone(s)),
    cancelled:()=>fault==='cancel' && state.active===after};
  return {before,after,state,options,run:changes=>publishSite({...options,...changes})};
}

test('two customers succeed independently while a third rolls back both resources',async()=>{
  const apps=await Promise.all(['alpha-test','bravo-test','charlie-test'].map((p,i)=>example(p,i===1?'public':'')));
  const statuses=await Promise.allSettled(apps.map(a=>a.run()));
  assert.deepEqual(statuses.map(x=>x.status),['fulfilled','rejected','fulfilled']);
  for(const [i,{before,after,state}] of apps.entries()){
    assert.equal(state.active,i===1?before:after);
    assert.equal(state.feed.version,i===1?'1.0.7':'1.0.8');
    assert.equal(state.snapshots.at(-1).done,true);
    assert.deepEqual(state.snapshots[0].original,source('old'));
  }
});

for(const fault of ['compile','wrong-source','foreign','denied','lost-patch','lost-upload','public','retry','cancel']){
  test('failed site preserves its prior rules and feed: '+fault,async()=>{
    const app=await example('alpha-test',fault);
    await assert.rejects(app.run());
    assert.equal(app.state.active,app.before);
    assert.deepEqual(app.state.feed,{version:'1.0.7'});
    if(['compile','wrong-source','foreign'].includes(fault))assert.deepEqual(app.state.patches,[]);
    if(['lost-upload','public','retry'].includes(fault))assert.deepEqual(app.state.writes,['1.0.8','1.0.7']);
    else assert.deepEqual(app.state.writes,[]);
  });
}

test('concurrent changes are preserved and rollback failure is reported',async()=>{
  const a=await example('alpha-test','concurrent');
  await assert.rejects(a.run(),AggregateError);
  assert.match(a.state.active,/other$/);
  assert.equal(a.state.feed.version,'1.0.7');
  const b=await example('bravo-test','conflict');
  await assert.rejects(b.run(),AggregateError);
  assert.equal(b.state.feed.version,'external');
  assert.equal(b.state.active,b.before);
});

test('recovery can repeat after runner interruption without republishing',async()=>{
  const {restore}=await rules;
  const {run,state,before,options}=await example('alpha-test');
  await run();
  const journal=state.snapshots[1];
  for(let i=0;i<2;i++) await restore(journal,options.rules,options.feed,pause);
  assert.equal(state.active,before);
  assert.deepEqual(state.writes,['1.0.8','1.0.7']);
});

test('app-only checks exact source, no rule creation or patch',async()=>{
  const a=await example('alpha-test');
  await assert.rejects(a.run({appOnly:true}),/단독/);
  await a.run({appOnly:true,content:'old'});
  assert.equal(a.state.tests,0);
  assert.deepEqual(a.state.patches,[]);
  assert.deepEqual(a.state.writes,['1.0.8']);
});

test('installer metadata from two platforms produces one feed, single-platform leaves the other intact',async()=>{
  const {assemble}=await release;
  const site={id:'A',projectId:'alpha-test'}, version='1.0.8';
  const url='https://www.dropbox.com/s/test/';
  const parts=['win','mac'].map(platform=>({deployment:'A',platform,manifestUrl:url+'feed.json',
    entry:{projectId:site.projectId,version,sha512:Buffer.alloc(64).toString('base64'),size:72,
      ...(platform==='win'?{installerUrl:url+'win.exe'}:{dmgUrl:url+'mac.dmg'})}}));
  const feed=assemble(site,{},parts,version);
  assert.equal(feed.win.version,feed.mac.version);
  assert.equal(feed.installerUrl,feed.win.installerUrl);
  assert.deepEqual(assemble(site,feed,[parts[1]],version),feed);
  assert.throws(()=>assemble({...site,id:'B'},feed,parts,version));
  assert.throws(()=>assemble(site,{projectId:site.projectId,win:{version:'1.0.9'}},parts,version));
  assert.throws(()=>assemble(site,{},[],version));
});

test('different customer credentials cannot be substituted',async()=>{
  const {identity}=await release;
  const cfg={email:'deploy@alpha-test.iam.gserviceaccount.com',provider:'projects/123/locations/global/workloadIdentityPools/github/providers/actions'};
  const catalog=JSON.stringify({'alpha-test':cfg,'bravo-test':cfg});
  assert.deepEqual(identity('alpha-test',catalog),cfg);
  assert.throws(()=>identity('bravo-test',catalog));
  assert.throws(()=>identity('charlie-test',catalog));
});

test('Dropbox conditional update refuses missing revisions and never overwrites silently',async t=>{
  const {downloadSmallJson,uploadSmallFile}=await import('../scripts/dropbox-api.mjs');
  const original=global.fetch;t.after(()=>{global.fetch=original;});
  global.fetch=async()=>Response.json({});
  await assert.rejects(downloadSmallJson('fake','/x',{withRevision:true}));
  global.fetch=async()=>Response.json({v:1},{headers:{'dropbox-api-result':'{"rev":"123"}'}});
  const feed=await downloadSmallJson('fake','/x',{withRevision:true});
  assert.deepEqual(feed,{data:{v:1},rev:'123'});
  global.fetch=async (_,opts)=>{
    assert.deepEqual(JSON.parse(opts.headers['Dropbox-API-Arg']).mode,{'.tag':'update',update:'123'});
    return new Response('',{status:409});
  };
  await assert.rejects(uploadSmallFile('fake','/x','{}',{revision:feed.rev}),/409/);
});

test('workflow keeps per-customer dependencies and never deploys from the local script',async()=>{
  const yaml=require('js-yaml');
  const workflow=name=>yaml.load(fs.readFileSync(path.resolve('.github/workflows/'+name+'.yml'),'utf8'));
  const top=workflow('dropbox-release').jobs;
  assert.equal(top.release.strategy['fail-fast'],false);
  assert.equal(top.release.uses,'./.github/workflows/site-release.yml');
  const jobs=workflow('site-release').jobs;
  for(const os of ['win','mac']){
    assert.equal(jobs[os].steps.find(x=>x.id==='stage').env.SITE_STAGE,'true');
    assert.equal(jobs[os].permissions,undefined);
  }
  assert.deepEqual(jobs.publish.needs,['validate','win','mac']);
  assert.equal(jobs.publish.permissions['id-token'],'write');
  assert.match(jobs.publish.steps.at(-1).run,/recover/);
  assert.equal(jobs.rescue.needs,'publish');
  assert.match(jobs.rescue.steps.at(-1).run,/rescue/);
  const backup=jobs.publish.steps.findIndex(step=>step.id==='backup');
  assert.ok(backup>0 && backup<jobs.publish.steps.findIndex(step=>step.id==='publish'));
  assert.equal(jobs.publish.steps[backup].with.name,jobs.rescue.steps.find(step=>step.uses?.includes('download-artifact')).with.name);
  assert.doesNotMatch(fs.readFileSync('scripts/deploy-production.mjs','utf8'),/firebase-tools|deployFirebaseBackend/);
  const {stageName}=await sites;
  assert.equal(stageName({GITHUB_RUN_ID:'45',GITHUB_RUN_ATTEMPT:'2'},'mac'),'stage-45-2-mac.json');
});

test('offline CLI stages Windows and macOS, restores on lost response, then publishes both together',async t=>{
  const {deploymentSites}=await sites;
  const {spawnSync}=require('node:child_process');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'offline-release-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const write=(name,value)=>fs.writeFileSync(path.join(dir,name),JSON.stringify(value));
  const read=name=>JSON.parse(fs.readFileSync(path.join(dir,name)));
  const cfg=id=>({appId:'1:123:web:abc',projectId:id,authDomain:id+'.firebaseapp.com',
    storageBucket:id+'.appspot.com',apiKey:'unit',messagingSenderId:'123'});
  const a=cfg('alpha-test'),main=cfg('temple-member-manager');
  const env={...process.env,CI:'true',VITE_FIREBASE_PROJECT_ID:main.projectId,
    VITE_FIREBASE_API_KEY:main.apiKey,VITE_FIREBASE_APP_ID:main.appId,VITE_FIREBASE_AUTH_DOMAIN:main.authDomain,
    VITE_FIREBASE_MESSAGING_SENDER_ID:'123',VITE_FIREBASE_STORAGE_BUCKET:main.storageBucket,
    FIREBASE_SITES_JSON:JSON.stringify([a]),DROPBOX_DEPLOY_FOLDER:'',DROPBOX_APP_KEY:'unit-test',
    DROPBOX_REFRESH_TOKEN:'dummy',RULES_ACCESS_TOKEN:'fake',GITHUB_RUN_ID:'987',GITHUB_RUN_ATTEMPT:'1',
    GITHUB_REF:'refs/heads/production',SITE_PLATFORM:'both',RUNNER_TEMP:dir,GITHUB_OUTPUT:path.join(dir,'out')};
  const config=deploymentSites({...env,FIREBASE_SITES_JSON:JSON.stringify([{},a])},{isolate:true});
  assert.ok(config[1].error);
  env.DEPLOYMENT_ID=config[2].id;
  const initial={projectId:a.projectId,version:'1.0.7'};
  const feed='dropbox-latest.json';
  write('state.json',{rules:'projects/alpha-test/rulesets/old',old:source('old'),rev:1,[feed]:initial});
  write('offline.fixture',true);
  write('package.json',{version:'1.0.8',build:{productName:'QA'}});
  write('firebase.spark.json',{firestore:{rules:'rules'}});
  write('rules','new');
  fs.mkdirSync(path.join(dir,'dist'));
  write('dist/temple-project.json',a.projectId);
  fs.mkdirSync(path.join(dir,'release/dropbox'),{recursive:true});
  for(const name of ['QA Setup 1.0.8.exe','QA 1.0.8.zip','QA 1.0.8.dmg'])write('release/dropbox/'+name,'fixture');
  function run(script,args,extra,expected=0){
    const child=spawnSync(process.execPath,['--require',path.resolve('tests/siteReleaseFixture.cjs'),path.resolve('scripts/'+script+'.mjs'),args],
      {env:{...env,...extra},cwd:dir,encoding:'utf8',timeout:15000});
    assert.equal(child.status,expected,child.stderr+' '+child.stdout);
    return child;
  }
  for(const platform of ['win','mac']){
    fs.writeFileSync(env.GITHUB_OUTPUT,'');
    // Only macOS was retried. The successful Windows artifact still belongs to attempt 1.
    env.GITHUB_RUN_ATTEMPT=platform==='win'?'1':'2';
    run('release-dropbox','--'+platform,{FIXTURE_OS:platform,SITE_STAGE:'true',VITE_FIREBASE_PROJECT_ID:a.projectId,DROPBOX_DEPLOY_FOLDER:config[2].folder});
    env[platform.toUpperCase()+'_DIGEST']=fs.readFileSync(env.GITHUB_OUTPUT,'utf8').trim().split('=')[1];
    env[platform.toUpperCase()+'_ATTEMPT']=env.GITHUB_RUN_ATTEMPT;
    assert.deepEqual(read('state.json')[feed],initial);
  }
  env.GITHUB_RUN_ATTEMPT='3';
  const broken=run('publish-site','prepare',{BAD_LINK:'1'},1);
  assert.match(broken.stderr,/HTML/);
  assert.equal(read('state.json').new,undefined);
  assert.equal(read('state.json').rev,1);
  run('publish-site','prepare',{});
  run('publish-site','publish',{RECOVERY_ARTIFACT_ID:''},1);
  assert.equal(read('state.json').rev,1);
  assert.match(read('state.json').rules,/old$/);
  env.RECOVERY_ARTIFACT_ID='98765';
  const failure=run('publish-site','publish',{LOSE_ACK:'1'},1);
  assert.match(failure.stderr,/원복 확인 완료/);
  assert.deepEqual(read('state.json')[feed],initial);
  assert.match(read('state.json').rules,/old$/);
  run('publish-site','prepare',{});
  run('publish-site','publish',{INTERRUPT_AFTER_WRITE:'1'},78);
  assert.match(read('state.json').rules,/new$/);
  assert.equal(read('state.json')[feed].win.version,'1.0.8');
  const fresh=path.join(dir,'replacement');
  fs.mkdirSync(fresh);
  const record=read('site-recovery.json');
  assert.doesNotMatch(JSON.stringify(record),/dropbox|https|secret|firestore\.spark|dummy|alpha-test/);
  write('replacement/site-recovery.json',record);
  run('publish-site','rescue',{RUNNER_TEMP:fresh,GITHUB_RUN_ID:'999'},1);
  assert.equal(read('state.json').rev,4);
  run('publish-site','rescue',{RUNNER_TEMP:fresh});
  assert.deepEqual(read('state.json')[feed],initial);
  assert.match(read('state.json').rules,/old$/);
  run('publish-site','recover',{});
  assert.equal(read('state.json').rev,5);
  run('publish-site','prepare',{});
  run('publish-site','publish',{});
  const final=read('state.json');
  assert.match(final.rules,/new$/);
  assert.equal(final[feed].win.version,'1.0.8');
  assert.equal(final[feed].mac.version,'1.0.8');
  assert.equal(final.rev,6);
});

test('a stalled Dropbox restore cannot hold the Firebase rollback or the other six sites',async()=>{
  const apps=await Promise.all(Array.from({length:7},(_,i)=>example('tenant-'+i,i===3?'public':'')));
  const failed=apps[3], feed=failed.options.feed, read=feed.read;
  const blocked=Promise.withResolvers(), resume=Promise.withResolvers();
  feed.read=async()=>{
    if(failed.state.rev===2){blocked.resolve();await resume.promise;}
    return read();
  };
  const runs=apps.map(a=>a.run());
  try{
    await blocked.promise;
    await Promise.all(runs.filter((_,i)=>i!==3));
    // Let the independent Firebase request finish while the Dropbox promise stays blocked.
    await new Promise(resolve=>setImmediate(resolve));
    for(const a of apps.filter(a=>a!==failed)){
      assert.equal(a.state.active,a.after);
      assert.equal(a.state.feed.version,'1.0.8');
      assert.equal(a.state.patches.length,1);
    }
    assert.equal(failed.state.active,failed.before);
  }finally{
    resume.resolve();
    await assert.rejects(runs[3]);
    assert.equal(failed.state.feed.version,'1.0.7');
  }
});

test('a timed out request that commits after the first rollback read is caught',async()=>{
  for(const resource of ['rules','feed']){
    const a=await example('late-write');
    const {rules,feed}=a.options;
    if(resource==='rules'){
      const patch=rules.patch, current=rules.current;
      let queued=false;
      rules.patch=async name=>{
        if(name!==a.after)return patch(name);
        queued=true;throw Error('timeout');
      };
      rules.current=async()=>{
        const result=await current();
        if(queued){queued=false;await patch(a.after);}
        return result;
      };
    }else{
      const write=feed.write, read=feed.read;
      let queued;
      feed.write=async(data,rev)=>{
        if(data.version==='1.0.7')return write(data,rev);
        queued=()=>write(data,rev);throw Error('timeout');
      };
      feed.read=async()=>{
        const result=await read();
        if(queued){await queued();queued=null;}
        return result;
      };
    }
    await assert.rejects(a.run(),/원복 확인 완료/);
    assert.equal(a.state.active,a.before);
    assert.equal(a.state.feed.version,'1.0.7');
  }
});

test('a stale public cache cannot hide a later edit to the Dropbox feed',async()=>{
  const a=await example('stale-feed');
  a.options.feed.verify=async()=>{a.state.feed={version:'manual'};a.state.rev++;};
  await assert.rejects(a.run(),AggregateError);
  assert.equal(a.state.active,a.before);
  assert.equal(a.state.feed.version,'manual');
});

test('an invalid default Firebase project does not block a valid customer',async()=>{
  const {deploymentSites}=await sites;
  const customer={projectId:'alpha-test',apiKey:'demo',appId:'1:123:web:abc',
    authDomain:'alpha-test.firebaseapp.com',storageBucket:'alpha-test.appspot.com',messagingSenderId:'123'};
  const env={FIREBASE_SITES_JSON:JSON.stringify([customer])};
  assert.throws(()=>deploymentSites(env));
  const list=deploymentSites(env,{isolate:true});
  assert.ok(list[0].error);
  assert.equal(list[1].folder,'/site-alpha-test');
});

test('total network loss is reported as unfinished, then reconnect recovers without touching the successful customer',async()=>{
  const {restore}=await rules;
  const a=await example('disconnected'), b=await example('unaffected');
  const {feed,rules:client}=a.options;
  let offline=false;
  const read=feed.read, current=client.current;
  feed.read=()=>{ if(offline)throw Error('offline'); return read(); };
  client.current=()=>{ if(offline)throw Error('offline'); return current(); };
  feed.verify=async()=>{offline=true;throw Error('offline');};
  const results=await Promise.allSettled([a.run(),b.run()]);
  assert.equal(results[1].status,'fulfilled');
  assert.match(results[0].reason.message,/원복 확인 필요/);
  const journal=a.state.snapshots.at(-1);
  assert.ok(!journal.done);
  const untouched=structuredClone(b.state);
  offline=false;
  await restore(journal,client,feed,pause);
  assert.equal(a.state.active,a.before);
  assert.equal(a.state.feed.version,'1.0.7');
  assert.deepEqual(b.state,untouched);
});

test('brief interrupted verification of the public feed is retried without duplicate uploads',async()=>{
  const app=await example('transient');
  let checks=0;
  app.options.feed.verify=async()=>{if(++checks<3)throw Error('network');};
  await app.run();
  assert.equal(checks,3);
  assert.deepEqual(app.state.writes,['1.0.8']);
  assert.deepEqual(app.state.patches,[app.after]);
});

test('a replacement runner recovers after a simulated 15 minute outage, leaving the other sites intact',async()=>{
  const {recoveryRecord,recoverFromRecord,retryRecovery}=await import('../scripts/site-recovery.mjs');
  const apps=await Promise.all(Array.from({length:7},(_,i)=>example('tenant-'+i)));
  await Promise.all(apps.map(app=>app.run()));
  const checkpoint=apps.map(app=>structuredClone(app.state));
  const target=apps[3], {feed,rules}=target.options;
  const site={id:'test-site',projectId:'tenant-3'};
  const env={GITHUB_RUN_ID:'123',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:'abcdef'};
  const state=target.state.snapshots[1];
  const record=recoveryRecord({...state,previous:{...state.previous,rev:'a1'}},env,site);
  let elapsed=0, attempts=0;
  const restore=()=>recoverFromRecord({site,env,record,feed,rules,pause,revision:async rev=>{
    assert.equal(rev,'a1');return {rev,data:{version:'1.0.7'}};
  }});
  const before=rules.current, read=feed.read;
  const online=()=>{if(elapsed<900000)throw Error('offline');};
  rules.current=async()=>{online();return before();};
  feed.read=async()=>{online();return read();};
  await assert.rejects(recoverFromRecord({site:{...site,id:'other'},env,record,feed,rules,pause}),/다른 현장/);
  await retryRecovery(async()=>{attempts++;await restore();},async delay=>{elapsed+=delay;});
  assert.equal(attempts,5);
  assert.equal(elapsed,1050000);
  assert.equal(target.state.active,target.before);
  assert.equal(target.state.feed.version,'1.0.7');
  for(const [i,app] of apps.entries())if(i!==3)assert.deepEqual(app.state,checkpoint[i]);
});

test('extended offline recovery reports failure at the retry limit',async()=>{
  const {retryRecovery}=await import('../scripts/site-recovery.mjs');
  let count=0;
  await assert.rejects(retryRecovery(async()=>{
    count++;
    throw new AggregateError([new Error('offline')],'unrestored');
  },pause),/unrestored/);
  assert.equal(count,5);
});

test('a changed Dropbox revision between backup and activation blocks publication',async()=>{
  const {prepareSite}=await rules;
  const app=await example('changed-site');
  const prepared=await prepareSite(app.options);
  app.state.rev++;
  await assert.rejects(app.run({prepared}),/백업 후/);
  assert.deepEqual(app.state.patches,[]);
  assert.deepEqual(app.state.writes,[]);
});
