const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const build=vm.runInThisContext(fs.readFileSync("devices.js","utf8")+"\ncreateDeviceSync");
const event=()=>({listeners:[],addListener(f){this.listeners.push(f)},fire(...args){for(const f of this.listeners)f(...args)}});
function network(){
 const data={},clients=[];let writes=0;
 function profile(rows=[],dashboard={}){
  const updates=event(),alarms=event(),state={dashboard};
  const area=(name,db)=>({
   async get(keys){
    if(!keys)return structuredClone(db);
    return structuredClone(Object.fromEntries([keys].flat().filter(k=>Object.hasOwn(db,k)).map(k=>[k,db[k]])));
   },
   async set(patch){
    const delta={};
    for(const [k,v] of Object.entries(patch)){
      if(JSON.stringify(db[k])===JSON.stringify(v))continue;
      delta[k]={oldValue:db[k],newValue:v};db[k]=structuredClone(v);
    }
    if(!Object.keys(delta).length)return;
    if(name==="local")updates.fire(delta,name);
    else{if(++writes>50)throw Error("sync echo");clients.forEach(c=>c.updates.fire(delta,name));}
   },
   async remove(k){delete db[k];clients.forEach(c=>c.updates.fire({[k]:{}},name));}
  });
  const storage={local:area("local",state),sync:area("sync",data),onChanged:updates};
  const chrome={storage,alarms:{onAlarm:alarms,get:async()=>null,create:async()=>{},clear:async()=>{}}};
  const device=build(chrome,async()=>rows,()=>{});
  const p={device,state,storage,updates,rows,enable:(name,titles=false)=>device.configure({name,titles,enabled:true}),
    heartbeat:()=>alarms.fire({name:"cq-device-heartbeat"})};
  clients.push(p);return p;
 }
 async function flush(){for(let i=0;i<6;i++){await new Promise(setImmediate);await Promise.all(clients.map(c=>c.device.flush()));}}
 return {data,profile,flush,writes:()=>writes};
}
const row=(id,status)=>({route:"conversation:"+id,status,project:"Purchasing",title:"PRIVATE TITLE",token:"SECRET_TOKEN",queue:["SECRET PROMPT"],url:"URL"});
test("two profiles: sync is opt-in; status moves in both directions without transferring queue or activity",async()=>{
 const n=network(),a=n.profile([row("office","working")]),b=n.profile([row("home","draft")]);
 await n.flush();assert.deepEqual(n.data,{});
 await a.enable("Office");assert.equal((await b.device.info()).remote.length,0);
 await b.enable("Home");await n.flush();
 assert.equal((await a.device.info()).remote[0].status,"draft");
 const info=(await b.device.info()).remote[0];assert.equal(info.status,"working");assert.equal(info.device,"Office");
 assert.ok(!/PRIVATE TITLE|SECRET|URL|queue|activity/.test(JSON.stringify(n.data)));assert.ok(!info.token);
 a.rows[0].status="done";a.heartbeat();await n.flush();assert.equal((await b.device.info()).remote[0].status,"done");
 await a.enable("Office",true);assert.equal((await b.device.info()).remote[0].title,"PRIVATE TITLE");
 await a.device.configure({enabled:false});assert.equal((await b.device.info()).remote.length,0);
});
test("custom groups, order, folding, pending and hide converge across installations without echo",async()=>{
 const n=network(),k="conversation:abc",a=n.profile([],{[k]:{alias:"Test",folder:"New",pin:true,pending:true,other:"NEVER"},
  order:[k,"tab-7"],groups:["New"],folded:["New"],"tab-7":{alias:"LOCAL"}}),b=n.profile();
 await a.enable("One");await b.enable("Two");await n.flush();
 assert.equal(b.state.dashboard[k].alias,"Test");assert.equal(b.state.dashboard[k].pending,true);
 assert.deepEqual(b.state.dashboard.order,[k]);assert.deepEqual(b.state.dashboard.folded,["New"]);
 assert.ok(!/LOCAL|NEVER|tab-7/.test(JSON.stringify(n.data)));
 await b.storage.local.set({dashboard:{...b.state.dashboard,[k]:{folder:"Other",hide:true}}});await n.flush();
 assert.equal(a.state.dashboard[k].folder,"Other");assert.equal(a.state.dashboard[k].hide,true);
 assert.ok(a.state.dashboard["tab-7"]);
 await a.storage.local.set({dashboard:{}});await n.flush();
 assert.equal(b.state.dashboard[k],undefined);assert.ok(n.writes()<10);
});
test("reject malformed routes, omit private/blank chats, dedupe and mark stale data",async()=>{
 const n=network(),a=n.profile([row("abc","idle"),row("abc","working"),row("../hidden","working"),{...row("secret","done"),privateTab:true},{route:"new-chat",status:"idle"}]);
 await a.enable("A");
 const at=Date.now(),d=a.device;
 const r=d.remoteRows(n.data,"other",at);assert.equal(r.length,1);assert.equal(r[0].status,"working");
 assert.equal(d.remoteRows(n.data,"other",at+361000)[0].status,"stale");
 assert.equal(d.remoteRows(n.data,"other",at+86401000).length,0);
});
test("a large list respects the per-item byte limit and prioritizes work",async()=>{
 const a=network().profile();const rows=Array.from({length:300},(_,i)=>({...row("id"+i,"idle"),title:"ชื่อ".repeat(60)}));
 rows.push(row("working","working"));const pack=a.device.packet(rows,{name:"Test",titles:true},10);
 assert.ok(pack.omitted>0);assert.equal(pack.rows[0][0],"working");
 assert.ok(Buffer.byteLength(JSON.stringify(pack))<8100);
});
