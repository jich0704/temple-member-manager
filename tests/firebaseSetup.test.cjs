const {test}=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');

test('default CLI and setup select Spark rules without Functions',()=>{
  const defaults=require('../firebase.json');
  assert.deepEqual(defaults.firestore,require('../firebase.spark.json').firestore);
  assert.equal(defaults.firestore.rules,'firestore.spark.rules');
  assert.equal(defaults.functions,undefined);
  assert.equal(require('../firebase.legacy.json').firestore.rules,'firestore.rules');
});

function simulate(t,project){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'temple-setup-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const key=path.join(root,'dummy.json');
  fs.writeFileSync(key,JSON.stringify({type:'service_account',project_id:project,private_key:'dummy-admin'}));
  const script=fs.readFileSync(path.join(__dirname,'../scripts/setup-firebase.mjs'),'utf8')
    .replace('#!/usr/bin/env node','')
    .replace("import { execSync, spawnSync } from 'node:child_process';",'')
    .replace("import readline from 'node:readline/promises';",'');
  const mocks=[
    "const answers=['n','demo-temple',process.env.TEST_KEY,'demoAdmin','fake-$word&12','n'];",
    "const readline={createInterface:()=>({question:async()=>answers.shift(),close(){}})};",
    "function spawnSync(cmd,args,options){",
    " if(args.includes('deploy') && (!args.includes('firebase.spark.json') || args.includes('functions')))throw Error('expected Spark rules only');",
    " if(args.includes('apps:list')) return {status:0,stdout:JSON.stringify({result:[{appId:'1:123:web:abc'}]})};",
    " if(args.includes('apps:sdkconfig'))return {status:0,stdout:JSON.stringify({result:{sdkConfig:{apiKey:'web',projectId:'demo-temple',appId:'1:123:web:abc',messagingSenderId:'123'}}})};",
    " if(args.includes('--master')){",
    "   if(options.shell||args.includes('--password')||options.env.TEMPLE_SETUP_MASTER_PASSWORD!=='fake-$word&12'||options.env.FIREBASE_SERVICE_ACCOUNT_JSON||options.env.GOOGLE_APPLICATION_CREDENTIALS!==process.env.TEST_KEY)throw Error('wrong context');",
    "   fs.writeFileSync('created','yes');",
    " }",
    " return {status:0};",
    "}",
  ].join('\n');
  assert.ok(!script.includes('from \'node:child_process\'')); // No external processes or Firebase calls.
  fs.writeFileSync(path.join(root,'sandbox.mjs'),mocks+'\n'+script);
  const result=spawnSync(process.execPath,['sandbox.mjs'],{cwd:root,encoding:'utf8',
    env:{...process.env,TEST_KEY:key,FIREBASE_SERVICE_ACCOUNT_JSON:'old-project'}});
  const out=path.join(root,'output','demo-temple.web.json');
  assert.ok(!(result.stdout+result.stderr).includes('fake-$word'));
  return {result,created:fs.existsSync(path.join(root,'created')),catalog:fs.existsSync(out)?JSON.parse(fs.readFileSync(out)):null};
}

test('field setup refuses a master key for a different project',t=>{
  const {result,created,catalog}=simulate(t,'other-temple');
  assert.equal(result.status,1);
  assert.match(result.stderr,/서비스 계정 JSON/);
  assert.equal(created,false);
  assert.equal(catalog,null);
});

test('field registration exports a single web config without administrator credentials',async t=>{
  const {result,created,catalog}=simulate(t,'demo-temple');
  assert.equal(result.status,0,result.stderr);
  assert.equal(created,true);
  assert.deepEqual(catalog,[{apiKey:'web',projectId:'demo-temple',authDomain:'demo-temple.firebaseapp.com',
    storageBucket:'demo-temple.firebasestorage.app',messagingSenderId:'123',appId:'1:123:web:abc'}]);
  const {deploymentSites}=await import('../scripts/release-sites.mjs');
  const sites=deploymentSites({VITE_FIREBASE_PROJECT_ID:'temple-member-manager',VITE_FIREBASE_API_KEY:'main',
    VITE_FIREBASE_AUTH_DOMAIN:'temple-member-manager.firebaseapp.com',VITE_FIREBASE_STORAGE_BUCKET:'temple-member-manager.appspot.com',
    VITE_FIREBASE_MESSAGING_SENDER_ID:'456',VITE_FIREBASE_APP_ID:'1:456:web:abc',FIREBASE_SITES_JSON:JSON.stringify(catalog)});
  assert.equal(sites[1].folder,'/site-demo-temple');
});
