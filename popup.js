const buildVersion=chrome.runtime.getManifest().version;
document.querySelector("#repair summary").textContent="Page recovery · v"+buildVersion;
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
  settingSoundPreset.value = gs.soundPreset || "alert";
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

async function testAudio(button,status){
  button.disabled=true;
  status.textContent="Testing sound…";
  try{
    const result=await chrome.runtime.sendMessage({type:"CQ_TEST_SOUND"});
    status.textContent=result?.ok?"Played. If silent, check the Mac sound output.":result?.error||"Playback not confirmed.";
    status.classList.toggle("warning",!result?.ok);
  }catch{status.textContent="Cannot reach the audio player. Reload the extension.";}
  finally{button.disabled=false;}
}
testSoundBtn.onclick=()=>testAudio(testSoundBtn,settingsStatus);

refreshBtn.onclick = load;

settingsBtn.onclick = () => {
  tabsView.classList.add("hidden");
  settingsView.classList.remove("hidden");
  summaryEl.classList.add("hidden");
  refreshBtn.classList.add("hidden");
  settingsBtn.classList.add("hidden");
  backBtn.hidden=false;
  settingsView.scrollTop=0;
  backBtn.focus({preventScroll:true});
  pageTitle.textContent = "Settings";
  loadGlobalSettings();
  showSync();
};

backBtn.onclick = () => {
  backBtn.hidden=true;
  settingsView.classList.add("hidden");
  tabsView.classList.remove("hidden");
  summaryEl.classList.remove("hidden");
  refreshBtn.classList.remove("hidden");
  settingsBtn.classList.remove("hidden");
  settingsBtn.focus({preventScroll:true});
  pageTitle.textContent = "Prompt & Leave";
};

const el=id=>document.getElementById(id);
let retryOverlay=false;
function showOverlayState(closed){
  closed=closed||retryOverlay;
  const b=el("overlay");
  b.title=closed?"Show overlay":"Hide overlay";
  b.setAttribute("aria-label",b.title);
  b.textContent=closed?"Show overlay":"Hide overlay";
  b.setAttribute("aria-pressed",String(!closed));

}
el("overlay").onclick=async()=>{
  const b=el("overlay");
  if(b.disabled)return;
  b.disabled=true;
  try{
    const {cqOverlayClosed}=await chrome.storage.local.get("cqOverlayClosed");
    if(cqOverlayClosed || retryOverlay){
      const {id:windowId}=await chrome.windows.getCurrent();
      const ack=await api({type:"CQ_RESTORE_OVERLAY",windowId});
      retryOverlay=!(ack?.ok && ack.visible);
      showOverlayState(retryOverlay);
      notify(retryOverlay?ack?.error||"Open ChatGPT and try again.":"");
    }else{
      await chrome.storage.local.set({cqOverlayClosed:true});
      showOverlayState(true);
    }
  }catch{notify("Open ChatGPT and try again.");}
  finally{b.disabled=false;}
};

const api=msg=>chrome.runtime.sendMessage(msg);
const labels={stale:"Check",stopped:"Check",draft:"Check",pending:"Check",error:"Check",retry:"Check",attention:"Check",done:"Done",paused:"Check",
    answered:"Idle",verifying:"Waiting",working:"Working",sending:"Working",queued:"Waiting",idle:"Idle",unknown:"Check"};
function queueTip(t){
  return ({duplicate:"Check if the first prompt was sent.",issue:"Check the reply in ChatGPT.",
    confirm:"Confirm the reply is finished.",activity:"ChatGPT still shows activity.",
    reply:"Check the latest reply.",draft:"Clear the draft or attachments first.",
    resume:"Review the first prompt, then resume.",editor:"Open the chat to load the message box.",
    send:"Check the Send button in ChatGPT."})[t.queueHint] ||
    (t.paused?"Review the queue to resume.":"");
}
const rank=t=>Object.keys(labels).indexOf(t.status);
const key=t=>t.route?.startsWith('conversation:')?t.route:'tab-'+t.tabId;
let locked=false, prefs={}, tabs=[], events=[], filter='All', target=null, revision=0, drag=null;
const pref=t=>prefs[key(t)]||{};
const name=t=>pref(t).alias||t.title||'New chat';
const group=t=>prefs.mode==='window'&&t.remote?t.device:prefs.mode==='none'?'By priority':prefs.mode==='window'?'Window '+t.windowId:
  pref(t).folder||t.project||'Unsorted';
