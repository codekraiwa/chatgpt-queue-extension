// Execute the shipped queue functions. Replace browser UI, storage and time with fixtures.
const {test}=require("node:test");
const assert=require("node:assert/strict");
const vm=require("node:vm");
const fs=require("node:fs");
const source=fs.readFileSync(__dirname+"/../content.js","utf8");
function tab(id=1,path="/c/a",store=new Map(),initialBusy=false,initialTurn=null){
  const sent=[], timers=[], images=new Map(), location={pathname:path};
  let now=100000, busy=initialBusy, issue="", count=0;
  const editor={value:"",isConnected:true,closest:()=>null};
  const send={isConnected:true,getClientRects:()=>[1],click(){
    sent.push([location.pathname,editor.value,count]);editor.value="";count=0;editor.afterClick?.();
  }};
  let turn=initialTurn||{final:true,id:"0",userId:"u0",signature:"0"};
  const env={
    CQTurn:{read:()=>({...turn,busy}),isSend:()=>true},
    crypto,location,console,Date:{now:()=>now},document:{title:"Chat",readyState:"complete",querySelectorAll:()=>[],addEventListener(){}},
    chrome:{runtime:{id:"extension",onMessage:{addListener(){}}}},
    history:{},window:{addEventListener(){}},localStorage:{getItem:()=>null,setItem(){}},
    sessionStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k),
      key:i=>[...store.keys()][i],get length(){return store.size;}},
    setInterval(){},clearTimeout(timer){const i=timers.indexOf(timer);if(i>=0)timers.splice(i,1);},setTimeout(fn,ms){const timer=[fn,ms];timers.push(timer);return timer;},queueMicrotask,confirm:()=>true,
    editor,send,images,owner:id,getBusy:()=>busy,getIssue:()=>issue,getCount:()=>count,attach:n=>count=n
  };
  vm.runInNewContext(source.slice(0,source.lastIndexOf('  openDB().then('))+`
    renderBrowserTabTitle=renderStatusFavicon=render=reportStatus=notify=showPanel=updateHeaderButton=()=>{};
    getComposer=()=>editor;getSendButton=()=>send;isGenerating=getBusy;visibleIssue=getIssue;
    captureQueueEditorFocus=restoreQueueEditorFocus=()=>{};
    setComposerText=t=>editor.value=t;attachmentCount=getCount;

    dbGet=async id=>images.get(id);dbDelete=async id=>images.delete(id);
    uploadImages=async records=>{attach(records.length);await sleep(1000)};
    ownerTabId=owner;queueReady=true;state=loadState();ensureSafeRestoredState();baseline=restoreBaseline();
    generationState=state.startedAt?"working":"idle";
    globalThis.api={acknowledgeReply,activeLabel:()=>activeLabel(),prefix:desiredTabPrefix,icon:faviconState,verifyAnswer,manualStart,interrupt,syncConversation,maybeRunQueue,updateGenerationState,acceptQuick,
      clearQueue,removeQueueItem,moveQueueItem,resumeQueue,newChatQueue,currentStatus,
      get state(){return state},get token(){return routeToken},get route(){return conversationKey},
      add(text,images=[]){state.queue.push({id:crypto.randomUUID(),text,images});saveState();}};
  })();`,env);
  const api=env.api;
  function advance(ms){now+=ms}
  advance(2000);api.updateGenerationState();advance(8000);api.updateGenerationState();
  async function wait(ms){
    await new Promise(setImmediate);
    const i=timers.findIndex(t=>t[1]===ms);
    assert.ok(i>=0,'expected timer '+ms);
    advance(ms);timers.splice(i,1)[0][0]();await new Promise(setImmediate);
  }
  async function finish(){
    busy=true;api.updateGenerationState();assert.equal(api.currentStatus(),"working");
    turn={final:true,userId:"u"+now,id:String(now),signature:String(now)};busy=false;api.updateGenerationState();advance(7999);api.updateGenerationState();
    assert.equal(api.currentStatus(),"verifying");advance(1);api.updateGenerationState();
    await new Promise(setImmediate);advance(4000);
  }
  return {api,editor,get reply(){return turn;},busy:v=>busy=v,turn:v=>turn=v,sent,store,images,wait,advance,finish,issue:v=>issue=v,
    nav:p=>{location.pathname=p;api.syncConversation();},
    message:text=>({id:crypto.randomUUID(),tabId:id,route:api.route,token:api.token,text}),
    async run(){const p=api.maybeRunQueue();await wait(500);await p;}};
}
test("FIFO, lock, reorder, delete, settle, done",async()=>{
  const t=tab(),q=t.api;
  for(const text of ["A","B","C","D"])q.add(text);
  await t.run(); q.moveQueueItem(0,1);await q.removeQueueItem(0);q.resumeQueue();
  assert.equal(q.state.queue.length,4);assert.ok(q.state.activeQueueItemId);
  q.moveQueueItem(2,-1);await q.removeQueueItem(3);
  await t.finish();await t.run();await t.finish();await t.run();await t.finish();
  assert.deepEqual(t.sent.map(s=>s[1]),["A","C","B"]);assert.equal(q.currentStatus(),"done");
});
test("parallel tabs, duplicate ID, wrong tab, wrong conversation",async()=>{
  const a=tab(),b=tab(2,"/c/b"),m=a.message("A");
  for(const bad of [{...m,tabId:2},{...m,route:"conversation:b"}])await assert.rejects(a.api.acceptQuick(bad));
  await a.api.acceptQuick(m);await assert.rejects(a.api.acceptQuick(m));
  await b.api.acceptQuick(b.message("B"));
  await Promise.all([a.wait(500),b.wait(500)]);
  assert.deepEqual(a.sent,[["/c/a","A",0]]);assert.deepEqual(b.sent,[["/c/b","B",0]]);
});
test("navigation during compose and stale token after returning",async()=>{
  const t=tab(),m=t.message("secret");await t.api.acceptQuick(m);
  t.nav("/c/b");await t.wait(500);assert.equal(t.api.state.queue.length,0);
  t.nav("/c/a");await assert.rejects(t.api.acceptQuick(m));
  assert.equal(t.api.currentStatus(),"paused");assert.deepEqual(t.sent,[]);
});
test("new chat followed by unrelated route within five seconds",async()=>{
  const t=tab(1,"/");t.api.add("first");t.api.add("private");await t.run();
  t.nav("/c/other");t.advance(3000);await t.api.maybeRunQueue();
  assert.equal(t.api.state.queue.length,0);assert.equal(t.api.newChatQueue().queue[1].text,"private");
  t.nav("/");assert.equal(t.api.state.queue.length,0);assert.equal(t.sent.length,1);
});
test("cloned session isolated, restored in-flight paused, old panel rejected",async()=>{
  const t=tab();t.api.add("x");await t.run();
  assert.equal(tab(2,"/c/a",new Map(t.store)).api.state.queue.length,0);
  const reload=tab(1,"/c/a",t.store);assert.equal(reload.api.currentStatus(),"paused");assert.equal(reload.api.state.queueBlocked,true);assert.equal(reload.api.state.doneUnread,false);
  await assert.rejects(reload.api.acceptQuick(t.message("stale")));
  await reload.api.maybeRunQueue();assert.deepEqual(reload.sent,[]);
});
test("image attachment interrupted by navigation",async()=>{
  const t=tab();t.images.set("x",{});t.api.add("photo",[{id:"x"}]);
  const p=t.api.maybeRunQueue();await new Promise(setImmediate);
  t.nav("/c/b");await t.wait(1000);await p;assert.deepEqual(t.sent,[]);
});
test("draft blocks, explicit resume, manual edit before click",async()=>{
  const t=tab();t.editor.value="manual";t.api.add("private");await t.api.maybeRunQueue();
  assert.equal(t.api.currentStatus(),"paused");assert.equal(t.editor.value,"manual");
  t.editor.value="";t.api.resumeQueue();t.editor.value="edited";await t.wait(500);
  assert.deepEqual(t.sent,[]);assert.equal(t.api.currentStatus(),"paused");
});
test("clear during staging, no late click",async()=>{
  const t=tab();t.api.add("A");const p=t.api.maybeRunQueue();await t.api.clearQueue();
  await t.wait(500);await p;assert.deepEqual(t.sent,[]);assert.equal(t.api.currentStatus(),"idle");
});
test("error, retry and approval require review",async()=>{
  for(const issue of ["error","retry","attention"]){
    const t=tab();t.api.add("wait");t.issue(issue);t.api.updateGenerationState();
    assert.equal(t.api.currentStatus(),issue);t.issue("");t.api.updateGenerationState();
    await t.api.maybeRunQueue();assert.equal(t.api.currentStatus(),"paused");assert.deepEqual(t.sent,[]);
  }
});
test("unconfirmed send timeout does not repeat",async()=>{
  const t=tab();t.api.add("once");await t.run();await t.wait(30000);
  await t.api.maybeRunQueue();assert.equal(t.api.currentStatus(),"paused");assert.equal(t.sent.length,1);
});
test("synchronous navigation inside click leaves the next blank chat usable",async()=>{
  const t=tab(1,"/");t.api.add("first");t.api.add("private");
  t.editor.afterClick=()=>t.nav("/c/generated");
  await t.run();t.nav("/");t.advance(2000);t.turn({blank:true});
  assert.equal(t.api.state.queueBlocked,false);
  t.editor.afterClick=null;t.api.add("another");await t.run();
  assert.deepEqual(t.sent,[["/","first",0],["/","another",0]]);
});


