// Loaded only by the isolated CLI test. No network, npm, Firebase CLI or git operations.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const {EventEmitter} = require('node:events');
const project = 'alpha-test', root='projects/'+project, folder='/site-'+project+'/';
assert.equal(process.env.DROPBOX_APP_KEY,'unit-test');
assert.equal(process.env.VITE_FIREBASE_PROJECT_ID,process.env.FIXTURE_OS ? project : 'temple-member-manager');
assert.ok(fs.existsSync('offline.fixture'));
const feed='dropbox-latest.json';
const os = process.env.FIXTURE_OS;
if (os) Object.defineProperty(process,'platform',{value:os==='win'?'win32':'darwin'});
cp.execFileSync = (file,args) => {
  assert.equal(file,'git'); assert.equal(args[0],'log'); return 'release';
};
cp.spawn = (file,args) => {
  assert.equal(args.at(-1),'dist:dropbox:'+os);
  const child=new EventEmitter();
  process.nextTick(()=>child.emit('close',0));
  return child;
};
require('node:module').syncBuiltinESMExports();
const data = (x,rev) => Response.json(x,{headers:{'dropbox-api-result':JSON.stringify({rev})}});
const prefix = 'https://www.dropbox.com/s/fixture/';
const state=()=>JSON.parse(fs.readFileSync('state.json'));
function save(x){fs.writeFileSync('state.json',JSON.stringify(x));}
global.fetch = async (address,opts={})=>{
  const url=new URL(address);
  const api=url.pathname;
  const current=state();
  if (url.hostname==='firebaserules.googleapis.com') {
    const resource=api.slice(4);
    assert.ok(resource.startsWith(root+'/')||resource===root+':test');
    if(resource===root+':test')return data({});
    if(resource===root+'/rulesets'){
      current.new=JSON.parse(opts.body).source;save(current);return data({name:root+'/rulesets/new'});
    }
    if(resource.startsWith(root+'/rulesets/'))return data({name:resource,source:current[resource.split('/').pop()]});
    assert.equal(resource,root+'/releases/cloud.firestore');
    if(opts.method==='PATCH'){
      current.rules=JSON.parse(opts.body).release.rulesetName;save(current);
    }
    return data({name:resource,rulesetName:current.rules});
  }
  if (url.hostname==='www.dropbox.com') {
    if(api.endsWith('.json'))return data(current[feed]);
    assert.equal(opts.headers.Range,'bytes=0-1');
    if(process.env.BAD_LINK && api.endsWith('.zip'))return new Response('error',{headers:{'Content-Type':'text/html'}});
    return new Response('OK',{status:206});
  }
  if(api==='/oauth2/token')return data({access_token:'dummy'});
  if(api.endsWith('get_metadata')||api.endsWith('delete_v2'))return data({});
  if(api.endsWith('list_folder'))return data({entries:[]});
  if(api.endsWith('list_shared_links')){
    const name=JSON.parse(opts.body).path.split('/').pop();
    return data({links:[{url:prefix+encodeURIComponent(name)}]});
  }
  const arg=JSON.parse(opts.headers['Dropbox-API-Arg']);
  if(api.endsWith('download') && arg.path.startsWith('rev:')){
    const rev=arg.path.slice(4);
    assert.ok(current.history[rev]);
    return data(current.history[rev],rev);
  }
  assert.ok(arg.path.startsWith(folder));
  const name=arg.path.slice(folder.length);
  if(api.endsWith('download')){
    assert.ok(current[name]);return data(current[name],String(current.rev));
  }
  assert.ok(api.endsWith('upload'));
  if(name===feed){
    assert.ok(!os);
    assert.equal(arg.mode.update,String(current.rev));
    (current.history ||= {})[current.rev]=current[feed];
    current.rev++;
  }
  current[name]=name.endsWith('.json')?JSON.parse(opts.body.toString()):'binary';
  save(current);
  if(name===feed && process.env.INTERRUPT_AFTER_WRITE)process.exit(78);
  if(name===feed && current.rev===2 && process.env.LOSE_ACK)throw Error('simulated lost Dropbox acknowledgement');
  return data({});
};
