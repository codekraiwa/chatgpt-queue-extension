const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync('devices.js','utf8')+'\n'+fs.readFileSync('background.js','utf8');
function mock(timer=()=>{}){
 let time=1000;
 const event=()=>({addListener(fn){this.fn=fn}});
 const tabs=Array.from({length:18},(_,i)=>({id:i+1,url:'https://chatgpt.com/c/t'+(i+1),status:'complete',active:i%9===0,windowId:1+Math.floor(i/9)})),messages=[],focus=[];
 const chrome={
 runtime:{onInstalled:event(),onStartup:event(),getManifest:()=>({version:"2.2.1",content_scripts:[{js:["turn.js","content.js","monitor.js"]}]}),onMessage:event(),getURL:p=>'extension://test/'+p,sendMessage:async()=>{}},
 notifications:{onClicked:event(),onClosed:event()},
 alarms:{onAlarm:event()},storage:{local:{get:async()=>({}),set:async()=>{}},onChanged:event(),session:{get:async()=>({}),set:async()=>{}}},
 tabs:{onActivated:event(),onRemoved:event(),onUpdated:event(),query:async()=>tabs,get:async id=>tabs[id-1],sendMessage:async(...m)=>{messages.push(m);return {ok:true}},update:async id=>focus.push(['tab',id])},
 windows:{onFocusChanged:event(),getLastFocused:async()=>({id:1}),update:async id=>focus.push(['win',id])},
 sidePanel:{setPanelBehavior(){}},commands:{onCommand:event()}
 };
 vm.runInNewContext(source,{chrome,console,URL,crypto,TextEncoder,importScripts(){},Date:{now:()=>time},setTimeout:timer,clearTimeout(){}});
 const msg=(m,sender={url:chrome.runtime.getURL('popup.html')})=>new Promise(res=>chrome.runtime.onMessage.fn(m,sender,res));
 const status=(id,state,rev=1)=>msg({type:'CQ_STATUS',status:state,route:'conversation:t'+id,token:id+'-'+rev,title:'chat '+id,queueCount:0},{tab:tabs[id-1],documentId:'D'+id+'-'+rev});
 const get=()=>msg({type:'CQ_GET_TABS'});
 return {chrome,tabs,get,status,msg,focus,messages,tick:n=>time+=n};
}
test('18 tabs, two windows, working and done, one active',async()=>{
 const m=mock();for(let i=1;i<=18;i++)await m.status(i,i===1?'working':i>16?'done':'idle');
 const {tabs}=await m.get();assert.equal(tabs.length,18);assert.equal(tabs.filter(t=>t.active).length,1);assert.equal(tabs.filter(t=>t.status==='done').length,2);assert.equal(tabs[0].status,'working');
});
test('route quick queue only to selected document, reject stale and discarded',async()=>{
 const m=mock();await m.status(10,'idle');const req={type:'CQ_QUICK',tabId:10,token:'10-1',route:'conversation:t10',text:'test'};
 assert.ok((await m.msg(req)).ok);assert.equal(m.messages[0][0],10);assert.equal(m.messages[0][2].documentId,'D10-1');
 await m.status(10,'idle',2);assert.equal((await m.msg(req)).ok,false);m.tabs[9].discarded=true;
 assert.equal((await m.msg({...req,token:'10-2'})).ok,false);assert.equal(m.messages.length,1);
});
test('shortcut cycles working tabs across windows',async()=>{
 const m=mock();await m.status(1,'working');await m.status(11,'working');m.chrome.commands.onCommand.fn('working');await new Promise(setImmediate);assert.deepEqual(m.focus,[['win',2],['tab',11]]);
});
test('history records done once and timer stable before reload',async()=>{
 const m=mock();await m.status(1,'working');m.tick(60000);await m.status(1,'working');
 assert.equal((await m.get()).tabs[0].startedAt,1000);await m.status(1,'done');await m.status(1,'done');assert.equal((await m.get()).activity.length,1);
});
test('timer survives reload of same working conversation',async()=>{
 const m=mock();await m.status(1,'working');const start=(await m.get()).tabs[0].startedAt;m.tick(60000);
 m.chrome.tabs.onUpdated.fn(1,{status:'loading'},m.tabs[0]);await m.status(1,'working',2);
 assert.equal((await m.get()).tabs[0].startedAt,start);
});
test("slow refresh checks only local ChatGPT tabs and protects busy, draft, paused and stale destinations",async()=>{
 const m=mock(fast);
 for(const [i,s]of ["working","queued","sending","draft","paused","attention","error","retry","stopped","idle","done"].entries())await m.status(i+1,s);
 m.tabs[11].url="https://example.org/";
 m.tabs[12].incognito=true;m.tabs[13].discarded=true;m.tabs[14].pendingUrl="https://chatgpt.com/";
 m.tabs[15].audible=true;m.tabs[16].status="loading";
 m.tabs[9].active=false;
 m.chrome.tabs.sendMessage=async (id,req)=>{
   m.messages.push([id,req]);await m.status(id,"idle",2);return {ok:true};
 };
 const {job:result}=await m.msg({type:"CQ_SLOW_RELOAD",protect:18});
 await settle(result);
 assert.equal(result.reloaded,2);assert.equal(result.skipped,16);
 assert.deepEqual(m.messages.map(m=>m[0]),[10,11]);assert.equal(m.messages[0][1].type,"CQ_SAFE_RELOAD");
});
function fast(fn,ms){if(ms>=1000)setImmediate(fn);}
async function settle(job){
 for(let i=0;i<120 && job.running;i++)await new Promise(setImmediate);
 assert.equal(job.running,false);
}
test("unverified, sleeping and foreground tabs can never be forced to reload",async()=>{
 const m=mock(fast);m.tabs.splice(5);
 for(let i of [1,3,4])await m.status(i,"idle");
 m.tabs[2].frozen=true;m.tabs[3].discarded=true;
 const {job}=await m.msg({type:"CQ_SLOW_RELOAD",includeDisconnected:true});
 await settle(job);assert.equal(job.skipped,5);assert.deepEqual(m.messages,[]);
});
test("a second reload requires a new document, complete status and cooldown",async()=>{
 const ticks=[];let m;
 m=mock((fn,ms)=>{
   if(ms<1000)return;
   ticks.push(ms);
   setImmediate(async()=>{
     if(ticks.length===2){m.tabs[1].status="loading";await m.status(2,"idle",2);}
     if(ticks.length===3)m.tabs[1].status="complete";
     fn();
   });
 });
 m.tabs.splice(3);await m.status(2,"idle");await m.status(3,"idle");
 m.chrome.tabs.sendMessage=async id=>{
   m.messages.push(id);
   if(id===3){assert.deepEqual(ticks,[1000,1000,1000,5000]);await m.status(3,"idle",2);}
   return {ok:true};
 };
 const {job}=await m.msg({type:"CQ_SLOW_RELOAD"});
 assert.equal((await m.msg({type:"CQ_RECONNECT"})).ok,false);
 await settle(job);assert.equal(job.reloaded,2);assert.deepEqual(m.messages,[2,3]);
});
test("timeout or lost ACK stops the pass without a second reload",async()=>{
 for(const lost of [false,true]){
   const m=mock(fast);m.tabs.splice(3);await m.status(2,"idle");await m.status(3,"done");
   m.chrome.tabs.sendMessage=async id=>{m.messages.push(id);if(lost)throw Error();return {ok:true}};
   const {job}=await m.msg({type:"CQ_SLOW_RELOAD"});
   await settle(job);assert.match(job.error,/Stopped/);assert.deepEqual(m.messages,[2]);
 }
});
test("stop cancels remaining reloads",async()=>{
 const m=mock(fast);m.tabs.splice(3);await m.status(2,"idle");await m.status(3,"done");
 m.chrome.tabs.sendMessage=async id=>{m.messages.push(id);await m.msg({type:"CQ_STOP_PASS"});return {ok:true}};
 const {job}=await m.msg({type:"CQ_SLOW_RELOAD"});
 await settle(job);assert.equal(job.stop,true);assert.deepEqual(m.messages,[2]);
});
test("automatic recovery uses only missing live receivers, serially, by document",async()=>{
 const ticks=[],calls=[],attached=new Set([1]);
 const m=mock((f,ms)=>{if(ms>=1000)ticks.push(ms);fast(f,ms)});
 m.tabs.splice(8);m.tabs[3].discarded=true;m.tabs[4].frozen=true;m.tabs[5].incognito=true;
 m.tabs[6].status="loading";m.tabs[7].url="https://example.org/";
 m.chrome.tabs.sendMessage=async(id,msg)=>{
   assert.equal(msg.type,"CQ_PING");if(!attached.has(id))throw Error("missing");
   return {version:"2.2.1"};
 };
 m.chrome.scripting={executeScript:async({target,files})=>{
   const id=target.tabId;
   if(!files)return [{result:"attach",documentId:"doc"+id}];
   assert.equal(target.documentIds[0],"doc"+id);assert.equal(files.length,3);
   calls.push(id);attached.add(id);
 }};
 const {job}=m.chrome.runtime.onInstalled.fn({reason:"update"});
 await settle(job);assert.equal(job.repaired,2);assert.equal(job.skipped,5);
 assert.deepEqual(calls,[2,3]);assert.ok(ticks.includes(1200));
 const second=await m.msg({type:"CQ_RECONNECT"});await settle(second.job);
 assert.equal(second.job.repaired,0);assert.deepEqual(calls,[2,3]);
});
test("check Chrome foreground state again before navigation and reject other documents",async()=>{
 const m=mock(fast);m.tabs.splice(2);await m.status(2,"idle");
 const check={type:"CQ_RELOAD_CHECK",token:"2-1"};
 const sender={tab:m.tabs[1],documentId:"D2-1"};
 assert.equal((await m.msg(check,sender)).ok,false);
 const results=[];
 m.chrome.tabs.sendMessage=async()=>{
   results.push((await m.msg(check,sender)).ok);
   results.push((await m.msg(check,{...sender,documentId:"other"})).ok);
   sender.tab.active=true;
   results.push((await m.msg(check,sender)).ok);
   return {ok:false};
 };
 const {job}=await m.msg({type:"CQ_SLOW_RELOAD"});
 await settle(job);assert.deepEqual(results,[true,false,false]);assert.equal(job.reloaded,0);
});
test("Reconnect probes known active rows without reloading idle tabs",async()=>{
 const m=mock(fast);m.tabs.splice(4);
 for(const [i,s] of ["working","verifying","attention","idle"].entries())await m.status(i+1,s);
 m.chrome.tabs.sendMessage=async (id,ping)=>{
   m.messages.push([id,ping.type,ping.report]);return {version:"2.2.1"};
 };
 const {job}=await m.msg({type:"CQ_RECONNECT"});await settle(job);
 assert.deepEqual(m.messages,[[1,"CQ_PING",true],[2,"CQ_PING",true],[3,"CQ_PING",true],[4,"CQ_PING",false]]);
 assert.equal(job.reloaded,0);
});
test("frozen tabs do not count as running, thaw requests a fresh reading",async()=>{
 const m=mock(fast);m.tabs.splice(1);await m.status(1,"working");
 const tab=m.tabs[0];tab.frozen=true;m.chrome.tabs.onUpdated.fn(1,{frozen:true},tab);
 assert.equal((await m.get()).tabs[0].status,"unknown");assert.equal(m.messages.length,0);
 tab.frozen=false;m.chrome.tabs.onUpdated.fn(1,{frozen:false},tab);
 assert.equal(m.messages[0][1].type,"CQ_PROBE");
 await m.status(1,"done");assert.equal((await m.get()).tabs[0].status,"done");
});


