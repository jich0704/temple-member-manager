const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { checkUpdateProject, DropboxUpdateProvider } = require('../electron/services/dropboxUpdateProvider.cjs');
const setup = import('../scripts/release-sites.mjs');
const cfg = projectId => ({
  apiKey:'fake-key', projectId, messagingSenderId:'123',
  authDomain: projectId+'.firebaseapp.com', appId:'1:123:web:abc123',
  storageBucket: projectId+'.firebasestorage.app'
});
const primary = cfg('temple-member-manager');
const input = (extra) => ({
  DROPBOX_DEPLOY_FOLDER: '/stable/',
  VITE_FIREBASE_API_KEY:primary.apiKey, VITE_FIREBASE_AUTH_DOMAIN:primary.authDomain,
  VITE_FIREBASE_APP_ID:primary.appId, VITE_FIREBASE_PROJECT_ID:primary.projectId,
  VITE_FIREBASE_STORAGE_BUCKET:primary.storageBucket,
  VITE_FIREBASE_MESSAGING_SENDER_ID:primary.messagingSenderId,
  FIREBASE_SITES_JSON:JSON.stringify(extra),
});

test('existing production folder stays put and new projects keep their own path after reordering',async()=>{
  const {deploymentSites,selectDeployment} = await setup;
  const first=deploymentSites(input());
  assert.equal(first.length,1);
  assert.equal(first[0].folder,'/stable');
  const a=cfg('temple-a'), b=cfg('temple-b');
  const rows=deploymentSites(input([a,b]));
  assert.deepEqual(rows[0],first[0]);
  assert.equal(new Set(rows.map(r=>r.id)).size,3);
  const later=deploymentSites(input([b,a]));
  for(const row of rows){
    const e=selectDeployment(later,row.id);
    assert.equal(e.VITE_FIREBASE_PROJECT_ID,row.projectId);
    assert.equal(e.DROPBOX_DEPLOY_FOLDER,row.folder);
    assert.equal(e.VITE_ENABLE_LOCAL_AUTH_BYPASS,'false');
    assert.equal(e.FIREBASE_SITES_JSON,undefined);
  }
  assert.equal(rows[1].folder,'/stable/site-temple-a');
  assert.throws(()=>selectDeployment(first,rows[1].id));
  assert.throws(()=>selectDeployment(deploymentSites(input([{...a,appId:'1:123:web:def'}])),rows[1].id));
});

test('invalid catalog, repeated id, mixed project, service keys and changed default are rejected',async()=>{
  const {deploymentSites} = await setup;
  const a=cfg('temple-a');
  for(const extra of [null,{},[a,a],[primary],[cfg('../escape')],[{...a,private_key:'invalid'}],
    [{...a,authDomain:primary.authDomain}],[{...a,storageBucket:primary.storageBucket}],
    [{...a,appId:'1:456:web:abc'}],[{...a,apiKey:''}]]){
    assert.throws(()=>deploymentSites(input(extra)));
  }
  assert.throws(()=>deploymentSites({...input(), FIREBASE_SITES_JSON:'{' }));
  assert.throws(()=>deploymentSites({...input(),VITE_FIREBASE_PROJECT_ID:'new-site'}));
});

test('adopt legacy feed only in primary folder and block wrong project before download',async()=>{
  const {checkDestination}=await setup;
  const id=primary.projectId;
  checkDestination({version:'1.0.7'},id);
  checkDestination({},'temple-b');
  assert.throws(()=>checkDestination({version:'1.0.7'},'temple-b'));
  assert.throws(()=>checkDestination({projectId:id},'temple-a'));
  const raw={projectId:id,win:{projectId:id},mac:{projectId:id}};
  for(const platform of ['mac','win']){
    checkUpdateProject(raw,id,platform);
    assert.throws(()=>checkUpdateProject({},id,platform));
    assert.throws(()=>checkUpdateProject(raw,'temple-a',platform));
    const wrong={...raw,[platform]:{projectId:'temple-b'}};
    assert.throws(()=>checkDestination(wrong,id));
    assert.throws(()=>checkUpdateProject(wrong,id,platform));
  }
});

