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
  activeNotifyVersion: 1,
  strongAttention: true
};

async function getGlobalSettings() {
  const stored = await chrome.storage.sync.get('cqGlobalSettings');
  const current = stored.cqGlobalSettings || {};
  const merged = { ...GLOBAL_SETTINGS_DEFAULTS };
  for(const k of Object.keys(merged)){
    if(typeof current[k]===typeof merged[k])merged[k]=current[k];
  }

  // One-time loud-sound migration for existing installs that still carry
  // the older quiet defaults. Users can change these again afterwards.
  if (current.loudSoundVersion !== 2) {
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
      startedAt: msg.status === "working" ? (msg.startedAt || (same && previous.startedAt) || restored || now) : 0
    };
    tabState.set(tabId, row);
    if (same && previous.status !== row.status && attentionStates.includes(row.status)) {
      activity.unshift({title: row.title, status: row.status, time: now});
      activity.length = Math.min(100, activity.length);
    }
    publish();
    sendResponse?.({ ok: true });
    return;
  }

  if (msg.type === "CQ_BEEP") {
    getGlobalSettings().then(settings => playCompletionBeep(settings));
    sendResponse?.({ ok: true });
    return;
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
    getGlobalSettings().then(async settings => {
      await playCompletionBeep(settings);
      sendResponse?.({ ok: true });
    });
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
  if(msg.type==="CQ_RELOAD_ALL"){
    if(sender.tab?.incognito)return;
    const panel=sender.url===chrome.runtime.getURL("popup.html");
    if(!panel && !sender.tab?.url?.startsWith("https://chatgpt.com/"))return;
    const options={includeDisconnected:panel && msg.includeDisconnected===true,
      protect:panel?msg.protect:null,source:sender.tab?.id};
    reloadAll(options).then(sendResponse,()=>sendResponse({ok:false}));
    return true;
  }
  if (msg.type === "CQ_QUICK") {
    if (sender.tab?.url?.startsWith("https:") || sender.url !== chrome.runtime.getURL("popup.html")) return;
    enqueue(msg).then(sendResponse, () => sendResponse({ok:false,error:"Check destination queue before retrying"}));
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

async function clearNotificationsForTab(tabId, acknowledge = true) {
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

  if (acknowledge) {
    try {
      await chrome.tabs.sendMessage(tabId, { type: "CQ_COMMAND", command: "ackDone" });
    } catch {}
  }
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
        clearNotificationsForTab(tabId, true);
      });
    });
  });
});

chrome.notifications.onClosed.addListener(id => {
  notificationToTab.delete(id);
});

chrome.tabs.onActivated.addListener(activeInfo => {
  invalidate();
  clearNotificationsForTab(activeInfo.tabId, true);
});

chrome.windows.onFocusChanged.addListener(windowId => {
  invalidate();
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  chrome.tabs.query({ active: true, windowId }, tabs => {
    const tab = tabs[0];
    if (tab?.id != null) clearNotificationsForTab(tab.id, true);
  });
});

chrome.tabs.onRemoved.addListener(tabId => {
  reloadTimers.delete(tabId);
  clearNotificationsForTab(tabId, false);
  forget(tabId);
});

async function updateBadge() {
  let total = 0;
  for (const s of tabState.values()) total += Number(s.queueCount || 0);
  const urgent = [...tabState.values()].filter(r => attentionStates.includes(r.status)).length;
  const running = [...tabState.values()].filter(r => r.status === "working").length;
  await chrome.action.setBadgeText({text: urgent ? "!"+urgent : String(running || total || "")});
  await chrome.action.setBadgeBackgroundColor({ color: urgent ? "#cc6134" : "#10a37f" });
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
      console.warn("Prompt & Leave, ChatGPT Queue: offscreen audio setup failed", err);
    }
  }
}

async function playCompletionBeep(settings = {}) {
  try {
    await ensureOffscreenAudioDocument();
    await chrome.runtime.sendMessage({
      type: "CQ_OFFSCREEN_BEEP",
      preset: settings.soundPreset || 'alert',
      volume: Number(settings.soundVolume ?? 100),
      repeats: Math.max(1, Math.min(5, Number(settings.soundRepeats || 2)))
    });
  } catch (err) {
    console.warn("Prompt & Leave, ChatGPT Queue: completion beep failed", err);
  }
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
  if (change.discarded || change.status === "loading" || change.url) {
    const prev=tabState.get(id);
    if(prev?.startedAt && prev.route?.startsWith("conversation:") && prev.url===tab.url && !change.discarded){
      reloadTimers.set(id,{start:prev.startedAt,route:prev.route,at:Date.now()});
    } else if(change.url || change.discarded)reloadTimers.delete(id);
    forget(id);
    chrome.tabs.sendMessage(id,{type:"CQ_PROBE"}).catch(()=>{});
  }
});


