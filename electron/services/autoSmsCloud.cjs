const { randomBytes, createCipheriv, createDecipheriv, createHash } = require('node:crypto');
const { gzip, gunzip } = require('node:zlib');
const { promisify } = require('node:util');
const fs = require('node:fs');
const path = require('node:path');
const { writeJson, getConfig, pauseSchedule } = require('./smsPolicy.cjs');

// Older versions stored local days without zero padding (e.g. 2030-9-9).
function dayTime(day) {
  const [y,m,d] = day.split('-').map(Number);
  return new Date(y,m-1,d).getTime() || 0;
}

function missingRecords(logPath,day) {
  const cutoff = Date.now()-32*86400000;
  if (dayTime(day) >= cutoff) return true;
  const dir = path.dirname(logPath);
  const recent = item => item.template?.startsWith('[자동 발송') &&
    item.deliveryStatus !== 'failed' && Date.parse(item.date) >= cutoff;
  const file = path.join(dir,'sms-history.db');
  if (fs.existsSync(file)) {
    const db = new (require('node:sqlite').DatabaseSync)(file,{readOnly:true});
    try {
      for (const row of db.prepare("SELECT payload FROM history WHERE payload LIKE '%[자동 발송%'").iterate()) {
        if (recent(JSON.parse(row.payload))) return true;
      }
    } finally { db.close(); }
  }
  const json = path.join(dir,'sms-history.json');
  return fs.existsSync(json) && JSON.parse(fs.readFileSync(json,'utf8')).some(recent);
}

const PART = 700 * 1024;
const LIMIT = 96;
const MAX_DATA = 256 * 1024 * 1024;
const uuid = () => randomBytes(16).toString('hex');
const valid = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
const digest = log => createHash('sha256').update(JSON.stringify(log)).digest('hex');
const fail = () => { throw Error('담당 PC 또는 백업 상태가 변경되었습니다. 자동 발송 설정을 다시 확인하세요.'); };
const fields = obj => Object.fromEntries(Object.entries(obj).map(([k,stringValue])=>[k,{stringValue}]));

// Keep the registration separate from the transferable roster, settings and backup files.
function deviceCode(root, templeId, safeStorage) {
  const file = path.join(root, 'sms-pc-' + createHash('sha256').update(templeId).digest('hex'));
  if (!safeStorage?.isEncryptionAvailable()) throw Error('이 PC에서 등록 코드를 보호할 수 없습니다.');
  if (!fs.existsSync(file)) fs.writeFileSync(file,safeStorage.encryptString(uuid()),{flag:'wx',mode:0o600,flush:true});
  const code = safeStorage.decryptString(fs.readFileSync(file));
  if (!valid(code)) fail();
  return code;
}

