importScripts("devices.js");
const tabState = new Map();
const reloadTimers = new Map();
const notificationToTab = new Map();

function notificationTabId(notificationId) {
  const mapped = notificationToTab.get(notificationId);
  if (Number.isInteger(mapped)) return mapped;
  const match = /^cq-(\d+)-/.exec(String(notificationId || ""));
  return match ? Number(match[1]) : null;
}

const GLOBAL_SETTINGS_DEFAULTS = {
  notifyWhenFinished: true,
  notifyOnlyWhenInactive: false,
  playSound: true,
  soundPreset: 'alert',
  soundVolume: 100,
  soundRepeats: 1,
  loudSoundVersion: 2,
  classicAlertVersion: 1,
  activeNotifyVersion: 1,
  strongAttention: true
};

let readingSettings;
function getGlobalSettings(){
  if(!readingSettings)readingSettings=readGlobalSettings().finally(()=>{readingSettings=null;});
  return readingSettings;
}
async function readGlobalSettings() {
  const stored = await chrome.storage.sync.get('cqGlobalSettings');
  const current = stored.cqGlobalSettings || {};
  const merged = { ...GLOBAL_SETTINGS_DEFAULTS };
  for(const k of Object.keys(merged)){
    if(typeof current[k]===typeof merged[k])merged[k]=current[k];
  }

  // One-time loud-sound migration for existing installs that still carry
  // the older quiet defaults. Users can change these again afterwards.
  if (current.loudSoundVersion !== 2 || current.classicAlertVersion !== 1) {
    // Restore the v1.9.6 Short Alert once. Later user changes, including mute, win.
    merged.playSound = true;
    merged.classicAlertVersion = 1;
    merged.soundPreset = 'alert';
    merged.soundVolume = 100;
    merged.soundRepeats = 1;
    merged.loudSoundVersion = 2;
  }

  // v1.8.3: notifications are shown even when the ChatGPT tab is active by default.
  if (current.activeNotifyVersion !== 1) {
    merged.notifyOnlyWhenInactive = false;
    merged.activeNotifyVersion = 1;
  }

  if (JSON.stringify(merged) !== JSON.stringify(current)) {
    await chrome.storage.sync.set({ cqGlobalSettings: merged });
  }

  return merged;
}

async function setGlobalSettings(patch) {
  const next = await getGlobalSettings();
  for(const k of Object.keys(GLOBAL_SETTINGS_DEFAULTS)){
    if(typeof patch[k]===typeof GLOBAL_SETTINGS_DEFAULTS[k])next[k]=patch[k];
  }
  await chrome.storage.sync.set({ cqGlobalSettings: next });
  const tabs = await chrome.tabs.query({ url: ["https://chatgpt.com/*"] });
  await Promise.allSettled(tabs.map(tab => chrome.tabs.sendMessage(tab.id, { type: 'CQ_GLOBAL_SETTINGS_CHANGED', settings: next })));
  return next;
}


function getNotificationPermissionLevel() {
  return new Promise(resolve => {
    try {
      chrome.notifications.getPermissionLevel(level => {
        if (chrome.runtime.lastError) {
          resolve({ level: "unknown", error: chrome.runtime.lastError.message });
          return;
        }
        resolve({ level: level || "unknown", error: "" });
      });
    } catch (err) {
      resolve({ level: "unknown", error: String(err?.message || err) });
    }
  });
}

async function createSystemNotification(id, title, message) {
  const permission = await getNotificationPermissionLevel();
  if (permission.level !== "granted") {
    return { ok: false, permission: permission.level, error: permission.error || `Notification permission is ${permission.level}.` };
  }

  return new Promise(resolve => {
    try {
      chrome.notifications.create(id, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icon128.png"),
        title: title || "Prompt & Leave, ChatGPT Queue",
        message: message || "Task completed.",
        expandedMessage: message || "Task completed.",
        priority: 2,
        requireInteraction: true,
        silent: false
      }, notificationId => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, permission: permission.level, error: chrome.runtime.lastError.message });
          return;
        }
        resolve({ ok: !!notificationId, notificationId, permission: permission.level, error: notificationId ? "" : "Chrome did not create a notification." });
      });
    } catch (err) {
      resolve({ ok: false, permission: permission.level, error: String(err?.message || err) });
    }
  });
}

