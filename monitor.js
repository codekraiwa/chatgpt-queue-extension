// Closed floating UI. Optional remote rows are display-only. No remote queue actions.
(() => {
  "use strict";
  // A queue receiver can survive without its monitor. Keep the two independent.
  if(globalThis.__cqMonitor?.runtime===chrome.runtime){
    globalThis.__cqMonitor.ensure();
    return;
  }
  const host=document.createElement("div");
  host.id="cq-multichat";
  const baseStyle="all:initial;position:fixed!important;z-index:2147483000!important;visibility:visible!important;opacity:1!important;pointer-events:auto!important;top:76px;right:16px";
  host.style.cssText=baseStyle;
  const root=host.attachShadow({mode:"closed"});
  const api=m=>chrome.runtime.sendMessage(m);
  const defaults={theme:"Auto",compact:true,opacity:96};
  let look={...defaults}, prefs={}, undo=null, rows=[], port, retry, serial=0;
  let hidden=false,activeOnly=false,editing=null,settings=false,pausedDraw=false,mini=false;
  let pos=null,locked=false,sound=true,closed=false,filter="";
  let message="", deviceSync={},sortBy="status";
  const modes=[["status","Status"],["project","Project"],["name","Name A–Z"]];
  const sorts=v=>modes.some(([id])=>id===v)?v:"status";
  const filters=[["","All chats"],["activity","Working"],["done","Done"],["idle","Idle"],
    ["waiting","Waiting"],["review","Check"],["active","All except idle"]];
  const priority={activity:0,done:1,idle:2,waiting:3,review:4};
  const alphabet=new Intl.Collator(undefined,{numeric:true,sensitivity:"base"});
  const labels={stale:"Check",stopped:"Check",draft:"Check",pending:"Check",error:"Check",retry:"Check",attention:"Check",done:"Done",paused:"Check",
    answered:"Idle",verifying:"Waiting",working:"Working",sending:"Working",queued:"Waiting",idle:"Idle",unknown:"Check"};
  const key=t=>t.route?.startsWith("conversation:")?t.route:"tab-"+t.tabId;
  const pref=t=>prefs[key(t)]||{};
  const name=t=>pref(t).alias||t.title||"New chat";
  const group=t=>pref(t).folder||t.project||"Unsorted";
  const status=t=>pref(t).pending && ["answered","draft","idle"].includes(t.status)?"pending":t.status;
  const unread=t=>!t.remote && t.token && t.doneUnread===true && t.lastFinishedAt>0;
  const byFinish=(a,b)=>a.lastFinishedAt-b.lastFinishedAt || a.tabId-b.tabId;
  const review=t=>api({type:"CQ_REVIEW_DONE",tabId:t.tabId,token:t.token,finishedAt:t.lastFinishedAt});
  const rank=t=>prefs.order?.indexOf(key(t))>=0?prefs.order.indexOf(key(t)):Infinity;
  const ordered=()=>[...rows].sort((a,b)=>Number(!!pref(b).pin)-Number(!!pref(a).pin)||rank(a)-rank(b)||Number(!!a.remote)-Number(!!b.remote)||String(a.tabId).localeCompare(String(b.tabId)));
  function node(tag,text,cls){
    const n=document.createElement(tag);
    if(text!=null)n.textContent=text;
    if(cls)n.className=cls;
    return n;
  }
  function button(text,title,fn,cls){
    const b=node("button",text,cls);b.type="button";b.title=title;b.setAttribute("aria-label",title);
    b.onclick=fn;return b;
  }
  const glyphs={
    moon:"M20 14a8 8 0 0 1-10-10 8.6 8.6 0 1 0 10 10Z",
    sun:"M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
    close:"M6 6l12 12M18 6 6 18",minus:"M5 12h14",plus:"M5 12h14M12 5v14",
    settings:"M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
  };
  function icon(id){
    const el=node("span",null,"glyph");
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    const path=document.createElementNS(svg.namespaceURI,"path");
    for(const [k,v] of Object.entries({viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",
      "stroke-width":"1.9","stroke-linecap":"round","stroke-linejoin":"round","aria-hidden":"true"}))svg.setAttribute(k,v);
    path.setAttribute("d",glyphs[id]);svg.append(path);el.append(svg);
    return el;
  }
  function control(id,label,action){
    const b=button("",label,action,"control "+id);b.append(icon(id));return b;
  }
  function bucket(t){
    const s=status(t);
    if(["working","sending"].includes(s))return "activity";
    if(s==="done")return "done";
    if(labels[s]==="Waiting")return "waiting";
    if(labels[s]==="Check")return "review";
    return "idle";
  }
  const style=node("style",`
    :host{color-scheme:light dark}
    *{box-sizing:border-box}
    section{--bg:#fff;--fg:#202826;--muted:#62716e;--line:#dfe5e3;--accent:#057559;--warn:#a74313;
      --hover:#edf4f1;--blue:#355abd;--red:#bc3146;--mark:#d7f0e7;
      background:var(--bg);color:var(--fg);box-shadow:0 7px 26px #152c2820,0 1px 3px #152c2815;
      width:min(356px,96vw);border:1px solid var(--line);border-radius:15px;
      overflow:hidden;font:13px/1.35 system-ui,sans-serif;letter-spacing:normal;text-align:left}
    .Dark{color-scheme:dark;--bg:#202425;--fg:#f2f7f6;--muted:#abb8b8;--line:#384443;--accent:#77e0be;
      --hover:#2d3738;--mark:#244139;--blue:#a9c2ff;--warn:#ffbd83;--red:#ff929e}
    .Sand{color-scheme:light;--bg:#fff9ee;--fg:#423326;--muted:#786651;--line:#eadbc5;--accent:#85602b;--mark:#f2e5cc;--hover:#f8edda}
    .Light{color-scheme:light}
    .compact{width:min(296px,96vw);font-size:12px}
    section.mini{width:max-content;max-width:96vw;border-radius:22px}
    header,footer,.row,.bar,.line,.grip,.go,.group{display:flex;align-items:center;gap:4px}
    header{padding:6px 7px;border-bottom:1px solid var(--line)}
    .mini header{position:relative;border:0;padding:4px 7px}
    .grip{flex:1;gap:7px;min-width:0;cursor:grab;touch-action:none;user-select:none;font-size:13px;font-weight:650;padding:4px}
    .grip:active{cursor:grabbing}.grip.locked{cursor:default}
    .handle{width:10px;height:16px;flex:none;color:var(--muted);background:radial-gradient(circle,currentColor 1.1px,transparent 1.4px) 0 0/5px 5px}
    .glyph,.glyph svg{display:block;width:16px;height:16px;flex:none}
    button,select,input{font:inherit;color:inherit;border:none;background:transparent;border-radius:7px;padding:5px;min-width:0}
    button,select{cursor:pointer}button:hover,button.on{background:var(--hover);color:var(--accent)}
    button:disabled{opacity:.42;cursor:default}button:focus-visible,input:focus,select:focus{outline:2px solid var(--blue);outline-offset:-2px}
    .control{display:grid;place-items:center;width:26px;height:26px;padding:0;flex:none;color:var(--muted)}
    .control.close{width:24px;margin-right:5px}
    .close .glyph,.close svg{width:14px;height:14px}
    .close:hover,.close:focus-visible{color:var(--red)}
    .control.minus,.control.plus{width:34px;height:30px;background:var(--hover);color:var(--fg)}
    .control.minus:hover,.control.plus:hover{color:var(--accent);background:var(--mark)}
    .back{flex:none;min-height:34px;padding:6px 12px;font-size:13px;font-weight:650;
      background:var(--mark);color:var(--accent);white-space:nowrap}
    .back:hover{background:var(--mark);box-shadow:inset 0 0 0 1px currentColor}
    .mini .grip{font-size:12px;white-space:nowrap;overflow:hidden}.mini .count{overflow:hidden;text-overflow:ellipsis}
    .count{font-variant-numeric:tabular-nums;font-weight:500;color:var(--muted);white-space:nowrap;font-size:11px}
    .count.review{color:var(--warn)}.count.done{color:var(--accent)}.count.activity{color:var(--blue)}
    main{max-height:min(52vh,490px);overflow:auto;overscroll-behavior:contain;padding:2px 7px 7px;scrollbar-width:thin}
    .group,.go{width:100%;min-width:0;text-align:left;gap:6px}
    .group{padding:10px 6px 4px;color:var(--muted);font-size:11px;font-weight:600}
    .group span:last-child{font-weight:400}
    .title{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;flex:1}
    .row{--c:var(--muted);border-radius:7px;position:relative;gap:1px;padding:2px}
    .compact .row{padding:0 2px}
    .current{background:var(--hover)}
    button.fresh{display:flex;align-items:center;gap:8px;min-height:32px;padding:7px 10px;margin:6px 7px 0;
      width:calc(100% - 14px);background:#087653;color:white;font-size:12px;font-weight:650;white-space:nowrap}
    button.fresh:hover{background:#06583e;color:white}
    .fresh .title{text-align:left}.fresh .arrow{margin-left:auto}
    .mini button.fresh{flex:none;width:auto;margin:0;min-height:25px;padding:4px 9px;border-radius:18px}
    .row.unread{background:var(--mark);box-shadow:inset 3px 0 #10b981}
    .row.unread .title{font-weight:650}.row.unread .state{color:var(--accent);font-weight:700}
    .go{flex:1;padding:8px 5px}.compact .go{padding:7px 5px}
    .state{font-size:11px;color:var(--c);white-space:nowrap;font-weight:550}
    .idle .state{font-weight:400}.done .state{font-size:12px}
    .working,.sending,.queued{--c:var(--blue)}.done{--c:var(--accent)}
    .verifying{--c:var(--blue)}.attention,.pending,.retry,.paused,.draft,.unknown,.stale{--c:var(--warn)}.error,.stopped{--c:var(--red)}
    time{font-variant-numeric:tabular-nums}
    .queue-count{font-size:11px;color:var(--blue);font-weight:600;padding:4px}
    .queue-count.held{color:var(--warn);background:var(--hover)}
    .more{color:var(--muted);padding:4px;width:22px}
    .track{display:block;position:absolute;bottom:0;left:7px;right:7px;height:2px;border-radius:2px;overflow:hidden;background:var(--line);pointer-events:none}
    .track::before{content:"";display:block;width:36%;height:100%;border-radius:inherit;background:var(--blue);animation:slide 1.45s ease-in-out infinite alternate}
    @keyframes slide{to{transform:translateX(177%)}}
    @media(prefers-reduced-motion:reduce){.track::before{animation:none;width:100%}}
    footer{border-top:1px solid var(--line);padding:5px 7px;font-size:11px;color:var(--muted);justify-content:space-between}
    .view-tools{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);gap:9px;
      padding:8px 10px 9px;border-bottom:1px solid var(--line)}
    .view-tools:empty,footer:empty{display:none!important}
    .view-tools label{display:grid;gap:4px;min-width:0;color:var(--muted);font-size:11px;font-weight:600}
    .view-tools select{font-size:12px;font-weight:600;color:var(--fg);min-height:32px;padding:5px 6px;cursor:pointer}
    .view-tools select:hover{border-color:var(--muted)}
    .view-tools .filtered{background:var(--mark);color:var(--accent);border-color:var(--accent)}
    .view-tools option{background:var(--bg);color:var(--fg)}
    .chat-copy{display:grid;flex:1;min-width:0;gap:1px}
    .chat-copy .project{color:var(--muted);font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .empty-list{padding:14px 6px;text-align:center;color:var(--muted)}
    .empty-list button{display:block;margin:8px auto 0;color:var(--accent);background:var(--mark);padding:6px 12px}
    @media(max-height:460px){section:not(.mini) main{max-height:max(48px,calc(100vh - 165px))}}
    @media(max-width:248px){.view-tools{grid-template-columns:1fr}}
    @media(max-width:300px){header{gap:1px}.control{width:23px}.grip .count:not(.done){font-size:10px}}
    .box{padding:6px;display:grid;gap:7px}.line{justify-content:space-between;flex-wrap:wrap}
    input:not([type=range]),select{background:var(--hover);border:1px solid var(--line);width:100%}
    input[type=range]{display:block;width:100%;margin:0;accent-color:var(--accent)}
    .opacity-reset{min-height:30px;padding:5px 9px;color:var(--accent);background:var(--hover);font-weight:600}
    .opacity-reset:enabled:hover{background:var(--mark)}
    .save{background:var(--mark);color:var(--accent);font-weight:600}
    small{color:var(--muted);display:block;font-size:11px;overflow-wrap:anywhere;padding:4px}
    .bar{flex-wrap:wrap} .bar button{background:var(--hover)}
    strong{overflow-wrap:anywhere}
    @media(max-height:400px){main{max-height:48vh}}
  `);
  const panel=node("section"),head=node("header"),list=node("main"),foot=node("footer");
  const tools=node("div",null,"view-tools");
  const notice=node("div");
  notice.setAttribute("aria-live","polite");
  root.append(style,panel);panel.append(head,notice,tools,list,foot);
  panel.setAttribute("aria-label","MultiChat monitor");
  const media=matchMedia("(prefers-color-scheme:dark)");
  const currentTheme=()=>look.theme==="Auto"?(media.matches?"Dark":"Light"):look.theme;
  function theme(){
    const theme=currentTheme();
    panel.className=theme+(look.compact?" compact":"")+(mini?" mini":"");
    panel.style.opacity=String(Math.max(45,Math.min(100,look.opacity))/100);
  }
  media.addEventListener("change",()=>editing?theme():draw());
  function place(){
    const r=panel.getBoundingClientRect();
    host.style.left=Math.max(0,Math.min(innerWidth-r.width-4,pos?.x??innerWidth-r.width-16))+"px";
    host.style.top=Math.max(0,Math.min(innerHeight-r.height-4,pos?.y??76))+"px";
    host.style.right="auto";
  }
  function fold(){
    mini=!mini;settings=false;chrome.storage.local.set({cqMini:mini});draw();
  }
  function drag(e){
    if(locked||e.button!==0||pausedDraw||e.isPrimary===false)return;
    const g=e.currentTarget,r=panel.getBoundingClientRect(),id=e.pointerId;
    const x=e.clientX,y=e.clientY;
    let moved=false;
    g.setPointerCapture(id);pausedDraw=true;
    g.onpointermove=v=>{
      if(v.pointerId!==id)return;
      const dx=v.clientX-x,dy=v.clientY-y;
      if(!moved && Math.hypot(dx,dy)<5)return;
      moved=true;
      pos={x:Math.max(0,Math.min(innerWidth-r.width-4,r.left+dx)),
           y:Math.max(0,Math.min(innerHeight-r.height-4,r.top+dy))};
      place();
    };
    const release=v=>{
      if(v.pointerId!==id)return;
      g.onpointerup=g.onpointermove=g.onlostpointercapture=g.onpointercancel=null;
      pausedDraw=false;
      if(moved)chrome.storage.local.set({cqPosition:pos});
      if(!moved && mini && v.type==="pointerup")fold();
      else if(!editing && !settings)draw();
    };
    g.onpointerup=g.onpointercancel=g.onlostpointercapture=release;
  }
  function mount(){
    if(host.isConnected)return;
    const orphan=document.getElementById(host.id);
    if(orphan && orphan!==host)orphan.remove();
    document.documentElement.append(host);
  }
  function ensure(){
    if(!chrome.runtime?.id || closed || document.hidden || host.isConnected)return;
    mount();draw();
  }
  function visible(){
    if(closed || document.hidden || !host.isConnected || !head.childElementCount)return false;
    const r=head.getBoundingClientRect();
    if(!r.width || !r.height || !head.checkVisibility({opacityProperty:true,visibilityProperty:true}))return false;
    // Hit test the header in page coordinates. The closed shadow tree retargets to the host.
    return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)===host;
  }
  function restore(){
    if(document.hidden)return false;
    const queue=document.getElementById("cq-extension-panel");
    const display=queue?.style.display,wasClosed=closed;
    let shown=false;
    try{
      if(queue)queue.style.display="none";
      host.removeAttribute("hidden");host.removeAttribute("inert");
      host.style.cssText=baseStyle;
      mini=hidden=activeOnly=pausedDraw=settings=false;filter="";editing=null;
      visibility(false);
      shown=visible();
      if(!shown){
        // A saved position can be covered by another floating control.
        const saved=pos;pos={x:16,y:76};place();shown=visible();
        if(!shown){pos=saved;place();}
      }
      return shown;
    }finally{
      if(!shown && wasClosed)visibility(true);
      if(queue && !shown)queue.style.display=display;
    }
  }
  function visibility(value){
    if(closed && !value){
      mini=false;hidden=false;activeOnly=false;filter="";pausedDraw=false;
    }
    closed=value;
    mount();
    host.style.setProperty("display",closed?"none":"block","important");
    if(closed){editing=null;settings=false;serial++;}
    else draw();
    connect();
  }
  function closeOverlay(){
    visibility(true);
    chrome.storage.local.set({cqOverlayClosed:true});
  }
  function switchTheme(){
    look={...look,theme:currentTheme()==="Dark"?"Light":"Dark"};
    theme();syncAppearance();drawHeader();
    if(settings)options();
    place();
  }
  const tick=()=>{
    if(closed || document.hidden || mini)return;
    for(const t of root.querySelectorAll("time")){
      const s=Math.max(0,Math.floor((Date.now()-Number(t.dataset.start))/1000));
      t.textContent=" "+Math.floor(s/60)+":"+String(s%60).padStart(2,"0");
    }
  };
  async function change(next,reset=false){
    if(locked)return;
    undo={prefs,pos,look,reset};prefs=next;
    if(reset){pos=null;look={...defaults};await syncAppearance();}
    editing=null;settings=false;draw();
    await chrome.storage.local.set({dashboard:prefs,cqPosition:pos,cqUndo:undo});
  }
  async function revert(){
    if(!undo||locked)return;
    const previous=undo;({prefs,pos}=previous);undo=null;settings=false;editing=null;
    await chrome.storage.local.set({dashboard:prefs,cqPosition:pos,cqUndo:null});
    if(previous.reset){look=previous.look;await syncAppearance();}draw();
  }
  function syncAppearance(){
    return chrome.storage.sync.set({cqAppearance:{theme:look.theme,compact:look.compact,opacity:look.opacity}});
  }
  function move(t,d){
    const items=ordered().filter(a=>group(a)===group(t)&&!!pref(a).pin===!!pref(t).pin&&!pref(a).hide);
    const target=items[items.findIndex(a=>a.tabId===t.tabId)+d];if(!target)return;
    const order=[...new Set([...ordered().map(key),...(prefs.order||[])])];
    const i=order.indexOf(key(t)),j=order.indexOf(key(target));
    [order[i],order[j]]=[order[j],order[i]];
    if(sortBy!=="project")setSort("project");
    change({...prefs,order});
  }
  function edit(t){
    const box=node("form",null,"box"),bar=node("div",null,"bar"),p=pref(t);
    const alias=node("input"),folder=node("input");
    alias.placeholder="Display name";alias.maxLength=80;alias.value=p.alias||"";
    folder.placeholder="Project or custom group";folder.maxLength=50;folder.value=p.folder||"";
    for(const i of [alias,folder])i.setAttribute("aria-label",i.placeholder);
    const patch=v=>change({...prefs,[key(t)]:{...p,...v}});
    for(const [k,y,n] of [["pin","Unpin","Pin"],["hide","Show","Hide"],["pending","Clear pending","Pending"]]){
      const label=p[k]?y:n;bar.append(button(label,label,()=>patch({[k]:!p[k]})));
    }
    bar.append(button("↑","Move up in group",()=>move(t,-1)),button("↓","Move down in group",()=>move(t,1)));
    const save=node("button","Save","save");save.type="submit";
    box.onsubmit=e=>{e.preventDefault();patch({alias:alias.value.trim(),folder:folder.value.trim()});};
    if(!t.remote && t.token)box.append(button("Open queue","Open queue · "+name(t),async()=>{
      editing=null;draw();await api({type:"CQ_FOCUS_TAB",tabId:t.tabId});
      await api({type:"CQ_COMMAND",tabId:t.tabId,command:"showPanel"});
    }));
    box.append(node("strong",name(t)),node("small",(t.remote?t.device:"Tab "+t.tabId)+" · "+(t.route||"Offline")),alias,folder,bar,
      node("small","Pending is a reminder only. It never starts or pauses the queue."),save,
      button("Back","Back",()=>{editing=null;draw();}));
    list.replaceChildren(box);alias.focus();
  }
  function options(){
    const box=node("div",null,"box"),select=node("select"),range=node("input"),line=node("div",null,"line");
    for(const label of ["Auto","Light","Dark","Sand"])select.append(new Option(label,label));
    select.value=look.theme;select.setAttribute("aria-label","Theme");
    select.onchange=()=>{look={...look,theme:select.value};theme();drawHeader();syncAppearance();};
    range.type="range";range.min=45;range.max=100;range.value=look.opacity;
    range.setAttribute("aria-label","Opacity");
    const label=node("span");
    const resetOpacity=button("Reset to "+defaults.opacity+"%","Reset opacity to default ("+defaults.opacity+"%)",()=>{
      range.value=defaults.opacity;
      updateOpacity();
      return syncAppearance();
    },"opacity-reset");
    function updateOpacity(){
      const opacity=Number(range.value);
      look={...look,opacity};
      label.textContent="Opacity "+opacity+"%";
      range.setAttribute("aria-valuetext",opacity+"%");
      resetOpacity.disabled=locked || opacity===defaults.opacity;
      theme();
    }
    updateOpacity();
    range.oninput=updateOpacity;
    range.onchange=syncAppearance;line.append(label,resetOpacity);
    const compact=button(look.compact?"Compact ✓":"Compact","Toggle compact mode",()=>{
      look={...look,compact:!look.compact};syncAppearance();draw();
    });
    const beep=button(sound?"Sound on":"Sound off","Local completion sound",async()=>{
      const r=await api({type:"CQ_SET_GLOBAL_SETTINGS",settings:{playSound:!sound}});
      if(r?.ok){sound=r.settings.playSound;draw();}
    });
    const reset=button("Reset layout","Reset organization and appearance",()=>{
      if(confirm("Reset groups, names, hidden chats, order and appearance? Queues stay intact."))change({},true);
    });
    for(const n of [reset,select,range,compact])n.disabled=locked;
    const lock=button(locked?"Unlock layout":"Lock layout",locked?"Unlock layout":"Lock layout",()=>{
      locked=!locked;chrome.storage.local.set({cqLock:locked});settings=false;draw();
    });
    const reconnectBtn=button("Reconnect tabs","Reconnect tabs without reloading",()=>{settings=false;reconnect();});
    box.append(select,line,range,compact,beep,lock,reconnectBtn,reset,node("small",deviceSync.error||(deviceSync.enabled?"Device sync on · "+deviceSync.name:"Enable status and group sync in the Chrome side panel. Queues stay local.")));
    list.replaceChildren(box);
  }
  async function openResult(t){
    const result=await review(t).catch(()=>null);
    if(!result?.ok)refresh();
  }
  function entry(t,showProject=false){
    const s=status(t),row=node("div",null,"row "+s+(t.active?" current":"")+(unread(t)?" unread":""));
    const label=labels[s]||"Idle",detail={pending:"Pending",draft:"Draft",unknown:"Disconnected",stale:"Last seen",paused:"Paused",stopped:"Stopped",error:"Error",retry:"Retry"}[s] || t.phase || label;
    const go=button("",t.remote?"Open here · "+t.device+" · "+name(t)+" · "+new Date(t.updatedAt).toLocaleTimeString():name(t)+" · "+detail+" · Tab "+t.tabId,
      ()=>unread(t)?openResult(t):api(t.remote?{type:"CQ_OPEN_REMOTE",route:t.route}:{type:"CQ_FOCUS_TAB",tabId:t.tabId}),"go");
    const note=node("span",s==="done"?(unread(t)?"✓ New":"✓ Done"):label,"state");
    note.title=detail;
    if(t.startedAt && s==="working"){
      const time=node("time");time.dataset.start=t.startedAt;note.append(time);
    }
    const title=node("span",(t.remote?t.device+" · ":"")+(pref(t).pin?"★ ":"")+name(t),"title");
    if(showProject){
      const copy=node("span",null,"chat-copy");
      const project=node("span",group(t),"project");project.title=group(t);
      copy.append(title,project);
      go.append(copy,note);
    }else go.append(title,note);
    row.append(go);
    if(s==="working" || s==="sending"){
      const bar=node("span",null,"track");bar.setAttribute("aria-hidden","true");row.append(bar);
    }
    if(!t.remote&&t.token&&t.queueCount){
      const open=async()=>{
        await api({type:"CQ_FOCUS_TAB",tabId:t.tabId});
        await api({type:"CQ_COMMAND",tabId:t.tabId,command:"showPanel"});
      };
      const title=(t.paused?"Review queue · ":"Open queue · ")+name(t);
      row.append(button("Q "+t.queueCount,title,open,t.paused?"queue-count held":"queue-count"));
    }
    if(!locked)row.append(button("⋯","Organize · "+name(t),()=>{editing=t;draw();},"more"));
    return row;
  }
  async function reconnect(){
    const result=await api({type:"CQ_RECONNECT"}).catch(()=>null);
    message=result?.ok?"Checking tabs without reloading…":result?.job?.running?"Already checking tabs":"Check the side panel";
    draw();setTimeout(()=>{message="";if(!settings&&!editing)draw();},5000);
  }
  function resultButton(t,count){
    const b=button("","Review "+name(t)+" · "+count+" new "+(count===1?"result":"results"),()=>openResult(t),"fresh");
    b.append(node("span","✓ "+count+" done"));
    if(!mini)b.append(node("span",name(t),"title"));
    b.append(node("span","Review →","arrow"));
    return b;
  }
  function drawHeader(){
    const title=node("span",null,"grip"+(locked?" locked":""));
    title.title=locked?"Layout locked":"Drag to move";
    title.append(node("span",null,"handle"));
    title.onpointerdown=drag;
    if(settings){
      head.replaceChildren(button("← Back","Back",()=>{settings=false;draw();},"back"),title);
    }else head.replaceChildren(title);
    const visible=rows.filter(t=>!pref(t).hide);
    const running=visible.filter(t=>bucket(t)==="activity").length;
    const done=visible.filter(t=>bucket(t)==="done").length;
    const fresh=visible.filter(unread).sort(byFinish);
    const first=fresh[0];
    const key=first && !settings ? [first.token,first.lastFinishedAt,fresh.length,mini,name(first)].join("|") : "";
    // Keep the same button while timers and unrelated rows update.
    if(key!==notice.dataset.key){
      notice.dataset.key=key;
      notice.replaceChildren();
      if(key && !mini)notice.append(resultButton(first,fresh.length));
    }
    const review=visible.filter(t=>bucket(t)==="review").length;
    if(settings)title.append(node("span","Settings","title"));
    else if(!mini || (!running&&!done&&!review))title.append(node("span","MultiChat","title"));
    if(!settings && running)title.append(node("span",running+" working","count activity"));
    if(mini && first)head.append(resultButton(first,fresh.length));
    else if(mini && done)title.append(node("span","✓ "+done+" done","count done"));
    if(mini && review)title.append(node("span",review+" to check","count review"));
    const dark=currentTheme()==="Dark";
    head.append(control(dark?"sun":"moon",dark?"Switch to light mode":"Switch to dark mode",switchTheme));
    if(!mini && !settings)head.append(control("settings","Appearance and sound",()=>{
      editing=null;settings=true;draw();list.scrollTop=0;
    }));
    head.append(control("close","Close overlay",closeOverlay),
      control(mini?"plus":"minus",mini?"Expand":"Minimize",fold));
    if(mini && running)head.append(node("span",null,"track"));
  }
  // Only the overlay view is sorted. Keep the dashboard's saved project
  // order (and the FIFO queue) independent of status and name changes.
  function setSort(value){
    sortBy=sorts(value);
    chrome.storage.local.set({cqOverlaySort:sortBy});
  }
  function setFilter(value){
    activeOnly=value==="active";filter=activeOnly?"":value;
    list.scrollTop=0;draw();
  }
  function field(label,title){
    const box=node("label"),select=node("select");
    select.title=title;select.setAttribute("aria-label",title);
    box.append(node("span",label),select);
    return {box,select};
  }
  const filterField=field("Filter","Filter chats"),sortField=field("Sort by","Sort chats");
  const picker=filterField.select,sorter=sortField.select;
  for(const [value,label] of modes)sorter.append(new Option(label,value));
  picker.onchange=()=>setFilter(picker.value);
  sorter.onchange=()=>{setSort(sorter.value);list.scrollTop=0;draw();};
  function drawTools(available){
    if(!tools.childElementCount)tools.append(filterField.box,sortField.box);
    const counts={active:0,"":available.length};
    for(const t of available){
      const id=bucket(t);counts[id]=(counts[id]||0)+1;
      if(id!=="idle")counts.active++;
    }
    // Keep the actual select elements and keyboard focus during live updates.
    for(const [index,[id,label]] of filters.entries()){
      const text=label+" ("+(counts[id]||0)+")",opt=picker.children[index];
      if(!opt)picker.append(new Option(text,id));
      else if(opt.textContent!==text)opt.textContent=text;
    }
    picker.value=activeOnly?"active":filter;
    picker.className=picker.value?"filtered":"";
    sorter.value=sortBy;
  }
  function draw(){
    if(closed||pausedDraw||document.hidden)return;
    theme();drawHeader();
    if(mini || settings || editing)tools.replaceChildren();
    list.style.display=mini?"none":"block";foot.style.display=mini||settings||editing?"none":"flex";
    if(mini){
      list.replaceChildren();foot.replaceChildren();

      place();return;
    }
    if(settings){options();place();return;}
    if(editing){edit(editing);place();return;}
    const scroll=list.scrollTop,groups=new Map();
    list.replaceChildren();
    if(message)list.append(node("small",message));
    const available=ordered().filter(t=>!!pref(t).hide===hidden);
    drawTools(available);
    const visible=available.filter(t=>activeOnly?bucket(t)!=="idle":!filter || bucket(t)===filter);
    // Stable sort preserves pinned and manual ordering within a status.
    if(sortBy==="status")visible.sort((a,b)=>priority[bucket(a)]-priority[bucket(b)]);
    if(sortBy==="name")visible.sort((a,b)=>alphabet.compare(name(a),name(b)));
    const projects=new Set(available.map(group));
    const flat=sortBy!=="project" && projects.size>1;
    for(const t of visible){
      if(flat){list.append(entry(t,true));continue;}
      const g=group(t);if(!groups.has(g))groups.set(g,[]);groups.get(g).push(t);
    }
    for(const [g,items] of groups){
      const folded=prefs.folded||[],closed=folded.includes(g)&&!hidden && !filter && !activeOnly;
      const toggle=button("",g,()=>change({...prefs,folded:closed?folded.filter(v=>v!==g):[...folded,g]}),"group");
      toggle.append(node("span",(closed?"▸ ":"▾ ")+g,"title"),node("span",String(items.length)));
      toggle.disabled=locked||hidden||!!filter||activeOnly;list.append(toggle);
      if(!closed)for(const t of items)list.append(entry(t));
    }
    if(!visible.length){
      const empty=node("div",filter||activeOnly?"No matching chats":hidden?"No hidden chats":"Waiting for tabs…","empty-list");
      if(filter||activeOnly)empty.append(button("Show all","Clear filter",()=>setFilter("")));
      list.append(empty);
    }
    const u=button("Undo","Undo last layout change",revert);u.disabled=!undo||locked;
    const hiddenCount=rows.filter(t=>pref(t).hide).length;
    foot.replaceChildren();
    if(hiddenCount || hidden)foot.append(button(hidden?"Back":"Hidden "+hiddenCount,"Hidden chats",()=>{hidden=!hidden;setFilter("");}));
    if(!u.disabled)foot.append(u);
    list.scrollTop=scroll;tick();place();
  }
  async function refresh(){
    if(closed||document.hidden||!chrome.runtime?.id)return;
    const id=++serial;
    const r=await api({type:"CQ_GET_TABS"}).catch(()=>null);
    if(id!==serial||!r?.ok)return;
    rows=r.tabs.concat(r.remote||[]);deviceSync=r.deviceSync||{};
    if(!editing&&!settings)draw();
  }
  let clock=null;
  function syncClock(){
    if(closed || document.hidden || !chrome.runtime?.id || globalThis.__cqMonitor!==controller){
      if(clock!=null)clearInterval(clock);
      clock=null;
    }else if(clock==null){
      clock=setInterval(()=>{
        if(closed || document.hidden || !chrome.runtime?.id || globalThis.__cqMonitor!==controller){syncClock();return;}
        ensure();tick();
      },1000);
    }
  }
  function connect(){
    syncClock();
    clearTimeout(retry);
    if(closed||document.hidden||!chrome.runtime?.id){const old=port;port=null;old?.disconnect();return;}
    if(!port){
      const p=port=chrome.runtime.connect({name:"cq-float"});
      p.onMessage.addListener(refresh);
      p.onDisconnect.addListener(()=>{
        if(p!==port)return;
        port=null;
        if(!closed && !document.hidden && chrome.runtime?.id)retry=setTimeout(connect,1500);
      });
    }
    refresh();
  }
  async function init(){
    const [local,sync]=await Promise.all([chrome.storage.local.get(["dashboard","cqUndo","cqLock","cqPosition","cqMini","cqOverlayClosed","cqOverlaySort"]),
      chrome.storage.sync.get(["cqAppearance","cqGlobalSettings"]).catch(()=>({}))]);
    sortBy=sorts(local.cqOverlaySort);
    prefs=local.dashboard||{};undo=local.cqUndo;locked=!!local.cqLock;pos=local.cqPosition;mini=!!local.cqMini;
    look={...defaults,...sync.cqAppearance};sound=sync.cqGlobalSettings?.playSound!==false;
    chrome.storage.onChanged.addListener((c,area)=>{
      if(globalThis.__cqMonitor!==controller)return;
      if(area==="local"){
        if(!c.cqOverlayClosed && !c.cqOverlaySort && !c.dashboard && !c.cqUndo &&
           !c.cqPosition && !c.cqMini && !c.cqLock)return;
        if(c.cqOverlayClosed)visibility(!!c.cqOverlayClosed.newValue);
        if(c.cqOverlaySort)sortBy=sorts(c.cqOverlaySort.newValue);
        if(c.dashboard)prefs=c.dashboard.newValue||{};
        if(c.cqUndo)undo=c.cqUndo.newValue;
        if(c.cqPosition)pos=c.cqPosition.newValue;
        if(c.cqMini)mini=!!c.cqMini.newValue;
        if(c.cqLock){locked=!!c.cqLock.newValue;editing=null;}
      }else if(area==="sync"){
        if(!c.cqAppearance && !c.cqGlobalSettings)return;
        if(c.cqAppearance)look={...defaults,...c.cqAppearance.newValue};
        if(c.cqGlobalSettings)sound=c.cqGlobalSettings.newValue?.playSound!==false;
      }else return;
      if(!editing)draw();else {theme();drawHeader();}
    });
    document.addEventListener("visibilitychange",()=>{ensure();connect();draw();});
    window.addEventListener("resize",place);
    window.addEventListener("pageshow",()=>{ensure();connect();});
    visibility(!!local.cqOverlayClosed);
  }
  const controller=globalThis.__cqMonitor={runtime:chrome.runtime,ensure:()=>{}};
  const ready=init().then(()=>{controller.ensure=ensure;return true;},()=>{
    if(globalThis.__cqMonitor===controller)delete globalThis.__cqMonitor;
    return false;
  });
  chrome.runtime.onMessage.addListener((m,sender,respond)=>{
    if(globalThis.__cqMonitor!==controller || !["CQ_SHOW_OVERLAY","CQ_OVERLAY_STATUS"].includes(m.type))return;
    ready.then(ok=>{
      const shown=ok && (m.type==="CQ_SHOW_OVERLAY"?restore():visible());
      respond({ok:shown,visible:shown});
    }).catch(()=>respond({ok:false,visible:false}));
    return true;
  });
})();