test('Windows feed resolves only an installer for the matching project',{skip:process.platform==='darwin'},async()=>{
  const projectId='temple-a';
  const obj={projectId,win:{version:'1.0.8',projectId,size:23,sha512:Buffer.alloc(64).toString('base64'),
    installerUrl:'https://www.dropbox.com/s/test/setup.exe'}};
  const p=new DropboxUpdateProvider({projectId,manifestUrl:'https://www.dropbox.com/s/test/latest.json'},null,{});
  p.httpRequest=async()=>JSON.stringify(obj);
  const version=await p.getLatestVersion();
  assert.equal(version.version,'1.0.8');
  assert.equal(p.resolveFiles(version)[0].url.pathname,'/s/test/setup.exe');
  obj.win.projectId='temple-b';
  await assert.rejects(p.getLatestVersion(),/현장/);
});

test('packaged Windows and Mac files bind one project and one feed without any registry secrets',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'temple-package-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const env={ ...process.env };
  t.after(()=>{process.env=env;});
  process.env.DROPBOX_UPDATE_MANIFEST_URL='https://www.dropbox.com/s/test/latest.json';
  process.env.VITE_FIREBASE_PROJECT_ID='temple-a';
  const hook=require('../scripts/configure-dropbox-update.cjs');
  for(const [platform,dir] of [['win32','resources'],['darwin','Test.app/Contents/Resources']]){
    const ctx={appOutDir:root,electronPlatformName:platform,packager:{appInfo:{productFilename:'Test'}}};
    const res=path.join(root,dir),dist=path.join(res,'app','dist');
    fs.mkdirSync(dist,{recursive:true});
    const project=path.join(dist,'temple-project.json');
    fs.writeFileSync(project,JSON.stringify('temple-b'));
    await assert.rejects(hook(ctx),/일치/);
    fs.writeFileSync(project,JSON.stringify('temple-a'));
    await hook(ctx);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(res,'dropbox-update.json'))),
      {projectId:'temple-a',manifestUrl:'https://www.dropbox.com/s/test/latest.json?dl=1'});
  }
});

test('project storage isolates even identical temple IDs and unclaimed legacy files',t=>{
  const { projectStorageRoot, locateStorage }=require('../electron/services/templeStorage.cjs');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'project-isolation-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.writeFileSync(path.join(root,'settings.json'),'{}');
  const original=projectStorageRoot(root,primary.projectId);
  assert.equal(original,root);
  assert.throws(()=>projectStorageRoot(root,''));
  const dirs=[original,projectStorageRoot(root,'temple-a'),projectStorageRoot(root,'temple-b')];
  const locations=dirs.map(dir=>locateStorage(dir,'shared-id',false));
  assert.equal(new Set(locations.map(loc=>loc.directory)).size,3);
  assert.equal(locations[0].needsChoice,true);
  for(const loc of locations.slice(1))assert.equal(Boolean(loc.needsChoice),false);
  assert.equal(projectStorageRoot(root,'temple-b'),dirs[2]);
});

test('workflow selects only the intended site for each Windows and Mac release process',t=>{
  const {execFileSync}=require('node:child_process');
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'sites-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const tool=path.join(root,'release-sites.mjs');
  fs.copyFileSync(path.join(__dirname,'../scripts/release-sites.mjs'),tool);
  fs.writeFileSync(path.join(root,'release-dropbox.mjs'),[
    'const e=process.env;',
    'console.log(JSON.stringify([process.argv[2],e.VITE_FIREBASE_PROJECT_ID,e.DROPBOX_DEPLOY_FOLDER,!!e.FIREBASE_SITES_JSON]));'
  ].join(''));
  const opts={encoding:'utf8',cwd:root,env:{...process.env,...input([cfg('temple-a'),cfg('temple-b')]),
    GITHUB_OUTPUT:path.join(root,'outputs'),ONLY_PROJECT:''}};
  const plan=()=>{
    fs.writeFileSync(opts.env.GITHUB_OUTPUT,'');
    execFileSync(process.execPath,[tool,'--plan'],opts);
    const line=fs.readFileSync(opts.env.GITHUB_OUTPUT,'utf8').trim();
    assert.match(line,/^targets=/);
    assert.ok(!line.includes('temple'));
    return JSON.parse(line.slice(8));
  };
  const ids=plan();
  assert.equal(ids.length,3);
  for(const arg of ['--win','--mac']){
    for(const [i,id] of ids.entries()){
      opts.env.DEPLOYMENT_ID=id;
      const result=JSON.parse(execFileSync(process.execPath,[tool,arg],opts));
      const project=[primary.projectId,'temple-a','temple-b'][i];
      assert.deepEqual(result,[arg,project,i===0?'/stable':'/stable/site-'+project,false]);
    }
  }
  opts.env.ONLY_PROJECT='temple-b';
  assert.deepEqual(plan(),[ids[2]]);
});