function cloud({projectId,templeId,code,request,active}, store, logPath, readLog) {
  const root = 'projects/'+projectId+'/databases/(default)/documents';
  const base = root+'/temples/'+templeId;
  const node = () => base+'/smsNodes/'+code();
  const part = (id,i) => base+'/smsBlobs/'+id+'/parts/'+i;
  const cursorKey = 'smsBackupCursor';
  const current = () => { if (!active()) fail(); };
  async function call(resource,writes) {
    current();
    const res = await request('https://firestore.googleapis.com/v1/'+resource,{
      method:writes?'POST':'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000),
      ...(writes?{body:JSON.stringify({writes})}:{})
    });
    current();
    if (!res.ok) throw Object.assign(Error('자동 발송 권한이나 백업을 확인할 수 없습니다.'),{status:res.status});
    return res.json();
  }
  const commit = writes => call(root+':commit',writes);
  function count(state,id) {
    const n = state.meta[id]?.count;
    if (!valid(id) || !Number.isInteger(n) || n<1 || n>LIMIT) fail();
    return n;
  }
  async function state() {
    const row = await call(node());
    const data = Object.fromEntries(Object.entries(row.fields).map(([k,v])=>[k,v.stringValue]));
    if (!row.updateTime || !/^[0-9a-f]{64}$/.test(data.key) || !data.epoch) fail();
    const s = {...data, time:row.updateTime,meta:JSON.parse(data.manifest)};
    for (const id of [s.head,s.previous,s.older,s.trash,s.stage]) if (id) count(s,id);
    return s;
  }
  function matches(s,log) {
    const c = store.get(cursorKey);
    return !!s.head && c?.epoch===s.epoch && c.head===s.head && c.digest===digest(log);
  }
  const missing = (s,log) => !s.head && !Object.keys(log).length &&
    missingRecords(logPath,store.get('lastAutoSmsRunDate') || '');
  async function status() {
    const device = code();
    try {
      const s=await state();
      const meta=s.meta[s.head];
      const log=readLog(logPath);
      return {device,owner:true,name:s.name,ready:matches(s,log),hasBackup:!!s.head,missing:missing(s,log),
        date:meta?.date,pending:meta?.pending || 0,head:s.head,epoch:s.epoch};
    } catch(e) {
      if (e.status===403 || e.status===404) return {device,owner:false,ready:false};
      throw e;
    }
  }
  function update(s,patch) {
    return {update:{name:node(),fields:fields(patch)},updateMask:{fieldPaths:Object.keys(patch)},
      currentDocument:{updateTime:s.time}};
  }
  const aad = id => Buffer.from(JSON.stringify([base,id,1]));
  async function publish(s,log,config) {
    const id=uuid(), nonce=randomBytes(12);
    const data=Buffer.from(JSON.stringify({log,config,day:store.get('lastAutoSmsRunDate') || '',
      retryAt:store.get('autoSmsRetryAt') || 0}));
    if (data.length>MAX_DATA) fail();
    const cipher=createCipheriv('aes-256-gcm',Buffer.from(s.key,'hex'),nonce);
    cipher.setAAD(aad(id));
    const packed=Buffer.concat([nonce,cipher.update(await promisify(gzip)(data)),cipher.final(),cipher.getAuthTag()]);
    const n=Math.ceil(packed.length/PART);
    if (n>LIMIT) fail();
    // Purge only previously displaced or abandoned generations. The last three
    // completed snapshots stay intact until the new manifest is committed.
    const cleanup=[];
    for (const old of [s.trash,s.stage]) if (old) {
      for(let i=0;i<count(s,old);i++) cleanup.push({delete:part(old,i)});
      delete s.meta[old];
    }
    s.meta[id]={count:n,date:new Date().toISOString(),pending:Object.values(log).filter(v=>v?.pending).length};
    const manifest=JSON.stringify(s.meta);
    const staged=await commit([update(s,{stage:id,manifest,trash:''}),...cleanup]);
    const writes=[];
    for(let i=0;i<n;i++) {
      const payload=packed.subarray(i*PART,(i+1)*PART).toString('base64');
      writes.push({update:{name:part(id,i),fields:{payload:{bytesValue:payload}}},currentDocument:{exists:false}});
      if(writes.length===7 || i===n-1) await commit(writes.splice(0));
    }
    const next={head:id,previous:s.head,older:s.previous,trash:s.older,stage:''};
    const published=await commit([update({time:staged.writeResults[0].updateTime},next)]);
    current();
    store.set(cursorKey,{epoch:s.epoch,head:id,digest:digest(log)});
    return {...s,...next,time:published.writeResults[0].updateTime};
  }
  async function download(s) {
    const chunks=[];
    for(let i=0;i<count(s,s.head);i++) {
      const raw=(await call(part(s.head,i))).fields.payload.bytesValue;
      chunks.push(Buffer.from(raw,'base64'));
    }
    const packed=Buffer.concat(chunks);
    const decipher=createDecipheriv('aes-256-gcm',Buffer.from(s.key,'hex'),packed.subarray(0,12));
    decipher.setAAD(aad(s.head));
    decipher.setAuthTag(packed.subarray(-16));
    const bytes=Buffer.concat([decipher.update(packed.subarray(12,-16)),decipher.final()]);
    const backup=JSON.parse((await promisify(gunzip)(bytes,{maxOutputLength:MAX_DATA})).toString());
    if(!backup.log || Array.isArray(backup.log) || typeof backup.log!=='object' ||
        (backup.config && !Array.isArray(backup.config.rules))) fail();
    return backup;
  }
  async function restore(expected) {
    const s=await state();
    if (s.epoch!==expected.epoch || s.head!==expected.head) fail();
    const local=readLog(logPath);
    if (missing(s,local)) throw Error('최근 자동 발송 기록이 누락되어 최초 백업을 중지했습니다.');
    const prior=getConfig(store);
    const backup=s.head?await download(s):{log:{},config:prior,day:'',retryAt:0};
    if ((await state()).time!==s.time) fail();
    current();
    const merged={...local,...backup.log};
    // Preserve uncertain or already accepted submissions from either PC over a retry.
    for(const [key,value] of Object.entries(local)){
      if (value?.pending || (typeof value==='string' && !merged[key]?.pending)) merged[key]=value;
    }
    const config=backup.config?{...backup.config,enabled:false}:null;
    const day=store.get('lastAutoSmsRunDate') || '';
    writeJson(logPath+'.before-'+uuid(),{log:local,config:prior,day,retryAt:store.get('autoSmsRetryAt') || 0});
    pauseSchedule(store);
    store.delete(cursorKey);
    writeJson(logPath,merged);
    if(config) store.set('autoSmsConfig',config);
    const keepLocal=dayTime(day)>dayTime(backup.day);
    store.set('lastAutoSmsRunDate',keepLocal?day:backup.day);
    store.set('autoSmsRetryAt',Math.max(keepLocal?0:backup.retryAt || 0,
      keepLocal || day===backup.day?store.get('autoSmsRetryAt') || 0:0));
    await publish(s,merged,config);
    return status();
  }
  async function checkpoint(log,config,expectedHead) {
    const s=await state();
    if ((expectedHead !== undefined && s.head!==expectedHead) || !matches(s,readLog(logPath))) fail();
    return publish(s,log,config);
  }
  return {status,restore,checkpoint,
    async confirm(s){return (await state()).time===s.time && active();},
    async finish(s,log,config){return publish(s,log,config);},
    initialized:()=>!!store.get(cursorKey)};
}
module.exports={cloud,deviceCode};
