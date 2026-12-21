const {test}=require('node:test');
const assert=require('node:assert/strict');
const ts=require('typescript');
const path=require('node:path');
const fs=require('node:fs');
const source=fs.readFileSync(path.join(__dirname,'../src/service/templeSummary.ts'),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const api={};
require('node:vm').compileFunction(code,['exports'])(api);

const halfHour=1800000;
const idle=n=>({state:'idle',rowCount:n,syncedAt:String(n)});
const stats=n=>({A:{active:n,total:n},B:{total:0,active:0}});
function setup(t,initial,save){
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const writes=[],errors=[];
  const q=api.createTempleSummary(initial,save|| (async p=>{writes.push(p);}),msg=>errors.push(msg));
  const tick=async ms=>{t.mock.timers.tick(ms);await Promise.resolve();await Promise.resolve();};
  q.setOnline(true);
  return {q,writes,errors,tick};
}
test('35 PCs, continuous one-minute MDB changes, 10h and 24h',async t=>{
  const {q,writes,tick}=setup(t);
  const pcs=[q,...Array.from({length:34},()=>api.createTempleSummary({},async p=>{writes.push(p);},assert.fail))];
  for(const pc of pcs)pc.setOnline(true);
  for(let minute=1;minute<=1440;minute++){
    for(const pc of pcs){
      pc.status({state:'syncing',rowCount:minute});
      pc.status(idle(minute));
      pc.stats(stats(minute));
    }
    await tick(60000);
    if(minute===600)assert.equal(writes.length,700);
  }
  assert.equal(writes.length,1680);
  assert.ok(writes.every(p=>p.mdbStatus.state==='idle' && p.mdbStatus.rowCount===p.locationStats.A.total));
  for(const pc of pcs)pc.dispose();
});
test('110000 rows: progress stays local; reordered, transient and unchanged stats skipped',async t=>{
  const {q,writes,tick}=setup(t,{locationStats:stats(5),appVersion:'1'});
  q.version('1');
  q.stats({B:{active:0,total:0},A:{total:5,active:5}});
  for(let page=1;page<=55;page++){
    q.status({state:'syncing',rowCount:page*2000});
    await tick(2000);
  }
  assert.equal(writes.length,0);
  q.status(idle(110000));
  q.stats(stats(110000));
  await tick(1500);
  assert.equal(writes.length,1);
  q.stats({});
  q.stats(stats(7));
  q.stats(stats(110000));
  q.status(idle(110000));
  await tick(halfHour);
  assert.equal(writes.length,1);
  q.status({state:'idle',rowCount:0});
  await tick(1500);
  assert.deepEqual(Object.keys(writes[1]),['mdbStatus']);
  assert.equal(writes[1].mdbStatus.rowCount,0);
});
test('offline changes and repeated errors coalesce; disposal cancels pending account work',async t=>{
  const {q,writes,tick,errors}=setup(t);
  q.stats(stats(1));
  q.setOnline(false);
  for(let i=2;i<1000;i++){
    q.status({state:'error',message:'disconnect'});
    q.stats(stats(i));
  }
  await tick(halfHour);
  assert.equal(writes.length+errors.length,0);
  q.status(idle(999));
  q.setOnline(true);
  await tick(1500);
  assert.equal(writes.length,1);
  assert.equal(writes[0].locationStats.A.total,999);
  assert.equal(writes[0].mdbStatus.state,'idle');
  q.status({state:'error',message:'disconnect'});
  q.status({state:'error',message:'other'});
  assert.deepEqual(errors,['disconnect','other']);
  q.dispose();
  await tick(halfHour);
  assert.equal(writes.length,1);
});
test('failed writes retain newer pending data; no overlap while saving',async t=>{
  const gate=Promise.withResolvers(),calls=[];
  const {q,tick}=setup(t,{},p=>{calls.push(p);return calls.length===1?gate.promise:Promise.resolve();});
  q.stats(stats(1));
  await tick(1500);
  q.stats(stats(2));
  await tick(halfHour);
  assert.equal(calls.length,1);
  gate.reject(Error('unavailable'));
  await tick(1);
  await tick(60000);
  assert.equal(calls.length,2);
  assert.equal(calls[1].locationStats.A.total,2);
  await tick(halfHour);
  assert.equal(calls.length,2);
});
test('login baseline ignores extra legacy metadata and unchanged counts; repeated errors expire',async t=>{
  const {q,writes,errors,tick}=setup(t,{mdbStatus:{state:'idle',rowCount:5,lastSyncAt:'5',lastError:'',filePath:'existing.mdb'}});
  q.status(idle(5));
  await tick(halfHour);
  assert.equal(writes.length,0);
  for(let i=0;i<500;i++)q.status({state:'error',message:'same'});
  await tick(1500);
  assert.equal(writes.length,1);
  assert.equal(errors.length,1);
  await tick(halfHour);
  q.status({state:'error',message:'same'});
  assert.equal(errors.length,2);
  assert.equal(writes.length,1);
});

test('closing before 30 minutes writes only changed fields once',async t=>{
  const {q,writes,tick}=setup(t);
  q.stats(stats(1));
  q.status(idle(1));
  await tick(1500);
  q.status(idle(2));
  q.stats(stats(2));
  await tick(60000);
  assert.equal(writes.length,1);
  await Promise.all([q.finish(),q.finish()]);
  await tick(halfHour);
  assert.equal(writes.length,2);
  assert.equal(writes[1].mdbStatus.rowCount,2);
  assert.equal(writes[1].locationStats.A.total,2);
});
test('offline quit never writes after disposal, even on a delayed online event',async t=>{
  const {q,writes,tick}=setup(t);
  q.stats(stats(1));
  q.setOnline(false);
  await q.finish();
  q.dispose();
  q.setOnline(true);
  await tick(halfHour);
  assert.equal(writes.length,0);
});
test('a delayed write across a long outage does not start a second 30-minute wait',async t=>{
  const gate=Promise.withResolvers(),calls=[];
  const {q,tick}=setup(t,{},async patch=>{calls.push(patch);await gate.promise;});
  q.status(idle(1));
  await tick(1500);
  q.setOnline(false);
  q.status(idle(2));
  q.status(idle(3));
  await tick(halfHour+10000);
  q.setOnline(true);
  gate.resolve();
  await tick(0);
  await tick(1500);
  assert.equal(calls.length,2);
  assert.equal(calls[1].mdbStatus.rowCount,3);
  await q.finish();
  assert.equal(calls.length,2);
});
test('closing waits for pending write and sends newest change without overlap',async t=>{
  const gate=Promise.withResolvers(),calls=[];
  const {q,tick}=setup(t,{},p=>{calls.push(p);return gate.promise;});
  q.stats(stats(1));
  await tick(1500);
  q.stats(stats(2));
  const done=q.finish();
  assert.equal(calls.length,1);
  gate.resolve();
  await done;
  assert.equal(calls.length,2);
  assert.equal(calls[1].locationStats.A.total,2);
});
test('unresponsive transport cannot block logout or send delayed changes to the next account',async t=>{
  const gate=Promise.withResolvers(),calls=[];
  const {q,tick}=setup(t,{},p=>{calls.push(p);return gate.promise;});
  q.stats(stats(1));
  await tick(1500);
  q.stats(stats(2));
  const done=q.finish();
  await tick(1500);
  await done;
  q.dispose();
  gate.resolve();
  await tick(halfHour);
  assert.equal(calls.length,1);
});
