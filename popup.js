const tabsEl = document.getElementById("tabs");
const summaryEl = document.getElementById("summary");
const refreshBtn = document.getElementById("refresh");
const settingsBtn = document.getElementById("settings-btn");
const tabsView = document.getElementById("tabs-view");
const settingsView = document.getElementById("settings-view");
const pageTitle = document.getElementById("page-title");
const backBtn = document.getElementById("back-btn");
const settingNotify = document.getElementById("setting-notify");
const settingInactive = document.getElementById("setting-inactive");
const settingSound = document.getElementById("setting-sound");
const settingSoundPreset = document.getElementById("setting-sound-preset");
const settingVolume = document.getElementById("setting-volume");
const volumeValue = document.getElementById("volume-value");
const settingRepeats = document.getElementById("setting-repeats");
const settingAttention = document.getElementById("setting-attention");
const testNotificationBtn = document.getElementById("test-notification");
const testSoundBtn = document.getElementById("test-sound");
const settingsStatus = document.getElementById("settings-status");

async function loadGlobalSettings() {
  const [res, notificationStatus] = await Promise.all([
    chrome.runtime.sendMessage({ type: "CQ_GET_GLOBAL_SETTINGS" }),
    chrome.runtime.sendMessage({ type: "CQ_GET_NOTIFICATION_STATUS" })
  ]);
  const gs = res?.settings || {};
  settingNotify.checked = gs.notifyWhenFinished !== false;
  settingInactive.checked = gs.notifyOnlyWhenInactive !== false;
  settingSound.checked = gs.playSound !== false;
  settingSoundPreset.value = gs.soundPreset || "alarm";
  settingVolume.value = String(gs.soundVolume ?? 100);
  volumeValue.textContent = `${settingVolume.value}%`;
  settingRepeats.value = String(gs.soundRepeats || 1);
  settingAttention.checked = gs.strongAttention !== false;

  if (notificationStatus?.level && notificationStatus.level !== "granted") {
    settingsStatus.textContent = `Chrome notification permission: ${notificationStatus.level}. Check macOS System Settings → Notifications → Google Chrome.`;
    settingsStatus.classList.add("warning");
  } else {
    settingsStatus.classList.remove("warning");
  }
}

async function saveGlobalSettings() {
  settingsStatus.textContent = "Saving…";
  const res = await chrome.runtime.sendMessage({
    type: "CQ_SET_GLOBAL_SETTINGS",
    settings: {
      notifyWhenFinished: settingNotify.checked,
      notifyOnlyWhenInactive: settingInactive.checked,
      playSound: settingSound.checked,
      soundPreset: settingSoundPreset.value,
      soundVolume: Number(settingVolume.value),
      soundRepeats: Number(settingRepeats.value),
      strongAttention: settingAttention.checked
    }
  });
  settingsStatus.textContent = res?.ok ? "Saved" : "Could not save settings";
  setTimeout(() => { if (settingsStatus.textContent === "Saved") settingsStatus.textContent = ""; }, 1200);
}

[settingNotify, settingInactive, settingSound, settingSoundPreset, settingRepeats, settingAttention].forEach(el => el.addEventListener("change", saveGlobalSettings));
settingVolume.addEventListener("input", () => { volumeValue.textContent = `${settingVolume.value}%`; });
settingVolume.addEventListener("change", saveGlobalSettings);

testNotificationBtn.onclick = async () => {
  settingsStatus.classList.remove("warning");
  settingsStatus.textContent = "Testing notification…";
  const res = await chrome.runtime.sendMessage({ type: "CQ_TEST_NOTIFICATION" });
  if (res?.ok) {
    settingsStatus.textContent = "High-priority notification created. It will stay visible until dismissed; Chrome will also request attention if it is in the background.";
  } else {
    settingsStatus.classList.add("warning");
    settingsStatus.textContent = `Notification failed${res?.permission ? ` (${res.permission})` : ""}: ${res?.error || "unknown error"}`;
  }
};

testSoundBtn.onclick = async () => {
  await chrome.runtime.sendMessage({ type: "CQ_TEST_SOUND" });
  settingsStatus.textContent = "Test sound played";
};