test("Worked, long quiet gap, Searching, partial output, then final answer",async()=>{
  const t=tab(), q=t.api;
  q.add("one");q.add("two");await t.run();
  const tick=(ms=0)=>{t.advance(ms);q.updateGenerationState();};
  t.busy(true);tick();t.busy(false);
  t.turn({id:"partial",signature:"Worked",final:false});tick();tick(42000);
  assert.equal(q.currentStatus(),"attention");
  assert.equal(q.state.queue.length,2);
  assert.ok(q.state.activeQueueItemId);await q.maybeRunQueue();
  t.busy(true);tick();t.busy(false);
  t.turn({id:"p",userId:"u1",signature:"text",final:true});tick();tick(7900);
  t.busy(true);tick();t.busy(false);tick(2000);
  t.turn({id:"f",userId:"u1",signature:"new",final:true});tick();tick(7999);
  assert.equal(t.sent.length,1);assert.equal(q.state.queue.length,2);
  tick(1);await t.wait(500);assert.deepEqual(t.sent.map(x=>x[1]),["one","two"]);
});
test("previous answer with copy controls never releases next item",async()=>{
  const t=tab(),q=t.api;q.add("one");q.add("two");await t.run();
  t.busy(true);q.updateGenerationState();t.busy(false);q.updateGenerationState();
  t.advance(10000);q.updateGenerationState();await q.maybeRunQueue();
  assert.equal(t.sent.length,1);assert.equal(q.state.queue.length,2);
});
test("stop from user holds both running and waiting tasks",async()=>{
  const t=tab(),q=t.api;q.add("one");q.add("two");await t.run();q.interrupt("stopped");
  t.turn({id:"cut",signature:"aborted",final:true});q.updateGenerationState();
  t.advance(40000);q.updateGenerationState();await q.maybeRunQueue();
  assert.equal(q.currentStatus(),"stopped");assert.equal(q.state.queue.length,2);assert.equal(t.sent.length,1);
});
test("busy resumes while staging, never click stop or send",async()=>{
  const t=tab();t.api.add("hold");const pending=t.api.maybeRunQueue();
  t.busy(true);await t.wait(500);await pending;assert.equal(t.sent.length,0);assert.equal(t.api.state.queueBlocked,true);
});
test("unknown final on saved chat blocks initial queue and run next",async()=>{
  const t=tab();t.turn({blank:true});t.api.add("hold");t.api.resumeQueue();
  await t.api.maybeRunQueue();assert.equal(t.api.state.activeQueueItemId,null);
});
test("draft status and retained start time in content session",()=>{
  const t=tab();t.editor.value="unsent";assert.equal(t.api.currentStatus(),"draft");
  t.editor.value="";t.busy(true);t.api.updateGenerationState();const start=t.api.state.startedAt;
  const r=tab(1,"/c/a",t.store,true);assert.equal(r.api.state.startedAt,start);assert.ok(start>0);
});

