const {test}=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs"),vm=require("node:vm");
const source=fs.readFileSync(__dirname+"/../turn.js","utf8");
function fixture({text="All done",role="assistant",action=true,live="",stop=false,older=false}={}){
 const el=(props={})=>({getClientRects:()=>[1],closest:()=>null,getAttribute:()=>null,querySelector:()=>null,
   querySelectorAll:()=>[],dataset:{},...props});
 const b=el({dataset:{testid:"stop-button"},disabled:true});
 const answer=el({dataset:{messageId:"a",messageAuthorRole:role},textContent:text,compareDocumentPosition:()=>older?2:4,contains:()=>false});
 const tail=el({contains:n=>n===answer,querySelectorAll:q=>q.includes("copy-turn")&&action?[el()]:q.includes('role="status"')&&live?[el({innerText:live})]:[]});
 const main=el({querySelectorAll:q=>q.startsWith('[data-message-author-role')?[answer]:q.startsWith('[data-testid^="conversation-turn-"]')?[tail]:[]});
 const document={querySelector:()=>main,getElementById:()=>null,querySelectorAll:()=>stop?[b]:[]};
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
