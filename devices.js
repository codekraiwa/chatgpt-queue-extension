// Optional metadata exchange via Chrome Sync. No queue commands are replicated.
function createDeviceSync(chrome, getLocalRows, changed) {
  const {local,sync}=chrome.storage;
  const DEVICE="cqDevice", LIVE="cqLive2.", GROUP="cqGroup2.", VIEW="cqView2.";
  const ALARM="cq-device-heartbeat", MAX_AGE=86400000, STALE=360000;
  const statuses=["working","answered","verifying","done","idle","paused","queued","attention","stopped","retry","error","draft","sending"];
  const valid=k=>typeof k==="string" && /^conversation:[A-Za-z0-9_-]{1,100}$/.test(k);
  const clean=(s,len)=>typeof s==="string"?s.trim().slice(0,len):"";
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const bytes=v=>new TextEncoder().encode(JSON.stringify(v)).length;
  const labelList=a=>Array.isArray(a)?[...new Set(a.map(x=>clean(x,70)).filter(Boolean))]:[];
  const views={groups:labelList,folded:labelList,order:a=>Array.isArray(a)?a.filter(valid):[],
    mode:v=>["project","window","none"].includes(v)?v:"project",hideIdle:Boolean};
  function fields(p={}){
    return {folder:clean(p?.folder,70),alias:clean(p?.alias,80),pin:!!p?.pin,hide:!!p?.hide,pending:!!p?.pending};
  }
  // Only allowlisted fields, with a separate key per saved conversation.
  function encode(prefs={}){
    const parts={};
    for(const [k,v] of Object.entries(prefs)){
      if(valid(k))parts[GROUP+k]=fields(v);
      else if(Object.hasOwn(views,k))parts[VIEW+k]=views[k](v);
    }
    return parts;
  }
  function merge(prefs,data){
    const next={...prefs};
    for(const [k,v] of Object.entries(data)){
      if(k.startsWith(GROUP)){
        const id=k.slice(GROUP.length);
        if(valid(id)){if(v==null)delete next[id];else next[id]=fields(v);}
      }else if(k.startsWith(VIEW)){
        const id=k.slice(VIEW.length);
        if(!Object.hasOwn(views,id))continue;
        if(v==null)delete next[id];else next[id]=views[id](v);
      }
    }
    return next;
  }
  function packet(rows,cfg,now){
    const pack={name:cfg.name,at:now,rows:[],omitted:0};
    const seen=new Set();
    const priority=s=>["working","sending","attention","verifying","error","retry","paused","queued","done","answered","draft","stopped","idle"].indexOf(s);
    const ordered=rows.filter(t=>!t.privateTab && valid(t.route) && statuses.includes(t.status))
      .sort((a,b)=>priority(a.status)-priority(b.status));
    let size=bytes(pack)+140;
    for(const t of ordered){
      if(seen.has(t.route))continue;
      seen.add(t.route);
      const record=[t.route.slice(13),t.status,clean(t.project,50),cfg.titles?clean(t.title,90):"",
        t.status==="working"&&Number.isFinite(t.startedAt)?t.startedAt:0];
      const need=bytes(record)+1;
      if(size+need>8000){pack.omitted++;continue;}
      size+=need;
      pack.rows.push(record);
    }
    return pack;
  }
  function remoteRows(data,self,now){
    const remote=[];
    for(const [k,v] of Object.entries(data)){
      if(!k.startsWith(LIVE)||k===LIVE+self||!Array.isArray(v?.rows)||!Number.isFinite(v.at))continue;
      const age=now-v.at;
      if(age>MAX_AGE||age< -60000)continue;
      const device=clean(v.name,24)||"Other device";
      for(const row of v.rows){
        if(!Array.isArray(row))continue;
        const [id,status,project,title,start]=row;
        if(typeof id!=="string"||!valid("conversation:"+id)||!statuses.includes(status))continue;
        remote.push({remote:true,device,tabId:k+"."+id,route:"conversation:"+id,
          status:age>STALE?"stale":status,updatedAt:v.at,project:clean(project,50),
          title:clean(title,90)||"Chat · "+id.slice(-7),startedAt:status==="working"&&age<=STALE&&
          Number.isFinite(start)&&start<=now&&start>0?start:0});
      }
    }
    return remote;
  }
  let config={enabled:false},chain=Promise.resolve(),timer,lastWrite=0,lastPayload="",error="",omitted=0;
  const own=()=>LIVE+config.id;
  const fail=()=>{error="Sync failed. Check Chrome Sync and storage limits.";changed();};
  function run(fn){
    const next=chain.then(fn);
    chain=next.catch(fail);
    return next;
  }
  let initialized=false;
  const init=run(async()=>{
    const saved=(await local.get(DEVICE))[DEVICE];
    config=saved?.id?saved:{enabled:false,titles:false,id:crypto.randomUUID()};
    config.name=clean(config.name,24)||"Chrome "+config.id.slice(0,4);
    if(!saved?.id)await local.set({[DEVICE]:config});
    initialized=true;
  });
  async function publish(force=false){
    if(!config.enabled)return;
    const now=Date.now(),pack=packet(await getLocalRows(),config,now);
    const payload=JSON.stringify({...pack,at:0});
    if(!force && payload===lastPayload && now-lastWrite<110000)return;
    if(!force && lastWrite && now-lastWrite<15000){schedule();return;}
    await sync.set({[own()]:pack});
    lastPayload=payload;lastWrite=now;omitted=pack.omitted;
    if(error||omitted)changed();
  }
  function schedule(){
    if(!initialized){init.then(schedule).catch(fail);return;}
    if(!config.enabled || timer)return;
    timer=setTimeout(()=>{
      timer=null;
      run(()=>publish()).catch(()=>{});
    },Math.max(1200,15000-(Date.now()-lastWrite)));
  }
  async function uploadChanges(before,after,initial=false){
    if(!config.enabled)return;
    const old=encode(before),cur=encode(after),patch={};
    const keys=[...new Set([...Object.keys(old),...Object.keys(cur)])].filter(k=>!equal(old[k],cur[k]));
    if(!keys.length)return;
    const server=await sync.get(keys);
    for(const k of keys){
      if(initial&&Object.hasOwn(server,k))continue;
      const value=cur[k]??null;
      if(!equal(server[k]??null,value))patch[k]=value;
    }
    if(Object.keys(patch).length)await sync.set(patch);
  }
  async function applyCloud(data){
    const p=(await local.get("dashboard")).dashboard||{},next=merge(p,data);
    if(!equal(p,next))await local.set({dashboard:next});
  }
  async function setup(force=false){
    if(!config.enabled)return;
    if(!await chrome.alarms.get(ALARM))await chrome.alarms.create(ALARM,{periodInMinutes:2});
    const data=await sync.get(null);
    if(!force && data[own()]){
      lastPayload=JSON.stringify({...data[own()],at:0});
      lastWrite=Number(data[own()].at)||0;
      if(lastWrite>Date.now())lastWrite=0;
    }
    if(force){
      await applyCloud(data);
      await uploadChanges({},(await local.get("dashboard")).dashboard||{},true);
    }
    await publish(force);
    changed();
  }
  function configure(values){
    return run(async()=>{
      const next={id:config.id,name:clean(values.name,24)||"Chrome "+config.id.slice(0,4),
        enabled:values.enabled===true,titles:values.titles===true};
      error="";config=next;
      await local.set({[DEVICE]:config});
      if(config.enabled)await setup(true);
      else{
        clearTimeout(timer);timer=null;
        await chrome.alarms.clear(ALARM);
        await sync.remove(own());
        lastPayload="";omitted=0;changed();
      }
      return info();
    });
  }
  async function info(){
    await init;
    const remote=config.enabled?remoteRows(await sync.get(null),config.id,Date.now()):[];
    return {remote,deviceSync:{enabled:config.enabled,name:config.name,titles:config.titles,
       peers:new Set(remote.map(r=>r.tabId.split(".")[1])).size,omitted,error}};
  }
  function onChange(delta,area){
    if(!initialized){init.then(()=>onChange(delta,area)).catch(fail);return;}
    if(!config.enabled)return;
    if(area==="local" && delta.dashboard){
      const d=delta.dashboard;
      run(()=>uploadChanges(d.oldValue,d.newValue)).catch(()=>{});
    }
    if(area==="sync"){
      const patch={};
      for(const [k,d] of Object.entries(delta)){
        if(k.startsWith(GROUP)||k.startsWith(VIEW))patch[k]=d.newValue;
        if(k.startsWith(LIVE)&&k!==own())changed();
      }
      if(Object.keys(patch).length)run(async()=>{
        if(!config.enabled)return;
        const current=await sync.get(Object.keys(patch));
        for(const k of Object.keys(patch))patch[k]=current[k];
        await applyCloud(patch);
      }).catch(()=>{});
    }
  }
  chrome.storage.onChanged.addListener(onChange);
  chrome.alarms.onAlarm.addListener(a=>{
    if(a.name===ALARM)run(async()=>{
      if(!config.enabled)return;
      await publish(true);
      changed();
    }).catch(()=>{});
  });
  init.then(()=>run(()=>setup(false))).catch(()=>{});
  return {schedule,configure,info,flush:()=>chain,packet,remoteRows,merge,encode};
}