async function drawAttentionForTab(tabId, strong = false) {
  try {
    if (tabId != null) {
      const tab = await chrome.tabs.get(tabId);
      if (tab?.windowId != null) {
        const win = await chrome.windows.get(tab.windowId);
        if (!win.focused) {
          await chrome.windows.update(tab.windowId, { drawAttention: true });
          if (strong) {
            await new Promise(r => setTimeout(r, 900));
            await chrome.windows.update(tab.windowId, { drawAttention: true });
          }
        }
        return;
      }
    }
    const win = await chrome.windows.getLastFocused();
    if (win?.id != null && !win.focused) {
      await chrome.windows.update(win.id, { drawAttention: true });
      if (strong) {
        await new Promise(r => setTimeout(r, 900));
        await chrome.windows.update(win.id, { drawAttention: true });
      }
    }
  } catch {}
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Never accept a tab id supplied by page content for queue ownership.
  if (msg.type === "CQ_IDENTIFY_TAB") {
    sendResponse?.({ ok: Number.isInteger(sender.tab?.id), tabId: sender.tab?.id ?? null });
    return;
  }
  const tabId = sender.tab?.id ?? msg.tabId;

  if (msg.type === "CQ_STATUS" && tabId != null) {
    const previous = tabState.get(tabId);
    const now = Date.now();
    const same = previous?.token === msg.token;
    const prior=reloadTimers.get(tabId);
    const restored=prior && prior.route===msg.route && now-prior.at<60000 ? prior.start : 0;
    if(msg.status==="working" || msg.status==="done" || prior?.route!==msg.route) reloadTimers.delete(tabId);
    const row = {
      tabId, privateTab:!!sender.tab.incognito, title: msg.title, url: sender.tab.url, route: msg.route, token: msg.token,
      project: msg.project, documentId: sender.documentId, queueCount: msg.queueCount,
      status: msg.status, paused: msg.paused, doneUnread: msg.doneUnread,
      lastFinishedAt: msg.lastFinishedAt, updatedAt: now,
      phase: msg.phase || "",
      queueHint:["duplicate","issue","confirm","activity","reply","draft","resume","editor","send"].includes(msg.queueHint)?msg.queueHint:"",
      startedAt: msg.status === "working" ? (msg.startedAt || (same && previous.startedAt) || restored || now) : 0
    };
    tabState.set(tabId, row);
    if (same && previous.status !== row.status && attentionStates.includes(row.status) &&
        !(row.status==="done" && row.doneUnread===false)) {
      activity.unshift({title: row.title, status: row.status, time: now});
      activity.length = Math.min(100, activity.length);
    }
    publish();
    sendResponse?.({ ok: true });
    return;
  }

  if (msg.type === "CQ_BEEP") {
    replyToSound(sendResponse, false);
    return true;
  }

  if (msg.type === "CQ_GET_GLOBAL_SETTINGS") {
    getGlobalSettings().then(settings => sendResponse?.({ ok: true, settings }));
    return true;
  }

  if (msg.type === "CQ_SET_GLOBAL_SETTINGS") {
    setGlobalSettings(msg.settings || {}).then(settings => sendResponse?.({ ok: true, settings }));
    return true;
  }

  if (msg.type === "CQ_TEST_NOTIFICATION") {
    const id = `cq-test-${Date.now()}`;
    createSystemNotification(id, "Prompt & Leave, ChatGPT Queue", "Notifications are working.")
      .then(async result => {
        if (result.ok) {
          const settings = await getGlobalSettings();
          await drawAttentionForTab(null, settings.strongAttention);
          if (settings.playSound) await playCompletionBeep(settings);
        }
        sendResponse?.(result);
      });
    return true;
  }

  if (msg.type === "CQ_GET_NOTIFICATION_STATUS") {
    getNotificationPermissionLevel().then(result => sendResponse?.({ ok: true, ...result }));
    return true;
  }

  if (msg.type === "CQ_TEST_SOUND") {
    replyToSound(sendResponse, true);
    return true;
  }

  if (msg.type === "CQ_NOTIFY" && tabId != null) {
    const id = `cq-${tabId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    notificationToTab.set(id, tabId);
    createSystemNotification(id, msg.title || "Prompt & Leave, ChatGPT Queue", msg.message || "Task completed.")
      .then(async result => {
        if (!result.ok) notificationToTab.delete(id);
        else {
          const settings = await getGlobalSettings();
          await drawAttentionForTab(tabId, settings.strongAttention);
        }
        sendResponse?.(result);
      });
    return true;
  }

  if(msg.type==="CQ_RESTORE_OVERLAY" || msg.type==="CQ_OVERLAY_STATUS"){
    const ui=["summary.html","popup.html"].some(page=>sender.url===chrome.runtime.getURL(page));
    if(!ui && !(sender.frameId===0 && sender.tab?.url?.startsWith("https://chatgpt.com/")))return;
    overlayRequest(msg,ui?null:sender).then(sendResponse,()=>sendResponse({ok:false,error:"Could not open overlay. Try again."}));
    return true;
  }
  if(msg.type==="CQ_SUMMARY"){
    if(sender.url!==chrome.runtime.getURL("summary.html"))return;
    snapshot().then(({tabs})=>{
      const counts={working:0,waiting:0,done:0,check:0};
      for(const t of tabs){
        if(t.status==="done")counts.done++;
        else if(["working","sending"].includes(t.status))counts.working++;
        else if(["verifying","queued"].includes(t.status))counts.waiting++;
        else if(!["idle","answered"].includes(t.status))counts.check++;
      }
      const unread=tabs.filter(isUnread).sort(byFinish);
      const next=unread[0];
      sendResponse({ok:true,counts,total:tabs.length,unread:unread.length,
        review:next && {tabId:next.tabId,token:next.token,finishedAt:next.lastFinishedAt}});
    },()=>sendResponse({ok:false}));
    return true;
  }

  if (msg.type === "CQ_GET_TABS") {
    Promise.all([snapshot(),sender.tab?.incognito?{remote:[]} : devices.info().catch(()=>({remote:[],deviceSync:{error:"Sync unavailable"}}))])
      .then(([data,extra])=>sendResponse({...data,...extra}),()=>sendResponse({ok:false}));
    return true;
  }

  if(msg.type==="CQ_SYNC_SETUP"){
    if(sender.url!==chrome.runtime.getURL("popup.html") || sender.tab?.incognito)return;
    devices.configure(msg).then(result=>sendResponse({ok:true,...result}),()=>sendResponse({ok:false}));
    return true;
  }
  if(msg.type==="CQ_OPEN_REMOTE"){
    if(!/^conversation:[A-Za-z0-9_-]{1,100}$/.test(msg.route))return;
    openLocal(msg.route).then(()=>sendResponse({ok:true}),()=>sendResponse({ok:false}));
    return true;
  }
  if(msg.type==="CQ_RELOAD_CHECK"){
    const row=tabState.get(sender.tab?.id);
    sendResponse({ok:!!(maintenance?.running && !maintenance.stop && maintenance.mode==="reload" &&
      pendingReload===row && row?.documentId && row.documentId===sender.documentId &&
      row.token===msg.token && eligible(sender.tab) && !sender.tab.active && !sender.tab.audible)});
    return;
  }
  if(["CQ_RECONNECT","CQ_SLOW_RELOAD","CQ_STOP_PASS"].includes(msg.type)){
    const panel=sender.url===chrome.runtime.getURL("popup.html");
    if(sender.tab?.incognito || (!panel && !(msg.type==="CQ_RECONNECT" &&
       sender.tab?.url?.startsWith("https://chatgpt.com/"))))return;
    if(msg.type==="CQ_STOP_PASS"){
      if(maintenance?.running)maintenance.stop=true;
      sendResponse({ok:true,job:maintenance});
    }else sendResponse(msg.type==="CQ_RECONNECT"?startPass("connect"):startPass("reload",msg.protect));
    return;
  }
  if (msg.type === "CQ_QUICK") {
    if (sender.tab?.url?.startsWith("https:") || sender.url !== chrome.runtime.getURL("popup.html")) return;
    enqueue(msg).then(sendResponse, () => sendResponse({ok:false,error:"Check destination queue before retrying"}));
    return true;
  }

  if(msg.type==="CQ_REVIEW_DONE"){
    reviewDone(msg).then(sendResponse,()=>sendResponse({ok:false}));
    return true;
  }
  if (msg.type === "CQ_FOCUS_TAB" && msg.tabId != null) {
    chrome.tabs.get(msg.tabId, tab => {
      if (chrome.runtime.lastError || !tab) {
        sendResponse?.({ ok: false });
        return;
      }
      chrome.windows.update(tab.windowId, { focused: true }, () => {
        chrome.tabs.update(msg.tabId, { active: true }, () => sendResponse?.({ ok: true }));
      });
    });
    return true;
  }

  if (msg.type === "CQ_COMMAND" && msg.tabId != null) {
    chrome.tabs.sendMessage(msg.tabId, { type: "CQ_COMMAND", command: msg.command }, response => {
      sendResponse?.(response || { ok: !chrome.runtime.lastError });
    });
    return true;
  }
});

async function getVisibleNotificationIds() {
  return new Promise(resolve => {
    try {
      chrome.notifications.getAll(items => {
        if (chrome.runtime.lastError) return resolve([]);
        resolve(Object.keys(items || {}));
      });
    } catch {
      resolve([]);
    }
  });
}

// Review never submits, unlocks or reorders a queue. Validate the specific
// completion before focus and again in its content script after activation.
function isUnread(t){return !t.remote && !!t.token && t.doneUnread===true && t.lastFinishedAt>0;}
function byFinish(a,b){return a.lastFinishedAt-b.lastFinishedAt || a.tabId-b.tabId;}
async function reviewDone({tabId,token,finishedAt}){
  const {tabs}=await snapshot();
  const t=tabs.find(row=>row.tabId===tabId);
  if(!t || !isUnread(t) || t.token!==token || t.lastFinishedAt!==finishedAt)return {ok:false};
  await chrome.windows.update(t.windowId,{focused:true});
  await chrome.tabs.update(tabId,{active:true});
  return await chrome.tabs.sendMessage(tabId,{type:"CQ_COMMAND",command:"ackDone",token,finishedAt},
    {documentId:t.documentId}) || {ok:false};
}
async function clearNotificationsForTab(tabId) {
  if (tabId == null) return;

  // The MV3 service worker can be suspended, which clears in-memory Maps.
  // Recover ownership from the notification id itself so multiple queued
  // completions still clear and route correctly after a worker restart.
  const visibleIds = await getVisibleNotificationIds();
  const ids = new Set(visibleIds.filter(id => notificationTabId(id) === tabId));

  for (const [notificationId, mappedTabId] of notificationToTab.entries()) {
    if (mappedTabId === tabId) ids.add(notificationId);
  }

  await Promise.allSettled([...ids].map(async notificationId => {
    notificationToTab.delete(notificationId);
    await chrome.notifications.clear(notificationId);
  }));

}

chrome.notifications.onClicked.addListener(id => {
  const tabId = notificationTabId(id);
  if (tabId == null) return;

  chrome.tabs.get(tabId, tab => {
    if (chrome.runtime.lastError || !tab) {
      notificationToTab.delete(id);
      chrome.notifications.clear(id);
      return;
    }

    chrome.windows.update(tab.windowId, { focused: true }, () => {
      chrome.tabs.update(tabId, { active: true }, () => {
        clearNotificationsForTab(tabId);
      });
    });
  });
});

chrome.notifications.onClosed.addListener(id => {
  notificationToTab.delete(id);
});

chrome.tabs.onActivated.addListener(activeInfo => {
  invalidate();
  clearNotificationsForTab(activeInfo.tabId);
  ready.then(async()=>{
    const id=activeInfo.tabId;
    if(tabState.has(id) || maintenance?.running)return;
    const tab=await chrome.tabs.get(id).catch(()=>null);
    if(eligible(tab) && !tabState.has(id))startPass("connect",null,id);
  });
});

chrome.windows.onFocusChanged.addListener(windowId => {
  invalidate();
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  chrome.tabs.query({ active: true, windowId }, tabs => {
    const tab = tabs[0];
    if (tab?.id != null) clearNotificationsForTab(tab.id);
  });
});

chrome.tabs.onRemoved.addListener(tabId => {
  reloadTimers.delete(tabId);
  clearNotificationsForTab(tabId);
  forget(tabId);
});

async function updateBadge() {
  let total = 0;
  for (const s of tabState.values()) total += Number(s.queueCount || 0);
  const rows=[...tabState.values()];
  const unread=rows.filter(isUnread).length;
  const urgent=rows.filter(r=>r.paused || (r.status!=="done" && attentionStates.includes(r.status))).length;
  const running=rows.filter(r=>r.status==="working").length;
  const text=urgent ? "!"+urgent : unread ? "✓"+unread : String(running || total || "");
  const title="Prompt & Leave"+(unread?" · "+unread+" done to review":"")+(urgent?" · "+urgent+" need attention":"");
  await Promise.all([chrome.action.setBadgeText({text}),chrome.action.setTitle({title}),
    chrome.action.setBadgeBackgroundColor({color:urgent?"#b54c20":unread?"#087653":"#10a37f"})]);
}


async function ensureOffscreenAudioDocument() {
  const url = chrome.runtime.getURL("offscreen.html");

  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [url]
    });
    if (contexts.length) return;
  }

  try {
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["AUDIO_PLAYBACK"],
      justification: "Play the Prompt & Leave, ChatGPT Queue completion beep."
    });
  } catch (err) {
    // createDocument throws if another worker created it in the meantime.
    if (!String(err?.message || err).toLowerCase().includes("single offscreen")) {
      throw err;
    }
  }
}

let openingAudio;
async function playCompletionBeep(settings = {}) {
  const request={type:"CQ_OFFSCREEN_BEEP",preset:settings.soundPreset || "alert",
    volume: Number(settings.soundVolume ?? 100),
    repeats: Math.max(1, Math.min(5, Number(settings.soundRepeats || 1)))};
  for(let i=0;i<2;i++){
    try {
      if(!openingAudio)openingAudio=ensureOffscreenAudioDocument().finally(()=>{openingAudio=null;});
      await openingAudio;
      const result=await chrome.runtime.sendMessage(request);
      return result?.ok ? {ok:true} : {ok:false,error:result?.error||"No audio confirmation"};
    }catch(err){
      // Retry only if no listener received the event, never replay an unacknowledged tone.
      if(!i && /receiving end does not exist|could not establish connection/i.test(String(err))){
        await new Promise(r=>setTimeout(r,120));continue;
      }
      return {ok:false,error:"Audio unavailable. Reload the extension and try again."};
    }
  }
}
function replyToSound(reply,test){
  getGlobalSettings().then(settings=>{
    if(!test && !settings.playSound)return {ok:true,muted:true};
    return playCompletionBeep(settings);
  }).then(reply,()=>reply({ok:false,error:"Could not read sound preferences"}));
}

const attentionStates = ["error","retry","attention","done","paused","stopped"];
let activity = [];
const dirty = new Set();
const ready = chrome.storage.session.get(["rows","activity"]).then(data => {
  for (const row of data.rows || []) {
    if (!dirty.has(row.tabId) && !tabState.has(row.tabId)) tabState.set(row.tabId, row);
  }
  activity = activity.concat(data.activity || []).slice(0,100);
});

// Only a visible floating monitor keeps a port. No per-tab snapshot polling.
const panels=new Set();
chrome.runtime.onConnect?.addListener(port=>{
  if(port.name!=="cq-float" || !port.sender?.tab?.url?.startsWith("https://chatgpt.com/"))return;
  panels.add(port);
  port.onDisconnect.addListener(()=>panels.delete(port));
});
function invalidate() {
  for(const port of panels)try{port.postMessage("refresh");}catch{panels.delete(port);}
  chrome.runtime.sendMessage({type:"CQ_CHANGED"}).catch(()=>{});
}
let pending;
function publish() {
  clearTimeout(pending);
  pending = setTimeout(async () => {
    await ready;
    await chrome.storage.session.set({rows:[...tabState.values()],activity});
    invalidate();
    devices.schedule();
    updateBadge();
  }, 60);
}
function forget(id) {
  dirty.add(id);
  if (tabState.delete(id)) publish();
  else ready.then(publish);
}
chrome.tabs.onUpdated.addListener((id,change,tab) => {
  if (!tabState.has(id) && !tab.url?.startsWith("https://chatgpt.com/")) return;
  if (change.discarded || change.frozen || change.status === "loading" || change.url) {
    const prev=tabState.get(id);
    if(prev?.startedAt && prev.route?.startsWith("conversation:") && prev.url===tab.url && !change.discarded){
      reloadTimers.set(id,{start:prev.startedAt,route:prev.route,at:Date.now()});
    } else if(change.url || change.discarded)reloadTimers.delete(id);
    forget(id);
  }
  if(eligible(tab) && (change.url || change.status==="complete" || change.frozen===false))
    chrome.tabs.sendMessage(id,{type:"CQ_PROBE"}).catch(()=>{});
  if(change.frozen===false && eligible(tab) && !tabState.has(id))startPass("connect",null,id);
});


async function snapshot() {
  await ready;
  const [tabs,win] = await Promise.all([chrome.tabs.query({url:"https://chatgpt.com/*"}),chrome.windows.getLastFocused()]);
  return {ok:true,activity,job:maintenance?.quiet?null:maintenance,tabs:tabs.map(tab=>{
    const row=tabState.get(tab.id);
    const valid=row && !tab.frozen && !tab.discarded && new URL(row.url).pathname===new URL(tab.url).pathname;
    return {...(valid ? row : {title:tab.title,status:"unknown",queueCount:0}),tabId:tab.id,
      active:tab.active && tab.windowId===win.id,windowId:tab.windowId};
  })};
}
const devices=createDeviceSync(chrome,async()=>{
  await ready;
  const tabs=await chrome.tabs.query({url:"https://chatgpt.com/*"});
  return tabs.filter(t=>!t.incognito&&!t.frozen&&!t.discarded&&!t.pendingUrl&&t.status==="complete"&&t.url&&
    tabState.get(t.id)?.url===t.url).map(t=>tabState.get(t.id));
},invalidate);

async function openLocal(route){
  const {remote}=await devices.info();
  if(!remote.some(t=>t.route===route))throw Error("Status expired");
  const local=(await snapshot()).tabs.find(t=>t.route===route);
  if(local){
    await chrome.windows.update(local.windowId,{focused:true});
    await chrome.tabs.update(local.tabId,{active:true});
  }else await chrome.tabs.create({url:"https://chatgpt.com/c/"+route.slice(13)});
}

// A single worker owns both actions across all windows. A lost worker cannot
// resume a destructive pass. Completion requires a new document and live status.
let maintenance=null, pendingReload=null;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function eligible(t){
  return t?.url?.startsWith("https://chatgpt.com/") && !t.incognito &&
    !t.pendingUrl && !t.frozen && !t.discarded && t.status==="complete";
}
async function overlayRequest(msg,source){
  const show=msg.type==="CQ_RESTORE_OVERLAY";
  // Never trust an id from a page. A toolbar/side panel targets its own window.
  const scope=Number.isInteger(msg.windowId)?{windowId:msg.windowId}:{lastFocusedWindow:true};
  const tab=source?await chrome.tabs.get(source.tab.id):
    (await chrome.tabs.query({active:true,...scope,url:"https://chatgpt.com/*"}))[0];
  if(!tab?.active || !tab.url?.startsWith("https://chatgpt.com/"))
    return {ok:false,error:"Open a ChatGPT tab first."};
  if(tab.incognito || tab.discarded || tab.frozen || tab.pendingUrl)
    return {ok:false,error:"Open a loaded ChatGPT tab first."};
  const options=source?.documentId?{documentId:source.documentId}:{frameId:0};
  const ask=async target=>{
    const ack=await chrome.tabs.sendMessage(tab.id,{type:show?"CQ_SHOW_OVERLAY":"CQ_OVERLAY_STATUS"},target).catch(()=>null);
    return ack?.ok===true && ack.visible===true;
  };
  let visible=await ask(options);
  if(show && !visible){
    if(tab.status!=="complete")return {ok:false,error:"Wait for ChatGPT to finish loading and try again."};
    // CQ_PING only checks the queue. Repair the monitor alone, once, in this document.
    const target=options.documentId?{tabId:tab.id,documentIds:[options.documentId]}:{tabId:tab.id,frameIds:[0]};
    const [result]=await chrome.scripting.executeScript({target,files:["monitor.js"]});
    visible=await ask(result?.documentId?{documentId:result.documentId}:options);
  }
  if(!visible)return {ok:false,visible:false,error:"Overlay unavailable. Return to the chat and try again."};
  if(show)await chrome.storage.local.set({cqOverlayClosed:false,cqMini:false});
  return {ok:true,visible:true};
}
function progress(job){
  if(!job.quiet)chrome.runtime.sendMessage({type:"CQ_PROGRESS",job}).catch(()=>{});
}
function startPass(mode,protect,only){
  if(maintenance?.running)return {ok:false,job:maintenance};
  const job=maintenance={mode,running:true,quiet:only!=null,total:0,checked:0,
    repaired:0,connected:0,reloaded:0,skipped:0,failed:0,stop:false};
  runPass(job,protect,only).catch(()=>{job.error="Pass interrupted";}).finally(()=>{
    job.running=false;
    progress(job);
    if(!job.quiet)invalidate();
  });
  return {ok:true,job};
}
async function runPass(job,protect,only){
  await ready;
  const tabs=only==null ? [...await chrome.tabs.query({url:"https://chatgpt.com/*"})] :
    [await chrome.tabs.get(only)];
  job.total=tabs.length;
  // Restore the visible monitor first. Hidden documents are attached serially.
  if(job.mode==="connect")tabs.sort((a,b)=>Number(b.active)-Number(a.active));
  progress(job);
  for(const t of tabs){
    if(job.stop)break;
    let outcome="skipped";
    if(eligible(t) && t.id!==protect){
      const live=await chrome.tabs.get(t.id).catch(()=>null);
      if(job.stop)break;
      if(eligible(live) && live.url===t.url){
        outcome=job.mode==="connect" ? await reconnect(live,job) : await reloadIdle(live,job);
      }
    }
    job[outcome]++;
    job.checked++;
    if(job.checked%10===0 || outcome==="repaired" || outcome==="reloaded")progress(job);
    if(job.error || job.stop || job.checked===job.total)break;
    if(outcome==="repaired")await delay(1200);
    if(outcome==="reloaded")await delay(5000);
  }
}
async function reconnect(t,job){
  const row=tabState.get(t.id);
  const report=!row || row.url!==t.url || ["working","sending","verifying","attention","answered"].includes(row.status);
  const ping=await chrome.tabs.sendMessage(t.id,{type:"CQ_PING",report},
    {frameId:0}).catch(()=>null);
  if(ping?.version===chrome.runtime.getManifest().version)return "connected";
  if(job.stop)return "skipped";
  try{
    // Check the isolated world again in case static injection raced the ping.
    // Don't remove old queue UI with unsaved text or image previews.
    const [check]=await chrome.scripting.executeScript({target:{tabId:t.id},args:[t.url],
      func:url=>{
        if(globalThis.__cqRuntime===chrome.runtime)return "connected";
        if(location.href!==url || document.readyState!=="complete" ||
           document.querySelector("#cq-input")?.value || document.querySelector("#cq-draft")?.childElementCount ||
           document.querySelector("#cq-file")?.files?.length)return "skipped";
        globalThis.__cqReconnect=true;
        return "attach";
      }});
    if(check?.result==="connected")return "connected";
    if(job.stop || check?.result!=="attach" || !check.documentId)return "skipped";
    await chrome.scripting.executeScript({target:{tabId:t.id,documentIds:[check.documentId]},
      files:chrome.runtime.getManifest().content_scripts[0].js});
    const result=await chrome.tabs.sendMessage(t.id,{type:"CQ_PING"},{documentId:check.documentId});
    return result?.version===chrome.runtime.getManifest().version?"repaired":"failed";
  }catch{return "failed";}
}
async function reloadIdle(t,job){
  const row=tabState.get(t.id);
  if(t.active || t.audible || !row?.documentId || !row.token || row.url!==t.url ||
     row.queueCount || row.paused || !["idle","done"].includes(row.status))return "skipped";
  // A missing reply might mean the navigation already started. Never proceed
  // to a second reload without positive confirmation of the first.
  pendingReload=row;
  const reply=await chrome.tabs.sendMessage(t.id,{type:"CQ_SAFE_RELOAD",url:t.url,token:row.token},
    {documentId:row.documentId}).catch(()=>null);
  pendingReload=null;
  if(reply?.ok===false)return "skipped";
  for(let i=0;i<45;i++){
    await delay(1000);
    const live=await chrome.tabs.get(t.id).catch(()=>null);
    const fresh=tabState.get(t.id);
    if(!live || live.url!==t.url || live.discarded || live.frozen)break;
    if(eligible(live) && fresh?.url===t.url && fresh.documentId && fresh.documentId!==row.documentId &&
       fresh.token && fresh.token!==row.token)return "reloaded";
  }
  job.error="Page did not reconnect. Stopped for safety";
  return "failed";
}
chrome.runtime.onInstalled.addListener(()=>startPass("connect"));
chrome.runtime.onStartup.addListener(()=>startPass("connect"));
async function enqueue(msg) {
  await ready;
  const r=tabState.get(msg.tabId);
  const tab=await chrome.tabs.get(msg.tabId);
  if (!r?.documentId || !r.token || r.token!==msg.token || r.route!==msg.route ||
      !r.route.startsWith("conversation:") || tab.discarded || tab.status!=="complete" ||
      tab.url!==r.url || tab.pendingUrl) return {ok:false,error:"Chat changed. Select it again."};
  return chrome.tabs.sendMessage(r.tabId,{...msg,type:"CQ_ACCEPT"},{documentId:r.documentId});
}
chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:false});
const openPanels=new Set();
chrome.sidePanel.onOpened?.addListener(({windowId})=>openPanels.add(windowId));
chrome.sidePanel.onClosed?.addListener(({windowId})=>openPanels.delete(windowId));
chrome.commands.onCommand.addListener((name,tab)=>{
  if(name==="panel"){
    if(!tab)return;
    const options={windowId:tab.windowId};
    if(openPanels.has(tab.windowId) && chrome.sidePanel.close)
      return chrome.sidePanel.close(options).catch(()=>openPanels.delete(tab.windowId));
    return chrome.sidePanel.open(options);
  }
  snapshot().then(async ({tabs})=>{
    if(name==="done"){
      const t=tabs.filter(isUnread).sort(byFinish)[0];
      if(t)await reviewDone({tabId:t.tabId,token:t.token,finishedAt:t.lastFinishedAt});
      return;
    }
    const matches=tabs.filter(t=>name==="attention" ? t.paused || ["error","retry","attention","paused","stopped"].includes(t.status) : t.status===name);
    if(!matches.length)return;
    const target=matches[(matches.findIndex(t=>t.active)+1)%matches.length];
    await chrome.windows.update(target.windowId,{focused:true});
    await chrome.tabs.update(target.tabId,{active:true});
  }).catch(()=>{});
});


// Unpacked Mac builds only. Read one local file, never check a remote server.
// The helper commits manifest.json last, after installing the whole package.
const localAlarm="cq-local-install";
let checkingLocal=false;
function newerLocal(incoming,current){
  if(!/^\d+\.\d+\.\d+$/.test(incoming||""))return false;
  const a=incoming.split(".").map(Number),b=current.split(".").map(Number);
  const index=a.findIndex((n,i)=>n!==b[i]);
  return index!==-1 && a[index]>b[index];
}
async function panelsSafe(){
  const panels=await chrome.runtime.getContexts({documentUrls:[chrome.runtime.getURL("popup.html")]});
  if(!panels.length)return true;
  if(panels.length>1)return false;
  return (await chrome.runtime.sendMessage({type:"CQ_PANEL_READY"}))?.ok===true;
}
async function checkLocalInstall(){
  const loaded=chrome.runtime.getManifest();
  if(checkingLocal || !loaded.key || maintenance?.running)return;
  checkingLocal=true;
  try{
    const file=await fetch(chrome.runtime.getURL("manifest.json"),{cache:"no-store"});
    if(!file.ok)return;
    const disk=await file.json();
    if(disk.key!==loaded.key || disk.name!==loaded.name || !newerLocal(disk.version,loaded.version))return;
    if((await chrome.management.getSelf()).installType!=="development")return;
    await ready;
    if([...tabState.values()].some(t=>t.queueCount || ["sending","working","verifying"].includes(t.status)))return;
    if(!await panelsSafe())return;
    // Check unsaved queue editors only when an update is actually pending.
    const tabs=await chrome.tabs.query({url:"https://chatgpt.com/*"});
    for(const t of tabs){
      if(t.discarded || t.frozen || t.incognito)continue;
      if(!eligible(t))return;
      const reply=await chrome.tabs.sendMessage(t.id,{type:"CQ_UPDATE_READY"},{frameId:0}).catch(()=>null);
      if(!reply?.ok)return;
    }
    if(maintenance?.running || [...tabState.values()].some(t=>t.queueCount || ["sending","working","verifying"].includes(t.status)))return;
    if(!await panelsSafe())return;
    chrome.runtime.reload();
  }catch{/* Keep the running build if a local file or document is unavailable. */}
  finally{checkingLocal=false;}
}
if(chrome.runtime.getManifest().key && chrome.management?.getSelf){
  chrome.alarms.onAlarm.addListener(a=>{if(a.name===localAlarm)checkLocalInstall();});
  chrome.management.getSelf().then(async self=>{
    if(self.installType==="development" && !await chrome.alarms.get(localAlarm))
      await chrome.alarms.create(localAlarm,{periodInMinutes:1});
  }).catch(()=>{});
}
