// Execute the shipped queue functions. Replace browser UI, storage and time with fixtures.
const {test}=require("node:test");
const assert=require("node:assert/strict");
const vm=require("node:vm");
const fs=require("node:fs");
const source=fs.readFileSync(__dirname+"/../content.js","utf8");
function tab(id=1,path="/c/a",store=new Map()){
  const sent=[], timers=[], images=new Map(), location={pathname:path};
  let now=100000, busy=false, issue="", count=0;
  const editor={value:"",isConnected:true,closest:()=>null};
  const send={isConnected:true,getClientRects:()=>[1],click(){
    sent.push([location.pathname,editor.value,count]);editor.value="";count=0;editor.afterClick?.();
  }};
  const env={
    crypto,location,console,Date:{now:()=>now},document:{title:"Chat",readyState:"complete",addEventListener(){}},
    chrome:{runtime:{id:"extension",onMessage:{addListener(){}}}},
    history:{},window:{addEventListener(){}},localStorage:{getItem:()=>null,setItem(){}},
    sessionStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k),
      key:i=>[...store.keys()][i],get length(){return store.size;}},
    setInterval(){},setTimeout(fn,ms){timers.push([fn,ms]);},queueMicrotask,confirm:()=>true,
    editor,send,images,owner:id,getBusy:()=>busy,getIssue:()=>issue,getCount:()=>count,attach:n=>count=n
  };
  vm.runInNewContext(source.slice(0,source.lastIndexOf('  openDB().then('))+`
    renderBrowserTabTitle=renderStatusFavicon=render=reportStatus=notify=showPanel=updateHeaderButton=()=>{};
    getComposer=()=>editor;getSendButton=()=>send;isGenerating=getBusy;visibleIssue=getIssue;
    captureQueueEditorFocus=restoreQueueEditorFocus=()=>{};
    setComposerText=t=>editor.value=t;attachmentCount=getCount;
    latestAssistantSignature=()=>"answer";
    dbGet=async id=>images.get(id);dbDelete=async id=>images.delete(id);
    uploadImages=async records=>{attach(records.length);await sleep(1000)};
    ownerTabId=owner;queueReady=true;state=loadState();ensureSafeRestoredState();
    globalThis.api={syncConversation,maybeRunQueue,updateGenerationState,acceptQuick,
      clearQueue,removeQueueItem,moveQueueItem,resumeQueue,newChatQueue,currentStatus,
      get state(){return state},get token(){return routeToken},get route(){return conversationKey},
      add(text,images=[]){state.queue.push({id:crypto.randomUUID(),text,images});saveState();}};
  })();`,env);
  const api=env.api;
  function advance(ms){now+=ms}
  advance(2000);
  async function wait(ms){
    await new Promise(setImmediate);
    const i=timers.findIndex(t=>t[1]===ms);
    assert.ok(i>=0,'expected timer '+ms);
    advance(ms);timers.splice(i,1)[0][0]();await new Promise(setImmediate);
  }
  async function finish(){
    busy=true;api.updateGenerationState();assert.equal(api.currentStatus(),"working");
    busy=false;api.updateGenerationState();advance(2199);api.updateGenerationState();
    assert.equal(api.currentStatus(),"working");advance(1);api.updateGenerationState();
    await new Promise(setImmediate);advance(4000);
  }
  return {api,editor,sent,store,images,wait,advance,finish,issue:v=>issue=v,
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
  const reload=tab(1,"/c/a",t.store);assert.equal(reload.api.currentStatus(),"paused");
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
  await t.run();t.nav("/");t.advance(2000);
  assert.equal(t.api.state.queueBlocked,false);
  t.editor.afterClick=null;t.api.add("another");await t.run();
  assert.deepEqual(t.sent,[["/","first",0],["/","another",0]]);
});
