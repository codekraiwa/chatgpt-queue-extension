const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),vm=require("node:vm");
const source=fs.readFileSync(__dirname+"/../monitor.js","utf8");
const flush=()=>new Promise(setImmediate);
async function view(overrides={}){
 let root,listener;
 const writes=[],local={},requests=[];
 class El{
   constructor(tag){this.tag=tag;this.children=[];this.dataset={};this.style={setProperty(k,v){this[k]=v;}};this.attrs={};}
   setAttribute(k,v){this.attrs[k]=v;}
   attachShadow(){return root=new El("shadow");}
   append(...items){this.children.push(...items);}
   replaceChildren(...items){this.children=items;}
   getBoundingClientRect(){return {height:180,width:264};}
   focus(){}
   all(){return [this,...this.children.flatMap(n=>n.all())];}
   querySelectorAll(tag){return this.all().filter(n=>n.tag===tag);}
 }
 const tabs=["working","idle","done"].map((status,i)=>({tabId:i+1,title:"Title"+i,token:"t"+i,route:"conversation:"+i,
   status,project:"Project",startedAt:i===0?Date.now()-4000:0}));
 for(const [i,patch] of Object.entries(overrides))Object.assign(tabs[i],patch);
 const chrome={runtime:{id:"test",onMessage:{addListener(){}},connect:()=>({onMessage:{addListener(){}},onDisconnect:{addListener(){}}}),
   sendMessage:async m=>{requests.push(m);return {ok:true,tabs};}},
   storage:{local:{get:async()=>local,set:async patch=>Object.assign(local,patch)},
     sync:{get:async()=>({}),set:async patch=>writes.push(patch)},onChanged:{addListener:f=>listener=f}}};
 const env={chrome,document:{getElementById:()=>null,documentElement:new El("html"),createElement:tag=>new El(tag),createElementNS:(ns,tag)=>Object.assign(new El(tag),{namespaceURI:ns}),addEventListener(){}},
   window:{addEventListener(){}},matchMedia:()=>({addEventListener(){}}),Option:El,
   innerWidth:1200,innerHeight:740,setInterval(){},clearTimeout(){},confirm:()=>true,console};
 vm.runInNewContext(source,env);await flush();
 const find=title=>root.all().find(n=>n.title===title);
 const click=async title=>{let b=find(title);assert.ok(b,title);assert.ok(!b.disabled,title);await b.onclick();await flush();};
 return {root,find,click,writes,local,requests,deliver:(data,area)=>listener(data,area)};
}
test("float groups, moves, folds, flags pending, hides, restores, locks and undoes",async()=>{
 const {root,find,click,local,requests,writes}=await view();
 assert.ok(find("Project"));assert.equal(root.querySelectorAll("time").length,1);
 await click("Organize · Title1");await click("Move up in group");
 assert.equal(local.dashboard.order[0],"conversation:1");
 await click("Organize · Title1");await click("Pending");assert.ok(find("Title1 · Pending · Tab 2"));
 await click("Organize · Title1");await click("Hide");assert.ok(!find("Organize · Title1"));
 await click("Hidden chats");assert.ok(find("Organize · Title1"));await click("Hidden chats");
 await click("Undo last layout change");assert.ok(find("Organize · Title1"));
 await click("Project");assert.ok(!find("Organize · Title1"));await click("Project");
 await click("Appearance and sound");await click("Lock layout");assert.ok(!find("Organize · Title1"));await click("Appearance and sound");await click("Unlock layout");
 await click("Organize · Title0");await click("Pin");assert.equal(local.dashboard["conversation:0"].pin,true);
 assert.ok(requests.every(m=>m.type==="CQ_GET_TABS"));assert.equal(writes.length,0);
});
test("rename and manual group stay local, only appearance syncs, reset is reversible",async()=>{
 const {root,find,click,local,writes}=await view();
 await click("Organize · Title1");
 const [alias,folder]=root.querySelectorAll("input");alias.value="Private";folder.value="My project";
 root.querySelectorAll("form")[0].onsubmit({preventDefault(){}});await flush();
 assert.ok(find("My project"));assert.ok(find("Organize · Private"));
 await click("Appearance and sound");await click("Toggle compact mode");await click("Reset organization and appearance");
 assert.ok(find("Organize · Title1"));await click("Undo last layout change");assert.ok(find("Organize · Private"));
 assert.equal(local.dashboard["conversation:1"].folder,"My project");
 for(const w of writes)assert.deepEqual(Object.keys(w.cqAppearance).sort(),["compact","opacity","theme"]);
 assert.ok(!/Private|conversation|Title1|My project/.test(JSON.stringify(writes)));
});

test("two simulated profiles exchange appearance settings without copying chat state",async()=>{
 const a=await view(),b=await view();
 await a.click("Organize · Title0");await a.click("Hide");
 await a.click("Appearance and sound");await a.click("Toggle compact mode");
 const select=a.root.querySelectorAll("select")[0];select.value="Sand";select.onchange();
 const slider=a.root.querySelectorAll("input")[0];slider.value="75";slider.oninput();await slider.onchange();
 const appearance=a.writes.at(-1).cqAppearance;
 assert.deepEqual(JSON.parse(JSON.stringify(appearance)),{compact:false,theme:"Sand",opacity:75});
 b.deliver({cqAppearance:{newValue:appearance}},"sync");
 const panel=b.root.querySelectorAll("section")[0];
 assert.equal(panel.className,"Sand");assert.equal(panel.style.opacity,"0.75");
 assert.ok(b.find("Organize · Title0"));assert.equal(b.local.dashboard,undefined);
});

test("expanded and minimized review banners point at the oldest local unread result",async()=>{
 const {find,click,requests,root}=await view({
   0:{status:"done",doneUnread:true,lastFinishedAt:400},
   1:{status:"done",doneUnread:true,lastFinishedAt:300},
   2:{status:"done",doneUnread:true,lastFinishedAt:100,remote:true}
 });
 const label="Review Title1 · 2 new results";
 assert.ok(find(label));
 assert.equal(root.all().filter(el=>el.textContent==="✓ New").length,2);
 await click("Minimize");await click(label);
 assert.deepEqual({...requests.at(-1)},{type:"CQ_REVIEW_DONE",tabId:2,token:"t1",finishedAt:300});
});
test("seen, hidden and remote results never create a floating reminder",async()=>{
 const {click,root}=await view({0:{status:"done",doneUnread:true,lastFinishedAt:40},
  1:{status:"done",doneUnread:true,lastFinishedAt:30,remote:true},2:{doneUnread:false,lastFinishedAt:20}});
 assert.ok(root.all().some(el=>el.className==="fresh"));
 await click("Organize · Title0");await click("Hide");
 assert.ok(!root.all().some(el=>el.className==="fresh"));
});
