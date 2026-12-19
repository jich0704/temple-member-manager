const test = require('node:test');
const assert = require('node:assert/strict');
const delivery = require('../electron/services/labelDelivery.cjs');
const client = require('../electron/services/eslsClient.cjs');

const config = {...client.defaults, base:'http://192.168.1.4:8080/esls_new/',host:'192.168.1.7',batch:10};
function fixture(t) {
  const ipc = {};
  const db = new Map();
  const rows = Array.from({length:1000},(_,i)=>({token:String(i),deviceId:String(i).padStart(5,'0'),
    hall:'법당',name:'가온',lamp:'001',phone:'private'}));
  const lookup = tokens=>tokens.map(k=>rows[Number(k)]);
  let calls = 0;
  const transport = {
    inventory:async()=>rows.map(row=>row.deviceId),
    async listen(c,path,receive){transport.receive=receive; return ()=>{};},
    async update(c,items){
      calls++;
      transport.receive(items.map(r=>({id:r.deviceId,ok:r.token!=='2'})));
      return true;
    },
  };
  let session;
  function restart(){
    session?.close();
    session=delivery({handle:(k,fn)=>ipc[k]=arg=>fn(null,arg)},db,lookup,transport,()=>rows);
  }
  restart();
  t.after(()=>session.close());
  return {ipc,transport,restart,rows,observe:(key,token)=>session.observe(key,token),recover:()=>session.recover(), count:()=>calls,send:ipc['send-labels'],states:()=>ipc['label-status'](0)};
}

test('ESLS: reconnect after restart only dispatches unchanged queued devices once',async t=>{
  const f=fixture(t);
  let online=false;
  f.transport.inventory=async(_,signal,map)=>{
    for(const i of ['00001','00002','00003']) map?.set(i,online);
    return f.rows.map(r=>r.deviceId);
  };
  await f.ipc['configure-labels'](config);
  await f.send(['0']);
  assert.deepEqual(await f.send(['1','2','3','4']),{sent:1,queued:3,remaining:0});
  f.restart();
  await f.ipc['configure-labels'](config);
  await f.recover();
  assert.equal(f.count(),2);
  f.rows[2].name='다른 이름';
  f.rows[3].issue='중복';
  online=true;
  await Promise.all([f.recover(),f.recover()]);
  await f.recover();
  assert.equal(f.count(),3);
  assert.equal(f.states().states['1'],'전송 완료');
  assert.equal(f.states().states['2'],'변경으로 취소');
  assert.equal(f.states().states['3'],'변경으로 취소');
  assert.deepEqual(f.states().deferred,[]);
});

test('ESLS: reconnect alone cannot resolve an ambiguous delivery; only terminal failure permits retry',async t=>{
  const f=fixture(t);
  await f.ipc['configure-labels'](config);
  await f.send(['0']);
  let online=false;
  f.transport.inventory=async(_,signal,map)=>{
    if(map && f.states().pending.length) for(const id of ['00001','00002','00003'])map.set(id,online);
    return f.rows.map(r=>r.deviceId);
  };
  const send=f.transport.update;
  f.transport.update=async()=>{throw Error('lost response');};
  await f.send(['1','2','3']);
  await f.recover();
  online=true;
  f.transport.update=send;
  await f.recover();
  assert.equal(f.count(),1);
  f.transport.receive([{id:'00001',ok:true},{id:'00002',ok:false}]);
  await f.recover();
  assert.equal(f.count(),2);
  assert.deepEqual(f.states().pending,['00003']);
  assert.equal(f.states().states['1'],'전송 완료');
  assert.equal(f.states().states['2'],'전송 실패');
  await f.recover();
  assert.equal(f.count(),2);
});

test('ESLS: private server URL, field mapping and minimum payload',()=>{
  for (const base of ['https://example.org','http://192.168.1.2?key=a','http://a@10.0.0.1','file:///x'])
    assert.throws(()=>client.config({...config,base}));
  assert.throws(()=>client.config({...config,name:'mac'}));
  assert.throws(()=>client.config({...config,name:'deptName'}));
  assert.throws(()=>client.config({...config,mapping:-1}));
  assert.throws(()=>client.config({...config,onlineKey:'rssi'}));
  assert.equal(client.config({...config,onlineKey:'isOnline'}).onlineKey,'isOnline');
  assert.equal(client.payload(client.config({...config,mapping:167}),[{}])[0].mappingtype,167);
  const c=client.config({...config,name:'labelName'});
  assert.equal(c.base,config.base.slice(0,-1));
  assert.deepEqual(client.payload(c,[{deviceId:'001',hall:'법당',name:'가온',lamp:'01',phone:'private'}]),
    [{mac:'001',mappingtype:1,styleid:1,deptName:'법당',empNo:'01',labelName:'가온'}]);
});