async function snapshot() {
  await ready;
  const [tabs,win] = await Promise.all([chrome.tabs.query({url:"https://chatgpt.com/*"}),chrome.windows.getLastFocused()]);
  return {ok:true,activity,tabs:tabs.map(tab=>{
    const row=tabState.get(tab.id);
    const valid=row && !tab.discarded && new URL(row.url).pathname===new URL(tab.url).pathname;
    if(!valid && !tab.discarded) chrome.tabs.sendMessage(tab.id,{type:"CQ_PROBE"}).catch(()=>{});
    return {...(valid ? row : {title:tab.title,status:"unknown",queueCount:0}),tabId:tab.id,
      active:tab.active && tab.windowId===win.id,windowId:tab.windowId};
  })};
}
const devices=createDeviceSync(chrome,async()=>{
  await ready;
  const tabs=await chrome.tabs.query({url:"https://chatgpt.com/*"});
  return tabs.filter(t=>!t.incognito&&!t.discarded&&!t.pendingUrl&&t.status==="complete"&&t.url&&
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

let reloading=false;
async function reloadAll({includeDisconnected=false,protect,source}={}){
  if(reloading)return {ok:false};
  reloading=true;
  try{
    await ready;
    const tabs=await chrome.tabs.query({url:"https://chatgpt.com/*"});
    async function one(t){
      if(!t.url?.startsWith("https://chatgpt.com/") || t.incognito || t.pendingUrl ||
         t.discarded || t.status!=="complete" || t.id===protect || t.audible)return "protected";
      const row=tabState.get(t.id);
      if(includeDisconnected && row)return "protected";
      if(row && (row.url!==t.url || row.queueCount || row.paused || !["idle","done"].includes(row.status)))return "protected";
      try{
        const reply=await chrome.tabs.sendMessage(t.id,{type:"CQ_SAFE_RELOAD",url:t.url,token:row?.token},
          row?.documentId?{documentId:row.documentId}:{frameId:0});
        return reply?.ok?"reloaded":"protected";
      }catch{
        // Only unconnected pages from before installation can be explicitly
        // reloaded. Never override a known tab's refusal or stale document.
        if(row || tabState.has(t.id))return "protected";
        if(!includeDisconnected)return "disconnected";
        try{
          const live=await chrome.tabs.get(t.id);
          if(live.url!==t.url || live.pendingUrl || live.discarded || live.audible ||
             live.status!=="complete" || tabState.has(t.id))return "protected";
          await chrome.tabs.reload(t.id);return "reloaded";
        }catch{return "disconnected";}
      }
    }
    const results=await Promise.all(tabs.filter(t=>t.id!==source).map(one));
    const caller=tabs.find(t=>t.id===source);
    if(caller)results.push(await one(caller));
    const count=k=>results.filter(v=>v===k).length;
    return {ok:true,reloaded:count("reloaded"),skipped:count("protected"),disconnected:count("disconnected")};
  }finally{reloading=false;}
}
async function enqueue(msg) {
  await ready;
  const r=tabState.get(msg.tabId);
  const tab=await chrome.tabs.get(msg.tabId);
  if (!r?.documentId || !r.token || r.token!==msg.token || r.route!==msg.route ||
      !r.route.startsWith("conversation:") || tab.discarded || tab.status!=="complete" ||
      tab.url!==r.url || tab.pendingUrl) return {ok:false,error:"Chat changed. Select it again."};
  return chrome.tabs.sendMessage(r.tabId,{...msg,type:"CQ_ACCEPT"},{documentId:r.documentId});
}
chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true});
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
    const matches=tabs.filter(t=>name==="attention" ? ["error","retry","attention","paused","stopped"].includes(t.status) : t.status===name);
    if(!matches.length)return;
    const target=matches[(matches.findIndex(t=>t.active)+1)%matches.length];
    await chrome.windows.update(target.windowId,{focused:true});
    await chrome.tabs.update(target.tabId,{active:true});
  }).catch(()=>{});
});

