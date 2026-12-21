const {createHash,randomBytes}=require('node:crypto');

// Per installation and temple. The registration secret never appears in the status collection.
function startPresence(cloud,uid,version,hostname) {
  const base='projects/'+cloud.projectId+'/databases/(default)/documents';
  const session=randomBytes(16).toString('hex');
  let stopped=false, registered=false, lastUpdate, lastCheck, queued;
  async function write(online,checkId) {
    const pc=createHash('sha256').update(cloud.code()).digest('hex');
    const fields={session:{stringValue:session},name:{stringValue:hostname.slice(0,64)},version:{stringValue:version},
      uid:{stringValue:uid},online:{booleanValue:online}};
    if(checkId)fields.checkId={stringValue:checkId};
    const change={
      update:{name:base+'/temples/'+cloud.templeId+'/pcStatus/'+pc,fields},
      updateTransforms:[{fieldPath:'seen',setToServerValue:'REQUEST_TIME'}],
    };
    // A late logout must not mark a newer session on the same installation offline.
    if(lastUpdate)change.currentDocument={updateTime:lastUpdate};
    // A lost commit acknowledgement leaves the old updateTime unusable.
    // Firestore still checks the session on every reply and logout.
    lastUpdate=undefined;
    const result=await cloud.request('https://firestore.googleapis.com/v1/'+base+':commit',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(online?3500:1500),
      body:JSON.stringify({writes:[change]}),
    });
    if(!result.ok)return false;
    lastUpdate=(await result.json()).writeResults[0].updateTime;
    return true;
  }
  // Serialize login, replies and logout so a delayed reply cannot undo a logout.
  async function register(){
    registered=await write(true).catch(()=>false);
    return registered;
  }
  let pending=register();
  return {ready:pending,reply(checkId){
    if(stopped || typeof checkId!=='string' || !/^[a-f0-9]{32}$/.test(checkId))return false;
    if(checkId===lastCheck)return true;
    if(checkId===queued)return pending;
    queued=checkId;
    const current=()=>!stopped && cloud.active() && queued===checkId;
    pending=pending.then(async()=>{
      if(!current())return false;
      if(!registered && !await register())return false;
      if(!current() || !await write(true,checkId))return false;
      lastCheck=checkId;
      return true;
    }).catch(()=>false).finally(()=>{if(queued===checkId)queued=undefined;});
    return pending;
  },async close(){
    if(stopped)return;
    stopped=true;
    await pending;
    // Login may have committed even if its response never arrived. Rules allow
    // closing only the matching open session, including after an uncertain login.
    await write(false).catch(()=>{});
  }};
}
module.exports={startPresence};
