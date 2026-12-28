// Closed floating UI. Optional remote rows are display-only. No remote queue actions.
(() => {
  "use strict";
  if(globalThis.__cqMonitor===chrome.runtime ||
    (globalThis.__cqReconnect && globalThis.__cqRuntime!==chrome.runtime))return;
  globalThis.__cqMonitor=chrome.runtime;
  const host=document.createElement("div");
  host.id="cq-multichat";
  host.style.cssText="all:initial;position:fixed;z-index:2147483000;top:76px;right:16px";
  const root=host.attachShadow({mode:"closed"});
  const api=m=>chrome.runtime.sendMessage(m);
  const defaults={theme:"Auto",compact:true,opacity:96};
  let look={...defaults}, prefs={}, undo=null, rows=[], port, retry, serial=0;
  let hidden=false,activeOnly=false,editing=null,settings=false,pausedDraw=false,mini=false;
  let pos=null,locked=false,sound=true;
  let message="", deviceSync={};
  const labels={stale:"Last seen",working:"Working",answered:"Answered",verifying:"Checking",done:"Done",draft:"Draft",pending:"Pending",retry:"Retry",
    attention:"Attention",error:"Error",stopped:"Stopped",idle:"Idle",queued:"Queued",
    paused:"Paused",sending:"Sending",unknown:"Offline"};
  const key=t=>t.route?.startsWith("conversation:")?t.route:"tab-"+t.tabId;
  const pref=t=>prefs[key(t)]||{};
  const name=t=>pref(t).alias||t.title||"New chat";
  const group=t=>pref(t).folder||t.project||"Unsorted";
  const status=t=>pref(t).pending && ["done","answered","draft","idle"].includes(t.status)?"pending":t.status;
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
  const style=node("style",`
    :host{color-scheme:light dark}
    *{box-sizing:border-box}
    section{--bg:#fff;--fg:#202826;--muted:#62716e;--line:#dfe5e3;--accent:#057559;--warn:#a74313;
      --hover:#edf4f1;--blue:#355abd;--red:#bc3146;--mark:#d7f0e7;
      background:var(--bg);color:var(--fg);box-shadow:0 7px 26px #152c2820,0 1px 3px #152c2815;
      width:min(294px,94vw);border:1px solid var(--line);border-radius:15px;
      overflow:hidden;font:13px/1.35 system-ui,sans-serif;letter-spacing:normal;text-align:left}
    .Dark{color-scheme:dark;--bg:#202425;--fg:#f2f7f6;--muted:#abb8b8;--line:#384443;--accent:#77e0be;
      --hover:#2d3738;--mark:#244139;--blue:#a9c2ff;--warn:#ffbd83;--red:#ff929e}
    .Sand{color-scheme:light;--bg:#fff9ee;--fg:#423326;--muted:#786651;--line:#eadbc5;--accent:#85602b;--mark:#f2e5cc;--hover:#f8edda}
    .Light{color-scheme:light}
    .compact{width:min(264px,94vw);font-size:12px}
    section.mini{width:max-content;max-width:94vw;border-radius:24px}
    header,footer,.row,.bar,.line{display:flex;align-items:center;gap:3px}
    header{padding:7px 8px;border-bottom:1px solid var(--line)}
    .mini header{padding:4px 8px;border:0}
    .grip{flex:1;cursor:move;touch-action:none;user-select:none;font-weight:650;padding:4px 5px;white-space:nowrap}
    .mini .grip{cursor:pointer}
    .badge{color:var(--accent);font-variant-numeric:tabular-nums}
    button,select,input{font:inherit;color:inherit;border:none;background:transparent;border-radius:7px;padding:5px;min-width:0}
    button,select{cursor:pointer}button:hover,button.on{background:var(--hover);color:var(--accent)}
    button:disabled{opacity:.42;cursor:default}button:focus-visible,input:focus,select:focus{outline:2px solid var(--blue)}
    main{max-height:min(55vh,540px);overflow:auto;overscroll-behavior:contain;padding:4px 7px;scrollbar-width:thin}
    .group,.go{display:flex;align-items:center;text-align:left;gap:6px;width:100%;min-width:0}
    .group{padding:8px 5px 4px;color:var(--muted);font-size:11px;font-weight:650}
    .row{border-radius:8px;padding:2px 3px}.compact .row{padding:0 2px}
    .current{background:var(--hover)}
    .go{flex:1}.title{overflow:hidden;white-space:nowrap;text-overflow:ellipsis;flex:1}
    .dot{width:7px;height:7px;border-radius:50%;flex-shrink:0;background:var(--c)}
    .state{font-size:11px;color:var(--c);font-weight:550;white-space:nowrap}
    .row{--c:var(--muted)}
    .working,.sending,.queued{--c:var(--blue)}.answered,.done{--c:var(--accent)}
    .verifying,.attention,.pending,.retry,.paused,.draft{--c:var(--warn)}.error,.stopped{--c:var(--red)}
    time{font-variant-numeric:tabular-nums}
    footer{border-top:1px solid var(--line);padding:5px 7px;font-size:11px;color:var(--muted);justify-content:space-between}
    .box{padding:6px;display:grid;gap:7px}.line{justify-content:space-between;flex-wrap:wrap}
    input:not([type=range]),select{background:var(--hover);border:1px solid var(--line);width:100%}
    input[type=range]{width:52%;accent-color:var(--accent)}
    .save{background:var(--mark);color:var(--accent);font-weight:600}
    small{color:var(--muted);display:block;font-size:11px;overflow-wrap:anywhere;padding:4px}
    .bar{flex-wrap:wrap} .bar button{background:var(--hover)}
    strong{overflow-wrap:anywhere}
    @media(max-height:400px){main{max-height:48vh}}
  `);
  const panel=node("section"),head=node("header"),list=node("main"),foot=node("footer");
  root.append(style,panel);panel.append(head,list,foot);
  panel.setAttribute("aria-label","MultiChat monitor");
  const media=matchMedia("(prefers-color-scheme:dark)");
  function theme(){
    const theme=look.theme==="Auto"?(media.matches?"Dark":"Light"):look.theme;
    panel.className=theme+(look.compact?" compact":"")+(mini?" mini":"");
    panel.style.opacity=String(Math.max(45,Math.min(100,look.opacity))/100);
  }
  media.addEventListener("change",theme);
  function place(){
    const r=panel.getBoundingClientRect();
    host.style.left=Math.max(0,Math.min(innerWidth-r.width-4,pos?.x??innerWidth-r.width-16))+"px";
    host.style.top=Math.max(0,Math.min(innerHeight-r.height-4,pos?.y??76))+"px";
    host.style.right="auto";
  }
  function drag(e){
    if(locked||mini||e.button!==0)return;
    const g=e.currentTarget,r=panel.getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top;
    pausedDraw=true;g.setPointerCapture(e.pointerId);
    g.onpointermove=v=>{pos={x:v.clientX-x,y:v.clientY-y};place();};
    g.onlostpointercapture=()=>{g.onpointermove=null;pausedDraw=false;chrome.storage.local.set({cqPosition:pos});draw();};
  }
  const tick=()=>{
    if(document.hidden || mini)return;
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
    [order[i],order[j]]=[order[j],order[i]];change({...prefs,order});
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
    box.append(node("strong",name(t)),node("small",(t.remote?t.device:"Tab "+t.tabId)+" · "+(t.route||"Offline")),alias,folder,bar,
      node("small","Pending is a reminder only. It never starts or pauses the queue."),save,
      button("Back","Back",()=>{editing=null;draw();}));
    list.replaceChildren(box);alias.focus();
  }
  function options(){
    const box=node("div",null,"box"),select=node("select"),range=node("input"),line=node("label",null,"line");
    for(const label of ["Auto","Light","Dark","Sand"])select.append(new Option(label,label));
    select.value=look.theme;select.setAttribute("aria-label","Theme");
    select.onchange=()=>{look={...look,theme:select.value};theme();syncAppearance();};
    range.type="range";range.min=45;range.max=100;range.value=look.opacity;
    const label=node("span","Opacity "+look.opacity+"%");
    range.oninput=()=>{look={...look,opacity:+range.value};theme();label.textContent="Opacity "+range.value+"%";};
    range.onchange=syncAppearance;line.append(label,range);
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
    box.append(select,line,compact,beep,reset,node("small",deviceSync.error||(deviceSync.enabled?"Device sync on · "+deviceSync.name:"Enable status and group sync in the Chrome side panel. Queues stay local.")),
      button("Back","Back",()=>{settings=false;draw();}));
    list.replaceChildren(box);
  }
  function entry(t){
    const s=status(t),row=node("div",null,"row "+s+(t.active?" current":""));
    const label=labels[s]||"Idle",detail=t.phase&&s==="working"?t.phase:s==="attention"&&t.phase==="Check final answer"?"Check answer":s==="attention"&&t.phase==="Check activity"?"Check activity":label;
    const go=button("",t.remote?"Open here · "+t.device+" · "+name(t)+" · "+new Date(t.updatedAt).toLocaleTimeString():name(t)+" · "+label+" · Tab "+t.tabId,
      ()=>api(t.remote?{type:"CQ_OPEN_REMOTE",route:t.route}:{type:"CQ_FOCUS_TAB",tabId:t.tabId}),"go");
    const note=node("span",detail,"state");
    if(t.startedAt){const time=node("time");time.dataset.start=t.startedAt;note.append(time);}
    go.append(node("i",null,"dot"),node("span",(t.remote?"↗ "+t.device+" · ":"")+(pref(t).pin?"★ ":"")+(pref(t).pending&&s!=="pending"?"⚑ ":"")+name(t),"title"),note);
    row.append(go);
    if(!t.remote&&t.token)row.append(button(t.queueCount?String(t.queueCount):"≡","Open queue · "+name(t),async()=>{
      await api({type:"CQ_FOCUS_TAB",tabId:t.tabId});
      await api({type:"CQ_COMMAND",tabId:t.tabId,command:"togglePanel"});
    }));
    if(!locked)row.append(button("⋯","Organize · "+name(t),()=>{editing=t;draw();}));
    return row;
  }
  async function reconnect(){
    const result=await api({type:"CQ_RECONNECT"}).catch(()=>null);
    message=result?.ok?"Checking tabs without reloading…":result?.job?.running?"Already checking tabs":"Check the side panel";
    draw();setTimeout(()=>{message="";if(!settings&&!editing)draw();},5000);
  }
  function draw(){
    if(pausedDraw||document.hidden)return;
    theme();
    const n=rows.filter(t=>t.status==="working"||t.status==="sending").length;
    const d=rows.filter(t=>t.status==="done").length;
    const title=node("span",mini?"◉  "+n+" running · "+d+" done":"⠿  MultiChat  ","grip");
    if(!mini)title.append(node("span",n+" live","badge"));
    title.onpointerdown=drag;
    const fold=()=>{mini=!mini;chrome.storage.local.set({cqMini:mini});draw();};
    head.replaceChildren(title);
    if(mini)title.onclick=fold;
    else head.append(button("↻","Reconnect tabs without reloading",reconnect),button(locked?"🔒":"⌖",locked?"Unlock layout":"Lock layout",()=>{
      locked=!locked;editing=null;chrome.storage.local.set({cqLock:locked});draw();
    }),button("⚙","Appearance and sound",()=>{editing=null;settings=!settings;draw();}));
    head.append(button(mini?"+":"−",mini?"Expand":"Minimize",fold));
    list.style.display=mini?"none":"block";foot.style.display=mini||settings||editing?"none":"flex";
    if(mini){place();return;}
    if(settings){options();place();return;}
    if(editing){edit(editing);place();return;}
    const scroll=list.scrollTop,groups=new Map();
    list.replaceChildren();
    if(message)list.append(node("small",message));
    for(const t of ordered()){
      if(!!pref(t).hide!==hidden || (!hidden&&activeOnly&&["idle","unknown"].includes(status(t))))continue;
      const g=group(t);if(!groups.has(g))groups.set(g,[]);groups.get(g).push(t);
    }
    for(const [g,items] of groups){
      const folded=prefs.folded||[],closed=folded.includes(g)&&!hidden;
      const toggle=button("",g,()=>change({...prefs,folded:closed?folded.filter(v=>v!==g):[...folded,g]}),"group");
      toggle.append(node("span",(closed?"▸ ":"▾ ")+g,"title"),node("span",String(items.length)));
      toggle.disabled=locked||hidden;list.append(toggle);
      if(!closed)for(const t of items)list.append(entry(t));
    }
    if(!groups.size)list.append(node("small",hidden?"No hidden chats":activeOnly?"No active chats":"Waiting for tabs…"));
    const u=button("Undo","Undo last layout change",revert);u.disabled=!undo||locked;
    foot.replaceChildren(button(activeOnly?"Show all":"Active only","Toggle idle chats",()=>{hidden=false;activeOnly=!activeOnly;draw();}),
      button(hidden?"Back":"Hidden "+rows.filter(t=>pref(t).hide).length,"Hidden chats",()=>{hidden=!hidden;draw();}),u);
    list.scrollTop=scroll;tick();place();
  }
  async function refresh(){
    if(document.hidden||!chrome.runtime?.id)return;
    const id=++serial;
    const r=await api({type:"CQ_GET_TABS"}).catch(()=>null);
    if(id!==serial||!r?.ok)return;
    rows=r.tabs.concat(r.remote||[]);deviceSync=r.deviceSync||{};
    if(!editing&&!settings)draw();
  }
  function connect(){
    clearTimeout(retry);
    if(document.hidden||!chrome.runtime?.id){port?.disconnect();port=null;return;}
    if(!port){
      const p=port=chrome.runtime.connect({name:"cq-float"});
      p.onMessage.addListener(refresh);
      p.onDisconnect.addListener(()=>{
        if(p!==port)return;
        port=null;
        if(!document.hidden && chrome.runtime?.id)retry=setTimeout(connect,1500);
      });
    }
    refresh();
  }
  async function init(){
    const [local,sync]=await Promise.all([chrome.storage.local.get(["dashboard","cqUndo","cqLock","cqPosition","cqMini"]),
      chrome.storage.sync.get(["cqAppearance","cqGlobalSettings"])]);
    prefs=local.dashboard||{};undo=local.cqUndo;locked=!!local.cqLock;pos=local.cqPosition;mini=!!local.cqMini;
    look={...defaults,...sync.cqAppearance};sound=sync.cqGlobalSettings?.playSound!==false;
    chrome.storage.onChanged.addListener((c,area)=>{
      if(area==="local"){
        if(c.dashboard)prefs=c.dashboard.newValue||{};
        if(c.cqUndo)undo=c.cqUndo.newValue;
        if(c.cqPosition)pos=c.cqPosition.newValue;
        if(c.cqMini)mini=!!c.cqMini.newValue;
        if(c.cqLock){locked=!!c.cqLock.newValue;editing=null;}
      }else if(area==="sync"){
        if(c.cqAppearance)look={...defaults,...c.cqAppearance.newValue};
        if(c.cqGlobalSettings)sound=c.cqGlobalSettings.newValue?.playSound!==false;
      }else return;
      if(!editing)draw();
    });
    document.documentElement.append(host);
    document.addEventListener("visibilitychange",()=>{connect();draw();});
    window.addEventListener("resize",place);
    window.addEventListener("pageshow",connect);
    const timer=setInterval(()=>{
      if(!chrome.runtime?.id){clearInterval(timer);return;}
      if(!document.hidden)tick();
    },1000);
    draw();connect();
  }
  init();
})();