refreshBtn.onclick = load;

settingsBtn.onclick = () => {
  tabsView.classList.add("hidden");
  settingsView.classList.remove("hidden");
  summaryEl.classList.add("hidden");
  refreshBtn.classList.add("hidden");
  settingsBtn.classList.add("hidden");
  pageTitle.textContent = "Settings";
  loadGlobalSettings();
  showSync();
};

backBtn.onclick = () => {
  settingsView.classList.add("hidden");
  tabsView.classList.remove("hidden");
  summaryEl.classList.remove("hidden");
  refreshBtn.classList.remove("hidden");
  settingsBtn.classList.remove("hidden");
  pageTitle.textContent = "Prompt & Leave";
};

const el=id=>document.getElementById(id);
const api=msg=>chrome.runtime.sendMessage(msg);
const labels={stale:'Last seen',stopped:'Stopped',draft:'Draft',pending:'Pending',error:'Error',retry:'Retry',attention:'Attention',done:'Done',paused:'Paused',
  answered:'Answered',verifying:'Checking',working:'Working',sending:'Sending',queued:'Queued',idle:'Idle',unknown:'Offline'};
const rank=t=>Object.keys(labels).indexOf(t.status);
const key=t=>t.route?.startsWith('conversation:')?t.route:'tab-'+t.tabId;
let locked=false, prefs={}, tabs=[], events=[], filter='All', target=null, revision=0, drag=null;
const pref=t=>prefs[key(t)]||{};
const name=t=>pref(t).alias||t.title||'New chat';
const group=t=>prefs.mode==='window'&&t.remote?t.device:prefs.mode==='none'?'By priority':prefs.mode==='window'?'Window '+t.windowId:
  pref(t).folder||t.project||'Unsorted';
const quick=el('quick'), promptBox=el('prompt'), files=el('photos');
const notify=text=>el('notice').textContent=text;
let device={};
const syncText=()=>device.error||(!device.enabled?"Off on this computer":(
  (device.peers||0)+" other devices with recent chats. Updates may be delayed."+
  (device.omitted?" "+device.omitted+" chats over Chrome storage limit.":"")));