test("new assistant content for the previous user turn cannot release the queue",async()=>{
  const t=tab(),q=t.api;q.add("one");q.add("two");await t.run();
  t.turn({id:"new",userId:"u0",signature:"earlier response resumed",final:true});
  q.updateGenerationState();t.advance(20000);q.updateGenerationState();await q.maybeRunQueue();
  assert.equal(t.sent.length,1);assert.equal(q.state.queue.length,2);
});


// Replay the same gap for a typed first request and a request dispatched by FIFO.
const flush=()=>new Promise(setImmediate);
const progress={work:true,terminal:false,candidate:true,final:false,id:"p",userId:"u1",signature:"p"};
const completed={work:true,terminal:true,candidate:true,final:true,id:"f",userId:"u1",signature:"f"};
async function running(mode){
  const t=tab(),q=t.api;
  if(mode==="manual")q.manualStart();else{q.add("first");await t.run();}
  t.busy(true);q.updateGenerationState();await q.acceptQuick(t.message("QUEUE-OK"));
  t.busy(false);
  return t;
}
async function observe(t,sample,ms){
  t.turn(sample);t.api.updateGenerationState();
  for(let at=0;at<ms;at+=2000){
    t.advance(Math.min(ms-at,2000));t.api.updateGenerationState();
    await flush();
    assert.equal(t.editor.value,"","must not even stage a prompt");
    assert.equal(t.sent.some(s=>s[1]==="QUEUE-OK"),false);
  }
}
async function confirmAuto(t){
  const q=t.api;
  await observe(t,completed,7999);
  t.advance(1);q.updateGenerationState();await t.wait(500);
  assert.deepEqual(t.sent.filter(s=>s[1]==="QUEUE-OK"),[["/c/a","QUEUE-OK",0]]);
}
for(const mode of ["manual","queued"]){
 for(const ms of [7900,8200,12000,42000,300000]){
  test(mode+" Worked with copy holds for "+ms+"ms, then auto-advances on terminal turn",async()=>{
    const t=await running(mode);
    await observe(t,progress,ms);
    t.api.resumeQueue();await t.api.maybeRunQueue();assert.equal(t.editor.value,"");
    t.busy(true);t.api.updateGenerationState();t.busy(false);
    await confirmAuto(t);
  });
 }
 test(mode+" work marker vanishes, rating buttons persist, no early release",async()=>{
   const t=await running(mode);
   await observe(t,progress,2000);
   await observe(t,{...progress,work:false,final:true},42000);
   await confirmAuto(t);
 });
}
test("work flag survives reload and cannot leak into another chat",async()=>{
 const t=await running("manual");await observe(t,progress,4000);
 const r=tab(1,"/c/a",t.store);
 assert.equal(r.api.state.workSeen,true);
 await observe(r,{...progress,work:false,final:true},20000);
 r.nav("/c/b");assert.ok(!r.api.state.workSeen);
});
test("revoke proof before click, then stay paused",async()=>{
 const t=await running("manual");await observe(t,completed,7999);
 t.advance(1);t.api.updateGenerationState();await flush();
 assert.equal(t.editor.value,"QUEUE-OK");
 t.turn({...completed,terminal:false,work:false});
 await t.wait(500);assert.equal(t.sent.length,0);assert.equal(t.api.state.queueBlocked,true);
});
test("review requires a deliberate local click, cannot cover a later answer",async()=>{
 const t=await running("manual");await observe(t,progress,12000);
 const q=t.api;q.verifyAnswer({isTrusted:false});await observe(t,progress,10000);
 q.verifyAnswer({isTrusted:true});await observe(t,{...progress,signature:"other"},12000);
 q.verifyAnswer({isTrusted:true});t.advance(8000);q.updateGenerationState();await t.wait(500);
 assert.equal(t.sent.length,1);
});
test("renewed tool activity revokes a manual confirmation",async()=>{
 const t=await running("manual");await observe(t,progress,12000);
 t.api.verifyAnswer({isTrusted:true});t.busy(true);t.api.updateGenerationState();t.busy(false);
 await observe(t,progress,42000);
});

