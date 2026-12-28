const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync('background.js','utf8');
function mock(){
 let time=1000;
 const event=()=>({addListener(fn){this.fn=fn}});
 const tabs=Array.from({length:18},(_,i)=>({id:i+1,url:'https://chatgpt.com/c/t'+(i+1),status:'complete',active:i%9===0,windowId:1+Math.floor(i/9)})),messages=[],focus=[];
 const chrome={
 runtime:{onMessage:event(),getURL:p=>'extension://test/'+p,sendMessage:async()=>{}},
 notifications:{onClicked:event(),onClosed:event()},
 storage:{session:{get:async()=>({}),set:async()=>{}}},
 tabs:{onActivated:event(),onRemoved:event(),onUpdated:event(),query:async()=>tabs,get:async id=>tabs[id-1],sendMessage:async(...m)=>{messages.push(m);return {ok:true}},update:async id=>focus.push(['tab',id])},
 windows:{onFocusChanged:event(),getLastFocused:async()=>({id:1}),update:async id=>focus.push(['win',id])},
 sidePanel:{setPanelBehavior(){}},commands:{onCommand:event()}
 };
 vm.runInNewContext(source,{chrome,console,URL,Date:{now:()=>time},setTimeout(){},clearTimeout(){}});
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