async function finished(m,id,at,unread=true){
 return m.msg({type:"CQ_STATUS",status:"done",route:"conversation:t"+id,token:id+"-1",title:"Private",lastFinishedAt:at,doneUnread:unread,queueCount:0},
   {tab:m.tabs[id-1],documentId:"D"+id+"-1"});
}
test("toolbar counts unread separately, opens the correct window and acknowledges only its document",async()=>{
 const m=mock();
 await finished(m,1,100,false);await finished(m,11,150);await finished(m,3,200);
 const result=await m.msg({type:"CQ_SUMMARY"},{url:m.chrome.runtime.getURL("summary.html")});
 assert.equal(result.counts.done,3);assert.equal(result.unread,2);
 assert.ok(!JSON.stringify(result).includes("Private"));
 assert.equal(result.review.tabId,11);
 assert.ok((await m.msg({type:"CQ_REVIEW_DONE",...result.review})).ok);
 assert.deepEqual(m.focus,[["win",2],["tab",11]]);
 assert.deepEqual(JSON.parse(JSON.stringify(m.messages)),[[11,{type:"CQ_COMMAND",command:"ackDone",token:"11-1",finishedAt:150},{documentId:"D11-1"}]]);
});
test("a stale result cannot focus a different conversation or clear a newer completion",async()=>{
 const m=mock(),review={type:"CQ_REVIEW_DONE",tabId:4,finishedAt:50,token:"4-1"};
 await finished(m,4,51);
 assert.equal((await m.msg(review)).ok,false);
 m.tabs[3].url="https://chatgpt.com/c/elsewhere";
 assert.equal((await m.msg({...review,finishedAt:51})).ok,false);
 assert.deepEqual(m.focus,[]);assert.deepEqual(m.messages,[]);
});
test("Alt+2 skips seen results and opens an unread result even with a draft",async()=>{
 const m=mock();await finished(m,1,10,false);
 await m.msg({type:"CQ_STATUS",status:"draft",route:"conversation:t2",token:"t",doneUnread:true,lastFinishedAt:26},
   {tab:m.tabs[1],documentId:"doc"});
 m.chrome.commands.onCommand.fn("done");await new Promise(setImmediate);
 assert.deepEqual(m.focus,[["win",1],["tab",2]]);
 assert.equal(m.messages[0][1].command,"ackDone");
});
