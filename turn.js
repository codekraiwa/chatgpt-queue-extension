// Content-script only. Never read page application state or treat prose as a completion event.
globalThis.CQTurn = (() => {
  const action = 'button[data-testid="copy-turn-action-button"],button[data-testid="good-response-turn-action-button"],button[data-testid="bad-response-turn-action-button"],button[data-testid="regenerate-turn-action-button"]';
  const live = '[data-is-streaming="true"],[data-streaming="true"],[data-message-streaming="true"],[data-testid="thinking-indicator"],[data-testid="agent-progress"],[data-testid="tool-progress"],[data-testid="working-indicator"],[data-testid="streaming-indicator"],.result-streaming';
  const status = '[role="status"],[data-testid*="progress"],[data-testid*="thinking"],[aria-live="polite"],.animate-pulse,.text-token-text-tertiary[aria-busy=true]';
  const shown = n => !!n?.getClientRects().length && !n.closest('[hidden],[aria-hidden="true"]') && getComputedStyle(n).visibility !== "hidden";
  const any = (scope,q) => [...scope.querySelectorAll(q)].some(shown);
  const stop = b => !!b && (/^stop(?:-|$)/i.test(b.dataset.testid||'') ||
    /^(stop|cancel generation|หยุด|ยกเลิกการสร้าง)/i.test(b.getAttribute("aria-label")||""));
  function isSend(b) {
    if (!shown(b) || stop(b) || b.disabled || b.getAttribute("aria-disabled")==="true") return false;
    return b.dataset.testid==="send-button" || /^(Send( prompt| message)?|ส่ง(ข้อความ|พรอมต์)?)$/i.test(b.getAttribute("aria-label")||"");
  }
  function send(editor) {
    const root=editor?.closest("form") || document;
    return [...root.querySelectorAll('button[data-testid="send-button"],button#composer-submit-button,button[aria-label^="Send"],button[aria-label^="ส่ง"]')].find(isSend);
  }
  function phase(text) {
    const s=text.trim().slice(0,100);
    if (/^(searching|browsing|looking up|กำลังค้นหา|ค้นหาเว็บ)/i.test(s)) return "Searching";
    if (/^(executing|running|using |calling |reading |writing |กำลังดำเนิน|กำลังรัน|กำลังใช้)/i.test(s)) return "Executing";
    if (/^(thinking|analy[sz]ing|reasoning|planning|กำลังคิด|กำลังวิเคราะห์)/i.test(s)) return "Analyzing";
    return /^(working|generating|กำลังทำงาน|กำลังสร้าง)/i.test(s) ? "Working" : "";
  }
  const workLabel=/^(?:worked\b|working\b|work mode\b|ทำงานเป็นเวลา|กำลังทำงาน|โหมดทำงาน)/i;
  const workIndicators='[data-testid="agent-progress"],[data-testid="tool-progress"],[data-testid="work-mode"],[data-testid="work-summary"],[data-work-mode="true"]';
  const workSelector='[data-testid="work-mode"][aria-pressed="true"],[data-mode="work"],[aria-label="Work mode"][aria-pressed="true"]';
  const ending=/^(?:completed|complete|finished|finished_successfully)$/i;
  function proof(scope,last){
    // Inspect only the current turn or its actual message, never an inner
    // step, a tool result, prose or an older response's action bar.
    const states=[scope.dataset?.turnStatus,last?.dataset?.turnStatus].filter(Boolean);
    const flags=[scope.dataset?.turnComplete,last?.dataset?.turnComplete].filter(Boolean);
    const channel=last?.dataset?.messageChannel || scope.dataset?.messageChannel;
    const blocked=states.some(s=>!ending.test(s)) || flags.some(s=>s!=="true") ||
      !!(channel && channel!=="final") ||
      [scope,last].some(n=>n?.dataset?.turnEnd==="false");
    const explicit=!blocked && (states.length>0 || flags.length>0 || channel==="final" ||
      scope.dataset?.turnEnd==="true" || last?.dataset?.turnEnd==="true");
    return {blocked,explicit};
  }
  function read() {
    const main=document.querySelector("main") || document;
    const turns=main.querySelectorAll('[data-message-author-role="assistant"],[data-message-author-role="user"]');
    const last=turns[turns.length-1];
    let userId="";
    for(let i=turns.length-1;i>=0;i--){
      if(turns[i].dataset.messageAuthorRole==="user"){
        userId=turns[i].dataset.messageId||turns[i].closest("[data-turn-id]")?.dataset.turnId||"user-"+i;
        break;
      }
    }
    const sections=main.querySelectorAll('[data-testid^="conversation-turn-"]:is(article,section,div[data-turn]),article[data-turn],section[data-turn]');
    const tail=sections[sections.length-1];
    const scope=tail || last?.closest('article,section[data-turn],[data-testid^="conversation-turn-"]') || last || main;
    const latest=last && scope.contains(last);
    const editor=document.getElementById('prompt-textarea');
    const form=editor?.closest('form') || editor?.parentElement?.parentElement;
    const stopped=[...document.querySelectorAll('button[data-testid^="stop"],button[aria-label^="Stop" i],button[aria-label^="หยุด"],button#composer-submit-button')].some(b=>shown(b)&&stop(b));
    let label='';
    let work=any(scope,workIndicators) || any(document,workSelector) ||
      !!(form && any(form,workIndicators)) || scope.dataset?.mode==="work" ||
      last?.dataset?.mode==="work" || scope.dataset?.workMode==="true";
    for(const n of scope.querySelectorAll('button,summary,[role="button"],[data-testid*="worked"]')){
      if(shown(n) && !n.closest('pre,code,[data-message-author-role="user"]') &&
         workLabel.test((n.textContent||n.getAttribute('aria-label')||'').trim())) work=true;
    }
    for(const area of new Set([scope,form,main])){
      if(!area)continue;
      for(const n of area.querySelectorAll(status)){
        if(area===main && scope!==main && n.closest('article,section[data-turn]') && !scope.contains(n))continue;
        if(!shown(n) || n.closest('pre,code,[data-message-author-role="user"],[contenteditable="true"]'))continue;
        const hint=(n.innerText||n.textContent||'').trim();
        if(workLabel.test(hint))work=true;
        label=phase(hint);
        if(label)break;
      }
      if(label)break;
    }
    const busy=!!(stopped || label || any(scope,live) || any(main,'[data-is-streaming="true"],[data-streaming="true"],[data-testid="agent-progress"],[data-testid="tool-progress"]') || any(scope,'[aria-busy="true"]') ||
      scope.getAttribute?.('aria-busy')==='true' || form && (form.getAttribute('aria-busy')==='true'||any(form,'[aria-busy="true"]')));
    const role=latest ? last.dataset.messageAuthorRole : tail?.dataset.turn;
    const content=role==="assistant" && latest ? (last.textContent||'').trim() : '';
    const workedOnly=/^(?:worked(?: for)?|thought for|ทำงานเป็นเวลา|คิดเป็นเวลา)\s*[\d .:smhก-๙]*$/i.test(content) || /^(?:worked|thought)(?: for)?(?:\s+\d+\s*(?:[smh]|seconds?|minutes?|hours?))*[. …]*$/i.test(content);
    work ||= workLabel.test(content) || label==="Executing" || label==="Working";
    const {explicit,blocked}=proof(scope,last);
    const controls=new Set();
    if(latest && role==="assistant"){
      for(const n of scope.querySelectorAll(action)){
        if(!shown(n) || n.disabled || n.getAttribute("aria-disabled")==="true" ||
           n.closest("pre,code") || last.contains(n) || !(last.compareDocumentPosition(n)&4))continue;
        controls.add(n.dataset.testid);
      }
    }
    const copy=controls.has("copy-turn-action-button");
    const feedback=controls.has("good-response-turn-action-button") &&
      controls.has("bad-response-turn-action-button");
    const candidate=!!(latest && role==="assistant" && userId && !busy && content && !workedOnly &&
      !blocked && copy && !scope.querySelector('[data-testid="conversation-turn-error"]'));
    const terminal=candidate && explicit;
    const end=terminal || (candidate && !work && feedback);
    const id=last?.dataset.messageId || scope.id || (turns.length+':'+role);
    return {busy,userId,phase:label,role,work,candidate,terminal,final:end,id,
      signature:JSON.stringify([userId,id,content,explicit,feedback]),
      blank:!last&&!tail,root:scope};
  }
  return {read,stop,send,isSend,phase};
})();
