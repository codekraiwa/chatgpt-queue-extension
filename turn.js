// Content-script only. Never read page application state or treat prose as a completion event.
const CQTurn = (() => {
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
    for(const area of new Set([scope,form,main])){
      if(!area)continue;
      for(const n of area.querySelectorAll(status)){
        if(area===main && scope!==main && n.closest('article,section[data-turn]') && !scope.contains(n))continue;
        if(!shown(n) || n.closest('pre,code,[data-message-author-role="user"],[contenteditable="true"]'))continue;
        label=phase(n.innerText||n.textContent||'');
        if(label)break;
      }
      if(label)break;
    }
    const busy=!!(stopped || label || any(scope,live) || any(main,'[data-is-streaming="true"],[data-streaming="true"],[data-testid="agent-progress"],[data-testid="tool-progress"]') || any(scope,'[aria-busy="true"]') ||
      scope.getAttribute?.('aria-busy')==='true' || form && (form.getAttribute('aria-busy')==='true'||any(form,'[aria-busy="true"]')));
    const role=latest ? last.dataset.messageAuthorRole : tail?.dataset.turn;
    const content=role==="assistant" && latest ? (last.textContent||'').trim() : '';
    const workedOnly=/^(?:worked(?: for)?|thought for|ทำงานเป็นเวลา|คิดเป็นเวลา)\s*[\d .:smhก-๙]*$/i.test(content) || /^(?:worked|thought)(?: for)?(?:\s+\d+\s*(?:[smh]|seconds?|minutes?|hours?))*[. …]*$/i.test(content);
    const end=!!(latest && role==="assistant" && !busy && content && !workedOnly &&
      !scope.querySelector('[data-testid="conversation-turn-error"]') &&
      [...scope.querySelectorAll(action)].some(n=>shown(n) && !n.disabled && !n.closest('pre,code,[hidden],[aria-hidden="true"]') && (last.compareDocumentPosition(n)&4 || last.contains(n))));
    const id=last?.dataset.messageId || scope.id || (turns.length+':'+role);
    return {busy,userId,phase:label,role,final:end,id,signature:id+'|'+content,
      blank:!last&&!tail,root:scope};
  }
  return {read,stop,send,isSend,phase};
})();