test("without a queue an ambiguous Work answer can be reviewed and marked done",async()=>{
 const t=tab(),q=t.api;
 q.manualStart();t.busy(true);q.updateGenerationState();t.busy(false);
 await observe(t,progress,9000);
 assert.equal(q.currentStatus(),"attention");
 q.verifyAnswer({isTrusted:true});
 await observe(t,progress,8000);
 assert.equal(q.currentStatus(),"done");
 assert.equal(q.state.startedAt,0);assert.equal(t.sent.length,0);
});
test("the FIFO lock stays while the status and row change from Running to review",async()=>{
 const t=await running("queued"),q=t.api;
 const id=q.state.activeQueueItemId;
 await observe(t,progress,2000);
 assert.equal(q.currentStatus(),"verifying");
 assert.equal(q.activeLabel(),"Waiting");
 await observe(t,progress,10000);
 assert.equal(q.currentStatus(),"attention");
 assert.equal(q.activeLabel(),"Check");assert.equal(q.state.activeQueueItemId,id);
 assert.ok(!q.prefix().includes("🔄"));assert.notEqual(q.icon(),"working");
 t.busy(true);q.updateGenerationState();
 assert.equal(q.activeLabel(),"Working");assert.equal(q.currentStatus(),"working");
 t.busy(false);await confirmAuto(t);
});
test("visible response and stale progress do not count as running or start a queue",async()=>{
 const t=tab(),q=t.api;
 t.turn({...progress,replyVisible:true});t.busy(true);q.updateGenerationState();
 assert.equal(q.currentStatus(),"answered");assert.equal(q.prefix(),"");
 assert.equal(q.state.startedAt||0,0);
 q.add("hold");q.updateGenerationState();t.advance(120000);q.updateGenerationState();
 assert.equal(q.currentStatus(),"attention");assert.equal(q.activeLabel(),"Check");
 q.resumeQueue();await q.maybeRunQueue();assert.deepEqual(t.sent,[]);assert.equal(t.editor.value,"");
 t.turn({...progress,replyVisible:false});q.updateGenerationState();assert.equal(q.currentStatus(),"working");
});
test("passive indicators preserve the running FIFO item and cannot authorize a second click",async()=>{
 const t=await running("queued"),q=t.api;
 const id=q.state.activeQueueItemId;
 t.busy(true);await observe(t,{...progress,replyVisible:true},42000);
 assert.equal(q.state.activeQueueItemId,id);assert.equal(q.currentStatus(),"attention");
 q.verifyAnswer({isTrusted:true});assert.equal(q.state.queue.length,2);
 t.busy(false);await observe(t,{...progress,replyVisible:true},16000);
 assert.equal(q.currentStatus(),"attention");assert.equal(q.activeLabel(),"Check");
 await confirmAuto(t);
});
test("Answered does not create Done or send an alert until a real finish",async()=>{
 const t=tab(),q=t.api;
 q.manualStart();t.busy(true);q.updateGenerationState();t.busy(false);
 await observe(t,{...progress,replyVisible:true},42000);
 assert.equal(q.currentStatus(),"answered");assert.equal(q.state.doneUnread,false);
 assert.equal(q.prefix(),"");assert.notEqual(q.icon(),"working");
 await observe(t,{...completed,replyVisible:true},8000);
 assert.equal(q.currentStatus(),"done");assert.equal(q.state.doneUnread,true);
});