function showSync(){
  el('sync-on').checked=!!device.enabled;
  el('sync-titles').checked=!!device.titles;
  el('device-name').value=device.name||"";
  el('sync-result').textContent=syncText();
}
el("device-link").onclick=()=>settingsBtn.click();
el("sync-back").onclick=()=>backBtn.click();
el("sync-save").onclick=async()=>{
  el("sync-save").disabled=true;
  try{
    const r=await api({type:"CQ_SYNC_SETUP",enabled:el("sync-on").checked,
      name:el("device-name").value,titles:el("sync-titles").checked});
    if(!r?.ok)throw Error();
    device=r.deviceSync;showSync();await load();
    el("sync-result").textContent="Saved · "+syncText();
  }catch{el("sync-result").textContent="Sync setup failed. Check Chrome Sync or storage quota.";}
  finally{el("sync-save").disabled=false;}
};
function showProgress(job){
  if(!job)return;
  const slow=job.mode==="reload";
  el("reconnect").disabled=el("reload-all").disabled=job.running;
  el("stop-pass").hidden=!job.running;
  el("stop-pass").disabled=!!job.stop;
  const state=job.error || (job.stop?(job.running?"Stopping":"Stopped"):
    job.running?(slow?"Reloading":"Checking")+" "+job.checked+"/"+job.total:"Finished");
  const counts=slow?job.reloaded+" refreshed":job.connected+" connected · "+job.repaired+" restored";
  el("reload-result").textContent=state+" · "+counts+" · "+job.skipped+" skipped"+
    (job.failed?" · "+job.failed+" unverified":"");
}
async function requestPass(type){
  if(type==="CQ_SLOW_RELOAD"){
    if(target&&(promptBox.value||files.files.length||el("enqueue").disabled)){
      el("reload-result").textContent="Finish or cancel your Quick Queue draft first.";return;
    }
    if(!confirm("Reload idle background ChatGPT pages one at a time? Try Reconnect tabs first. Each page must reconnect before a 5-second break. Stop cancels the remaining tabs."))return;
  }
  try{
    const r=await api({type,protect:target?.tabId});
    if(!r?.job)throw Error();
    showProgress(r.job);
  }catch{el("reload-result").textContent="Check the extension connection.";}
}
el("reconnect").onclick=()=>requestPass("CQ_RECONNECT");
el("reload-all").onclick=()=>requestPass("CQ_SLOW_RELOAD");
el("stop-pass").onclick=()=>requestPass("CQ_STOP_PASS");
function node(tag,text,cls=''){
  const n=document.createElement(tag);
  n.textContent=text;
  n.className=cls;
  return n;
}
function button(label,title,action){
  const b=node('button',label);
  b.type='button';
  b.title=title;
  b.setAttribute('aria-label',title);
  b.onclick=action;
  return b;
}
function save(patch){
  if(locked)return notify('Unlock the floating monitor to edit layout.');
  Object.assign(prefs,patch);
  chrome.storage.local.set({dashboard:prefs});
  draw();
}
function settings(t){
  const p=pref(t);
  el('editing').textContent=t.title;
  el('alias').value=p.alias||'';
  el('folder').value=p.folder||'';
  el('pin').checked=!!p.pin;
  el('hide').checked=!!p.hide;
  const dialog=el('edit');
  dialog.returnValue='';
  dialog.onclose=()=>{
    if(dialog.returnValue!=='save')return;
    const folder=el('folder').value.trim();
    save({[key(t)]:{...p,folder,alias:el('alias').value.trim(),pin:el('pin').checked,hide:el('hide').checked},
      groups:[...new Set([...(prefs.groups||[]),folder].filter(Boolean))]});
  };
  dialog.showModal();
}
function reset(){
  target=null;
  quick.reset();
  quick.hidden=true;
}
function compose(t){
  if(el('enqueue').disabled)return;
  if(target && t.token!==target.token && (promptBox.value||files.files.length)){
    notify('Cancel the current draft before changing destination.');
    return;
  }
  target=t;
  quick.hidden=false;
  el('target').title=t.title+' · '+t.route;
  el('target').textContent=name(t)+' · '+t.route.slice(13).slice(-8)+' · Tab '+t.tabId;
  notify('');
  promptBox.focus();
}
function readPhoto(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve({name:file.name,data:reader.result});
    reader.onerror=()=>reject(reader.error);
    reader.readAsDataURL(file);
  });
}
quick.onsubmit=async e=>{
  e.preventDefault();
  const selected=target, images=[...files.files], text=promptBox.value.trim();
  if(!selected || el('enqueue').disabled || (!text&&!images.length))return;
  if(images.length>10 || images.some(f=>!f.type.startsWith('image/')) ||
    images.reduce((n,f)=>n+f.size,0)>25*1024*1024)return notify('Up to 10 images, 25 MB total.');
  for(const n of quick.elements)n.disabled=true;
  try {
    const {token,route,tabId}=selected;
    const response=await api({type:'CQ_QUICK',id:crypto.randomUUID(),tabId,token,route,text,
      photos:await Promise.all(images.map(readPhoto))});
    if(!response?.ok)return notify(response?.error||'Check the destination queue before retrying.');
    reset();
    notify((response.paused?'Added to paused queue · ':'Queued · ')+name(selected));
  }catch{notify('Connection lost. Check destination queue before retrying.');}
  finally{for(const n of quick.elements)n.disabled=false;}
};
el('cancel').onclick=()=>{reset();notify('');};
el('new').onclick=()=>chrome.tabs.create({url:'https://chatgpt.com/'});
el('space').onclick=()=>{
  const value=window.prompt('New space name')?.trim().slice(0,50);
  if(value)save({mode:'project',groups:[...new Set([...(prefs.groups||[]),value])]});
};
el('idle').onchange=e=>save({hideIdle:e.target.checked});
el('group').onchange=e=>save({mode:e.target.value});
el('find').oninput=()=>draw();
function clock(ts){
  const sec=Math.max(0,Math.floor((Date.now()-ts)/1000));
  return Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');
}
function row(t){
  const card=node('div','','entry'+(t.active?' current':''));
  card.dataset.state=t.status;
  card.draggable=!locked;
  card.ondragstart=e=>{drag=t;e.dataTransfer.setData('text/plain',name(t));};
  card.ondragend=()=>{drag=null;};
  const focus=button('',t.remote?'Open here · '+t.device+' · '+name(t):t.title+' · '+(t.route||'')+' · Tab '+t.tabId,
    ()=>api(t.remote?{type:'CQ_OPEN_REMOTE',route:t.route}:{type:'CQ_FOCUS_TAB',tabId:t.tabId}));
  focus.className='go';
  const info=node('span',labels[t.status]||'Idle','detail');
  if(t.phase&&['working','attention'].includes(t.status))info.append(' · '+t.phase);
  if(pref(t).pending)info.append(' · Pending');
  if(t.startedAt){
    const timer=node('time',' · '+clock(t.startedAt));
    timer.dataset.start=t.startedAt;
    info.append(timer);
  }else if(t.status==='done'&&t.lastFinishedAt){
    info.append(' · '+new Date(t.lastFinishedAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}));
  }
  if(!t.remote&&tabs.some(other=>other.tabId!==t.tabId && name(other)===name(t))){
    info.append(' · '+(t.route?.startsWith('conversation:')?t.route.slice(13).slice(-6)+' · ':'')+'Tab '+t.tabId);
  }
  if(t.remote){
    info.append(' · '+t.device+' · '+new Date(t.updatedAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}));
    card.classList.add("remote");
  }
  if(t.queueCount)info.append(' · '+t.queueCount+' in queue');
  focus.append(node('span',(pref(t).pin?'★ ':'')+name(t),'name'),info);
  if(t.remote){
    card.append(focus);
    if(!locked)card.append(button('⋯','Edit · '+name(t),()=>settings(t)));
    return card;
  }
  const add=button('＋','Quick queue · '+name(t),()=>compose(t));
  if(!t.route?.startsWith('conversation:')){
    add.disabled=true;add.title='Open a saved chat first';
  }
  const open=button('≡','View queue · '+name(t),async()=>{
    await api({type:'CQ_FOCUS_TAB',tabId:t.tabId});
    await api({type:'CQ_COMMAND',tabId:t.tabId,command:'togglePanel'});
  });
  card.append(focus);
  if(t.queueCount && ['paused','queued','stopped'].includes(t.status) && t.route?.startsWith('conversation:')){
    card.append(button('▶','Run next · '+name(t),async()=>{
      if(t.status!=='queued')await api({type:'CQ_FOCUS_TAB',tabId:t.tabId});
      const result=await api({type:'CQ_QUICK',command:'runNext',tabId:t.tabId,token:t.token,route:t.route});
      if(!result?.ok)notify(result?.error||'Check this chat before resuming.');
    }));
  }
  card.append(add,open);
  if(!locked)card.append(button('⋯','Edit · '+name(t),()=>settings(t)));
  return card;
}
function draw(){
  el('idle').checked=!!prefs.hideIdle;
  el('group').value=prefs.mode||'project';
  const query=el('find').value.trim().toLowerCase();
  const count=states=>tabs.filter(t=>states.includes(t.status)).length;
  summaryEl.textContent=count(['error','retry','attention','paused','stopped'])+' need you · '+count(['done'])+' done · '+count(['working','sending'])+' running';
  const rules={All:t=>true,...(device.enabled?{Remote:t=>t.remote}:{}),Active:t=>pref(t).pending||!['idle','unknown'].includes(t.status),Done:t=>t.status==='done',
    Pending:t=>pref(t).pending,Pinned:t=>pref(t).pin,Hidden:t=>pref(t).hide,History:()=>false};
  el('filters').replaceChildren(...Object.keys(rules).map(k=>{
    const b=button(k,k,()=>{filter=k;draw();});
    b.setAttribute('aria-pressed',k===filter);
    return b;
  }));
  const scroll=tabsEl.scrollTop;
  tabsEl.replaceChildren();
  if(filter==='History'){
    const matching=events.filter(e=>e.title.toLowerCase().includes(query));
    tabsEl.append(node('p',matching.length+' recent · '+matching.filter(e=>e.status==='done').length+' done'));
    matching.forEach(e=>tabsEl.append(node('p',new Date(e.time).toLocaleTimeString()+' · '+labels[e.status]+' · '+e.title)));
    return;
  }
  const groups=new Map();
  const ord=t=>prefs.order?.indexOf(key(t))>=0?prefs.order.indexOf(key(t)):Infinity;
  const ordered=tabs.filter(t=>rules[filter](t) && (filter==='Hidden'||!pref(t).hide) &&
    (!prefs.hideIdle||filter!=='All'||t.status!=='idle') &&
    [name(t),t.title,group(t),t.route,t.device].join(' ').toLowerCase().includes(query))
    .sort((a,b)=>Number(!!pref(b).pin)-Number(!!pref(a).pin)||(prefs.mode==='none'?0:ord(a)-ord(b))||rank(a)-rank(b)||b.updatedAt-a.updatedAt);
  for(const t of ordered){
    if(!groups.has(group(t)))groups.set(group(t),[]);
    groups.get(group(t)).push(t);
  }
  const custom=prefs.groups||[];
  if(filter==='All'&&!query&&el('group').value==='project')for(const g of custom)if(!groups.has(g))groups.set(g,[]);
  el('spaces').replaceChildren(...[...new Set([...custom,...tabs.map(t=>t.project).filter(Boolean)])].map(g=>node('option',g)));
  for(const [g,items] of groups){
    const block=node('section','');
    const folded=(prefs.folded||[]).includes(g)&&!query;
    const head=button((folded?'▸  ':'▾  ')+g+'  ·  '+items.length,g,()=>{
      save({folded:folded?(prefs.folded||[]).filter(x=>x!==g):[...(prefs.folded||[]),g]});
    });
    head.className='group';
    block.append(head);
    if(!items.length)block.append(button('Remove empty space',g,()=>save({groups:custom.filter(x=>x!==g)})));
    if(el('group').value==='project'){
      block.ondragover=e=>{if(drag)e.preventDefault();};
      block.ondrop=e=>{
        e.preventDefault();
        if(drag)save({[key(drag)]:{...pref(drag),folder:g}});
        drag=null;
      };
    }
    if(!folded)items.forEach(t=>block.append(row(t)));
    tabsEl.append(block);
  }
  if(!ordered.length)tabsEl.append(node('p',tabs.length?'No matching chats':'Open ChatGPT to start'));
  tabsEl.scrollTop=scroll;
}
let lastSnapshot;
async function load(){
  const id=++revision;
  const [data,local]=await Promise.all([api({type:'CQ_GET_TABS'}),chrome.storage.local.get(['dashboard','cqLock'])]);
  if(id!==revision)return;
  if(!data?.ok)return notify('Could not refresh. Try again.');
  showProgress(data.job);
  const snapshot=JSON.stringify([data,local.dashboard,local.cqLock],(k,v)=>k==='updatedAt'?undefined:v);
  if(snapshot===lastSnapshot)return;
  lastSnapshot=snapshot;
  device=data.deviceSync||{};
  el("device-link").textContent=device.error?"Sync issue":device.enabled?"Devices · "+(device.peers||0)+" remote":"Device sync · Off";
  el("device-link").title=syncText();
  locked=!!local.cqLock;tabs=data.tabs.concat(data.remote||[]);events=data.activity;prefs=local.dashboard||{};
  draw();
}
chrome.runtime.onMessage.addListener(m=>{if(m.type==='CQ_CHANGED')load();if(m.type==='CQ_PROGRESS')showProgress(m.job);});
chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&(changes.dashboard||changes.cqLock))load();});
setInterval(()=>document.querySelectorAll('time').forEach(t=>t.textContent=' · '+clock(+t.dataset.start)),1000);
load();