const quick=el('quick'), promptBox=el('prompt'), files=el('photos');
const notify=text=>{
  const out=el(organizing?'org-notice':'notice');out.textContent=text;
};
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
    if(target&&(promptBox.value||files.files.length||submitting)){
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
let organizing=false,manualTarget=false,submitting=false;
const destination=el("destination");
const draftOpen=()=>!!(promptBox.value||files.files.length||submitting);
const eligibleTarget=t=>!t.remote && !!t.token && t.route?.startsWith("conversation:") && t.status!=="unknown";
const sameDestination=(a,b)=>!!(a && b && a.tabId===b.tabId && a.token===b.token && a.route===b.route);
function page(organize){
  organizing=organize;
  el("organize").hidden=!organize;
  el("workspace").hidden=organize;
  el("organize-page").setAttribute("aria-pressed",String(organize));
  el("queues-page").setAttribute("aria-pressed",String(!organize));
  draw();
}
el("queues-page").onclick=()=>page(false);
el("organize-page").onclick=()=>page(true);
el("listen").onclick=()=>testAudio(el("listen"),el("audio-result"));
const audioSwitch=el("sound-enabled");
api({type:"CQ_GET_GLOBAL_SETTINGS"}).then(r=>{audioSwitch.checked=r?.settings?.playSound!==false;});
audioSwitch.onchange=async()=>{
  audioSwitch.disabled=true;
  try{
    const res=await api({type:"CQ_SET_GLOBAL_SETTINGS",settings:{playSound:audioSwitch.checked}});
    if(!res?.ok)throw Error();
    audioSwitch.checked=res.settings.playSound;el("audio-result").textContent="";
  }catch{audioSwitch.checked=!audioSwitch.checked;el("audio-result").textContent="Could not save the sound setting.";}
  finally{audioSwitch.disabled=false;}
};
el("attach").onclick=()=>files.click();
files.onchange=()=>{el("attach").textContent=files.files.length?files.files.length+" images":"Attach images";};
function updateDestination(){
  const choices=tabs.filter(eligibleTarget);
  const active=choices.find(t=>t.active);
  if(!manualTarget && !draftOpen())target=active||null;
  const current=choices.find(t=>sameDestination(t,target));
  const invalid=target&&!current;
  const options=[new Option(invalid?"Chat changed — choose again":"Choose a saved chat","")];
  for(const t of choices){
    const duplicate=choices.some(other=>other.tabId!==t.tabId&&name(other)===name(t));
    const suffix=duplicate?" · Tab "+t.tabId:"";
    options.push(new Option((t.active?"Current · ":"")+name(t)+suffix,String(t.tabId)));
  }
  const key=JSON.stringify(options.map(o=>[o.value,o.textContent]));
  if(destination.dataset.key!==key){
    destination.replaceChildren(...options);
    destination.dataset.key=key;
  }
  destination.value=current?String(current.tabId):"";
  if(!submitting)el("enqueue").disabled=!current;
  el("target").className=current?.status==="working"?"in-progress":current?.status==="done"?"complete":"";
  el("target").textContent=invalid?"The original tab changed. Confirm a destination before sending.":
    current?(current.queueCount?current.queueCount+" in queue":
      current.status==="working"?"Will wait for the current reply":current.status==="done"?"✓ Done":labels[current.status]||""):
    "Open a saved ChatGPT chat or select one above.";
  el("attach").textContent=files.files.length?files.files.length+" images":"Attach images";
}
destination.onchange=()=>{
  const next=tabs.find(t=>eligibleTarget(t)&&String(t.tabId)===destination.value);
  if(target && !sameDestination(target,next) && draftOpen() && !confirm("Move this draft to "+(next?name(next):"no selected chat")+"?")){
    updateDestination();return;
  }
  target=next||null;manualTarget=true;notify("");updateDestination();
};
async function openQueue(t){
  const focus=await api({type:"CQ_FOCUS_TAB",tabId:t.tabId});
  if(!focus?.ok)return notify("This tab is no longer available.");
  const response=await api({type:"CQ_COMMAND",tabId:t.tabId,command:"showPanel"});
  if(!response?.ok)notify("Try Reconnect tabs under Tab tools.");
}
function queueView(){
  const jobs=tabs.filter(t=>!t.remote && t.queueCount>0).sort((a,b)=>rank(a)-rank(b));
  const total=jobs.reduce((sum,t)=>sum+t.queueCount,0);
  summaryEl.textContent="";
  el("total").textContent=String(total);
  updateDestination();
  const list=el("jobs");list.replaceChildren();
  if(!jobs.length)list.append(node("p","No prompts waiting.","empty"));
  for(const t of jobs){
    const job=node("div",null,"job"),body=node("div",null,"job-body");
    const running=["working","sending"].includes(t.status);
    const review=["attention","paused","error","retry","stopped"].includes(t.status)||t.paused;
    const title=name(t)+(jobs.some(o=>o!==t&&name(o)===name(t))?" · Tab "+t.tabId:"");
    const state=node("span",(t.status==="done"?"✓ Done":review?"Check":labels[t.status]||"Waiting")+" · "+t.queueCount+" in queue","detail");
    if(running&&t.startedAt){const time=node("time"," · "+clock(t.startedAt));time.dataset.start=t.startedAt;state.append(time);}
    body.append(node("span",title,"name"),state);
    if(running)body.append(node("span",null,"loading"));
    const tip=queueTip(t);
    if(t.status==="done")state.className="detail finished";
    if(tip)body.append(node("span",tip,"detail"));
    const resume=t.queueHint==="resume" && t.paused && eligibleTarget(t);
    const action=button(resume?"Resume":review?"Review":"Open","Open queue · "+title,async()=>{
      if(!resume)return openQueue(t);
      const focused=await api({type:"CQ_FOCUS_TAB",tabId:t.tabId});
      if(!focused?.ok)return notify("This tab is no longer available.");
      const result=await api({type:"CQ_QUICK",command:"runNext",tabId:t.tabId,token:t.token,route:t.route});
      if(!result?.ok)notify(result?.error||"Open the chat to check this queue.");
      await load();
    });
    job.dataset.kind=review?"review":running?"live":"waiting";
    job.append(body,action);list.append(job);
  }
}
function reset(){
  target=null;
  quick.reset();
  manualTarget=false;
  updateDestination();
}
function compose(t){
  if(submitting)return;
  if(target && !sameDestination(t,target) && draftOpen()){
    notify('Clear or send your draft in Queue before changing chats.');
    return;
  }
  target=t;
  manualTarget=true;
  page(false);
  el('target').title=t.title+' · '+t.route;
  updateDestination();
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
  if(!text&&!images.length)return notify("Write a prompt or attach an image first.");
  if(!selected || !tabs.some(t=>eligibleTarget(t)&&sameDestination(t,selected)) || el('enqueue').disabled)return;
  if(images.length>10 || images.some(f=>!f.type.startsWith('image/')) ||
    images.reduce((n,f)=>n+f.size,0)>25*1024*1024)return notify('Up to 10 images, 25 MB total.');
  submitting=true;
  for(const n of quick.elements)n.disabled=true;
  try {
    const {token,route,tabId}=selected;
    const response=await api({type:'CQ_QUICK',id:crypto.randomUUID(),tabId,token,route,text,
      photos:await Promise.all(images.map(readPhoto))});
    if(!response?.ok){await load();return notify(response?.error||'Check the destination queue before retrying.');}
    reset();
    notify((response.paused?'Added · check queue · ':'Queued · ')+name(selected));
    await load();
  }catch{notify('Connection lost. Check destination queue before retrying.');}
  finally{submitting=false;for(const n of quick.elements)n.disabled=false;updateDestination();}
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
  const unread=t=>!t.remote && t.token && t.doneUnread===true && t.lastFinishedAt>0;
  const byFinish=(a,b)=>a.lastFinishedAt-b.lastFinishedAt || a.tabId-b.tabId;
  const review=t=>api({type:"CQ_REVIEW_DONE",tabId:t.tabId,token:t.token,finishedAt:t.lastFinishedAt});
async function openResult(t){
  const result=await review(t).catch(()=>null);
  if(!result?.ok){notify("Result changed. Check the latest list.");load();}
}
function drawResults(){
  const items=tabs.filter(t=>unread(t) && !pref(t).hide).sort(byFinish);
  const b=el("review-done"),t=items[0];
  b.hidden=!t;
  if(!t){b.onclick=null;b.replaceChildren();return;}
  const key=[t.token,t.lastFinishedAt,items.length,name(t)].join("|");
  if(b.resultKey===key && b.onclick)return;
  b.resultKey=key;
  b.replaceChildren(node("span","✓ "+items.length+" done"),node("span",name(t)),node("span","Review →"));
  b.title="Review "+name(t);
  b.onclick=()=>openResult(t);
}
function row(t){
  const card=node('div','','entry'+(t.active?' current':''));
  card.dataset.state=t.status;
  if(unread(t))card.classList.add("unread");
  card.draggable=!locked;
  card.ondragstart=e=>{drag=t;e.dataTransfer.setData('text/plain',name(t));};
  card.ondragend=()=>{drag=null;};
  const focus=button('',t.remote?'Open here · '+t.device+' · '+name(t):t.title+' · '+(t.route||'')+' · Tab '+t.tabId,
    ()=>unread(t)?openResult(t):api(t.remote?{type:'CQ_OPEN_REMOTE',route:t.route}:{type:'CQ_FOCUS_TAB',tabId:t.tabId}));
  focus.className='go';
  const info=node('span',t.status==='done'?(unread(t)?'✓ New result':'✓ Done'):labels[t.status]||'Idle','detail');
  info.title=queueTip(t) || (pref(t).pending?"Pending":t.phase||t.status);
  if(pref(t).pending && ["idle","draft","answered"].includes(t.status))info.textContent="Check";
  if(t.startedAt && t.status==="working"){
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
  if(!eligibleTarget(t)){
    add.disabled=true;add.title='Open a saved chat first';
  }
  const open=button('≡','View queue · '+name(t),async()=>{
    await api({type:'CQ_FOCUS_TAB',tabId:t.tabId});
    await api({type:'CQ_COMMAND',tabId:t.tabId,command:'togglePanel'});
  });
  card.append(focus);
  if(t.queueCount && (t.paused || ['attention','verifying'].includes(t.status))){
    card.append(button('!','Review queue · '+name(t),async()=>{
      await api({type:'CQ_FOCUS_TAB',tabId:t.tabId});
      await api({type:'CQ_COMMAND',tabId:t.tabId,command:'showPanel'});
    }));
  }else if(t.queueCount && ['paused','queued','stopped'].includes(t.status) && t.route?.startsWith('conversation:')){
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
  drawResults();
  if(!organizing){queueView();return;}
  el('idle').checked=!!prefs.hideIdle;
  el('group').value=prefs.mode||'project';
  const query=el('find').value.trim().toLowerCase();
  const count=states=>tabs.filter(t=>states.includes(t.status)).length;
  summaryEl.textContent=tabs.filter(t=>labels[t.status]==="Check" || (pref(t).pending && t.status!=="done")).length+' to check · '+count(['done'])+' done · '+count(['working','sending'])+' working' ;
  if(filter==='Remote'&&!device.enabled)filter='All';
  const rules={All:t=>true,...(device.enabled?{Remote:t=>t.remote}:{}),Active:t=>pref(t).pending||labels[t.status]!=="Idle",Done:t=>t.status==='done',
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
  const [data,local]=await Promise.all([api({type:'CQ_GET_TABS'}),chrome.storage.local.get(['dashboard','cqLock','cqOverlayClosed'])]);
  if(id!==revision)return;
  showOverlayState(!!local.cqOverlayClosed);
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
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==="sync" && changes.cqGlobalSettings)audioSwitch.checked=changes.cqGlobalSettings.newValue?.playSound!==false;
  if(area!=='local')return;
  if(changes.cqOverlayClosed)showOverlayState(!!changes.cqOverlayClosed.newValue);
  if(changes.dashboard||changes.cqLock)load();
});
setInterval(()=>document.querySelectorAll('time').forEach(t=>t.textContent=' · '+clock(+t.dataset.start)),1000);
load();


chrome.runtime.onMessage.addListener((m,sender,reply)=>{
  if(m.type==="CQ_PANEL_READY"){
    const ok=!draftOpen() &&
      !el("edit").open && settingsView.classList.contains("hidden");
    reply({ok});
  }
});
