(() => {
  "use strict";

  if(globalThis.__cqRuntime===chrome.runtime)return;
  if(globalThis.__cqReconnect && (document.querySelector("#cq-input")?.value ||
      document.querySelector("#cq-draft")?.childElementCount || document.querySelector("#cq-file")?.files?.length))return;
  globalThis.__cqRuntime=chrome.runtime;
  const CQTurn=globalThis.CQTurn;
  const reattached=!!globalThis.__cqReconnect;
  if(reattached){
    for(const id of ["cq-extension-panel","cq-extension-header"])
      document.getElementById(id)?.remove();
  }

  const CFG = {
    settleMs: 8000,
    fallbackCheckMs: 2000,
    idleCheckMs: 30000,
    headerCheckMs: 3000,
    minSendGapMs: 3500,
    uploadTimeoutMs: 30000,
    uploadSettleMs: 1000,
    maxImagesPerItem: 10,
    maxImageSizeMB: 25
  };

  // v1 used one origin-wide localStorage key. Every ChatGPT tab could read
  // and execute another tab's queue. Keep it only for optional manual recovery.
  const LEGACY_STATE_KEY = "cq_extension_state_v1";
  const STATE_PREFIX = "cq_extension_state_v2";
  const TAB_OWNER_KEY = "cq_extension_tab_owner_v2";
  const SETTINGS_KEY = "cq_extension_settings_v1";
  const DB_NAME = "ChatGPTQueueExtensionDB";
  const DB_VERSION = 1;
  const STORE = "images";

  let state = defaults();
  let queueReady = false;
  let ownerTabId = null;
  let conversationKey = conversationFromUrl();
  let routeEpoch = 0;
  let routeToken = crypto.randomUUID(), signal = "", stableAfter = Date.now()+800;
  const accepting = new Set();
  let projectCache="";
  function projectLabel() {
    const path = location.pathname;
    const side = [...document.querySelectorAll("nav a[href],aside a[href]")];
    const link = side.find(a=>a.pathname===path || a.pathname==="/c/"+conversationKey.slice(13));
    const project = path.match(/^\/g\/(g-p-[^/]+)/)?.[1] ||
      link?.pathname.match(/^\/g\/(g-p-[^/]+)/)?.[1];
    const anchor = project && side.find(a=>a.pathname==="/g/"+project+"/project");
    return anchor?.textContent.trim().slice(0,70) || project?.replace(/^g-p-[a-f0-9]+-?/i,"").replaceAll("-"," ") || "";
  }
  function visibleIssue() {
    const root=activeTranscript?.isConnected ? activeTranscript : document;
    const turns=root.querySelectorAll('[data-testid^="conversation-turn-"]:is(article,section),[data-turn]');
    const last=turns[turns.length-1];
    const visible = q=>[...root.querySelectorAll(q)].some(n=>n.getClientRects().length &&
      !n.closest('nav,aside,[hidden],[aria-hidden="true"],#cq-extension-panel,#cq-multichat') &&
      (!last || !n.closest('article,section[data-turn]') || last.contains(n)));
    if(visible('[data-testid="stopped-response"],[data-testid="generation-stopped"]'))return "stopped";
    if(visible('[data-testid="conversation-turn-error"],[data-testid="error-message"]'))return "error";
    if(visible('button[data-testid="retry-button"],button[aria-label="Retry"]'))return "retry";
    if(visible('[data-testid="approval-request"],button[data-testid="approve-button"]') ||
       [...document.querySelectorAll('[role="dialog"] button[data-testid="confirm-button"]')].some(n=>n.getClientRects().length))return "attention";
    return "";
  }
  // ProseMirror can put a source-less cursor spacer after a read-only
  // widget. Exclude that exact element, never an image with a source.
  const richDraft='img,video,a,audio,canvas,input,textarea,[data-mention],[data-type="mention"],[data-file-id],[data-attachment-id],[data-node-type="mention"],[data-type="file"],[data-type="attachment"],[data-type="image"],[data-type="chip"],[contenteditable="true"]';
  function cursorSpacer(n){
    return n?.tagName==="IMG" && n.classList?.contains("ProseMirror-separator") &&
      !n.hasAttribute("src") && !n.hasAttribute("srcset") && !n.getAttribute("alt") &&
      !n.matches('[data-file-id],[data-attachment-id],[data-type],[data-mention],[data-node-type]');
  }
  function protectedContent(editor){
    const first=editor.querySelector(richDraft);
    if(!cursorSpacer(first))return first;
    return [...editor.querySelectorAll(richDraft)].find(n=>!cursorSpacer(n));
  }
  function richKind(n){
    if(n.matches?.('[data-mention],[data-type="mention"],[data-node-type="mention"]'))return "mention";
    if(n.matches?.('[data-file-id],[data-attachment-id],[data-type="attachment"],[data-type="file"],[data-type="image"],[data-type="chip"]'))return "file or chip";
    return ({IMG:"image",VIDEO:"video",A:"link",AUDIO:"audio",CANVAS:"canvas",INPUT:"input",TEXTAREA:"textarea"})[n.tagName] ||
      (n.matches?.('[contenteditable="true"]')?"nested editor":"rich content");
  }
  const hintWrapper='[contenteditable="false"],.ProseMirror-widget,[data-suggestion],[data-ghost-text],[data-testid="composer-suggestion"],[aria-hidden="true"],.pointer-events-none';
  function tabHintOnly(el){
    // A suggestion can itself be an interactive widget. Check the hint
    // control and the origin of every text node, never the proposed prompt.
    if(!el.ownerDocument?.createTreeWalker || el!==getComposer() || getSendButton() || !CQTurn.voiceReady?.(el))return false;
    const buttons=el.querySelectorAll('button,[role="button"]');
    if(!buttons.length)return false;
    const instruction=/(?:^|\s)(?:press\s*tab|tab to|กด\s*tab)(?:\s|$|เพื่อ|to\b)/i;
    const labeled=n=>[n.textContent,n.getAttribute("aria-label"),n.getAttribute("title")]
      .some(v=>instruction.test((v||"").replace(/\s+/g," ").trim()));
    const widgets=new Set(buttons);
    for(const b of buttons){
      const holder=b.closest(hintWrapper);
      const widget=holder && holder!==el && el.contains(holder);
      if(!labeled(b) && !(buttons.length===1 && widget && labeled(holder)))return false;
      if(!widget && !b.querySelector("kbd") && !/^(?:press\s*tab|tab to|กด\s*tab)/i.test((b.textContent||"").trim()))return false;
      if(widget)widgets.add(holder);
    }
    const walker=el.ownerDocument.createTreeWalker(el,4);
    for(let n=walker.nextNode();n;n=walker.nextNode()){
      if(!n.nodeValue.replace(/[\s\u200b\ufeff]/g,""))continue;
      const holder=n.parentElement.closest(hintWrapper+',button,[role="button"]');
      if(!holder || holder===el || !el.contains(holder))return false;
      // An unrelated noneditable inline chip is not a suggestion.
      if(!widgets.has(holder) && !holder.matches('.ProseMirror-widget,[data-suggestion],[data-ghost-text],[data-testid="composer-suggestion"],[aria-hidden="true"],.pointer-events-none') &&
         ![...widgets].some(w=>w.contains(holder)))return false;
    }
    return true;
  }
  // A textarea's value is authoritative. Rich editors sometimes draw
  // a suggested next prompt inside a non-editable decoration. Keep text
  // from the actual editor, even if it matches a suggestion verbatim.
  function composerState(el){
    const clean=v=>String(v??"").replace(/\r/g,"").trim();
    if(!el || el.value!=null)return {text:clean(el?.value)};
    const text=clean(el.innerText??el.textContent);
    if(!el.isContentEditable)return {text};
    // Read-only inline hints can use a plain ProseMirror widget. A voice
    // control alone never authorizes deleting an editable draft.
    const ghost='[data-slate-placeholder="true"],[data-testid="composer-placeholder"][contenteditable="false"],[data-testid="composer-suggestion"][contenteditable="false"],[contenteditable="false"][data-placeholder],[contenteditable="false"].ProseMirror-widget,[contenteditable="false"][class*="placeholder"],[contenteditable="false"][class*="ghost-text"]';
    // Even a textless chip is a draft. Never strip a button until files,
    // mentions, links and nested editors have been ruled out.
    const rich=protectedContent(el);
    if(rich)return {text:text||"\ufffc",kind:richKind(rich)};
    if(el.querySelector('button,[role="button"]')){
      if(tabHintOnly(el))return {text:"",suggestion:true,tabHint:true};
      return {text:text||"\ufffc",kind:"editor button"};
    }
    if(!text)return {text};
    const nodes=el.querySelectorAll?.('[contenteditable="false"],[aria-hidden="true"],.ProseMirror-widget,[data-placeholder],[data-suggestion],[data-ghost-text],.pointer-events-none');
    if(el.querySelector(ghost) || nodes?.length){
      const copy=el.cloneNode(true);
      for(const n of copy.querySelectorAll(ghost))n.remove();
      if(!clean(copy.textContent).replace(/[\u200b\ufeff]/g,"") &&
         !copy.querySelector('[contenteditable="false"]') && !protectedContent(copy))return {text:"",suggestion:true};
    }
    if(el===getComposer() && !getSendButton() && CQTurn.voiceReady?.(el)){
      if(!text.replace(/[\u200b\ufeff]/g,"").trim())return {text:"",suggestion:true};
      // Require all nonempty text nodes to belong to non-editable
      // decorations. A real typed prefix plus a hint remains a draft.
      if(nodes?.length && el.ownerDocument?.createTreeWalker){
        const walker=el.ownerDocument.createTreeWalker(el,4);
        let decorations=0,typed=false;
        for(let n=walker.nextNode();n;n=walker.nextNode()){
          if(!clean(n.nodeValue).replace(/[\u200b\ufeff]/g,"").trim())continue;
          const holder=n.parentElement?.closest('[contenteditable="false"],[aria-hidden="true"],.ProseMirror-widget,[data-suggestion],[data-ghost-text],.pointer-events-none');
          if(!holder || holder===el || !el.contains(holder) || holder.querySelector('[contenteditable="true"]')){typed=true;break;}
          const css=getComputedStyle(holder);
          if(holder.matches('.ProseMirror-widget,[aria-hidden="true"],[data-suggestion],[data-ghost-text]') ||
             css.pointerEvents==="none" || css.userSelect==="none" ||
             (holder.matches('span[contenteditable="false"]') && !holder.hasAttribute('data-type') && !holder.hasAttribute('role')))decorations++;
          else {typed=true;break;}
        }
        if(decorations && !typed)return {text:"",suggestion:true};
      }
    }
    return {text,kind:nodes?.length?"mixed editor":"editable"};
  }
  function composerText(el){return composerState(el).text;}
  function composerEvidence(){
    const el=getComposer();
    if(!el)return "Editor missing";
    const field=composerState(el),files=attachmentCount();
    return (field.text?"Draft present ("+(field.kind||"input value")+")":field.tabHint?"Tab suggestion only":field.suggestion?"Suggestion only":"Editor empty")+
      (files?" · Attachment detected":" · No attachment");
  }
  function matchesTarget(m) {
    return syncConversation() && ownerTabId === m.tabId && routeToken === m.token &&
      m.route === conversationKey && conversationKey.startsWith("conversation:");
  }
  function repeatText(text){
    return !!text && state.queue.some(item=>!item.images?.length && item.text?.trim()===text);
  }
  async function acceptQuick(m) {
    if (!matchesTarget(m) || !m.id || accepting.has(m.id) || state.queue.some(q=>q.id===m.id))
      throw Error("Destination changed or duplicate. Check queue.");
    const photos = m.photos || [];
    if(!photos.length && repeatText(m.text.trim()))throw Error("This prompt is already queued. Check the chat before adding it again.");
    if(photos.length>CFG.maxImagesPerItem || (!photos.length && !m.text.trim())) throw Error("Invalid prompt");
    accepting.add(m.id);
    const images=[];
    try {
      for(const f of photos) {
        if (!/^data:image\/[^;,]+;base64,/.test(f.data)) throw Error("Invalid image");
        const blob=await (await fetch(f.data)).blob();
        const meta={id:makeId("img"),name:f.name,type:blob.type,size:blob.size};
        await dbPut({...meta,blob});
        images.push(meta);
      }
      if(!matchesTarget(m)) throw Error("Destination changed. Nothing queued.");
      const item={id:m.id,text:m.text.trim(),images,addedAt:Date.now()};
      reconcileBeforeEnqueue();
      state.queue.push(item);
      try {persistState();} catch(err){state.queue.pop();throw err;}
    } catch(e) {
      await Promise.allSettled(images.map(img=>dbDelete(img.id)));
      throw e;
    } finally {accepting.delete(m.id);}
    saveState();
    updateGenerationState();
    maybeRunQueue();
    return {ok:true,paused:state.queueBlocked};
  }
  let settings = loadSettings();
  let dbPromise = null;
  let panel = null, input = null, listEl = null, statusEl = null, draftEl = null, filePicker = null, headerButton = null;
  let draftImages = [];
  let sending = false;
  // Only a draft seen BEFORE any staging can be rechecked. This reference
  // is never serialized or restored from a message string in storage.
  let draftWait=null;
  const draftReason="Review the draft in the ChatGPT message box first.";
  function waitingForDraft(){
    return !!(draftWait && draftWait===state.queue[0] && state.queueBlocked &&
      firstUnsent() && !state.stopped && !state.queue.some(item=>item.sentUnconfirmed));
  }
  function suggestionReady(){
    const editor=getComposer();
    if(!editor?.isConnected || getSendButton() || !CQTurn.voiceReady?.(editor))return false;
    const field=composerState(editor);
    return !!field.suggestion && !field.text && !attachmentCount();
  }
  let submittingQueuedPrompt = false;
  let lastSentAt = 0;
  let generationState = "idle";
  let pollTimer=null,pollMs=0;
  let generationEndedAt = 0;
  let verifyTimer;
  let completionSignature = "";
  let batchActive = false;
  let batchCompleted = 0;
  let awaitingFinalResponse = false;
  let composerObserver = null, observedComposer = null;
  let lastKnownTitle = document.title;

  function defaults() { return { queue: [], queueBlocked: false, lastFinishedAt: 0, doneUnread: false, activeQueueItemId: null }; }
  function defaultSettings() { return { notifyWhenFinished:true, notifyOnlyWhenInactive:false, showStatusInTab:true, showStatusFavicon:true, playSound:true, soundEngineVersion:2 }; }

  function conversationFromUrl() {
    // ChatGPT's SPA can navigate between conversations without reloading.
    const path = location.pathname || "/";
    const match = path.match(/^\/(?:g\/[^/]+\/)?c\/([a-zA-Z0-9_-]+)\/?$/);
    if (match) return `conversation:${match[1]}`;
    // A new/unsaved chat has no conversation id yet.
    if (path === "/" || path === "/chat" || path === "/chat/") return "new-chat";
    return `page:${path}`;
  }

  function scopedStateKey(route = conversationKey) {
    if (!Number.isInteger(ownerTabId)) return null;
    return `${STATE_PREFIX}_tab_${ownerTabId}_${encodeURIComponent(route)}`;
  }

  function loadState() {
    if (!queueReady) return defaults();
    try {
      const loaded = JSON.parse(sessionStorage.getItem(scopedStateKey()) || "{}");
      return { ...defaults(), ...loaded, queue: Array.isArray(loaded.queue) ? loaded.queue : [] };
    } catch { return defaults(); }
  }

  function persistState() {
    if (!queueReady) return;
    sessionStorage.setItem(scopedStateKey(), JSON.stringify(state));
  }

  function ensureSafeRestoredState() {
    if(state.clicked){
      const previous=state.queue.find(item=>item.id===state.clicked);
      if(previous)previous.sentUnconfirmed=true;
    }
    // After an extension reload an in-flight send cannot be confirmed.
    // Stop instead of risking duplicate submissions.
    if (state.activeQueueItemId || (state.queueBlocked && !state.queue.length)) {
      state.activeQueueItemId = null;
      state.queueBlocked = state.queue.length > 0;
      persistState();
    }
  }

  function syncConversation() {
    if (!chrome.runtime?.id || !queueReady) return false;
    const next = conversationFromUrl();
    if (next === conversationKey) return true;

    const previous = conversationKey;
    const carryWork=previous==="new-chat" && next.startsWith("conversation:") && state.workSeen;
    const newStart=previous==="new-chat" && next.startsWith("conversation:") && isGenerating()?state.startedAt:0;
    // A route change alone cannot prove which conversation a first send created.
    {
      if (state.queue.length) state.queueBlocked = true;
      if (previous === "new-chat" && state.activeQueueItemId && state.clicked === state.activeQueueItemId) {
        // Keep the remainder separate from the next blank chat.
        const [first,...remaining]=state.queue;
        if(remaining.length) {
          sessionStorage.setItem(scopedStateKey("pending:"+first.id), JSON.stringify(state));
        } else {
          for(const image of first.images||[])dbDelete(image.id).catch(()=>{});
        }
        state=defaults();
      }
      signal = "";
      routeToken = crypto.randomUUID();
      stableAfter = Date.now()+1200;
      // A user changed conversations. Freeze any in-flight queue for the old
      // conversation, and load only the queue assigned to the new route.
      if (state.activeQueueItemId || sending) {
        state.queueBlocked = state.queue.length > 0;
        state.activeQueueItemId = null;
      }
      if(previous==="new-chat"){
        state.startedAt=0;state.stopped=false;state.priorId=null;state.workSeen=false;
      }
      persistState();
      conversationKey = next;
      nativeChatTitle = stripQueueTitle(document.title);
      routeEpoch++;
      draftWait=null;
      state = loadState();
      ensureSafeRestoredState();
      sending = false;
      submittingQueuedPrompt = false;
      batchActive = false;
      batchCompleted = 0;
      awaitingFinalResponse = false;
      lastSentAt = 0;
      if(carryWork){state.workSeen=true;persistState();}
      forgetReview();
      if(newStart&&!state.startedAt){state.startedAt=newStart;persistState();}
      visibleReply=false;statusReason="";turnEvidence="";missingRequest=false;waitTrace.length=0;lastTaskSound="";
      liveTurn=false;lastFinal=null;baseline=restoreBaseline();phase="";unverifiedSince=0;resetCandidate();
      generationState=state.startedAt?"working":"idle";
      if(state.startedAt)phase="Waiting for final";
      projectCache=projectLabel();
      // Do not carry any unsubmitted image draft into another conversation.
      for(const image of draftImages)dbDelete(image.id).catch(()=>{});
      draftImages = [];
      if (input) input.value = "";
      renderDraft();
      if(newChatQueue()?.queue.length>1) showPanel();
    }

    render();
    renderBrowserTabTitle();
    renderStatusFavicon();
    reportStatus();
    return true;
  }

  function sameRoute(epoch) {
    syncConversation();
    return queueReady && routeEpoch === epoch;
  }

  function legacyQueueCount() {
    try {
      const old = JSON.parse(localStorage.getItem(LEGACY_STATE_KEY) || "{}");
      return Array.isArray(old.queue) ? old.queue.length : 0;
    } catch { return 0; }
  }

  async function restoreLegacyQueue() {
    if (!syncConversation() || state.activeQueueItemId || sending) return;
    const old = JSON.parse(localStorage.getItem(LEGACY_STATE_KEY) || "{}");
    const items = Array.isArray(old.queue) ? old.queue : [];
    if (!items.length) { render(); return; }
    if (!confirm(`Recover ${items.length} queue item(s) from the old shared storage into THIS chat? Review the list before running: some prompts may already have been sent.`)) return;
    // Never auto-run migrated prompts. The old origin-wide data did not
    // record which tab owned them or whether the active prompt was sent.
    draftWait=null;
    state.queue.push(...items.filter(item => !state.queue.some(q => q.id === item.id)));
    state.queueBlocked = true;
    state.activeQueueItemId = null;
    persistState();
    localStorage.removeItem(LEGACY_STATE_KEY);
    render();
    reportStatus();
  }

  function identifyTab() {
    chrome.runtime.sendMessage({ type: "CQ_IDENTIFY_TAB" }, response => {
      if (chrome.runtime.lastError || !Number.isInteger(response?.tabId)) {
        console.error("Prompt & Leave: cannot verify Chrome tab identity. Queue execution disabled.");
        return;
      }
      ownerTabId = response.tabId;
      // sessionStorage may be cloned by Chrome's Duplicate Tab feature.
      // The state key includes the real browser tab id, so clones stay empty.
      sessionStorage.setItem(TAB_OWNER_KEY, String(ownerTabId));
      conversationKey = conversationFromUrl();
      queueReady = true;
      state = loadState();
      if(reattached && state.queue.length){
        if(!state.queueBlocked && !state.activeQueueItemId)
          state.holdReason="Queue restored after an update. Check the first item.";
        state.queueBlocked=true;
        persistState();
      }
      ensureSafeRestoredState();
      generationState=state.startedAt?"working":"idle";
      baseline=restoreBaseline();
      projectCache=projectLabel();
      updateGenerationState();
      render();
      renderBrowserTabTitle();
      renderStatusFavicon();
      reportStatus();
    });
  }

  function loadSettings() {
    try {
      const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
      const merged = { ...defaultSettings(), ...stored };

      // v2 sound migration: completion beep is enabled once by default.
      if (stored.soundEngineVersion !== 2) {
        merged.playSound = true;
        merged.soundEngineVersion = 2;
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
      }

      return merged;
    } catch {
      return { ...defaultSettings(), playSound:true, soundEngineVersion:2 };
    }
  }
  function saveState() {
    if (!syncConversation()) return;
    if(!state.queueBlocked || draftWait!==state.queue[0])draftWait=null;
    schedulePoll();
    persistState();
    render();
    renderBrowserTabTitle();
    renderStatusFavicon();
    reportStatus();
  }
  function saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    renderSettings();
    renderBrowserTabTitle();
    renderStatusFavicon();
  }

  function applyGlobalSettings(globalSettings = {}) {
    const keys = ["notifyWhenFinished", "notifyOnlyWhenInactive", "playSound"];
    let changed = false;
    for (const key of keys) {
      if (typeof globalSettings[key] === "boolean" && settings[key] !== globalSettings[key]) {
        settings[key] = globalSettings[key];
        changed = true;
      }
    }
    if (changed) saveSettings();
  }

  function loadGlobalSettings() {
    try {
      chrome.runtime.sendMessage({ type:"CQ_GET_GLOBAL_SETTINGS" }, res => {
        if (chrome.runtime.lastError) return;
        if (res?.settings) applyGlobalSettings(res.settings);
      });
    } catch {}
  }

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = e => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath:"id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }
  async function dbPut(record) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const req = db.transaction(STORE,"readwrite").objectStore(STORE).put(record);
      req.onsuccess = () => resolve(); req.onerror = () => reject(req.error);
    });
  }
  async function dbGet(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const req = db.transaction(STORE,"readonly").objectStore(STORE).get(id);
      req.onsuccess = () => resolve(req.result || null); req.onerror = () => reject(req.error);
    });
  }
  async function dbDelete(id) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const req = db.transaction(STORE,"readwrite").objectStore(STORE).delete(id);
      req.onsuccess = () => resolve(); req.onerror = () => reject(req.error);
    });
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const makeId = p => `${p}_${Date.now()}_${Math.random().toString(36).slice(2)}`;

  // ============================================================
  // BROWSER TAB STATUS
  // ============================================================

  let nativeChatTitle = stripQueueTitle(document.title || "ChatGPT");
  let applyingTitle = false;
  let titleObserver = null;

  let originalFaviconHref = null;
  let statusFaviconLink = null;
  let faviconAnimationTimer = null;
  let faviconFrame = 0;

  function stripQueueTitle(title) {
    return String(title || "ChatGPT")
      .replace(/^(?:🔄|⏳|📥|⏸|😴|✅)\s*(?:Working|Finishing|Queue\s*\d*|Paused|Idle|\d{1,2}:\d{2})?\s*[·\-–—:]?\s*/i, "")
      .replace(/\s*[-–—]\s*ChatGPT.*$/i, "")
      .replace(/^ChatGPT\s*[-–—:]\s*/i, "")
      .trim() || "Untitled chat";
  }

  function chatLabel() {
    return nativeChatTitle || stripQueueTitle(document.title);
  }

  function isPageActive() {
    return document.visibilityState === "visible" && document.hasFocus();
  }

  function formatTime(ts) {
    if (!ts) return "";
    try {
      return new Date(ts).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit"
      });
    } catch {
      return "";
    }
  }

  function captureOriginalFavicon() {
    if (originalFaviconHref) return;
    const current =
      document.querySelector('link[rel="icon"]') ||
      document.querySelector('link[rel="shortcut icon"]');
    originalFaviconHref = current?.href || "/favicon.ico";
  }

  function ensureStatusFaviconLink() {
    captureOriginalFavicon();

    if (statusFaviconLink && statusFaviconLink.isConnected) {
      return statusFaviconLink;
    }

    statusFaviconLink = document.getElementById("cq-status-favicon");

    if (!statusFaviconLink) {
      statusFaviconLink = document.createElement("link");
      statusFaviconLink.id = "cq-status-favicon";
      statusFaviconLink.rel = "icon";
      statusFaviconLink.type = "image/png";
      document.head.appendChild(statusFaviconLink);
    }

    return statusFaviconLink;
  }

  // The FIFO lock can outlive activity on the page. Keep it intact while
  // independently showing verification or review on every surface.
  // This flag is for display only. It is not persisted, and it never
  // contributes to hasFinish(), safeToStage() or retiring a FIFO item.
  let visibleReply=false, statusReason="", turnEvidence="", missingRequest=false;
  let localGrant=null;
  // Keep the last transitions in this document only. No prompts or URLs.
  const waitTrace=[];
  function traceWait(t,issue){
    turnEvidence=t.evidence||"";
    missingRequest=!!(t.unmapped && conversationKey.startsWith("conversation:"));
    const prior=!issue && !t.busy && !missingRequest && sameAnswer(t);
    if(prior && t.structural && state.queue.length){
      const reason=state.clicked===state.queue[0].id && !t.echoMatched?
        (t.promptMissing && !baseline?.acceptedStop?"Send not acknowledged":baseline?.conflict?"Prompt mismatch":t.promptMissing?"No new reply row":"Prompt not matched"):
        !baseline?.signature?"Restored turn":
        t.id===baseline.id?"Same reply element":
        t.replyText===baseline.replyText?"Same reply text":
        !baseline.sawActivity?"No start observed":"No new prompt identified";
      turnEvidence+=" · "+reason;
    }
    const step=issue || (t.cycleCompleted?"Stop → Ready + new reply":t.busy?t.reason:missingRequest?"Request not found":prior?"Still previous answer":
      hasFinish(t)?"Final reply":t.manualCandidate || t.candidate?"Review reply":
      t.role==="user"?"Waiting for reply":"No final marker");
    const label=step||"Activity";
    if(waitTrace[waitTrace.length-1]!==label){
      waitTrace.push(label);
      if(waitTrace.length>5)waitTrace.shift();
    }
  }
  function answered(){
    return visibleReply && !state.queue.length && !sending && !state.stopped &&
      (!signal || (signal==="attention" && (phase==="Check final answer" || phase==="Waiting for final")));
  }
  function checking(){
    return generationState==="working" && (phase==="Waiting for final" || phase==="Verifying" ||
      phase==="Check final answer" || phase==="Check activity" || signal==="attention");
  }
  function activeLabel(){
    if(phase==="Check activity" || signal==="attention")return "Check";
    return checking()?"Waiting":"Working";
  }
  function faviconState() {
    if(answered())return state.doneUnread?"done":"native";
    if(checking())return "finishing";
    if (generationState === "working") return "working";
    if (state.queueBlocked && state.doneUnread && finishedReply())return "done";
    if (state.queue.length > 0) return "queued";
    if (state.doneUnread) return "done";
    return "native";
  }

  // The queued badge has only ten variants, the spinner only eight.
  const iconCache=new Map();
  function drawFavicon(stateName, frame = 0) {
    const key=stateName+":"+(stateName==="queued"?Math.min(9,state.queue.length):frame);
    if(iconCache.has(key))return iconCache.get(key);
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");

    ctx.clearRect(0, 0, 32, 32);

    // dark circular base so the icon stays readable on both light/dark browser themes
    ctx.beginPath();
    ctx.arc(16, 16, 14, 0, Math.PI * 2);
    ctx.fillStyle = "#202020";
    ctx.fill();

    if (stateName === "working") {
      // Animated amber spinner
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.strokeStyle = "#f0b84b";
      const start = (frame % 8) * (Math.PI / 4);
      ctx.beginPath();
      ctx.arc(16, 16, 9, start, start + Math.PI * 1.2);
      ctx.stroke();
    } else if (stateName === "finishing") {
      // Amber hourglass-ish mark
      ctx.strokeStyle = "#f0b84b";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(10, 9); ctx.lineTo(22, 9);
      ctx.moveTo(10, 23); ctx.lineTo(22, 23);
      ctx.moveTo(11, 10); ctx.lineTo(21, 22);
      ctx.moveTo(21, 10); ctx.lineTo(11, 22);
      ctx.stroke();
    } else if (stateName === "queued") {
      // Blue queue bars + count
      ctx.fillStyle = "#72a7ff";
      ctx.fillRect(8, 9, 16, 3);
      ctx.fillRect(8, 15, 16, 3);
      ctx.fillRect(8, 21, 10, 3);

      const n = Math.min(9, Number(state.queue.length || 0));
      if (n > 0) {
        ctx.beginPath();
        ctx.arc(24, 23, 6, 0, Math.PI * 2);
        ctx.fillStyle = "#72a7ff";
        ctx.fill();
        ctx.fillStyle = "#111";
        ctx.font = "bold 8px -apple-system,Segoe UI,sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(n), 24, 23.5);
      }
    } else if (stateName === "paused") {
      // Red pause
      ctx.fillStyle = "#ff7878";
      ctx.fillRect(10, 8, 4, 16);
      ctx.fillRect(18, 8, 4, 16);
    } else if (stateName === "done") {
      // Green check
      ctx.strokeStyle = "#33c481";
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(8, 16);
      ctx.lineTo(14, 22);
      ctx.lineTo(24, 10);
      ctx.stroke();
    } else {
      // Idle / sleep: gray Z
      ctx.fillStyle = "#a0a0a0";
      ctx.font = "bold 16px -apple-system,Segoe UI,sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("Z", 16, 16);
    }

    const url=canvas.toDataURL("image/png");
    iconCache.set(key,url);
    return url;
  }

  function stopFaviconAnimation() {
    if (faviconAnimationTimer) {
      clearInterval(faviconAnimationTimer);
      faviconAnimationTimer = null;
    }
  }

  function setFavicon(url){
    const link=ensureStatusFaviconLink();
    if(link.getAttribute("href")!==url)link.href=url;
  }
  function renderStatusFavicon() {
    if(!chrome.runtime?.id)return;
    captureOriginalFavicon();
    const mode=settings.showStatusFavicon?faviconState():"native";
    if(mode!=="working" || document.hidden)stopFaviconAnimation();
    if(mode==="native"){
      setFavicon(originalFaviconHref || "/favicon.ico");
      return;
    }
    if(mode!=="working"){
      setFavicon(drawFavicon(mode));
      return;
    }
    // Background tabs retain a static working badge. Do not restart the
    // foreground animation when title, phase or queue metadata changes.
    setFavicon(drawFavicon("working",faviconFrame));
    if(document.hidden || faviconAnimationTimer!==null)return;
    faviconAnimationTimer=setInterval(()=>{
      if(!chrome.runtime?.id || document.hidden){stopFaviconAnimation();return;}
      if(!settings.showStatusFavicon || faviconState()!=="working"){renderStatusFavicon();return;}
      faviconFrame=(faviconFrame+1)%8;
      setFavicon(drawFavicon("working",faviconFrame));
    },1000);
  }

  function desiredTabPrefix() {
    // Keep ChatGPT's native chat title readable at all times.
    // Status is conveyed by a compact leading symbol only.
    if(answered())return state.doneUnread?"✅":"";
    if(checking())return "⏳";
    if (generationState === "working") return "🔄";
    if (state.queueBlocked && state.doneUnread && finishedReply())return "✅";
    if (state.queue.length > 0) return "📥";
    if (state.doneUnread) return "✅";
    return "";
  }

  function renderBrowserTabTitle() {
    // Recover ChatGPT's latest native title first if it changed.
    const stripped = stripQueueTitle(document.title);
    if (
      stripped &&
      stripped !== "Untitled chat" &&
      stripped !== nativeChatTitle
    ) {
      nativeChatTitle = stripped;
    }

    if (!settings.showStatusInTab) {
      if (document.title !== nativeChatTitle) {
        applyingTitle = true;
        document.title = nativeChatTitle;
        queueMicrotask(() => applyingTitle = false);
      }
      renderStatusFavicon();
      return;
    }

    const prefix = desiredTabPrefix();
    const desired = prefix ? `${prefix} · ${nativeChatTitle}` : nativeChatTitle;

    if (document.title !== desired) {
      applyingTitle = true;
      document.title = desired;
      queueMicrotask(() => applyingTitle = false);
    }
  }

  function startTitleGuard() {
    if (titleObserver) titleObserver.disconnect();

    let titleEl = document.querySelector("title");

    if (!titleEl) {
      titleEl = document.createElement("title");
      document.head.appendChild(titleEl);
    }

    titleObserver = new MutationObserver(() => {
      if (applyingTitle) return;

      const stripped = stripQueueTitle(document.title);

      if (
        stripped &&
        stripped !== "Untitled chat" &&
        stripped !== nativeChatTitle
      ) {
        nativeChatTitle = stripped;
      }

      renderBrowserTabTitle();
    });

    titleObserver.observe(titleEl, {
      childList: true,
      characterData: true,
      subtree: true
    });

    renderBrowserTabTitle();
  }

  function startFaviconGuard() {
    const head = document.head;
    if (!head) return;

    const observer = new MutationObserver(() => {
      if (!settings.showStatusFavicon) return;
      const current = document.getElementById("cq-status-favicon");
      if (!current || !current.isConnected) {
        statusFaviconLink = null;
        renderStatusFavicon();
      }
    });

    observer.observe(head, { childList: true });
  }

  // Read/unread controls the alert. The result belongs to one verified
  // answer in this tab and stays visible when the user comes back.
  function finishedReply(){
    return !!(state.finishedReply && confirmed && lastFinal && generationState==="idle" &&
      !sending && !signal && !state.stopped && confirmed===lastFinal.signature &&
      state.finishedReply.id===lastFinal.id && state.finishedReply.userId===lastFinal.userId);
  }
  function markDone() {
    if (!syncConversation() || generationState!=="idle" || !lastFinal ||
        !confirmed || lastFinal.signature!==confirmed) return;
    state.finishedReply={id:lastFinal.id,userId:lastFinal.userId};
    state.lastFinishedAt = Date.now();
    state.doneUnread = true;
    persistState();
    if(panel)render();
    renderBrowserTabTitle();
    renderStatusFavicon();
    updateHeaderButton();
  }

  function markDoneSeen() {
    if (!syncConversation()) return;
    if (!state.doneUnread) {
      renderBrowserTabTitle();
      return;
    }

    state.doneUnread = false;
    persistState();
    if(panel)render();
    renderBrowserTabTitle();
    renderStatusFavicon();
    updateHeaderButton();
    reportStatus();
  }

  // Switching windows or opening the toolbar is not proof of review.
  // A delayed click for an older tab, route or answer must never clear a new one.
  function acknowledgeReply(token,finishedAt){
    if(!syncConversation() || routeToken!==token || !state.doneUnread ||
       !finishedAt || state.lastFinishedAt!==finishedAt)return false;
    markDoneSeen();
    return true;
  }

  function isQueueUiElement(el) {
    return !!(el && el.closest && el.closest("#cq-extension-panel"));
  }

  function getComposer() { return CQTurn.composer(); }

  function captureQueueEditorFocus() {
    const active = document.activeElement;
    if (!active || !panel || !panel.contains(active)) return null;

    const snapshot = { element: active };
    if (typeof active.selectionStart === "number") {
      snapshot.selectionStart = active.selectionStart;
      snapshot.selectionEnd = active.selectionEnd;
    }
    return snapshot;
  }

  function restoreQueueEditorFocus(snapshot) {
    const el = snapshot?.element;
    if (!el || !el.isConnected || !panel?.contains(el)) return;

    try { el.focus({ preventScroll: true }); } catch { try { el.focus(); } catch {} }
    if (typeof snapshot.selectionStart === "number" && typeof el.setSelectionRange === "function") {
      try { el.setSelectionRange(snapshot.selectionStart, snapshot.selectionEnd); } catch {}
    }
  }
  function getSendButton(){return CQTurn.send(getComposer());}
  function isGenerating(){return readTurn().busy;}
  function currentStatus() {
    if(answered()){
      if(composerText(getComposer()) || attachmentCount())return "draft";
      return state.doneUnread?"done":"answered";
    }
    if (signal) return signal;
    if(missingRequest && firstUnsent() && !state.stopped)return "attention";
    if (state.stopped)return "stopped";
    if (sending) return "sending";
    // Holding an unsent or unconfirmed prompt cannot change the outcome
    // of the previous verified answer. The queue has its own paused flag.
    if (state.queueBlocked && state.queue.length && finishedReply())return "done";
    if (state.queueBlocked && state.queue.length && (generationState!=="working" || checking()))return "paused";
    if(checking() || (state.queue.length && phase==="Verifying"))return "verifying";
    if (generationState === "working") return "working";
    if (state.queue.length) return getComposer() ? "queued" : "attention";
    if (composerText(getComposer()) || attachmentCount())return "draft";
    if (finishedReply() || (state.doneUnread && !state.finishedReply))return "done";
    return "idle";
  }
  // Only send a category to the extension UI, never draft text, DOM text
  // or a file name from holdReason. Device sync omits these local hints.
  function queueHint(){
    if(!state.queue.length || sending)return "";
    const item=state.queue[0];
    if(state.queueBlocked && (item.sentUnconfirmed || state.clicked===item.id))return "duplicate";
    if(["retry","error","stopped"].includes(signal) || state.stopped)return "issue";
    if(phase==="Check final answer" && reviewCandidate)return "confirm";
    if(phase==="Check activity")return "activity";
    if(missingRequest && firstUnsent())return "reply";
    if(signal==="attention")return "reply";
    if(state.queueBlocked){
      if(reviewCandidate || generationState==="working")return "reply";
      if(state.holdReason===draftReason && !composerText(getComposer()) && !attachmentCount())
        return waitingForDraft() && suggestionReady()?"reply":"resume";
      if(/draft|attachment/i.test(state.holdReason||""))return "draft";
      if(/button unavailable|confirmed Send/i.test(state.holdReason||""))return "send";
      return "resume";
    }
    if(generationState==="working")return "";
    if(!getComposer())return "editor";
    return "";
  }
  function statusKey(){
    return [currentStatus(),state.doneUnread,state.lastFinishedAt,phase,state.queue.length,projectCache,queueHint(),
      state.queue.length?waitTrace.at(-1):""].join("|");
  }
  function reportStatus() {
    if (!queueReady) return;
    try {
      projectCache=projectLabel()||projectCache;
      lastReport=statusKey();
      chrome.runtime.sendMessage({ type:"CQ_STATUS",phase,queueHint:queueHint(),startedAt:state.startedAt||0, title:chatLabel(), queueCount:state.queue.length, status:currentStatus(), token:routeToken,route:conversationKey,project:projectCache,paused:!!state.queueBlocked, lastFinishedAt:state.lastFinishedAt||0, doneUnread:!!state.doneUnread });
    } catch {}
  }
  // One request per verified live response. Desktop notifications, queue
  // bookkeeping and the Test sound button cannot trigger this path.
  let lastTaskSound="",soundSeq=0;
  async function playTaskSound(){
    const seq=++soundSeq,epoch=routeEpoch,time=formatTime(Date.now());
    lastTaskSound="Task sound · Requested";
    let result;
    try{result=await chrome.runtime.sendMessage({type:"CQ_BEEP"});}catch{}
    if(epoch!==routeEpoch || seq!==soundSeq)return;
    const receipt=result?.muted?"Muted":result?.ok?"Playback confirmed":"Playback not confirmed";
    lastTaskSound="Task sound · "+receipt+(time?" · "+time:"");
    if(panel)showEvidence();
  }
  function notify(title, message, force=false) {
    if (!settings.notifyWhenFinished && !force) return;
    if (!force && settings.notifyOnlyWhenInactive && isPageActive()) return;
    try { chrome.runtime.sendMessage({ type:"CQ_NOTIFY", title, message }); } catch {}
  }

  function setComposerText(text, focusSnapshot = null, expected="") {
    const composer = getComposer();
    if (!composer || isQueueUiElement(composer)) throw new Error("ChatGPT composer not found");

    // ChatGPT sometimes needs its composer focused for React to accept the
    // programmatic input. Focus it only synchronously, then immediately return
    // focus/caret to the Queue editor so background auto-send never steals
    // the user's typing destination.
    try { composer.focus({ preventScroll: true }); } catch { try { composer.focus(); } catch {} }

    // Focus itself may restore a draft or remount the editor.
    if(composer!==getComposer() || composerText(composer)!==expected)throw Error("Draft changed on focus.");
    if (composer.isContentEditable) {
      composer.innerHTML = "";
      text.split("\n").forEach((line, i) => {
        if (i) composer.appendChild(document.createElement("br"));
        composer.appendChild(document.createTextNode(line));
      });
      composer.dispatchEvent(new InputEvent("input", { bubbles:true, inputType:"insertText", data:text }));
    } else {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")?.set;
      if (setter) setter.call(composer,text); else composer.value = text;
      composer.dispatchEvent(new Event("input",{bubbles:true}));
      composer.dispatchEvent(new Event("change",{bubbles:true}));
    }

    restoreQueueEditorFocus(focusSnapshot);
  }

  function getFileInput() {
    const inputs = [...document.querySelectorAll('input[type="file"]')].filter(x => !isQueueUiElement(x));
    return inputs.find(x => (x.accept||"").includes("image") || (x.accept||"").includes("*/*")) || inputs[0] || null;
  }
  function attachmentCount() {
    const composer = getComposer(); if (!composer) return 0;
    const root = composer.closest("form") || composer.parentElement?.parentElement?.parentElement; if (!root) return 0;
    const nodes = root.querySelectorAll('img[src^="blob:"],img[src^="data:"],[data-testid*="attachment"],[aria-label*="Remove attachment"],[aria-label*="Remove image"],[aria-label*="Remove file"]');
    const set = new Set();
    nodes.forEach(node => {
      // The + menu, hidden upload inputs and empty attachment trays
      // exist even with no file selected. Removal controls and previews win.
      const id=node.dataset.testid||"", name=node.getAttribute("aria-label")||"";
      if(node.offsetParent===null || node.closest('[hidden],[aria-hidden="true"],#cq-extension-panel'))return;
      const preview=/remove|delete|ลบ|นำออก/i.test(name) || /preview|chip|thumbnail|attachment-item|remove-attachment/i.test(id) ||
        node.querySelector('img,[aria-label^="Remove" i],[data-testid*="preview"],[data-testid*="attachment-item"]');
      if(!preview){
        if(/^(?:composer-)?(?:add-attachment|attachments?-(?:menu|picker|button|trigger|input|upload-button)|add-files|upload-attachment)(?:-button|-trigger)?$/i.test(id) ||
           /^(?:(?:add|attach|upload|open)\b|เพิ่ม|แนบ|อัปโหลด)/i.test(name))return;
        if(/^(?:composer-)?attachments?(?:-container|-tray|-list|-wrapper|-area)?$/i.test(id) &&
           !(node.textContent||"").trim() && !node.querySelector('a,[role="progressbar"],[aria-busy="true"]'))return;
        if(node.tagName==="IMG" && node.closest('button[aria-label^="Add" i],button[aria-label^="Attach" i],[data-testid="attachment-button"]'))return;
      }
      set.add(node.tagName === "IMG" ? node.src : node);
    });
    return set.size;
  }
  async function uploadImages(records, assertRoute) {
    if (!records.length) return;
    const fileInput = getFileInput(); if (!fileInput) throw new Error("ChatGPT image input not found");
    const before = attachmentCount(), dt = new DataTransfer();
    for (const r of records) dt.items.add(new File([r.blob], r.name, { type:r.type || "image/png" }));
    fileInput.files = dt.files;
    fileInput.dispatchEvent(new Event("input",{bubbles:true}));
    fileInput.dispatchEvent(new Event("change",{bubbles:true}));
    const expected = before + records.length, start = Date.now();
    while (Date.now() - start < CFG.uploadTimeoutMs) {
      assertRoute();
      if (attachmentCount() >= expected) { await sleep(CFG.uploadSettleMs); return; }
      await sleep(400);
    }
    throw new Error("Timed out waiting for image attachment");
  }

  // Local, single-use permission, never stored or inferred from a timeout.
  // Only applies when a saved conversation has no recognizable request.
  function sameUnmapped(t,grant){
    return !!(grant && !grant.cancelled && !document.hidden && t.unmapped && !t.busy &&
      t.root===grant.root && t.signature===grant.signature && grant.editor===getComposer() &&
      grant.epoch===routeEpoch && grant.item===state.queue[0] && !state.stopped &&
      !state.startedAt && generationState==="idle");
  }
  async function sendItem(item,grant) {
    if (sending || !syncConversation()) return false;
    const epoch = routeEpoch;
    const expectedState = state;
    const startPath=location.pathname;
    let staged=false,clicked=false,preparing=false;
    const editor = getComposer();
    // Voice disappears before Send becomes enabled. During that transition
    // only, keep the exact already-verified response locked. Never use this
    // exception to begin staging, click Send, or accept an altered answer.
    const initial=readTurn();
    const allowed=t=>grant ? sameUnmapped(t,grant) : safeToStage(t);
    const canWait=t=>!grant && preparing && initial.ready && !t.ready && !t.busy &&
      !state.startedAt && !state.stopped && generationState==="idle" &&
      confirmed===initial.signature && t.signature===confirmed && (t.identified || t.footerOnly) &&
      ((initial.footer && t.footer && (!state.workSeen || (initial.workReply && (t.summaryBefore || t.grouped)))) ||
       (reviewed===t.signature && initial.manualCandidate));
    const assertRoute = () => {
      if (!sameRoute(epoch) || location.pathname!==startPath || state !== expectedState || state.activeQueueItemId !== item.id ||
          state.queue[0] !== item || !editor || editor !== getComposer() || !editor.isConnected ||
          visibleIssue() || state.queueBlocked || !chrome.runtime.id)
        throw new Error("Check the chat and message box before resuming.");
      const t=readTurn();
      if(!allowed(t) && !canWait(t))throw Error("The reply or activity changed. Check the latest reply.");
    };
    const focusSnapshot = captureQueueEditorFocus();
    sending = true; render(); reportStatus();
    try {
      const records = [];
      for (const meta of item.images || []) {
        assertRoute();
        const r = await dbGet(meta.id); assertRoute(); if (!r) throw new Error(`Missing image: ${meta.name}`); records.push(r);
      }
      assertRoute();
      // Some suggestions disappear on focus. Never change any text to
      // probe this. Check the identical editor and response again afterwards.
      if(composerText(editor) && !document.hidden && initial.ready &&
         !getSendButton() && CQTurn.voiceReady?.(editor) && editor.focus){
        try{
          editor.focus({preventScroll:true});
          await Promise.resolve();
          assertRoute();
        }finally{restoreQueueEditorFocus(focusSnapshot);}
      }
      if(composerText(editor)){
        // A suggestion may still be plain text on this frame. Leave the
        // editor untouched. Only a later, positively identified hint can
        // resume this item automatically. Never reuse a one-shot grant.
        if(!grant && !attachmentCount() && !state.queueBlocked && !state.stopped &&
           !item.sentUnconfirmed && item.id!==state.clicked){
          state.queueBlocked=true;
          state.holdReason=draftReason;
          draftWait=item;
          return false;
        }
        throw Error(draftReason);
      }
      if (attachmentCount()) throw Error("Review the attachment in the ChatGPT message box first.");
      preparing=true;
      if (records.length) {
        await uploadImages(records, assertRoute);
        assertRoute();
        restoreQueueEditorFocus(focusSnapshot);
      }
      assertRoute();
      if(composerText(editor)) throw Error("Draft changed");
      if (item.text?.trim()) {setComposerText(item.text, focusSnapshot);staged=true;}
      await sleep(500);
      assertRoute();
      restoreQueueEditorFocus(focusSnapshot);
      let send = getSendButton(), start = Date.now();
      while ((!send || send.disabled) && Date.now() - start < 10000) {
        await sleep(300);
        assertRoute();
        restoreQueueEditorFocus(focusSnapshot);
        send = getSendButton();
      }
      assertRoute();
      if (!send || send.disabled) throw new Error("ChatGPT Send button unavailable");
      if (composerText(editor)!==(item.text||"").replace(/\r/g,"").trim() ||
          (records.length ? attachmentCount()<records.length : attachmentCount()>0) ||
          send!==getSendButton() || !send.isConnected || !send.getClientRects().length ||
          (editor.closest("form") && !editor.closest("form").contains(send)))
        throw Error("Review draft and attachments before continuing.");
      assertRoute();
      const before=readTurn();
      if(!allowed(before) || !CQTurn.isSend(send))throw Error("Waiting for a confirmed Send button.");
      if(grant || (before.structural && item.text?.trim()))item.needsRequestMatch=true;
      state.clicked=item.id;item.sentUnconfirmed=true;
      persistState();
      submittingQueuedPrompt = true;
      try { beginTurn(before,"queue");clicked=true;send.click(); }
      finally { submittingQueuedPrompt = false; }
      restoreQueueEditorFocus(focusSnapshot);
      queueMicrotask(() => restoreQueueEditorFocus(focusSnapshot));
      setTimeout(() => restoreQueueEditorFocus(focusSnapshot), 60);
      if(!sameRoute(epoch)) return false;
      lastSentAt = Date.now();
      setTimeout(()=>{
        if (sameRoute(epoch) && state.activeQueueItemId===item.id && !isGenerating() && readTurn().id===before.id) {
          interrupt("");
        }
      },30000);
      return true;
    } catch (err) {
      // Never clear a user edit or a newly mounted editor.
      if(staged && !clicked && editor.isConnected && editor===getComposer() &&
          composerText(editor)===item.text.replace(/\r/g,"").trim()){
        try{setComposerText("",focusSnapshot,item.text.replace(/\r/g,"").trim());}catch{}
      }
      if (sameRoute(epoch) && state === expectedState && state.queue[0]===item) {
        state.queueBlocked = true;
        state.holdReason=String(err.message||"Queue send failed").slice(0,140);
        saveState();
        notify(`Queue stopped — ${chatLabel()}`, err.message || "Queue send failed", true);
      }
      return false;
    } finally {
      if (sameRoute(epoch) && state === expectedState) {
        restoreQueueEditorFocus(focusSnapshot);
        sending = false;
        render();
        reportStatus();
      }
    }
  }

  async function maybeRunQueue(grant=null) {
    if (!syncConversation()) return;
    if (conversationKey.startsWith("page:")) return;
    if (Date.now()<stableAfter || document.readyState!=="complete" || visibleIssue() || signal) return;
    if (sending || !state.queue.length || state.activeQueueItemId) return;
    // The same queue head must still be unsent. No retries on attachment,
    // upload, editing, navigation, interrupt or a failed Send.
    if(state.queueBlocked && (grant || !waitingForDraft() || generationState!=="idle" ||
       state.startedAt || !suggestionReady()))return;
    // If a paused item has been reordered, never re-send a prior click
    // behind another item without an explicit decision.
    if(state.queue[0].sentUnconfirmed){state.queueBlocked=true;saveState();return;}
    const current=readTurn();
    if (!(grant ? sameUnmapped(current,grant) : safeToStage(current)) || !getComposer()) return;
    if (Date.now() - lastSentAt < CFG.minSendGapMs) return;

    if(state.queueBlocked){
      // The normal fresh-turn check above also guards automatic recovery.
      // sendItem will re-check the editor before and after staging.
      draftWait=null;
      state.queueBlocked=false;
      state.holdReason="";
    }
    if (!batchActive) { batchActive = true; batchCompleted = 0; }

    // FIFO lock: always run the oldest pending item and keep its ID locked
    // until the corresponding assistant response is confirmed complete.
    const item = state.queue[0];
    state.activeQueueItemId = item.id;
    saveState();

    const epoch = routeEpoch;
    const ok = await sendItem(item,grant);
    if (!sameRoute(epoch)) return;
    if (!ok) {
      state.activeQueueItemId = null;
      saveState();
      return;
    }

    // Do NOT shift here. The active item stays at queue[0] while ChatGPT
    // is answering, preventing another queue item from jumping ahead.
    awaitingFinalResponse = state.queue.length === 1;
    saveState();
  }

  async function completeActiveQueueItem() {
    const activeId = state.activeQueueItemId;
    if (!activeId) return null;

    const index = state.queue.findIndex(item => item.id === activeId);
    if (index < 0) {
      state.activeQueueItemId = null;
      saveState();
      return null;
    }

    const [item] = state.queue.splice(index, 1);
    state.activeQueueItemId = null;
    batchCompleted++;
    awaitingFinalResponse = false;
    saveState();

    for (const img of item.images || []) {
      try { await dbDelete(img.id); } catch {}
    }

    return item;
  }

  async function onResponseFinished() {
    if (!syncConversation()) return;
    const epoch = routeEpoch;
    const ownerState = state, answer=lastFinal;
    const completedItem = await completeActiveQueueItem();
    if (!sameRoute(epoch) || state !== ownerState || generationState!=="idle" ||
        !answer || answer.signature!==lastFinal?.signature) return;

    if (completedItem) {
      if (!state.queue.length) {
        markDone();
        batchActive = false;
        const completedCount = batchCompleted;
        batchCompleted = 0;
        reportStatus();
        notify(
          `Queue complete — ${chatLabel()}`,
          `All ${completedCount} queued task${completedCount === 1 ? "" : "s"} completed · 0 remaining.`
        );
        return;
      }

      const remaining = state.queue.length;
      notify(
        `Queue progress — ${chatLabel()}`,
        `${batchCompleted} completed · ${remaining} queue${remaining === 1 ? "" : "s"} remaining · continuing.`
      );
      maybeRunQueue();
      return;
    }

    // A normal/manual ChatGPT response finished while pending queue items exist.
    // Nothing is dequeued because no queue item was locked to this response.
    if (state.queue.length) {
      const remaining = state.queue.length;
      notify(
        `Response finished — ${chatLabel()}`,
        `${remaining} queue${remaining === 1 ? "" : "s"} remaining · queue starting.`
      );
      maybeRunQueue();
      return;
    }

    markDone();
    reportStatus();
    notify(`ChatGPT finished — ${chatLabel()}`, "Response completed · no queue remaining.");
  }

  // Only a new, settled assistant turn can retire a FIFO item. A quiet gap is
  // not a completion signal. Keep the baseline in memory, never in sync storage.
  let liveTurn=false,lastFinal=null, baseline=null, phase="", confirmed="", lastReport="", unverifiedSince=0;
  // Work can lose its visible badge between tool calls. Remember this for the
  // conversation in this tab (including reloads). Never sync the flag or text.
  let reviewed="", reviewCandidate="", reviewSince=0;
  function forgetReview(){
    reviewed="";reviewCandidate="";reviewSince=0;
    if(panel)panel.querySelector("#cq-verify").hidden=true;
  }
  function rememberWork(){
    if(state.workSeen || !queueReady)return;
    state.workSeen=true;
    resetCandidate();
    persistState();
  }
  let observedUser=null,activeTranscript=null;
  // Keep turn identity in this tab only. A response may repeat verbatim.
  // Content is used for stability, never as the sequence number of a reply.
  function snapshot(t){
    return {id:t.id,userId:t.userId,signature:t.signature,replyText:t.replyText,
      control:t.control,controlCount:t.controlCount,transcriptRoot:t.transcriptRoot};
  }
  function observeCycle(t){
    if(!baseline)return;
    const first=state.queue[0];
    const submitted=baseline.source==="queue" && first && first.id===state.clicked &&
      first.id===state.activeQueueItemId && !state.queueBlocked;
    if(t.busy && t.direct){
      baseline.sawActivity=true;
      if(t.composerStopped){
        baseline.sawStop=true;
        const editor=submitted && getComposer();
        if(editor && !composerText(editor))baseline.acceptedStop=true;
      }
      return;
    }
    if(!baseline.control || !t.structural || !t.final || !t.grouped || !t.ready || t.busy ||
       t.transcriptRoot!==baseline.transcriptRoot || !t.control?.isConnected ||
       t.control===baseline.control || t.id===baseline.id)return;
    if(submitted && !t.echoMatched && !t.promptMissing)baseline.conflict=true;
    // Require the next complete action row. A redraw, a changed timer,
    // a Stop flicker, or two intervening turns cannot satisfy this.
    if(!t.previousControl?.isConnected)return;
    if(baseline.control.isConnected){
      if(t.previousControl!==baseline.control ||
         !(baseline.control.compareDocumentPosition(t.control)&4))return;
    }else if(t.controlCount!==baseline.controlCount+1 ||
             !t.predecessorMatches?.(baseline.replyText))return;
    t.appended=true;
    if(!baseline.sawStop)return;
    t.cycleCompleted=true;
    t.evidence+=" · Stop → Ready · New reply row";
    // Receipt of a queue click is a separate decision from completion.
    if(submitted && baseline.acceptedStop && t.promptMissing && !baseline.conflict &&
       first.text?.trim() && !first.images?.length)t.adjacentReceipt=true;
  }
  function readTurn(){
    const first=state.queue[0];
    const t=CQTurn.read(first && first.id===state.clicked ? first.text : "");
    observeCycle(t);
    observedUser=t.userNode;
    activeTranscript=t.transcriptRoot;
    if(transcript && activeTranscript && transcript!==activeTranscript)watchTranscript(activeTranscript);
    if(localGrant && (t.busy || !t.unmapped))localGrant.cancelled=true;
    // A local recovery is only possible while the exact verified turn stays
    // on screen. Never carry this evidence across reloads or real activity.
    if(baseline?.stopOnly && ((t.stopSignature||t.signature)!==baseline.signature ||
       (t.busy && !t.onlyComposerStop) || state.newWorkObserved))baseline.stopOnly=false;
    // Only a genuinely new user message after a verified completion can
    // retire the prior Work guard. Never drop it in a quiet tool gap.
    // Short replies can render between polls. If we missed the user-only
    // frame, require a new request, a new answer and its complete footer.
    const fastReply=t.role==="assistant" && t.footer && t.ready && t.id!==baseline?.id &&
      t.userId!==baseline?.userId && !t.work && !state.newWorkObserved;
    if(state.completedWorkUser && (t.role==="user" || fastReply || t.work) &&
       (t.userNode?.dataset?.messageId || t.userNode?.dataset?.turnId) && t.userId!==state.completedWorkUser &&
       conversationFromUrl()===conversationKey){
      state.workSeen=!!t.work || !!state.newWorkObserved;
      state.newWorkObserved=false;
      state.completedWorkUser=null;
      persistState();
    }
    if(t.work && conversationFromUrl()===conversationKey)rememberWork();
    if(t.busy || (!t.candidate && !t.manualCandidate && !(sending && t.identified && reviewed===t.signature)) ||
      (reviewed && reviewed!==t.signature) ||
      (reviewCandidate && reviewCandidate!==t.signature))forgetReview();
    return t;
  }
  function hasFinish(t){
    if(t.busy || !t.signature)return false;
    if((t.candidate || t.manualCandidate) && reviewed===t.signature)return true;
    return t.final && (!state.workSeen || t.terminal===true || t.workReply===true);
  }
  function reviewable(t){
    // A transient Stop can reappear over an already settled answer. It
    // cannot retire a click or release anything automatically. With no
    // outstanding click the user may explicitly confirm the idle chat.
    if(sameAnswer(t))return !!(firstUnsent() && !state.stopped && (t.identified || t.footerOnly) &&
      !t.busy && (t.manualCandidate || (t.candidate && getComposer()?.isConnected)));
    return !!((t.candidate || t.manualCandidate) && !hasFinish(t) &&
      !state.stopped && !sending && (state.queue.length || generationState==="working"));
  }
  function offerReview(t,now){
    if(!reviewable(t)){forgetReview();return;}
    if(reviewCandidate!==t.signature){
      reviewCandidate=t.signature;
      reviewSince=now;
    }
    if(now-reviewSince>=CFG.settleMs){
      phase="Check final answer";
      signal="attention";
    }
  }
  // The ordinary Run Next command, including panel messages, cannot authorize
  // an ambiguous answer. A deliberate local click applies to this answer only.
  function verifyAnswer(event){
    if(!event?.isTrusted || document.hidden || !syncConversation() || visibleIssue())return;
    const epoch=routeEpoch, current=readTurn(), id=state.queue[0]?.id;
    if(!reviewable(current) || reviewCandidate!==current.signature ||
       Date.now()-reviewSince<CFG.settleMs)return;
    const paused=state.queueBlocked;
    if(paused && id && (state.clicked===id || state.queue[0].sentUnconfirmed)){
      if(statusEl)statusEl.textContent="Already clicked Send. Check the first item and remove it if it was sent.";
      return;
    }
    const warning=id?(paused?" This will resume the paused queue. Verify that the first prompt has not already been sent.":" Confirming can send the next queued prompt automatically. Check that it is not already in the chat."):"";
    if(!confirm("Has this task fully finished? Check the final answer and all tool steps."+warning))return;
    if(!sameRoute(epoch) || document.hidden || visibleIssue() || state.queueBlocked!==paused || state.queue[0]?.id!==id)return;
    const next=readTurn();
    if(!reviewable(next) || current.signature!==next.signature || next.signature!==reviewCandidate)return;
    forgetReview();
    if(sameAnswer(next)){
      baseline=null;state.priorId=null;state.priorUserId=null;
      generationState="idle";state.startedAt=0;
      persistState();
    }
    reviewed=next.signature;
    if(paused && id){state.queueBlocked=false;persistState();}
    signal="";
    resetCandidate();
    updateGenerationState();
    render();
  }
  function resetCandidate(){
    if(verifyTimer!=null){clearTimeout(verifyTimer);verifyTimer=null;}
    generationEndedAt=0;
    completionSignature="";
    confirmed="";
  }
  function clockStart(){
    state.startedAt ||= Date.now();
    persistState();
  }
  function restoreBaseline(){
    return state.priorId ? {id:state.priorId,userId:state.priorUserId,source:state.startSource} : null;
  }
  function firstUnsent(){
    const first=state.queue[0];
    return !!(first && !sending && !state.activeQueueItemId &&
      !first.sentUnconfirmed && state.clicked!==first.id);
  }
  // Only for a new Add in an empty queue. A lone Stop can flicker on a
  // previously verified reply. Require the same content, IDs and complete
  // toolbar back, then reverify from scratch. Never unlock pending sends.
  function reconcileBeforeEnqueue(){
    if(!baseline?.stopOnly || !lastFinal || state.queue.length || state.queueBlocked ||
       state.activeQueueItemId || sending || state.stopped || visibleIssue())return;
    const t=readTurn();
    if(!baseline.stopOnly || !(t.identified || (t.structural && t.footerOnly && t.grouped)) ||
       !t.footer || !t.ready || !hasFinish(t) ||
       t.id!==lastFinal.id || t.userId!==lastFinal.userId || t.signature!==lastFinal.signature ||
       !getComposer() || composerText(getComposer()) || attachmentCount())return;
    forgetReview();resetCandidate();
    state.startedAt=0;state.priorId=null;state.priorUserId=null;baseline=null;
    generationState="idle";phase="";signal="";unverifiedSince=0;
  }
  function beginTurn(previous,source){
    liveTurn=true;
    visibleReply=false;
    forgetReview();
    state.finishedReply=null;
    state.priorUserId=previous?.userId||null;
    state.priorId=previous?.id||null;
    state.startSource=source;
    baseline=previous ? {...snapshot(previous),source} : null;
    resetCandidate();
    unverifiedSince=0;
    signal="";
    state.doneUnread=false;
    state.stopped=false;
    generationState="working";
    schedulePoll();
    phase="";
    clockStart();
    renderBrowserTabTitle();
    renderStatusFavicon();
    reportStatus();
  }
  function sameAnswer(turn){
    // A known different message always vetoes progression. The fallback
    // only applies when the user bubble disappeared after a verified click.
    const item=state.queue[0];
    if(item && (item.needsRequestMatch || turn.structural) && item.id===state.clicked){
      if(turn.adjacentReceipt)return false;
      const normalize=CQTurn.normalizePrompt || (s=>(s||"").trim().replace(/\s+/g," "));
      const sent=normalize(item.text);
      const body=turn.userNode?.querySelector?.('[data-message-content],.whitespace-pre-wrap,[data-testid="user-message"]') || turn.userNode;
      if(!sent || !turn.identified || (turn.structural ? !turn.echoMatched :
         normalize(body?.textContent)!==sent && !CQTurn.matchesPrompt?.(body,sent)))return true;
      // An explicitly repeated prompt can receive the exact same reply.
      // Only distinct, consecutive control groups prove a second turn.
      if(turn.echoMatched && turn.appended && turn.userId!==baseline.userId)return false;
    }
    if(!baseline)return false;
    if(turn.cycleCompleted && !state.activeQueueItemId && !item?.sentUnconfirmed)return false;
    if(turn.id===baseline.id || (baseline.signature && turn.signature===baseline.signature))return true;
    // A verified answer-only snapshot can clear an unreadable old
    // baseline, never an in-flight or potentially duplicated queued send.
    if(turn.footerOnly && turn.final && !turn.busy && !state.activeQueueItemId &&
       (!state.queue.length || firstUnsent())){
      const unreadable=!baseline.userId && /^0:(?:undefined)?$/.test(baseline.id||"");
      const newReply=baseline.sawActivity && baseline.signature && turn.structural &&
        (!baseline.replyText || baseline.replyText!==turn.replyText) &&
        baseline.id && turn.id!==baseline.id && turn.signature!==baseline.signature;
      if(unreadable || newReply)return false;
    }
    // A late manual event can see the new user bubble before its own reply.
    if(baseline.source==="manual-user" &&
       !state.activeQueueItemId && !state.queue[0]?.sentUnconfirmed &&
       (!state.queue.length || firstUnsent()) && turn.role==="assistant" &&
       turn.identified && turn.userId && turn.userId===baseline.userId &&
       turn.footer && turn.ready && turn.final && !turn.busy)return false;
    if((turn.workReply || (state.activeQueueItemId && state.clicked===state.activeQueueItemId) ||
       (state.queueBlocked && state.queue[0]?.sentUnconfirmed && baseline.userId)) &&
       (!turn.userId || turn.userId===baseline.userId))return true;
    return false;
  }
  function safeToStage(turn){
    if(turn.busy || state.stopped || state.startedAt || generationState==="working")return false;
    if(turn.blank)return conversationKey==="new-chat";
    return hasFinish(turn) && turn.signature===confirmed;
  }
  function interrupt(reason){
    draftWait=null;
    liveTurn=false;
    visibleReply=false;
    forgetReview();
    resetCandidate();
    baseline=null;
    phase="";
    generationState="idle";
    state.priorId=null;
    state.startedAt=0;
    state.doneUnread=false;
    state.finishedReply=null;
    state.stopped=reason==="stopped";
    signal=reason;
    if(state.queue.length)state.queueBlocked=true;
    state.activeQueueItemId=null;
    saveState();
  }
  function updateGenerationState(){
    if(!syncConversation())return;
    try{inspectGeneration();}
    finally{schedulePoll();}
  }
  function inspectGeneration(){
    const t=readTurn(), now=Date.now(), issue=visibleIssue();
    statusReason=issue || t.reason || "";
    traceWait(t,issue);
    visibleReply=!!(t.replyVisible && !issue && !sending && !state.stopped && !hasFinish(t) &&
      (t.busy || generationState==="working" || state.workSeen));
    if(panel)showEvidence();
    if(issue){
      if(signal!==issue || (state.queue.length && !state.queueBlocked))interrupt(issue);
      return;
    }
    if(state.stopped){
      if(state.queue.length && !state.queueBlocked)interrupt("stopped");
      return;
    }
    if(signal && (signal!=="attention" || (state.queueBlocked && !reviewCandidate))){signal="";reportStatus();}
    if(phase==="Check activity" && !t.busy && signal==="attention")signal="";
    if(t.busy && (visibleReply || t.direct===false)){
      // A weak signal must not record an already delivered answer as the
      // baseline of a new request. That would lock out the same answer forever.
      resetCandidate();
      unverifiedSince=0;
      phase="Check activity";
      signal=state.queue.length?"attention":"";
      reportIfChanged();
      return;
    }
    if(t.busy){
      // A restored timer is not a live event. Re-arm sound only after
      // seeing the actual generation still running in this document.
      if(t.direct && !t.onlyComposerStop)liveTurn=true;
      if(generationState!=="working"){
        const flicker=t.onlyComposerStop && !state.queue.length && !state.queueBlocked &&
          lastFinal && confirmed===lastFinal.signature && (t.stopSignature||t.signature)===confirmed;
        beginTurn(lastFinal,"observed");
        // The first busy observation happens before beginTurn installs
        // its baseline. It may be the only Stop before a complete reply.
        observeCycle(t);
        if(flicker)baseline.stopOnly=true;
      }
      resetCandidate();
      unverifiedSince=0;
      phase=t.phase;
      signal="";
      reportIfChanged();
      return;
    }
    if(sending)return;
    const working=generationState==="working";
    const final=hasFinish(t);
    const held=final && sameAnswer(t);
    const unresolved=held && working && t.cycleCompleted && state.activeQueueItemId;
    if(!final || (held && !unresolved)){
      resetCandidate();
      if(!working && !state.queue.length){phase="";signal="";unverifiedSince=0;}
      if(working || (state.queue.length && !state.queueBlocked && conversationKey!=="new-chat")){
        unverifiedSince ||= now;
        phase="Waiting for final";
        if(now-unverifiedSince>=30000 && !state.queueBlocked){
          // Missing or ambiguous UI is a hold, never permission to send.
          signal="attention";
        }
      }
      offerReview(t,now);
      reportIfChanged();
      return;
    }
    unverifiedSince=0;
    if(reviewCandidate)forgetReview();
    if(signal==="attention")signal="";
    if(t.signature!==completionSignature || !generationEndedAt){
      confirmed="";
      generationEndedAt=now;
      completionSignature=t.signature;
      // Background polling can be throttled. Schedule a fresh, full read
      // for this route only. The timer itself never certifies a reply.
      if(verifyTimer!=null)clearTimeout(verifyTimer);
      const epoch=routeEpoch;
      verifyTimer=setTimeout(()=>{
        verifyTimer=null;
        if(chrome.runtime?.id && sameRoute(epoch) && !confirmed)updateGenerationState();
      },CFG.settleMs);
    }
    if(now-generationEndedAt<CFG.settleMs){
      if(working || state.queue.length)phase="Verifying";
      reportIfChanged();
      return;
    }
    lastFinal=snapshot(t);
    confirmed=t.signature;
    if(state.finishedReply && (state.finishedReply.id!==t.id || state.finishedReply.userId!==t.userId)){
      state.finishedReply=null;state.doneUnread=false;persistState();
    }
    if(state.workSeen && t.userId && state.completedWorkUser!==t.userId){
      state.completedWorkUser=t.userId;
      state.newWorkObserved=false;
      persistState();
    }
    phase="";
    if(!working){
      // On attach, navigation or a very fast reply we may never see Stop.
      // Recover a verified result quietly. No fake notification, unread
      // badge, queue acknowledgement or new completion timestamp.
      if(!state.finishedReply && !state.activeQueueItemId && ((t.identified && t.userId) || t.footerOnly) &&
         t.id && t.final && conversationKey.startsWith("conversation:")){
        state.finishedReply={id:t.id,userId:t.userId};
        state.doneUnread=false;
        persistState();
      }
      reportIfChanged();
      if(state.queue.length && (!state.queueBlocked || waitingForDraft()))maybeRunQueue();
      return;
    }
    generationState="idle";
    if(unresolved){
      // Finished response, uncertain attribution. Keep the sent item for
      // review. Never send the next one, or replay the first, on this path.
      state.queueBlocked=true;
      state.holdReason="Reply finished. Check the sent item before continuing.";
    }
    if(liveTurn)void playTaskSound();
    liveTurn=false;
    state.priorId=null;
    state.startedAt=0;
    baseline=null;
    persistState();
    if(state.queueBlocked || (state.activeQueueItemId && state.clicked!==state.activeQueueItemId)){
      state.activeQueueItemId=null;
      state.queueBlocked=!!state.queue.length;
      // We can confirm the response without knowing whether the first
      // recovered queue entry caused it. Do not dequeue or retry that entry.
      markDone();
      saveState();
      if(waitingForDraft())maybeRunQueue();
    }else onResponseFinished();
    renderBrowserTabTitle();
    renderStatusFavicon();
    reportStatus();
  }
  function reportIfChanged(){
    if(lastReport!==statusKey()) {
      reportStatus();
      if(generationState==="working" || visibleReply || phase==="Check activity"){
        renderBrowserTabTitle();
        renderStatusFavicon();
      }
      if(panel)render();
    }
  }
  function manualStart(source="manual"){
    if(!queueReady || submittingQueuedPrompt || !syncConversation())return;
    if(state.activeQueueItemId || sending)interrupt("attention");
    // A user may have sent a stalled queue entry by hand. Never send that
    // text again automatically or delete its attachment on this evidence.
    const text=state.queue[0]?.text?.trim();
    if(source==="manual" && text && firstUnsent() && composerText(getComposer())===text){
      draftWait=null;
      state.queueBlocked=true;
      state.holdReason="The message you sent matches the first item. Remove it if already sent.";
    }
    const previous=readTurn();
    if(!previous.busy || previous.direct===false)state.startedAt=0;
    beginTurn(previous,source==="manual" && previous.role==="user" ? "manual-user" : source);
    if(previous.busy)observeCycle(previous);
  }
  document.addEventListener("click",e=>{
    if(!queueReady || submittingQueuedPrompt || !e.isTrusted)return;
    const b=e.target?.closest?.("button");
    if(!b || isQueueUiElement(b))return;
    if(CQTurn.stop(b) && !CQTurn.outsideChat(b))interrupt("stopped");
    else if(b===getSendButton())manualStart();
    else if(/^(retry|regenerate)/.test(b.dataset.testid||""))manualStart("regenerate");
  },true);
  document.addEventListener("submit",e=>{
    if(e.isTrusted && !submittingQueuedPrompt && e.target.contains(getComposer()) && generationState!=="working")manualStart();
  },true);
  document.addEventListener("keydown",e=>{
    if(e.isTrusted && e.key==="Enter" && !e.shiftKey && !e.isComposing &&
       getComposer()?.contains(e.target) && getSendButton())manualStart();
  },true);
  document.addEventListener("input",e=>{
    if(queueReady && !sending && getComposer()?.contains(e.target))reportIfChanged();
  },true);

  // Catch short interruptions even if the fallback interval misses them.
  let transcriptObserver,transcript,transcriptCheck=false;
  function watchTranscript(main=CQTurn.transcript?.() || document.querySelector("main")){
    if(!main || transcript===main)return;
    transcriptObserver?.disconnect();
    transcript=main;
    transcriptObserver=new MutationObserver(records=>{
      if(!chrome.runtime?.id || !queueReady || conversationFromUrl()!==conversationKey)return;
      // Updating a clock on a previous request cannot restart verification.
      // Keep observing changes in this request, including earlier tool steps.
      if(observedUser?.isConnected){
        records=records.filter(r=>{
          const target=r.target.nodeType===1?r.target:r.target.parentElement;
          return !CQTurn.beforeRequest(target,observedUser);
        });
        if(!records.length)return;
      }
      // Capture short-lived work indicators even between fallback checks.
      if((!state.workSeen || (state.completedWorkUser && !state.newWorkObserved)) && records.some(r=>[...r.addedNodes,...r.removedNodes].some(n=>
        n.nodeType===1 && (n.matches?.('[data-testid="agent-progress"],[data-testid="tool-progress"],[data-testid="work-summary"]') ||
        (n.matches?.('summary,button,[role="status"]') && /^worked\b/i.test(n.textContent.trim())))))){
        if(state.completedWorkUser){state.newWorkObserved=true;persistState();}
        rememberWork();
      }
      // Timers, copy tooltips and relative dates are not new generations.
      // Invalidate immediately for a brief live marker (even between reads).
      // All other edits are checked by the full turn signature on every
      // verification and again before staging and clicking Send.
      const activity='[data-is-streaming="true"],[data-streaming="true"],[data-message-streaming="true"],.result-streaming,[aria-busy="true"],[data-testid="agent-progress"],[data-testid="tool-progress"],[data-testid="streaming-indicator"],[data-testid="thinking-indicator"],[data-testid="working-indicator"],[data-testid="stop-button"]';
      const change='[data-message-author-role],[data-turn],[data-testid="copy-turn-action-button"],[data-testid="turn-actions"],[data-testid="response-actions"]';
      let check=false;
      for(const r of records){
        const el=r.target.nodeType===1?r.target:r.target.parentElement;
        if(el?.closest("form,#cq-extension-panel,[contenteditable=true]"))continue;
        const nodes=[...r.addedNodes,...r.removedNodes].filter(n=>n.nodeType===1);
        if(r.type==="attributes" && r.oldValue===el?.getAttribute(r.attributeName))continue;
        if(r.type==="attributes" || nodes.some(n=>n.matches(activity) || n.querySelector(activity))){
          if(baseline)baseline.stopOnly=false;
          if(localGrant)localGrant.cancelled=true;
          resetCandidate();forgetReview();check=true;break;
        }
        if(nodes.some(n=>n.matches(change) || n.querySelector(change)))check=true;
      }
      if(check && !sending && !transcriptCheck){
        transcriptCheck=true;
        setTimeout(()=>{
          transcriptCheck=false;
          if(chrome.runtime?.id && !sending && queueReady && conversationFromUrl()===conversationKey)updateGenerationState();
        },100);
      }
    });
    transcriptObserver.observe(main,{subtree:true,childList:true,attributes:true,attributeOldValue:true,
      attributeFilter:["data-streaming","data-is-streaming","data-message-streaming","aria-busy",
        "data-turn-status","data-turn-end","data-turn-complete","data-message-channel","data-work-mode","data-mode"]});
  }
  function attachComposerObserver() {
    watchTranscript();
    composerObserver?.disconnect();
    observedComposer=getComposer();
    const composer = getComposer(); if (!composer) return;
    const root = composer.closest("form") || composer.parentElement?.parentElement?.parentElement || composer.parentElement; if (!root) return;
    composerObserver = new MutationObserver(records => {
      if(!chrome.runtime?.id || !queueReady)return;
      // Catch Stop being faded or scaled away, but skip unrelated editor
      // class/style mutations (caret, selection, scrolling).
      // A read-only hint can be decorated in place without adding a node.
      // Wake the queue only when this exact item is waiting on the editor.
      if(!waitingForDraft() && records.every(r=>["class","style","contenteditable","data-suggestion","data-ghost-text","data-placeholder"].includes(r.attributeName) &&
        !r.target.matches("button") && !r.target.querySelector("button")))return;
      updateGenerationState();
      if (generationState === "idle" && state.queue.length) maybeRunQueue();
    });
    composerObserver.observe(root, { subtree:true, childList:true, attributes:true, attributeFilter:["disabled","aria-disabled","aria-label","aria-hidden","hidden","class","style","data-testid","data-streaming","data-is-streaming","contenteditable","data-suggestion","data-ghost-text","data-placeholder"] });
  }

  // A single fallback per tab. DOM events still run immediately. Frequent
  // events at the same cadence must never keep pushing the deadline out.
  function schedulePoll(){
    if(!queueReady || !chrome.runtime?.id)return;
    const active=generationState==="working" || sending || state.activeQueueItemId ||
      (state.queue.length && !state.queueBlocked);
    const next=active?CFG.fallbackCheckMs:CFG.idleCheckMs;
    if(pollTimer!==null && pollMs===next)return;
    if(pollTimer!==null)clearTimeout(pollTimer);
    pollMs=next;
    pollTimer=setTimeout(pollChat,next);
  }
  function pollChat(){
    pollTimer=null;
    if(!chrome.runtime?.id){
      clearInterval(headerTimer);
      clearInterval(faviconAnimationTimer);
      titleObserver?.disconnect();
      composerObserver?.disconnect();
      transcriptObserver?.disconnect();
      return;
    }
    if (!syncConversation()) return;
    updateGenerationState();
    if (generationState === "idle" && state.queue.length) maybeRunQueue();
    if (document.title !== lastKnownTitle) {
      lastKnownTitle = document.title;
      const stripped = stripQueueTitle(document.title);
      if (stripped && stripped !== "Untitled chat" && stripped !== nativeChatTitle) nativeChatTitle = stripped;
      renderBrowserTabTitle();
      renderStatusFavicon();
      reportStatus();
    }
    if(!projectCache && location.pathname.startsWith("/g/") && (projectCache=projectLabel()))reportStatus();
    if (!composerObserver || observedComposer!==getComposer() || !transcript?.isConnected) attachComposerObserver();
  }

  function buttonCss(primary=false) {
    return `appearance:none!important;border:1px solid ${primary?"#707070":"#444"}!important;background:${primary?"#444":"#242424"}!important;color:#f5f5f5!important;padding:7px 11px!important;border-radius:8px!important;cursor:pointer!important;font:inherit!important;`;
  }

  chrome.storage?.onChanged?.addListener((changes,area)=>{
    if(area==="sync" && changes.cqGlobalSettings)applyGlobalSettings(changes.cqGlobalSettings.newValue||{});
  });
  function makeToggle(key,label) {
    const row = document.createElement("button"); row.type="button"; row.dataset.setting=key;
    Object.assign(row.style,{width:"100%",display:"flex",alignItems:"center",justifyContent:"space-between",gap:"12px",border:"none",background:"transparent",color:"#f2f2f2",padding:"7px 5px",borderRadius:"7px",cursor:"pointer",font:"inherit"});
    const txt=document.createElement("span"); txt.textContent=label;
    const sw=document.createElement("span"); sw.className="cq-switch"; Object.assign(sw.style,{position:"relative",width:"38px",height:"22px",borderRadius:"999px",flex:"0 0 auto"});
    const knob=document.createElement("span"); knob.className="cq-knob"; Object.assign(knob.style,{position:"absolute",top:"3px",width:"16px",height:"16px",borderRadius:"50%",background:"#fff",transition:"left .15s ease"});
    sw.appendChild(knob); row.append(txt,sw); row.onclick=()=>{settings[key]=!settings[key];saveSettings();if(["notifyWhenFinished","notifyOnlyWhenInactive","playSound"].includes(key))chrome.runtime.sendMessage({type:"CQ_SET_GLOBAL_SETTINGS",settings:{[key]:settings[key]}});}; return row;
  }
  function renderSettings() {
    if (!panel) return;
    panel.querySelectorAll("[data-setting]").forEach(row=>{const on=!!settings[row.dataset.setting],sw=row.querySelector(".cq-switch"),knob=row.querySelector(".cq-knob");sw.style.background=on?"#10a37f":"#333";sw.style.border=`1px solid ${on?"#10a37f":"#555"}`;knob.style.left=on?"19px":"3px";});
  }

  function queueNote(){
    if(sending)return "Sending…";
    if(!state.queue.length)return "";
    if(visibleIssue())return "Check ChatGPT for an error, retry or approval.";
    if(state.queueBlocked && (state.clicked===state.queue[0].id || state.queue[0].sentUnconfirmed))
      return "Send was clicked. Check the first item and remove it if already sent.";
    if(state.stopped)return "Stopped · check the first prompt before resuming.";
    if(statusReason==="Composer Stop" && generationState==="working" && !state.queueBlocked)
      return "ChatGPT shows Stop. Waiting for the final reply.";
    if(phase==="Check activity")return "Waiting for ChatGPT · "+statusReason;
    if(!getComposer())return "Open this chat so the message box can load.";
    if(missingRequest && firstUnsent()){
      if(state.holdReason && state.queueBlocked)return state.holdReason+" Check the chat before choosing Send one…";
      if(composerText(getComposer()))return "Not sent. There is text in the ChatGPT message box.";
      if(attachmentCount())return "Not sent. Check the attachment in the ChatGPT message box.";
      return "Can’t read this chat. If the last reply is complete, choose Send one…";
    }
    if(phase==="Check final answer")return state.queueBlocked?"Check the first item and confirm the reply is complete.":
      firstUnsent()?"Not sent yet. If the reply is complete, choose Confirm finished.":"If the reply is complete, choose Confirm finished.";
    if(reviewCandidate)return "Checking the latest answer…";
    if(state.queueBlocked && state.holdReason===draftReason){
      if(generationState==="working")return "Waiting for the latest reply before checking the message box.";
      if(attachmentCount())return "Check the attachment in the message box before resuming.";
      if(composerText(getComposer()))return "Draft detected. Check your text before resuming.";
      if(waitingForDraft() && suggestionReady())return "Suggestion only · Rechecking the last reply before sending.";
      return "Message box clear. Check the first item, then choose Resume.";
    }
    if(state.queueBlocked)return (state.holdReason||"Check the first prompt.")+" Then choose Resume.";
    if(phase==="Verifying")return "Checking the latest answer…";
    if(phase==="Waiting for final"){
      if(waitTrace.at(-1)==="Still previous answer")return firstUnsent()
        ? "Not sent yet. Check the latest reply and message box under Why this status?"
        : "Send clicked. Waiting for that prompt’s reply.";
      if(signal==="attention")return "Final reply not detected. See Why this status? below.";
      return "Waiting for the latest reply to finish.";
    }
    if(generationState==="working")return "Waiting for ChatGPT to finish…";
    return "Waiting to send";
  }
  function resumeQueue(){
    if(!syncConversation() || !state.queue.length)return false;
    if(state.activeQueueItemId || sending || isGenerating() || generationState==="working" || visibleIssue())return false;
    if(missingRequest && !state.stopped)return false;
    // Resume does not authorize an unverified reply. Let the panel show
    // confirmation after the current candidate has settled.
    if(reviewCandidate)return false;
    const epoch=routeEpoch,id=state.queue[0].id;
    if(state.clicked===id || state.queue[0].sentUnconfirmed){
      if(!confirm("Send was already clicked for this item. Send the same prompt again? Cancel if it is in the chat."))return false;
    }else if(state.stopped || signal==="attention" || state.queueBlocked){
      if(!confirm("Resume this queue? Check the first item was not sent already. Remove it if it was."))return false;
    }
    if(!sameRoute(epoch) || state.queue[0]?.id!==id || sending || state.activeQueueItemId || isGenerating() || visibleIssue())return false;
    if(state.stopped || signal==="attention"){
      state.stopped=false;signal="";state.priorId=null;state.startedAt=0;generationState="idle";baseline=null;resetCandidate();
    }
    delete state.queue[0].sentUnconfirmed;
    if(state.clicked===id)state.clicked=null;
    draftWait=null;
    state.holdReason="";state.queueBlocked=false;saveState();
    maybeRunQueue();
    return !!state.activeQueueItemId;
  }
  async function sendOneAfterCheck(event){
    if(!event?.isTrusted || document.hidden || localGrant || !syncConversation())return;
    const epoch=routeEpoch,item=state.queue[0],editor=getComposer(),initial=readTurn();
    const available=()=>sameRoute(epoch) && !document.hidden && firstUnsent() && state.queue[0]===item &&
      conversationKey.startsWith("conversation:") && !state.stopped && !visibleIssue() &&
      editor?.isConnected && editor===getComposer() && !composerText(editor) && !attachmentCount() &&
      document.readyState==="complete" && Date.now()>=stableAfter && Date.now()-lastSentAt>=CFG.minSendGapMs;
    if(!available() || !initial.unmapped || initial.busy || !initial.ready){
      if(statusEl)statusEl.textContent=initial.busy?"ChatGPT is still working.":!initial.ready?
        "Waiting for the composer’s voice or Send button.":queueNote();
      return;
    }
    if(!confirm("Queue could not read this chat. Check that all work is finished and the first prompt has not been sent. Send just that prompt now?"))return;
    const next=readTurn();
    if(!available() || !next.unmapped || next.busy || !next.ready ||
       next.signature!==initial.signature || next.root!==initial.root)return;
    const grant={epoch,item,editor,signature:next.signature,root:next.root};
    localGrant=grant;
    forgetReview();resetCandidate();baseline=null;state.priorId=null;state.priorUserId=null;
    generationState="idle";state.startedAt=0;state.queueBlocked=false;state.holdReason="";
    phase="";signal="";unverifiedSince=0;
    try{await maybeRunQueue(grant);}
    finally{
      if(localGrant===grant)localGrant=null;
      if(sameRoute(epoch) && state.queue[0]===item && !state.activeQueueItemId){
        state.queueBlocked=true;saveState();
      }
    }
  }
  function runFromPanel(e){
    if(!syncConversation())return;
    updateGenerationState();
    if(missingRequest && firstUnsent() && !state.stopped)return sendOneAfterCheck(e);
    if(reviewCandidate && signal==="attention")return verifyAnswer(e);
    if(!resumeQueue() && statusEl)statusEl.textContent=queueNote()||"Add a prompt first.";
  }
  function newChatQueue(){
    if(!queueReady || !conversationKey.startsWith("conversation:"))return null;
    for(let i=0;i<sessionStorage.length;i++){
      const key=sessionStorage.key(i);
      if(!key?.startsWith(scopedStateKey("pending:")))continue;
      try {
        const saved=JSON.parse(sessionStorage.getItem(key));
        if(saved?.queue?.length>1)return {...saved,key};
      }catch{}
    }
    return null;
  }
  function createPanel() {
    if (panel) return;
    panel=document.createElement("div"); panel.id="cq-extension-panel";
    Object.assign(panel.style,{position:"fixed",top:"54px",right:"18px",width:"390px",maxWidth:"calc(100vw - 28px)",maxHeight:"calc(100vh - 72px)",overflowY:"auto",zIndex:"2147483647",background:"#171717",color:"#f5f5f5",border:"1px solid #3f3f3f",borderRadius:"14px",boxShadow:"0 14px 45px rgba(0,0,0,.45)",padding:"14px",fontFamily:'-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',fontSize:"14px",display:"none"});
    panel.innerHTML=`
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px"><strong>Prompt Queue</strong><button id="cq-close" style="${buttonCss()}">×</button></div>
      <button type="button" id="cq-show-overlay" style="${buttonCss(true)};margin-bottom:10px">Show overlay</button> <small role="status" id="cq-overlay-note"></small>
      <textarea id="cq-input" placeholder="Prompt to queue..." style="box-sizing:border-box!important;width:100%!important;height:88px!important;resize:vertical!important;background:#242424!important;color:#f5f5f5!important;border:1px solid #454545!important;border-radius:10px!important;padding:10px!important;outline:none!important;font:inherit!important;"></textarea>
      <div id="cq-drop" style="margin-top:9px;border:1px dashed #555;border-radius:9px;padding:12px;text-align:center;cursor:pointer;color:#aaa;background:#202020">Add / paste / drop images</div>
      <input id="cq-file" type="file" accept="image/*" multiple style="display:none!important">
      <div id="cq-draft" style="display:flex;flex-wrap:wrap;gap:7px;margin-top:8px"></div>
      <div style="display:flex;flex-wrap:wrap;gap:7px;margin-top:10px"><button id="cq-add" style="${buttonCss(true)}">Add</button><button id="cq-clear" style="${buttonCss()}">Clear</button><button id="cq-run" style="${buttonCss()}">Run Next</button></div>
      <button hidden id="cq-verify" style="${buttonCss(true)};margin-top:8px">Confirm finished…</button>
      <div id="cq-status" style="margin-top:11px;color:#aaa;font-size:12px"></div>
      <details style="margin-top:5px;color:#bbb;font-size:12px"><summary style="cursor:pointer">Why this status?</summary><div id="cq-evidence" style="margin-top:4px;white-space:pre-line;line-height:1.5"></div></details>
      <button id="cq-recover" style="${buttonCss()};display:none">Review remaining new-chat queue</button>
      <button id="cq-restore-legacy" style="${buttonCss()};display:none;margin-top:7px">Recover old queue (manual)</button>
      <div id="cq-list" style="margin-top:9px;max-height:220px;overflow:auto"></div>
      <div style="margin-top:13px;padding-top:12px;border-top:1px solid #333"><div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px"><strong>Notifications</strong><button id="cq-test" style="${buttonCss()}">Test</button></div><div id="cq-settings"></div></div>`;
    document.body.appendChild(panel);
    input=panel.querySelector("#cq-input"); listEl=panel.querySelector("#cq-list"); statusEl=panel.querySelector("#cq-status"); draftEl=panel.querySelector("#cq-draft"); filePicker=panel.querySelector("#cq-file");
    panel.querySelector("#cq-settings").append(makeToggle("notifyWhenFinished","Notify when finished"),makeToggle("notifyOnlyWhenInactive","Only when tab isn't active"),makeToggle("showStatusInTab","Show status in tab title"),makeToggle("showStatusFavicon","Show status favicon"),makeToggle("playSound","Play short sound"));
    panel.querySelector("#cq-close").onclick=hidePanel;
    const restore=panel.querySelector("#cq-show-overlay");
    restore.onclick=async e=>{
      if(!e.isTrusted || restore.disabled)return;
      const note=panel.querySelector("#cq-overlay-note");
      restore.disabled=true;note.textContent="";
      try{
        const reply=await chrome.runtime.sendMessage({type:"CQ_RESTORE_OVERLAY"});
        if(reply?.ok && reply.visible)hidePanel();
        else note.textContent=reply?.error||"Try Show overlay from the toolbar.";
      }catch{note.textContent="Try Show overlay from the toolbar.";}
      finally{restore.disabled=false;}
    };
    panel.querySelector("#cq-verify").onclick=verifyAnswer;
    panel.querySelector("#cq-add").onclick=addDraftToQueue;
    panel.querySelector("#cq-clear").onclick=clearQueue;
    panel.querySelector("#cq-run").onclick=runFromPanel;
    panel.querySelector("#cq-recover").onclick=()=>{
      const epoch=routeEpoch;
      if(!syncConversation() || epoch!==routeEpoch || state.queue.length || sending)return;
      const saved=newChatQueue();
      if(!saved || !confirm("Check first prompt was sent here: "+saved.queue[0].text.slice(0,120)+"\nRestore remaining "+(saved.queue.length-1)+" items PAUSED to "+chatLabel()+" ("+location.pathname+")?"))return;
      if(!sameRoute(epoch))return;
      state.queue=saved.queue.slice(1);
      state.queueBlocked=true;
      persistState();
      sessionStorage.removeItem(saved.key);
      for(const img of saved.queue[0].images||[])dbDelete(img.id).catch(()=>{});
      saveState();
    };
    panel.querySelector("#cq-restore-legacy").onclick=restoreLegacyQueue;
    panel.querySelector("#cq-test").textContent="Test sound";
    panel.querySelector("#cq-test").onclick=async()=>{
      const result=await chrome.runtime.sendMessage({type:"CQ_TEST_SOUND"}).catch(()=>null);
      statusEl.textContent=result?.ok?(settings.playSound===false?"Test played · Automatic sound off":"Test sound played"):result?.error||"Cannot play sound.";
    };
    const drop=panel.querySelector("#cq-drop"); drop.onclick=()=>filePicker.click();
    filePicker.onchange=async e=>{await addFiles(e.target.files);filePicker.value="";};
    drop.ondragover=e=>e.preventDefault(); drop.ondrop=async e=>{e.preventDefault();await addFiles(e.dataTransfer.files);};
    panel.addEventListener("paste",async e=>{const imgs=[...e.clipboardData.files].filter(f=>f.type.startsWith("image/"));if(!imgs.length)return;e.preventDefault();await addFiles(imgs);});
    input.addEventListener("keydown",e=>{if(e.key==="Enter"&&(e.metaKey||e.ctrlKey)){e.preventDefault();addDraftToQueue();}});
    renderSettings(); render();
  }

  async function addFiles(files) {
    if (!syncConversation()) return;
    const epoch = routeEpoch;
    const imgs=[...files].filter(f=>f.type.startsWith("image/")), room=CFG.maxImagesPerItem-draftImages.length;
    for(const f of imgs.slice(0,room)){
      if(f.size>CFG.maxImageSizeMB*1024*1024){alert(`${f.name} is larger than ${CFG.maxImageSizeMB} MB.`);continue;}
      const id=makeId("img"), rec={id,name:f.name||`image-${Date.now()}.png`,type:f.type||"image/png",size:f.size,blob:f};
      await dbPut(rec);
      if (!sameRoute(epoch)) {await dbDelete(id);return;}
      draftImages.push({id:rec.id,name:rec.name,type:rec.type,size:rec.size});
    }
    if (sameRoute(epoch)) renderDraft();
  }
  async function renderDraft(){
    if(!draftEl)return;draftEl.innerHTML="";
    for(const meta of draftImages){
      const rec=await dbGet(meta.id);if(!rec)continue;const url=URL.createObjectURL(rec.blob),box=document.createElement("div");Object.assign(box.style,{width:"64px",height:"64px",position:"relative",borderRadius:"8px",overflow:"hidden",border:"1px solid #444"});
      const img=document.createElement("img");img.src=url;Object.assign(img.style,{width:"100%",height:"100%",objectFit:"cover"});img.onload=()=>URL.revokeObjectURL(url);
      const x=document.createElement("button");x.textContent="×";Object.assign(x.style,{position:"absolute",top:"3px",right:"3px",width:"21px",height:"21px",border:"none",borderRadius:"50%",background:"rgba(0,0,0,.75)",color:"#fff",cursor:"pointer"});x.onclick=async ev=>{ev.stopPropagation();draftImages=draftImages.filter(i=>i.id!==meta.id);try{await dbDelete(meta.id);}catch{}renderDraft();};box.append(img,x);draftEl.appendChild(box);
    }
  }
  async function addDraftToQueue(){
    if (!syncConversation()) return;
    if(conversationKey.startsWith("page:")){statusEl.textContent="Open a conversation first.";return;}
    const text=input.value.trim();if(!text&&!draftImages.length)return;
    if(!draftImages.length && repeatText(text)){
      const epoch=routeEpoch;
      if(!confirm("This prompt is already in the queue. Add it a second time?") ||
         !sameRoute(epoch) || input.value.trim()!==text || draftImages.length)return;
    }
    reconcileBeforeEnqueue();
    state.queue.push({id:makeId("q"),text,images:draftImages.map(x=>({...x})),addedAt:Date.now()});
    input.value="";draftImages=[];saveState();renderDraft();
    updateGenerationState();
    if(generationState==="idle")maybeRunQueue();
  }
  function releaseDiscardedReceipt(){
    // After extension reload, a document-local view ID can refer to a
    // different node. An explicit discard of the recovered send must not
    // keep a new queue comparing against that stale ID. Reverify afresh.
    if(sending || state.activeQueueItemId || !state.queueBlocked || state.stopped ||
       baseline?.source!=="queue" || baseline.signature || !/^view-/.test(baseline.id) ||
       !state.queue.some(item=>item.id===state.clicked && item.sentUnconfirmed) || visibleIssue())return;
    const t=CQTurn.read();
    if(!t.structural || !t.grouped || !t.final || !t.ready || t.busy)return;
    baseline=null;state.startedAt=0;state.priorId=null;state.priorUserId=null;
    generationState="idle";signal="";phase="";unverifiedSince=0;
    forgetReview();resetCandidate();
  }
  async function clearQueue(){
    if (!syncConversation()) return;
    releaseDiscardedReceipt();
    forgetReview();
    state.clicked=null;state.holdReason="";
    const oldItems = state.queue;
    // Clear synchronously so an async IndexedDB deletion cannot affect a
    // different conversation when the user switches routes.
    state.queue=[];state.activeQueueItemId=null;state.queueBlocked=false;batchActive=false;batchCompleted=0;awaitingFinalResponse=false;saveState();
    for(const item of oldItems)for(const img of item.images||[])try{await dbDelete(img.id);}catch{}
  }
  async function removeQueueItem(index){
    if(!syncConversation())return;
    const item=state.queue[index];if(!item||item.id===state.activeQueueItemId)return;
    if(item.id===state.clicked){
      releaseDiscardedReceipt();
      state.clicked=null;
    }
    state.queue.splice(index,1);if(!state.queue.length)state.queueBlocked=false;saveState();
    for(const img of item.images||[])try{await dbDelete(img.id);}catch{}
  }
  function moveQueueItem(index,dir){if(!syncConversation())return;const target=index+dir;if(target<0||target>=state.queue.length)return;const current=state.queue[index],other=state.queue[target];if(current?.id===state.activeQueueItemId||other?.id===state.activeQueueItemId)return;[state.queue[index],state.queue[target]]=[state.queue[target],state.queue[index]];saveState();}

  function showEvidence(){
    const el=panel.querySelector("#cq-evidence");
    const info="v"+chrome.runtime.getManifest().version+" · "+(statusReason||"Waiting for page")+
      (state.queue.length?"\n"+(sending?"Preparing prompt":firstUnsent()?"First prompt not sent by Queue":"Send already attempted"):"")+
      (turnEvidence?"\n"+turnEvidence:"")+
      (state.queue.length?"\n"+composerEvidence():"")+
      "\n"+(lastTaskSound||"Task sound · Not triggered in this tab yet")+
      (waitTrace.length?"\nRecent: "+waitTrace.join(" → "):"");
    if(el.textContent!==info)el.textContent=info;
  }
  function render(){
    if(!panel)return;
    showEvidence();
    const duplicate=state.queueBlocked && !!state.queue[0] && (state.queue[0].sentUnconfirmed || state.clicked===state.queue[0].id);
    const showReview=!duplicate && reviewCandidate && (state.queue.length || generationState==="working") && !sending &&
      Date.now()-reviewSince>=CFG.settleMs && signal==="attention";
    const verify=panel.querySelector("#cq-verify");
    verify.hidden=!showReview;
    verify.textContent=state.queue.length?"Confirm finished & run next…":"Confirm finished…";
    const run=panel.querySelector("#cq-run");
    run.textContent=duplicate?"Send again…":missingRequest && firstUnsent() && !state.stopped?"Send one…":state.queueBlocked?"Resume":"Run Next";
    run.hidden=!!showReview || (duplicate && (missingRequest || generationState==="working" || !!reviewCandidate)) ||
      !state.queue.length || !!state.activeQueueItemId || sending;
    statusEl.style.color=signal || state.queueBlocked?"#ffd190":"#b7c4c2";
    statusEl.textContent = state.queue.length ? (state.queueBlocked && finishedReply()?"✓ Done · ":"")+state.queue.length+" in queue · "+queueNote() : answered() ? "Answer visible · no queued messages" :
      showReview ? "Waiting for proof of completion. Check the final answer before confirming." : queueReady
      ? (finishedReply()?"✓ Done":signal || state.stopped?"Check ChatGPT":generationState==="working"?activeLabel():"Idle")+" · No queued messages"
      : "Verifying tab identity… Queue execution disabled until ready";
    panel.querySelector("#cq-recover").style.display = !state.queue.length && newChatQueue()?.queue.length>1 ? "block" : "none";
    const recovery = panel.querySelector("#cq-restore-legacy");
    if (recovery) recovery.style.display = legacyQueueCount() ? "inline-block" : "none";
    listEl.innerHTML="";
    state.queue.forEach((item,i)=>{const row=document.createElement("div");Object.assign(row.style,{display:"flex",gap:"8px",padding:"9px 0",borderTop:"1px solid #303030"});const body=document.createElement("div");body.style.flex="1";body.style.minWidth="0";const title=document.createElement("div");title.style.whiteSpace="nowrap";title.style.overflow="hidden";title.style.textOverflow="ellipsis";title.textContent=`${i+1}. ${item.id===state.activeQueueItemId?activeLabel()+" · ":""}${item.text||"(images only)"}`;body.appendChild(title);if(item.images?.length){const meta=document.createElement("div");meta.style.cssText="font-size:11px;color:#999;margin-top:3px";meta.textContent=`Image × ${item.images.length}`;body.appendChild(meta);}const controls=document.createElement("div");controls.style.display="flex";controls.style.gap="3px";controls.innerHTML=`<button style="${buttonCss()}">↑</button><button style="${buttonCss()}">↓</button><button style="${buttonCss()}">×</button>`;const bs=controls.querySelectorAll("button");const locked=item.id===state.activeQueueItemId;bs.forEach(b=>{b.disabled=locked;b.style.opacity=locked?".35":"1";});bs[0].onclick=()=>moveQueueItem(i,-1);bs[1].onclick=()=>moveQueueItem(i,1);bs[2].onclick=()=>removeQueueItem(i);row.append(body,controls);listEl.appendChild(row);});
    renderSettings();updateHeaderButton();
  }

  // Robust header injection: Share -> More/menu -> right-side header cluster
  function cqVisible(el){
    if(!el||!el.isConnected)return false;
    const r=el.getBoundingClientRect();
    return r.width>0&&r.height>0;
  }

  function cqFindHeaderRoot(){
    const sels=['header','[data-testid*="header"]','[class*="header"]'];
    for(const s of sels){
      for(const n of document.querySelectorAll(s)){
        const r=n.getBoundingClientRect();
        if(cqVisible(n)&&r.top<=80&&r.height>=24&&r.height<=140)return n;
      }
    }
    return null;
  }

  function cqFindHeaderAnchor(){
    const sels=[
      'button[aria-label="Share"]',
      'button[aria-label^="Share"]',
      'button[data-testid*="share"]',
      'button[aria-label="More"]',
      'button[aria-label^="More"]',
      'button[aria-label*="More options"]',
      'button[aria-label*="More actions"]',
      'button[data-testid*="more"]',
      'button[data-testid*="menu"]'
    ];
    for(const s of sels){
      for(const n of document.querySelectorAll(s)){
        const r=n.getBoundingClientRect();
        if(cqVisible(n)&&r.top<=100&&r.right>=window.innerWidth*.5)return n;
      }
    }

    const header=cqFindHeaderRoot();
    if(header){
      const buttons=[...header.querySelectorAll("button")]
        .filter(b=>{
          if(!cqVisible(b))return false;
          const r=b.getBoundingClientRect();
          return r.top<=100&&r.right>=window.innerWidth*.5;
        })
        .sort((a,b)=>b.getBoundingClientRect().right-a.getBoundingClientRect().right);
      if(buttons.length)return buttons[0];
    }
    return null;
  }

  function cqFindActionContainer(anchor){
    if(!anchor)return null;
    let n=anchor.parentElement;
    for(let i=0;i<5&&n;i++,n=n.parentElement){
      const r=n.getBoundingClientRect();
      const bc=n.querySelectorAll("button").length;
      if(cqVisible(n)&&bc>=1&&bc<=12&&r.height>=24&&r.height<=80&&r.width<=560)return n;
    }
    return anchor.parentElement;
  }

  function ensureHeaderButton(){
    const existing=document.getElementById("cq-extension-header");
    if(existing&&existing.isConnected){
      headerButton=existing;
      updateHeaderButton();
      return true;
    }

    headerButton=null;
    const anchor=cqFindHeaderAnchor();
    if(!anchor)return false;

    const container=cqFindActionContainer(anchor);
    if(!container)return false;

    headerButton=document.createElement("button");
    headerButton.id="cq-extension-header";
    headerButton.type="button";
    headerButton.setAttribute("aria-label","Prompt & Leave, ChatGPT Queue");
    headerButton.title="Prompt & Leave, ChatGPT Queue";

    Object.assign(headerButton.style,{
      display:"inline-flex",
      alignItems:"center",
      justifyContent:"center",
      height:"32px",
      padding:"0 9px",
      border:"none",
      borderRadius:"8px",
      background:"transparent",
      color:"inherit",
      font:"inherit",
      fontWeight:"500",
      cursor:"pointer",
      whiteSpace:"nowrap",
      flex:"0 0 auto"
    });

    headerButton.onclick=e=>{
      e.preventDefault();
      e.stopPropagation();
      acknowledgeReply(headerToken,headerFinished);
      togglePanel();
    };

    headerButton.onmouseenter=()=>{if(!state.doneUnread)headerButton.style.background="rgba(128,128,128,.12)";};
    headerButton.onmouseleave=()=>{if(!state.doneUnread)headerButton.style.background="transparent";};

    const share=container.querySelector(
      'button[aria-label="Share"],button[aria-label^="Share"],button[data-testid*="share"]'
    );

    if(share&&share.parentElement===container){
      container.insertBefore(headerButton,share);
    }else if(anchor.parentElement===container){
      container.insertBefore(headerButton,anchor);
    }else{
      container.appendChild(headerButton);
    }

    updateHeaderButton();
    reportStatus();
    return true;
  }

  let headerToken,headerFinished;
  function updateHeaderButton(){
    if(!headerButton||!headerButton.isConnected)return;
    const fresh=!!state.doneUnread;
    const title=(fresh?"✓ Done · ":"")+"Queue"+(state.queue.length?" "+state.queue.length:"");
    const b=headerButton;
    if(b.textContent===title && headerToken===routeToken && headerFinished===state.lastFinishedAt)return;
    headerToken=routeToken;
    headerFinished=state.lastFinishedAt;
    b.textContent=title;
    b.title=fresh?"New result · Mark seen and toggle queue":"Prompt & Leave, ChatGPT Queue";
    b.setAttribute("aria-label",b.title);
    Object.assign(b.style,{background:fresh?"#087653":"transparent",color:fresh?"white":"inherit",
      fontWeight:fresh?"650":"500"});
  }

  let headerTimer=null;
  function syncHeaderTimer(){
    if(document.hidden || !chrome.runtime?.id){
      if(headerTimer!=null)clearInterval(headerTimer);
      headerTimer=null;
    }else if(headerTimer==null){
      headerTimer=setInterval(()=>{
        if(document.hidden || !chrome.runtime?.id){syncHeaderTimer();return;}
        if(!headerButton?.isConnected)ensureHeaderButton();
        else updateHeaderButton();
      },CFG.headerCheckMs);
    }
  }
  syncHeaderTimer();

  function cqHandleRouteChange(){
    syncConversation();
    setTimeout(()=>{
      syncConversation();
      headerButton=null;
      ensureHeaderButton();
      attachComposerObserver();
      startTitleGuard();
      updateGenerationState();
      reportStatus();
    },150);
  }

  window.navigation?.addEventListener("currententrychange",cqHandleRouteChange);
  window.addEventListener("popstate",cqHandleRouteChange);
  window.addEventListener("hashchange",cqHandleRouteChange);

  const cqPushState=history.pushState;
  history.pushState=function(...args){
    const result=cqPushState.apply(this,args);
    cqHandleRouteChange();
    return result;
  };

  const cqReplaceState=history.replaceState;
  history.replaceState=function(...args){
    const result=cqReplaceState.apply(this,args);
    cqHandleRouteChange();
    return result;
  };
  function showPanel(){createPanel();panel.style.display="block";render();setTimeout(()=>input?.focus(),0);}
  function hidePanel(){if(panel)panel.style.display="none";}
  function togglePanel(){createPanel();panel.style.display=(!panel.style.display||panel.style.display==="none")?"block":"none";render();}

  function recheckStatus(){
    if(!syncConversation())return;
    const prior=lastReport;
    updateGenerationState();
    if(lastReport===prior)reportStatus();
    renderBrowserTabTitle();
    renderStatusFavicon();
  }
  document.addEventListener("visibilitychange",()=>{
    syncHeaderTimer();
    if(!chrome.runtime?.id || !queueReady)return;
    if(document.hidden){stopFaviconAnimation();return;}
    if(!headerButton?.isConnected)ensureHeaderButton();
    if(!composerObserver || !observedComposer?.isConnected || !transcript?.isConnected)attachComposerObserver();
    recheckStatus();
  });
  function mayReload(msg){
    if(!queueReady || msg.url!==location.href || msg.token!==routeToken ||
       conversationFromUrl()!==conversationKey || document.readyState!=="complete" ||
       sending || submittingQueuedPrompt || accepting.size || state.activeQueueItemId ||
       state.queue.length || state.queueBlocked || state.startedAt || state.stopped ||
       signal || visibleIssue() || generationState!=="idle" || input?.value ||
       draftImages.length || filePicker?.files?.length || composerText(getComposer()) ||
       attachmentCount() || document.querySelector('[role="dialog"],dialog[open]'))return false;
    const turn=readTurn();
    return !!getComposer() && !turn.busy && ((turn.blank && conversationKey==="new-chat") ||
      (turn.final && hasFinish(turn) && turn.signature===confirmed));
  }
  chrome.runtime.onMessage.addListener((msg,sender,sendResponse)=>{
    if(msg.type==="CQ_UPDATE_READY"){
      const ok=queueReady && conversationFromUrl()===conversationKey &&
        !state.queue.length && !state.activeQueueItemId && !sending && !submittingQueuedPrompt &&
        !accepting.size && !draftImages.length && !input?.value && !filePicker?.files?.length &&
        !["working","verifying","sending"].includes(currentStatus());
      sendResponse({ok});
      return;
    }
    if(msg.type==="CQ_PING"){
      sendResponse({version:chrome.runtime.getManifest().version});
      if(msg.report)recheckStatus();
      return;
    }
    if(msg.type==="CQ_SAFE_RELOAD"){
      // A visible renderer can be a background tab. Check Chrome's active
      // tab flag at the last moment, then recheck drafts and work locally.
      if(!mayReload(msg)){sendResponse({ok:false});return;}
      chrome.runtime.sendMessage({type:"CQ_RELOAD_CHECK",token:routeToken}).then(result=>{
        const ok=!!result?.ok && mayReload(msg);
        sendResponse({ok});
        if(ok)location.reload();
      },()=>sendResponse({ok:false}));
      return true;
    }
    if(msg.type==="CQ_GLOBAL_SETTINGS_CHANGED"){
      applyGlobalSettings(msg.settings || {});
      sendResponse?.({ok:true});
      return;
    }
    if(msg.type==="CQ_PROBE"){recheckStatus();return;}
    if(msg.type==="CQ_ACCEPT"){
      if(msg.command==="runNext"){
        if(!matchesTarget(msg))return sendResponse({ok:false,error:"Chat changed. Select it again."});
        const started=resumeQueue();
        if(!started && !document.hidden)showPanel();
        sendResponse(started?{ok:true}:{ok:false,error:queueNote()||"No pending prompt."});return;
      }
      acceptQuick(msg).then(sendResponse,e=>sendResponse({ok:false,error:e.message}));
      return true;
    }
    if(msg.type!=="CQ_COMMAND")return;
    if(msg.command==="showPanel"){showPanel();sendResponse({ok:true});}
    else if(msg.command==="togglePanel"){togglePanel();sendResponse({ok:true});}
    else if(msg.command==="ackDone")sendResponse({ok:acknowledgeReply(msg.token,msg.finishedAt)});
  });

  openDB().then(()=>{
    loadGlobalSettings();
    ensureHeaderButton();
    attachComposerObserver();
    startTitleGuard();
    startFaviconGuard();
    identifyTab();
  });
})();


