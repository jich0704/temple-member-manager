const { randomUUID, createHash } = require('node:crypto');
const esls = require('./eslsClient.cjs');

module.exports = function setupDelivery(ipc, store, verify, client = esls, listBindings) {
  let saved = store.get('connection');
  if (saved) saved.config = {...esls.defaults,...saved.config};
  let draft = store.get('labelTemplate');
  const currentConfig = () => saved?.config || {...esls.defaults,...draft};
  let ids = [];
  let revision = 1;
  let connecting = false;
  let tested = false;
  let closed = false;
  let stopReceiver;
  let job;
  const abort = new AbortController();
  const states = new Map();
  const currentTokens = new Map();
  function observe(key, token) {
    if (!states.has(key) || currentTokens.get(key) === token) return;
    currentTokens.set(key, token);
    revision++;
  }
  function setState(row, value) {
    const key = row.statusKey ?? row.token;
    currentTokens.set(key, row.token);
    states.set(key, value);
  }
  const locks = new Map((saved?.pending || []).map(id=>[id,null]));
  const deferred = new Map(saved?.deferred || []);
  const offline = new Set(saved?.offline || []);
  const sentHashes = new Map(saved?.sentHashes || []);
  let polling = false;
  function fingerprint(row) {
    return createHash('sha256').update(JSON.stringify([row.memberId,esls.payload(saved.config,[row])])).digest('hex');
  }
  function defer(rows) {
    const next = new Map(deferred);
    for (const row of rows) next.set(row.deviceId,fingerprint(row));
    persist([...locks.keys()],next);
    revision++;
  }
  const path = () => '/labels/'+saved.key;
  const callback = () => saved ? 'http://'+saved.config.host+':'+saved.config.port+path() : '';
  const info = () => ({config:currentConfig(), callback:callback(),
    active:!!stopReceiver, pending:[...locks.keys()], deferred:[...deferred.keys()], ids});
  function persist(pending, waiting = deferred) {
    const keep=new Set(pending);
    const next = {...saved,pending,deferred:[...waiting],
      offline:[...offline].filter(id=>keep.has(id)),sentHashes:[...sentHashes].filter(([id])=>keep.has(id))};
    store.set('connection',next);
    saved = next;
    if(waiting!==deferred) {
      deferred.clear();
      for (const [id,hash] of waiting) deferred.set(id,hash);
    }
  }
  function idle() {
    if (closed || connecting || job) throw Error('진행 중인 전송이나 연결 작업을 먼저 마쳐 주세요.');
  }
  function release(results) {
    const known = results.filter(r=>locks.has(r.id));
    if (!known.length || closed) return;
    const resolved = new Set(known.map(r=>r.id));
    const waiting=new Map(deferred);
    for(const {id,ok} of known){
      if(!ok && offline.has(id) && sentHashes.has(id) && !known.some(r=>r.id===id && r.ok))
        waiting.set(id,sentHashes.get(id));
    }
    persist([...locks.keys()].filter(id=>!resolved.has(id)),waiting);
    for (const {id,ok} of known) {
      const token = locks.get(id);
      if (token && ok) tested = true;
      if (token) states.set(token,ok ? '전송 완료' : '전송 실패');
      locks.delete(id);
      offline.delete(id);
      sentHashes.delete(id);
    }
    revision++;
    job?.wake?.();
  }
  ipc.handle('label-config',info);
  ipc.handle('label-design', () => store.get('design') ?? null);
  ipc.handle('validate-label-template', (_, input) => {
    try { esls.template(input); return ''; }
    catch (error) { return error.message; }
  });
  ipc.handle('save-label-design', (_, value, input) => {
    idle();
    const design = require('./labelDesign.cjs')(value);
    const template = esls.template(input);
    if (template.captionKey && template.captionText !== design.text)
      throw Error('문구와 전송값이 일치하지 않습니다.');
    const changed = JSON.stringify(template) !== JSON.stringify(esls.template(currentConfig()));
    if (changed && (stopReceiver || locks.size || deferred.size))
      throw Error('미확인 장비 점검 및 연동 중지 후 전송 필드를 변경해 주세요.');
    const next = saved && {...saved,config:{...saved.config,...template}};
    store.set({design, labelTemplate:template, ...(next && {connection:next})});
    saved = next;
    draft = template;
    if (changed) { tested=false; states.clear(); currentTokens.clear(); revision++; }
  });
  ipc.handle('probe-labels',(_,input)=>client.inventory(esls.config(input,false),abort.signal));
  ipc.handle('configure-labels',async (_,input)=>{
    idle();
    if (input === null) {
      stopReceiver?.();
      stopReceiver = undefined;
      tested = false;
      ids = [];
      revision++;
      return info();
    }
    const config = esls.config(input);
    const changed = JSON.stringify(config) !== JSON.stringify(saved?.config);
    if (changed && (locks.size || deferred.size)) throw Error('미확인 장비와 복귀 대기 목록을 먼저 점검해 주세요.');
    connecting = true;
    try {
      const list = await client.inventory(config,abort.signal);
      if (closed) throw Error('종료된 세션입니다.');
      stopReceiver?.();
      stopReceiver = undefined;
      revision++;
      if (changed) {
        tested = false;
        const next = {config,key:randomUUID(),pending:[]};
        store.set('connection',next);
        saved = next;
        states.clear(); currentTokens.clear();
      }
      const key = saved.key;
      const stop = await client.listen(config,path(),items=>{
        if (saved.key === key) release(items);
      });
      if (closed) { stop(); throw Error('종료된 세션입니다.'); }
      ids = list;
      stopReceiver = stop;
      revision++;
      return info();
    } finally { connecting = false; }
  });
  // Rotating the callback URL prevents an old receiver URL from settling new requests.
  ipc.handle('reset-label-receiver',()=>{
    idle();
    if (stopReceiver || !saved) throw Error('먼저 연동을 중지해 주세요.');
    const next = {...saved,key:randomUUID(),pending:[],offline:[],sentHashes:[]};
    store.set('connection',next);
    saved = next;
    locks.clear();
    offline.clear();
    sentHashes.clear();
    states.clear(); currentTokens.clear();
    revision++;
    return info();
  });
  ipc.handle('label-status',(_,since)=>since === revision ? null : ({
    revision,active:!!stopReceiver, tested, busy:!!job, states:Object.fromEntries(Array.from(states, ([key, state]) => [currentTokens.get(key) ?? key, state])), pending:[...locks.keys()],
    deferred:[...deferred.keys()], message:job?.message || '',
  }));
  ipc.handle('stop-label-queue',()=>{
    if (job) job.cancelled = true;
  });
  ipc.handle('cancel-label-recovery',()=>{
    idle();
    if(deferred.size) persist([...locks.keys()],new Map());
    revision++;
    return info();
  });
  function checkBinding(...devices) {
    if (devices.some(id=>locks.has(id) || deferred.has(id) || job?.reserved.has(id)))
      throw Error('전송 대기 또는 결과 미확인 장비입니다. 전송 결과를 확인해 주세요.');
  }
  async function dispatch(rows,current) {
    const config = saved.config;
    const group = rows.map(row=>row.deviceId);
    // Persist before POST. An interrupted request may already have reached the server.
    const waiting = new Map(deferred);
    for(const row of rows) {
      const id=row.deviceId;
      if(!waiting.has(id)) sentHashes.set(id,fingerprint(row));
      waiting.delete(id);
    }
    persist([...locks.keys(),...group],waiting);
    for (const row of rows) {
      const key = row.statusKey ?? row.token;
      locks.set(row.deviceId,key);
      setState(row,'결과 대기');
    }
    revision++;
    try {
      const result = await client.update(config,rows,abort.signal);
      if (closed) return;
      if (result === false) release(group.map(id=>({id,ok:false})));
      else if (result !== true) throw Error();
      if (group.some(id=>locks.has(id))) {
        await new Promise(resolve=>{
          const timer = setTimeout(resolve,config.timeout*1000);
          current.wake = ()=>{
            if (closed || !group.some(id=>locks.has(id))) { clearTimeout(timer); resolve(); }
          };
        });
      }
    } catch {
      // A transport failure affects the whole queue. Missing device callbacks only lock those IDs.
      current.cancelled = true;
    }
    current.wake = null;
    for (const row of rows) if (locks.has(row.deviceId)) {
      setState(row,'결과 미확인');
    }
    revision++;
  }
  ipc.handle('send-labels',async (_,tokens)=>{
    idle();
    if (!stopReceiver) throw Error('전자라벨 연동 설정에서 연결해 주세요.');
    if (!Array.isArray(tokens) || !tokens.length || tokens.length > 1000 || tokens.some(t=>typeof t!=='string'))
      throw Error('전송 대상은 1~1,000건이어야 합니다.');
    if (tokens.length > 1 && !tested) throw Error('개별 명패 한 건의 전송 완료를 확인한 뒤 일괄 전송해 주세요.');
    const rows = verify(tokens);
    const reserved = new Set(rows.map(r=>r.deviceId));
    if (reserved.size !== rows.length) throw Error('전송 대상이 중복되었습니다.');
    checkBinding(...reserved);
    const current = {reserved,message:'장비 확인 중'};
    job = current;
    revision++;
    try {
      const online = new Map();
      const list = await client.inventory(saved.config,abort.signal,online);
      const found = new Set(list);
      const missing = rows.find(row=>!found.has(row.deviceId));
      if (missing) throw Error('서버에 등록되지 않은 라벨입니다: '+missing.deviceId);
      ids = list;
      const size = saved.config.batch;
      let sent = 0;
      while (!closed && !current.cancelled && sent < rows.length) {
        const group = verify(tokens.slice(sent,sent+size));
        const waiting = group.filter(row=>online.get(row.deviceId)===false);
        if(waiting.length) defer(waiting);
        const ready = group.filter(row=>online.get(row.deviceId)!==false);
        current.message = (sent+group.length)+' / '+rows.length+'건 처리 중';
        if(ready.length) await dispatch(ready,current);
        sent += group.length;
      }
      const queued = rows.filter(row=>deferred.has(row.deviceId)).length;
      return {sent:sent-queued,remaining:rows.length-sent,...(queued && {queued})};
    } finally { job = null; revision++; }
  });
  async function recover() {
    if (closed || connecting || polling || job || !stopReceiver || (!deferred.size && !locks.size) || !listBindings) return;
    const receiver=stopReceiver;
    polling=true;
    try {
      const online=new Map();
      await client.inventory(saved.config,abort.signal,online);
      if(closed || connecting || job || receiver!==stopReceiver) return;
      const before=offline.size;
      for(const id of locks.keys()) if(online.get(id)===false) offline.add(id);
      if(offline.size!==before) persist([...locks.keys()]);
      const returned=[...deferred.keys()].filter(id=>online.get(id)===true);
      if(!returned.length) return;
      const bindings=new Map(listBindings().map(row=>[row.deviceId,row]));
      const waiting=new Map(deferred);
      const tokens=[];
      for(const id of returned){
        const row=bindings.get(id);
        if(!row || row.changed || row.issue || fingerprint(row)!==deferred.get(id)){
          waiting.delete(id);
          if(row) setState(row,'변경으로 취소');
        } else tokens.push(row.token);
      }
      if(waiting.size!==deferred.size){ persist([...locks.keys()],waiting); revision++; }
      if(!tokens.length) return;
      const current={reserved:new Set(returned),message:'복귀 장비 전송 중'};
      job=current;
      revision++;
      try {
        for(let i=0;i<tokens.length && !closed && !current.cancelled;i+=saved.config.batch) {
          const group=verify(tokens.slice(i,i+saved.config.batch));
          await dispatch(group,current);
        }
      } finally { job=null; revision++; }
    } finally { polling=false; }
  }
  const timer=setInterval(()=>recover().catch(()=>{/* Keep the queue for the next successful check. */}),15000);
  timer.unref();
  return {checkBinding,recover,observe,close(){
    clearInterval(timer);
    closed = true;
    abort.abort();
    stopReceiver?.();
    job?.wake?.();
  }};
};