test("new result persists until its exact conversation and completion are reviewed",async()=>{
  const t=tab(),q=t.api;
  await t.finish();
  const first=q.state.lastFinishedAt,token=q.token;
  assert.ok(first && q.state.doneUnread);
  const restored=tab(1,"/c/a",new Map(t.store),false,t.reply);
  assert.ok(restored.api.state.doneUnread);
  assert.equal(restored.api.acknowledgeReply(token,first),false);
  await t.finish();
  assert.notEqual(q.state.lastFinishedAt,first);
  assert.equal(q.acknowledgeReply(token,first),false);
  assert.ok(q.state.doneUnread);
  assert.equal(q.acknowledgeReply(token,q.state.lastFinishedAt),true);
  assert.equal(q.state.doneUnread,false);
  assert.equal(q.currentStatus(),"done");
  assert.deepEqual(t.sent,[]);
});
test("a batch raises one unread indicator only when the last prompt finishes",async()=>{
  const t=tab(),q=t.api;
  q.add("first");q.add("second");
  await t.run();await t.finish();
  assert.equal(q.state.doneUnread,false);
  await t.run();await t.finish();
  assert.equal(q.state.doneUnread,true);
  assert.deepEqual(t.sent.map(s=>s[1]),["first","second"]);
  const token=q.token,at=q.state.lastFinishedAt;
  t.nav("/c/b");
  assert.equal(q.state.doneUnread,false);
  assert.equal(q.acknowledgeReply(token,at),false);
  t.nav("/c/a");
  assert.equal(q.state.doneUnread,true);
  assert.equal(q.acknowledgeReply(token,at),false);
});