test('ESLS: only registered image names and mapped text go into the request',()=>{
  const c=client.config({...config,imageKey:'bg1',imageName:'temple',captionKey:'title',captionText:'봉축'});
  assert.throws(()=>client.template({...c,imageKey:'title'}));
  assert.throws(()=>client.template({...c,captionText:''}));
  assert.throws(()=>client.template({...c,imageKey:'mac'}));
  const [row]=client.payload(c,[{deviceId:'007',name:'가온',lamp:'001',hall:'법당'}]);
  assert.deepEqual(row,{mac:'007',mappingtype:1,styleid:1,deptName:'법당',empNo:'001',userName:'가온',bg1:'temple',title:'봉축'});
});

test('ESLS: single confirmation before bulk, 1000 labels in chunks, explicit retry',async t=>{
  const f=fixture(t);
  await assert.rejects(f.send(['0']),/연결/);
  await f.ipc['configure-labels'](config);
  await assert.rejects(f.send(['0','1']),/개별/);
  await f.send(['0']);
  await assert.rejects(f.send(['0','0']),/중복/);
  assert.deepEqual(await f.send(f.rows.map(r=>r.token)),{sent:1000,remaining:0});
  assert.equal(f.count(),101);
  assert.equal(f.states().states['2'],'전송 실패');
  f.transport.update=async()=>false;
  await f.send(['2']);
  assert.equal(f.states().states['2'],'전송 실패');
});

test('ESLS: missing devices, lost acknowledgements and durable pending locks',async t=>{
  const f=fixture(t);
  await f.ipc['configure-labels'](config);
  const original=f.transport.inventory;
  f.transport.inventory=async()=>[];
  await assert.rejects(f.send(['0']),/등록되지/);
  f.transport.inventory=original;
  f.transport.update=async()=>{throw Error('disconnected');};
  await f.send(['1']);
  assert.equal(f.states().states['1'],'결과 미확인');
  f.restart();
  await assert.rejects(f.ipc['configure-labels']({...config,port:12345}),/미확인/);
  await f.ipc['configure-labels'](config);
  await assert.rejects(f.ipc['send-labels'](['1']),/미확인/);
  f.transport.receive([{id:'00001',ok:true}]);
  assert.deepEqual(f.states().pending,[]);
});

test('ESLS: a missing callback only locks that device and late results still settle',async t=>{
  const f=fixture(t);
  await f.ipc['configure-labels']({...config,timeout:1,batch:1});
  await f.send(['0']);
  const sent=[];
  f.transport.update=async(_, [row])=>{
    sent.push(row.token);
    if(row.token==='2') f.transport.receive([{id:row.deviceId,ok:true}]);
    return true;
  };
  const result=f.send(['1','2']);
  await assert.rejects(f.send(['1']),/진행/);
  assert.deepEqual(await result,{sent:2,remaining:0});
  assert.deepEqual(sent,['1','2']);
  assert.equal(f.states().states['2'],'전송 완료');
  assert.equal(f.states().states['1'],'결과 미확인');
  assert.deepEqual(f.states().pending,['00001']);
  await assert.rejects(f.send(['1']),/미확인/);
  f.transport.receive([{id:'00001',ok:true}]);
  assert.equal(f.states().states['1'],'전송 완료');
  assert.deepEqual(f.states().pending,[]);
});

test('ESLS: transport failure or operator cancellation stops subsequent batches',async t=>{
  const f=fixture(t);
  await f.ipc['configure-labels']({...config,batch:1});
  await f.send(['0']);
  f.transport.update=async()=>{throw Error('server unavailable');};
  assert.deepEqual(await f.send(['1','2']),{sent:1,remaining:1});
  assert.deepEqual(f.states().pending,['00001']);
  f.transport.update=async(_, [row])=>{
    f.ipc['stop-label-queue']();
    f.transport.receive([{id:row.deviceId,ok:true}]);
    return true;
  };
  assert.deepEqual(await f.send(['3','4']),{sent:1,remaining:1});
  assert.equal(f.states().states['3'],'전송 완료');
  assert.equal(f.states().states['4'],undefined);
});

test('ESLS: a refreshed edit token keeps delivery status only for the same binding',async t=>{
  const f=fixture(t);
  f.rows[0].statusKey='binding';
  await f.ipc['configure-labels'](config);
  await f.send(['0']);
  assert.equal(f.states().states['0'],'전송 완료');
  f.observe('other','unrelated');
  assert.equal(f.states().states.unrelated,undefined);
  f.observe('binding','refreshed');
  assert.equal(f.states().states.refreshed,'전송 완료');
  assert.equal(f.states().states['0'],undefined);
});
