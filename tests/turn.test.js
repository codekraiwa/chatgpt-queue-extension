const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),vm=require("node:vm");
const source=fs.readFileSync(__dirname+"/../turn.js","utf8");
function fixture({text="All done",role="assistant",action=true,live="",history=false,picker=false,outside=false,finishedStep=false,stop=false,older=false,feedback=true,turn={},message={},inside=false,hasUser=true}={}){
 const el=(props={})=>({getClientRects:()=>[1],closest:()=>null,getAttribute:()=>null,querySelector:()=>null,
   querySelectorAll:()=>[],dataset:{},...props});
 const b=el({dataset:{testid:typeof stop==="string"?stop:"stop-button"},disabled:true});
 const past=el({dataset:{testid:"tool-progress"},closest:q=>q.includes("article")?{contains:()=>false,compareDocumentPosition:()=>4}:null});
 const external=el({dataset:{testid:"agent-progress"},matches:q=>outside==="running" && q.includes('data-status="running"')});
 const step=el({dataset:{testid:"tool-progress",status:"completed"},matches:()=>false,
   closest:q=>q.includes("tool-progress")?step:null});
 const user=el({compareDocumentPosition:()=>4,dataset:{messageId:"u1",messageAuthorRole:"user"}});
 const answer=el({dataset:{messageId:"a",messageAuthorRole:role,...message},textContent:text,compareDocumentPosition:()=>older?2:4,contains:()=>inside});
 const actions=["copy-turn-action-button",...(feedback?["good-response-turn-action-button","bad-response-turn-action-button"]:[])].map(testid=>el({dataset:{testid}}));
 const tail=el({dataset:turn,contains:n=>n===answer || n===step,querySelectorAll:q=>q.includes("tool-progress")&&finishedStep?[step]:q.includes("copy-turn")&&action?actions:q.includes('role="status"')&&live?[el({innerText:live,closest:q=>picker&&q.includes("aria-haspopup")?{}:null})]:[]});
 const main=el({querySelectorAll:q=>q.startsWith('[data-message-author-role')?(hasUser?[user,answer]:[answer]):q.startsWith('[data-testid^="conversation-turn-"]')?[tail]:q.includes("tool-progress")?(history?[past]:outside?[external]:[]):[]});
 const document={querySelector:()=>main,getElementById:()=>null,querySelectorAll:q=>stop&&q.includes("stop")?[b]:[]};
 const api=vm.runInNewContext(source+"\nCQTurn",{document,getComputedStyle:()=>({visibility:"visible"})});
 return {api,el};
}
test("Worked and thought headers do not complete a turn",()=>{
 for(const text of ["Worked","Worked for 1m 23s","Worked for 3 minutes","Thought for 8s","ทำงานเป็นเวลา 1 นาที"]){
   assert.equal(fixture({text}).api.read().final,false,text);
 }
});
test("require action controls belonging to the last assistant response",()=>{
 for(const item of [{action:false},{role:"user"},{older:true},{text:""}])assert.equal(fixture(item).api.read().final,false);
 assert.equal(fixture().api.read().final,true);
});
test("active phases outrank an apparent final answer",()=>{
 for(const [live,phase] of [["Analyzing data","Analyzing"],["Searching the web","Searching"],["Running code","Executing"],["กำลังค้นหา","Searching"]]){
   const result=fixture({live}).api.read();assert.equal(result.phase,phase);assert.equal(result.final,false);
 }
 assert.equal(fixture({stop:true}).api.read().busy,true);
});
test("submit ID alone is unsafe, disabled and stop controls rejected",()=>{
 const {api,el}=fixture();
 const button=el({id:"composer-submit-button"});assert.equal(api.isSend(button),false);
 button.dataset.testid="send-button";assert.equal(api.isSend(button),true);
 button.getAttribute=k=>k==="aria-label"?"Stop streaming":null;assert.equal(api.isSend(button),false);
 button.dataset.testid="stop-button";button.getAttribute=()=>"Send";assert.equal(api.isSend(button),false);
});

test("Worked with prose never completes on Copy, even with both rating buttons",()=>{
 for(const feedback of [false,true])for(const sample of [{live:"Worked for 42s"},{text:"Worked for 1m 7s\nInterim response"}]){
  const t=fixture({...sample,feedback}).api.read();
  assert.equal(t.work,true);assert.equal(t.final,false);assert.equal(t.candidate,true);
 }
});
test("terminal evidence applies only to the latest assistant turn",()=>{
 for(const sample of [{turn:{turnStatus:"completed"}},{turn:{turnEnd:"true"}},{message:{messageChannel:"final"}}]){
  const t=fixture({live:"Worked for 42s",...sample}).api.read();
  assert.equal(t.terminal,true);assert.equal(t.final,true);
 }
 for(const sample of [{turn:{turnStatus:"running"}},{turn:{turnEnd:"false"}},{turn:{turnStatus:"cancelled"}},
   {message:{messageChannel:"commentary"}},{stop:true},{action:false},{inside:true},{hasUser:false},{older:true}]){
  const t=fixture({live:"Worked for 42s",turn:{turnComplete:"true"},...sample}).api.read();
  assert.equal(t.final,false,JSON.stringify(sample));
 }
});
test("copy alone is insufficient even if work mode was not recognized",()=>{
 assert.equal(fixture({feedback:false}).api.read().final,false);
});

test("earlier tool progress and Stop reading cannot keep a completed answer running",()=>{
 for(const v of [{history:true},{stop:"stop-reading-button"},{finishedStep:true}]){
   const t=fixture({...v,turn:{turnStatus:"completed"}}).api.read();
   assert.equal(t.busy,false,JSON.stringify(v));assert.equal(t.terminal,true);
 }
});
test("a live global tool, Stop or streaming still blocks a completed marker",()=>{
 for(const v of [{outside:true},{stop:true},{live:"Searching"}]){
   const t=fixture({...v,turn:{turnStatus:"completed"}}).api.read();
   assert.equal(t.busy,true);assert.equal(t.final,false);
 }
});
test("Thinking menu is a setting but live Thinking is active",()=>{
 const t=fixture({live:"Thinking",picker:true}).api.read();
 assert.equal(t.busy,false);assert.equal(t.replyVisible,true);
 const actual=fixture({live:"Thinking"}).api.read();
 assert.equal(actual.busy,true);assert.equal(actual.replyVisible,false);
});
test("passive indicator with a toolbar has a visible answer but cannot release FIFO",()=>{
 const t=fixture({outside:true,live:"Worked for 7m 30s"}).api.read();
 assert.equal(t.replyVisible,true);assert.equal(t.busy,true);assert.equal(t.final,false);
 assert.equal(t.reason,"Progress indicator");
 for(const args of [{outside:"running"},{stop:true},{live:"Searching"},{action:false},{older:true},{text:"Worked for 7m 30s"},{turn:{turnStatus:"running"}}]){
   assert.equal(fixture(args).api.read().replyVisible,false,JSON.stringify(args));
 }
});

