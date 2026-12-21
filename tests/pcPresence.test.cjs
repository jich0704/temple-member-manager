const {test}=require('node:test');
const assert=require('node:assert/strict');
const {startPresence}=require('../electron/services/pcPresence.cjs');

test('a slow admin clock reuses a recent server check on reconnect without extending the window', async()=>{
  const ts=require('typescript');
  const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/service/pcCheck.ts'),'utf8');
  const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
  let age=-1326, writes=0;
  const sdk={
    doc:()=>({}), serverTimestamp:()=>({}),
    runTransaction:(_,run)=>run({
      get:async()=>({data:()=>({id:'existing',at:{toMillis:()=>50000-age}})}),
      set:()=>{writes++;},
    }),
  };
  const api={};
  require('node:vm').compileFunction(outputText,['require','exports','Date'])(()=>sdk,api,{now:()=>50000});
  const check=()=>api.requestPcCheck({},'test',()=>false);
  assert.deepEqual(await check(),{id:'existing',remaining:10000});
  age=9000;
  assert.deepEqual(await check(),{id:'existing',remaining:1000});
  assert.equal(writes,0);
  age=10000;
  assert.notEqual((await check()).id,'existing');
  assert.equal(writes,1);
});

function fixture(writes,request) {
  const code='0123456789abcdef'.repeat(2);
  return startPresence({projectId:'demo-reissue',templeId:'test',active:()=>true,code:()=>code,
    request:async(url,options)=>{
      const [write]=JSON.parse(options.body).writes;
      writes.push(write);
      if(request)await request(writes.length);
      return {ok:true,json:async()=>({writeResults:[{updateTime:'rev-'+writes.length}]})};
    }},'uid','1.2.3','OFFICE');
}

test('35 idle PCs write only login and logout over 24 hours',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval','Date']});
  const writes=[];
  const pcs=Array.from({length:35},()=>fixture(writes));
  await Promise.all(pcs.map(pc=>pc.ready));
  t.mock.timers.tick(86400000);
  assert.equal(writes.length,35);
  await Promise.all(pcs.map(pc=>pc.close()));
  assert.equal(writes.length,70);
});

test('only one response per request, no registration secret, CAS logout clears request',async ()=>{
  const writes=[];
  const pc=fixture(writes);
  const id='a'.repeat(32);
  await Promise.all([pc.reply(id),pc.reply(id),pc.reply('bad')]);
  await pc.reply('b'.repeat(32));
  await pc.close();
  await pc.reply('c'.repeat(32));
  assert.deepEqual(writes.map(w=>w.update.fields.checkId?.stringValue),[undefined,id,'b'.repeat(32),undefined]);
  assert.deepEqual(writes.map(w=>w.update.fields.online.booleanValue),[true,true,true,false]);
  assert.equal(writes[3].currentDocument.updateTime,'rev-3');
  assert.equal(writes[0].update.fields.version.stringValue,'1.2.3');
  assert.equal(writes[0].updateTransforms[0].setToServerValue,'REQUEST_TIME');
  assert.ok(!JSON.stringify(writes).includes('0123456789abcdef'.repeat(2)));
  assert.equal(new Set(writes.map(w=>w.update.name)).size,1);
});

test('failed login report recovers on demand; queued reply cannot race logout',async()=>{
  const writes=[];
  const pc=fixture(writes,async n=>{if(n===1)throw Error('offline');});
  await pc.ready;
  await pc.reply('a'.repeat(32));
  const queued=pc.reply('b'.repeat(32));
  await pc.close();
  await queued;
  assert.equal(writes.length,4);
  assert.equal(writes[3].currentDocument.updateTime,'rev-3');
});

test('unavailable protected storage does not interrupt login or send a status',async()=>{
  let sent=0;
  const pc=startPresence({active:()=>true,code(){throw Error('unavailable')},request(){sent++;}},'uid','1','A');
  await pc.ready;
  await pc.close();
  assert.equal(sent,0);
});

test('status reply is retryable after lost request or lost commit acknowledgement',async()=>{
  const writes=[];
  const pc=fixture(writes,async n=>{if(n===2 || n===4)throw Error('network');});
  await pc.ready;
  assert.equal(await pc.reply('a'.repeat(32)),false);
  assert.equal(await pc.reply('a'.repeat(32)),true);
  assert.equal(await pc.reply('b'.repeat(32)),false);
  assert.equal(await pc.reply('c'.repeat(32)),true);
  await pc.close();
  assert.equal(writes[4].currentDocument,undefined);
  assert.equal(writes[5].currentDocument.updateTime,'rev-5');
  assert.equal(new Set(writes.map(w=>w.update.fields.session.stringValue)).size,1);
  const next=fixture(writes);
  await next.ready;
  assert.notEqual(writes[6].update.fields.session.stringValue,writes[0].update.fields.session.stringValue);
  await next.close();
});

test('logout after an uncertain login is limited to the original session',async()=>{
  const writes=[];
  const pc=fixture(writes,async n=>{if(n===1)throw Error('lost login acknowledgement');});
  assert.equal(await pc.ready,false);
  await pc.close();
  assert.equal(writes.length,2);
  assert.equal(writes[1].update.fields.online.booleanValue,false);
  assert.deepEqual(writes[0].update.fields.session,writes[1].update.fields.session);
});
