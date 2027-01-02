// Content-script only. Never read page application state or treat prose as a completion event.
globalThis.CQTurn = (() => {
  const action = 'button[data-testid="copy-turn-action-button"],button[aria-label="Copy" i],button[aria-label="Copy response" i],button[aria-label="Copy message" i],button[aria-label="คัดลอก"],button[data-testid="good-response-turn-action-button"],button[data-testid="bad-response-turn-action-button"],button[data-testid="regenerate-turn-action-button"],button[aria-label^="Good response" i],button[aria-label^="Bad response" i],button[aria-label^="คำตอบที่ดี"],button[aria-label^="คำตอบที่ไม่ดี"]';
  const toolbar = 'button[data-testid="share-turn-action-button"],button[data-testid="read-aloud-turn-action-button"],button[data-testid="more-turn-action-button"],button[aria-label^="Read aloud" i],button[aria-label^="More actions" i],button[aria-label^="เพิ่มเติม"],button[aria-label^="Share" i],button[aria-label^="อ่านออกเสียง"],button[aria-label^="แชร์"]';
  const stream = '[data-is-streaming="true"],[data-streaming="true"],[data-message-streaming="true"],[data-testid="streaming-indicator"],.result-streaming';
  const live = '[data-is-streaming="true"],[data-streaming="true"],[data-message-streaming="true"],[data-testid="thinking-indicator"],[data-testid="agent-progress"],[data-testid="tool-progress"],[data-testid="working-indicator"],[data-testid="streaming-indicator"],.result-streaming';
  const status = '[role="status"],[data-testid*="progress"],[data-testid*="thinking"],[aria-live="polite"],.animate-pulse,.text-token-text-tertiary[aria-busy=true]';
  const shown = n => !!n?.getClientRects().length && !n.closest('[hidden],[aria-hidden="true"]') && getComputedStyle(n).visibility !== "hidden";
  const any = (scope,q) => [...scope.querySelectorAll(q)].some(shown);
  const navigation='nav,aside[aria-label*=sidebar i],[role="navigation"],#sidebar,#stage-slideover-sidebar,[data-testid="sidebar"],#cq-extension-panel,#cq-multichat';
  const readyControl='button[aria-label^="Send" i],button[aria-label^="ส่ง"],button[data-testid="send-button"],button[data-testid="composer-speech-button"],button[data-testid="voice-mode-button"],button[data-testid="composer-voice-button"],button[aria-label*="voice chat" i],button[aria-label*="voice mode" i],button[aria-label*="start voice" i],button[aria-label*="โหมดเสียง"],button#composer-submit-button';
  // Composer transitions can keep both old and new controls mounted.
  // A non-empty ClientRect list also includes scale(0) and opacity:0 nodes.
  // Never infer that an off-screen/background tab has stopped working.
  function painted(b){
    if(!shown(b))return false;
    const rect=b.getBoundingClientRect?.();
    if(rect && (!rect.width || !rect.height))return false;
    if(b.checkVisibility)return b.checkVisibility({checkOpacity:true,opacityProperty:true,visibilityProperty:true});
    for(let n=b;n;n=n.parentElement)if(getComputedStyle(n).opacity==="0")return false;
    return true;
  }
  function stop(b){
    if(!b)return false;
    const id=b.dataset.testid||"", label=b.getAttribute("aria-label")||"";
    if(/^stop-(?:read-aloud|reading|audio|speech|playback|dictation|recording|voice)(?:-|$)/i.test(id) ||
       /^(?:stop (?:read aloud|reading|audio|speech|playback|dictation|recording|voice)\b|หยุด(?:อ่าน|เล่นเสียง|บันทึกเสียง))/i.test(label))return false;
    return /^stop(?:-|$)/i.test(id) || /^(stop|cancel generation|หยุด|ยกเลิกการสร้าง)/i.test(label);
  }
  function composer(){
    const valid=n=>n && shown(n) && !n.closest('#cq-extension-panel,nav,aside,[data-message-author-role]') &&
      !n.disabled && !n.readOnly && n.getAttribute("contenteditable")!=="false";
    const primary=document.getElementById("prompt-textarea");
    if(valid(primary))return primary;
    return [...document.querySelectorAll('#prompt-textarea,form [contenteditable="true"][data-virtualkeyboard="true"],form [contenteditable="true"].ProseMirror,form textarea[placeholder*="Message"]')].find(valid) || null;
  }
  function composerRoot(editor){
    return editor?.closest('form') || editor?.closest('[data-testid="composer"],#composer') || editor?.parentElement?.parentElement;
  }
  function outsideChat(b){
    return !!b.closest(navigation) && !b.closest('article,[data-turn],[data-testid^="conversation-turn-"]');
  }
  function composerStop(b,form=composerRoot(composer())){
    return stop(b) && !outsideChat(b) && !!(form?.contains(b) || b.id==="composer-submit-button");
  }
  // During a composer transition both icons may have a box and opacity 1.
  // Only the same slot with the new control actually on top can retire Stop.
  function replacedStop(old,next,form){
    if(!form?.contains(old) || !form.contains(next) || !document.elementFromPoint ||
       !old.getBoundingClientRect || !next.getBoundingClientRect)return false;
    const a=old.getBoundingClientRect(), b=next.getBoundingClientRect();
    if(!a.width || !a.height || Math.abs(a.left+a.width/2-b.left-b.width/2)>2 ||
       Math.abs(a.top+a.height/2-b.top-b.height/2)>2 ||
       b.width<a.width-2 || b.height<a.height-2)return false;
    const hit=document.elementFromPoint(a.left+a.width/2,a.top+a.height/2);
    return hit===next || (hit && next.contains(hit));
  }
  function isSend(b) {
    if (!painted(b) || stop(b) || b.disabled || b.getAttribute("aria-disabled")==="true") return false;
    const label=(b.getAttribute("aria-label")||"").trim();
    if(/^(?:queue|schedule|add to queue|เพิ่มเข้าคิว|ส่งเข้าคิว)/i.test(label))return false;
    return b.dataset.testid==="send-button" || /^(Send( prompt| message)?|ส่ง(ข้อความ|พรอมต์)?)(?:\s*\((?:Enter|Return|↵)\))?$/i.test(label);
  }
  function send(editor) {
    const root=composerRoot(editor);
    if(!root)return null;
    return [...root.querySelectorAll('button[data-testid="send-button"],button#composer-submit-button,button[aria-label^="Send" i],button[aria-label^="ส่ง"]')].find(isSend);
  }
  function voiceButton(n){
    return painted(n) && !n.disabled && n.getAttribute("aria-disabled")!=="true" && !stop(n) &&
      (/^(composer-speech-button|voice-mode-button|composer-voice-button)$/.test(n.dataset.testid||"") ||
       /voice mode|voice chat|start voice|โหมดเสียง/i.test(n.getAttribute("aria-label")||""));
  }
  function voiceReady(editor){
    const root=composerRoot(editor);
    return !!root && [...root.querySelectorAll(readyControl)].some(voiceButton);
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
  function beforeRequest(n,user){
    if(!user || !n)return false;
    const parent=n.closest('article,section[data-turn],div[data-turn]');
    return !!(parent && !parent.contains(user) && (parent.compareDocumentPosition(user)&4));
  }
  const authors='[data-message-author-role="assistant"],[data-message-author-role="user"],[data-message-role="user"],[data-message-role="assistant"]';
  const sectionsQuery='[data-testid^="conversation-turn-"]:is(article,section,div),article[data-turn],section[data-turn],div[data-turn="assistant"],div[data-turn="user"],[data-turn-id]:is(article,section),[data-testid="user-message"],[data-testid="assistant-message"]';
  const region='main,[role="main"],[role="log"],#thread,[data-testid="conversation-thread"],[data-testid="conversation-panel"]';
  const ignore=n=>n.closest(navigation+',dialog,[role="dialog"],[hidden],[inert],[aria-hidden="true"],pre,code');
  // A layout can leave the first <main> mounted while moving the actual
  // conversation to a sibling. Prefer the editor's own region. Never merge
  // two transcripts or consult sidebar previews.
  function transcript(editor=composer()){
    const local=editor?.closest(region);
    const primary=local || document.querySelector("main");
    const anchors=authors+','+sectionsQuery+','+audioButton;
    if(primary && !ignore(primary) && (!primary.querySelector || (shown(primary) && primary.querySelector(anchors))))return primary;
    const roots=new Set();
    for(const n of document.querySelectorAll(anchors)){
      if(ignore(n) || !shown(n))continue;
      const root=n.closest(region);
      if(root && !ignore(root))roots.add(root);
    }
    if(roots.size===1)return [...roots][0];
    // The outer shell can be a generic div rather than a main landmark.
    // Resolve only a unique ancestor shared with the active editor.
    if(!roots.size && editor?.parentElement && document.querySelector(anchors)){
      for(let p=editor.parentElement;p && p!==document.body;p=p.parentElement){
        if(p.querySelector(anchors) && !ignore(p))return p;
      }
    }
    return primary || document;
  }
  function roleOf(n){
    const d=n?.dataset;
    if(!d)return "";
    const role=d.messageAuthorRole || d.messageRole || d.turn;
    if(role==="assistant" || role==="user")return role;
    if(d.testid==="user-message")return "user";
    if(d.testid==="assistant-message")return "assistant";
    // Only accessibility headings outside message content are structural.
    const h=n.querySelector?.('h4.sr-only,h5.sr-only,h6.sr-only,[role="heading"].sr-only');
    if(!h || h.closest('pre,code,.markdown,[data-message-content]'))return "";
    const name=(h.textContent||"").trim().replace(/[：:]$/,"").trim();
    if(/^(you said|คุณพูดว่า|คุณกล่าวว่า)$/i.test(name))return "user";
    return /^(chatgpt said|chatgpt พูดว่า|chatgpt กล่าวแล้ว|chatgpt กล่าวว่า)$/i.test(name)?"assistant":"";
  }
  const turnKey=n=>n?.dataset?.messageId || n?.dataset?.turnId ||
    (/^conversation-turn-(?:\d+|[0-9a-f-]{16,})$/i.test(n?.dataset?.testid||"")?n.dataset.testid:"");
  // Work layouts can omit all of the usual author / turn attributes.
  // Anchor the fallback to a single response bar at the END of the thread.
  // Labels, the composer and a duration caption alone never complete a turn.
  const audioButton='button[data-testid="read-aloud-turn-action-button"],button[aria-label^="Read aloud" i],button[title^="Read aloud" i],button[aria-label^="อ่านออกเสียง"],button[title^="อ่านออกเสียง"]';
  const outsideReply='form,header,footer,nav,aside,[role="dialog"],[contenteditable="true"],[hidden],[aria-hidden="true"],.sr-only,#cq-extension-panel,#cq-multichat';
  const partial='[data-message-channel="commentary"],[data-message-channel="analysis"],[data-message-author-role="tool"],[data-testid="tool-progress"],[data-testid="agent-progress"],[data-turn-end="false"],[data-turn-complete="false"],[data-turn-status="running"],[data-turn-status="in_progress"],[data-turn-status="streaming"],[data-testid="conversation-turn-error"]';
  const localKeys=new WeakMap();
  let localIndex=0;
  function nodeKey(n){
    if(!localKeys.has(n))localKeys.set(n,'view-'+(++localIndex));
    return localKeys.get(n);
  }
  const transcriptPart='article,[role="article"],[data-message-id],[data-message-author-role],[data-turn],[data-turn-id],[data-testid^="conversation-turn-"],.markdown,.prose,[data-message-content],[data-testid="message-content"],.whitespace-pre-wrap,[class*="user-message-bubble"],[class*="message-surface"],[data-testid="user-message"],pre,code';
  const unsafeTail=transcriptPart+','+live+','+partial+',[aria-busy="true"],[role="progressbar"],[data-status="running"],[role="alert"]';
  function threadNotice(n){
    // Some Work pages put this UI hint in the transcript, outside <footer>.
    // Match the entire block. A later bubble or tool always blocks the queue.
    const text=n.textContent.replace(/[\s\u200b]+/g," ").trim();
    if(!/^(?:ChatGPT can make mistakes\.\s*Check important info\.?|ChatGPT อาจทำผิดพลาด(?:ได้)?\s*(?:คุณควร|โปรด|ควร)ตรวจสอบข้อมูลสำคัญ\.?)$/i.test(text))return false;
    const protectedPart=unsafeTail+',img,video,button,[role="button"],input,textarea,[contenteditable="true"]';
    return !n.closest(unsafeTail) && !n.matches(protectedPart) && !n.querySelector(protectedPart);
  }
  function adjacentBlock(start,root,forward,editor,diagnostics){
    // Follow the DOM order across nested wrappers. Do not reuse an old
    // footer if a new bubble, response or tool has appeared after it.
    for(let el=start;el && el!==root;el=el.parentElement){
      for(let n=forward?el.nextElementSibling:el.previousElementSibling;n;
          n=forward?n.nextElementSibling:n.previousElementSibling){
        if(n.matches(outsideReply) || n===editor || !shown(n) || n.matches('[data-testid="scroll-to-bottom-button"],button[aria-label="Scroll to bottom" i]'))continue;
        if(n.contains(editor) && ![...n.querySelectorAll(audioButton+','+unsafeTail)].some(
          child=>!editor.contains(child) && !child.contains(editor) && !child.closest(outsideReply)))continue;
        if(forward && threadNotice(n)){diagnostics.notice=true;continue;}
        const elements='img,video,button,'+(forward?unsafeTail:live);
        if(n.textContent.trim() || n.matches(elements) || n.querySelector(elements))return n;
      }
    }
    return null;
  }
  // Compare a whole submitted message. Formatting marks and UI controls
  // are not prompt text. Keep actual numbers, punctuation and words.
  const normalizePrompt=value=>(value||"").normalize("NFC").replace(/[\u200b\u200e\u200f\u2060\ufeff]/g,"").trim().replace(/\s+/g," ");
  const promptChrome='button,summary,svg,time,[role="button"],[aria-hidden="true"],[hidden],.sr-only,[data-testid="message-actions"]';
  function matchesPrompt(node,wanted){
    if(!node || !wanted || !shown(node) || node.closest(outsideReply+',pre,code,'+partial))return false;
    if(normalizePrompt(node.innerText||node.textContent)===wanted)return true;
    // A browser-generated list marker is absent from innerText. Rebuild
    // it only for a single list item covering the whole submitted text.
    let clean=node;
    if(node.querySelector(promptChrome) && node.cloneNode){
      clean=node.cloneNode(true);
      for(const n of clean.querySelectorAll(promptChrome))n.remove();
      if(normalizePrompt(clean.textContent)===wanted)return true;
    }
    const list=/^(OL|UL)$/.test(clean.tagName)?clean:clean.querySelector("ol,ul");
    if(!list || list.children?.length!==1 || list.firstElementChild?.tagName!=="LI" ||
       normalizePrompt(clean.textContent)!==normalizePrompt(list.textContent))return false;
    if(list.tagName==="UL")return "- "+normalizePrompt(list.textContent)===wanted;
    const number=list.firstElementChild.getAttribute("value")??list.getAttribute("start")??"1";
    return number+". "+normalizePrompt(list.textContent)===wanted;
  }
  // Walk back only to the preceding response's controls. A detached
  // wrapper, a tool output, or an intervening message is not a receipt.
  function betweenReplies(body,older,main){
    if(!older || !(older.compareDocumentPosition(body)&4))return null;
    let budget=64;
    for(let el=body;el && el!==main;el=el.parentElement){
      for(let n=el.previousElementSibling;n;n=n.previousElementSibling){
        if(--budget<0 || n===older || n.contains(older))return null;
        if(!shown(n) || n.matches(outsideReply))continue;
        if(n.matches(partial+','+live+',pre,code') || n.querySelector(partial+','+live+','+audioButton+',pre,code'))return null;
        if(n.matches(promptChrome) || !normalizePrompt(n.textContent))continue;
        // Ignore a wrapper made entirely of actions, not a different question.
        if(!n.cloneNode || !n.querySelector(promptChrome))return n;
        const copy=n.cloneNode(true);
        for(const c of copy.querySelectorAll(promptChrome))c.remove();
        if(normalizePrompt(copy.textContent))return n;
      }
    }
    return null;
  }
  function responseBar(audio,main,editor){
    let bar=null;
    for(let p=audio.parentElement;p && p!==main;p=p.parentElement){
      if(p.contains(editor) || p.querySelector('.markdown,[data-message-content],article,pre'))break;
      const buttons=[...p.querySelectorAll("button")].filter(b=>shown(b) && !b.disabled && b.getAttribute("aria-disabled")!=="true");
      if(buttons.length>10)break;
      const label=b=>(b.getAttribute("aria-label")||b.getAttribute("title")||"").trim();
      const copies=buttons.filter(b=>b.dataset.testid==="copy-turn-action-button" || /^(copy(?: response| message)?|คัดลอก(?:ข้อความ)?)$/i.test(label(b)));
      const shares=buttons.filter(b=>b.dataset.testid==="share-turn-action-button" || /^(share\b|แชร์)/i.test(label(b)));
      if(copies.length===1 && shares.length===1 && buttons.indexOf(copies[0])<buttons.indexOf(audio) &&
         buttons.indexOf(audio)<buttons.indexOf(shares[0])){bar=p;break;}
    }
    return bar;
  }
  const prose='.markdown,[data-message-content],[data-testid="message-content"],.prose';
  function replyBefore(bar,main,editor,diagnostics={}){
    const previous=n=>adjacentBlock(n,main,false,editor);
    let answer=previous(bar);
    // A separate browser preview can trail the prose. Never count a
    // standalone preview as the answer or as the queue's prompt echo.
    if(answer && /ChatGPT['’]s browser\s*$/i.test(answer.textContent) &&
       (answer.matches('a,button,[role="button"],[role="link"]') || answer.querySelector("img")) &&
       !answer.matches(transcriptPart) && !answer.querySelector(transcriptPart)){
      if(answer.closest(unsafeTail) || answer.querySelector(unsafeTail))return null;
      answer=previous(answer);
    }
    diagnostics.step="No separate reply";
    if(!answer || answer.closest(partial) || answer.querySelector(partial+','+audioButton+','+live))return null;
    const body=answer.matches(prose)?answer:[...answer.querySelectorAll(prose)].filter(shown).at(-1) || answer;
    const content=body.textContent.trim();
    if(!content || /^(worked\b|working\b|thought for\b|ทำงานเป็นเวลา|กำลังทำงาน)/i.test(content) ||
       body.closest('pre,code,[data-turn="user"],[data-message-author-role="user"]'))return null;
    return {answer,body,content};
  }
  function fromToolbar(main,editor,ready,diagnostics,expected){
    if(!editor || !main.querySelectorAll)return null;
    const bars=[...main.querySelectorAll(audioButton)].reverse();
    const audio=bars.find(n=>!n.closest(outsideReply+',pre,code,'+partial) && shown(n) && !n.disabled);
    if(!audio){
      diagnostics.step=main.querySelector(action)?"Copy or rating found · no audio control":"No response controls";
      return null;
    }
    diagnostics.step="Audio only";
    const bar=responseBar(audio,main,editor);
    if(!bar)return null;
    diagnostics.step="Content after controls";
    const later=adjacentBlock(bar,main,true,editor,diagnostics);
    if(later){
      const has=q=>later.matches(q) || later.querySelector(q);
      diagnostics.step+=" · "+(has(unsafeTail)?"Message or activity":has("img,video")?"Media":has("button")?"Button":"Text");
      return null;
    }
    const reply=replyBefore(bar,main,editor,diagnostics);
    if(!reply)return null;
    const {answer,body,content}=reply;
    const previous=n=>adjacentBlock(n,main,false,editor);
    diagnostics.step="Check previous step";
    let request=previous(answer);
    const historyButton='button,summary,[role="button"],[data-testid="work-summary"]';
    if(request && /^(worked for|thought for|ทำงานเป็นเวลา|คิดเป็นเวลา)\s*\d/i.test(request.textContent.trim()) &&
       (request.matches(historyButton) || request.querySelector(historyButton))){
      if(request.closest(partial) || request.querySelector(partial+','+live) ||
         request.getAttribute("aria-expanded")==="true")return null;
      request=previous(request);
    }
    // A final response can follow a screenshot, or the previous prompt
    // may already have been virtualized. That does not prove delivery of
    // any queue entry. Report missing and mismatched prompts separately.
    if(request && (request.closest(partial) || request.querySelector(partial+','+live)))return null;
    const explicitBubble='[class*="user-message-bubble"],[class*="message-surface"],[data-testid="user-message"],[data-testid="user-message-bubble"]';
    const bubble=explicitBubble+',.whitespace-pre-wrap';
    const normalize=normalizePrompt;
    const wanted=normalize(expected);
    let user=null,echoMatched=false,imageOnly=false;
    if(request && !request.querySelector(audioButton) && !request.matches(audioButton)){
      const marked=request.matches(bubble)?request:request.querySelector(bubble);
      const search=marked || request;
      const history=/^(worked for|thought for|ทำงานเป็นเวลา|คิดเป็นเวลา)\s*\d/i;
      if(history.test(search.textContent.trim()))return null;
      if(wanted){
        // Scope the comparison to the nearest request, excluding earlier
        // answers, inline examples and assistant tool output.
        const matches=n=>matchesPrompt(n,wanted);
        if(matches(search))user=search;
        else if(!request.matches(prose)){
          user=[...search.querySelectorAll(bubble+',p,[data-message-content],.markdown')].reverse().find(matches);
        }
        echoMatched=!!user;
      }
      if(!user && (marked || (!request.matches(prose) && !request.querySelector(prose)))){
        if(normalize(search.textContent))user=search;
        else {
          const img=search.matches("img")?search:search.querySelector("img");
          if(img && shown(img)){user=search;imageOnly=true;}
        }
      }
    }
    // In Work mode, conversation wrappers can interleave the question,
    // history and answer. Bound pairing by the preceding response toolbar.
    // Never search older answers for the expected prompt.
    const older=bars.slice(bars.indexOf(audio)+1).find(n=>!n.closest(outsideReply+',pre,code,'+partial));
    const inTurn=n=>shown(n) && !body.contains(n) && !n.contains(body) &&
      !!(n.compareDocumentPosition(body)&4) && (!older || !!(older.compareDocumentPosition(n)&4)) &&
      !n.closest(outsideReply+',pre,code,'+partial);
    const embedded=answer!==body && [...answer.querySelectorAll(bubble)].reverse().find(inTurn);
    const nearest=embedded || ((!user || (wanted && !echoMatched)) &&
      [...main.querySelectorAll(explicitBubble)].reverse().find(n=>inTurn(n) && !n.closest(prose)));
    if(nearest){
      user=nearest;
      imageOnly=!normalize(user.textContent);
      echoMatched=matchesPrompt(user,wanted);
    }
    if(!nearest && !user?.matches?.(explicitBubble) && (!user || !echoMatched)){
      const found=betweenReplies(body,older,main);
      if(found && !found.matches(prose) && !found.querySelector(prose)){
        user=found;echoMatched=matchesPrompt(found,wanted);imageOnly=false;
      }
    }
    if(!(body.compareDocumentPosition(bar)&4))return null;
    if(user && (!shown(user) || !(user.compareDocumentPosition(body)&4)))return null;
    const footerOnly=!user || imageOnly;
    const id=nodeKey(body),userId=user?nodeKey(user):"";
    const promptMissing=!user && (!request || request.matches(audioButton) || !!request.querySelector(audioButton));
    const source=wanted && !echoMatched?(promptMissing?"Prompt not visible":"Prompt differs"):imageOnly?"Image prompt":!user?"Reply only":echoMatched?"Prompt matched":"Paired prompt and reply";
    return {structural:true,role:"assistant",identified:!!user,footerOnly,echoMatched,candidate:true,footer:true,grouped:true,
      busy:false,direct:false,work:true,ready,workReply:ready,final:ready,manualCandidate:false,
      userNode:user,userId,id,replyText:content,control:audio,previousControl:older,promptMissing,
      controlCount:bars.length-bars.indexOf(audio),
      // Only used if the previous row was remounted. Verify its own
      // complete controls and body without scanning the chat history.
      predecessorMatches(text){
        if(!text || !older?.isConnected || !shown(older) || older.disabled ||
           !(older.compareDocumentPosition(body)&4))return false;
        const before=responseBar(older,main,editor);
        return !!before && replyBefore(before,main,editor)?.content===text;
      },
      signature:JSON.stringify(["paired",user?.textContent.trim()||"",content]),
      root:answer,transcriptRoot:main,blank:false,unmapped:false,
      reason:ready?"Latest response controls":"Waiting for composer",
      evidence:(ready?"Ready":"No ready button")+" · "+source+" · Copy+Audio+Share"+(diagnostics.notice?" · Notice skipped":"")};
  }
  function read(expected="") {
    const editor=composer();
    const main=transcript(editor);
    const turns=[...main.querySelectorAll(authors)].filter(n=>!ignore(n));
    let last=turns[turns.length-1];
    let userId="", user=null;
    for(let i=turns.length-1;i>=0;i--){
      if(roleOf(turns[i])==="user"){
        user=turns[i];
        userId=turns[i].dataset.messageId||turns[i].closest("[data-turn-id]")?.dataset.turnId||"user-"+i;
        break;
      }
    }
    let sections=[...main.querySelectorAll(sectionsQuery)].filter(n=>!ignore(n) &&
      (n.dataset.turn || !n.dataset.testid || turnKey(n) || roleOf(n)));
    if(!sections.length && !turns.length)
      sections=[...main.querySelectorAll('article,section')].filter(n=>!ignore(n) && roleOf(n));
    // Inner message wrappers can omit the action bar and turn ID.
    // Keep the outer turn when both wrappers describe the same message.
    const outer=n=>n?.closest?.('article[data-turn],section[data-turn],article[data-turn-id],section[data-turn-id],article[data-testid^="conversation-turn-"],section[data-testid^="conversation-turn-"]');
    const tail=sections.at(-1);
    const wrapper=outer(tail);
    const scope=(wrapper && (!roleOf(wrapper) || roleOf(wrapper)===roleOf(tail)) ? wrapper : tail) ||
      last?.closest('article,section[data-turn],[data-testid^="conversation-turn-"]') || last || main;
    let promptContainer;
    for(let i=sections.length-1;i>=0;i--){
      if(roleOf(sections[i])==="user"){promptContainer=sections[i];break;}
    }
    if(promptContainer && (!user || (!user.contains?.(promptContainer) &&
       !promptContainer.contains(user) && (user.compareDocumentPosition(promptContainer)&4)))){
      user=promptContainer;userId=turnKey(user);
    }
    const author=last && scope.contains(last)?last:null;
    const role=roleOf(author) || roleOf(tail) || (scope!==main ? roleOf(scope) : "");
    let body=null,answerParts=[];
    if(role==="assistant" && (!scope.dataset?.turn || scope.dataset.turn==="assistant")){
      const bodies=(author||scope).querySelectorAll('[data-message-content],.markdown,[data-testid="message-content"]');
      answerParts=[...bodies].filter(n=>shown(n) && (n.textContent||"").trim() &&
        !n.closest('pre,code,[data-message-author-role="user"],[data-testid="agent-progress"],[data-testid="tool-progress"],[data-testid="work-summary"]'));
      body=answerParts.at(-1);
      if(body)last=body;
    }
    const latest=!!(last && scope.contains(last) && (!scope.dataset?.turn || scope.dataset.turn===role) &&
      (!turns.length || author || (turns[turns.length-1].compareDocumentPosition(last)&4)));
    const answerId=turnKey(author)||turnKey(last)||turnKey(scope)||turnKey(tail)||
      turnKey(scope!==main && scope.querySelector?.('[data-message-id]'));
    const requestId=turnKey(user)||turnKey(user?.closest("[data-turn-id]"))||turnKey(outer(user))||
      turnKey(promptContainer)||turnKey(user?.querySelector?.('[data-message-id]'));
    if(requestId)userId=requestId;
    const form=composerRoot(editor);
    // Progress widgets can remain mounted long after the answer. Exclude
    // previous requests, but keep tools outside turn containers and earlier
    // steps of this same request unless the step itself is marked complete.
    function historical(n){
      return !scope.contains(n) && beforeRequest(n,user);
    }
    const closedSummaries=new Set();
    function liveNode(n){
      if(!shown(n) || historical(n))return false;
      const step=n.closest('[data-testid="tool-progress"],[data-testid="agent-progress"]');
      if(closedSummaries.has(n))return false;
      // A hidden outgoing animation must not keep a completed response busy.
      // Active stream/tool attributes are stronger than presentation.
      if(!n.matches?.(stream) && !n.matches?.('[aria-busy="true"],[data-status="running"],[data-state="running"],[data-status="in_progress"],[data-state="active"]') &&
         !painted(n))return false;
      if(step && ending.test(step.dataset.status||step.dataset.state||"") &&
        !step.matches('[aria-busy="true"],[data-is-streaming="true"],[data-streaming="true"],[data-message-streaming="true"]') &&
        !n.matches('[aria-busy="true"],[data-is-streaming="true"],[data-streaming="true"],[data-message-streaming="true"]'))return false;
      return true;
    }
    // Other conversations can have Stop controls next to their sidebar links.
    // An unidentified Stop still vetoes sending, but cannot start the clock.
    const readyControls=form?[...form.querySelectorAll(readyControl)]:[];
    const submit=document.getElementById("composer-submit-button");
    if(form && submit?.id==="composer-submit-button" && !readyControls.includes(submit) &&
       !outsideChat(submit) && !submit.closest("[data-message-author-role]"))readyControls.push(submit);
    const readyButton=readyControls.find(n=>isSend(n) || voiceButton(n));
    let stopped=false, uncertainStop=false, sidebarStop=false, retiredStop=false;
    for(const b of document.querySelectorAll('button[data-testid^="stop"],button[aria-label^="Stop" i],button[aria-label^="หยุด"],button[aria-label^="Cancel generation" i],button[aria-label^="ยกเลิกการสร้าง"],button#composer-submit-button')){
      if(!shown(b) || !stop(b) || historical(b))continue;
      if(composerStop(b,form)){
        // Disabled alone never qualifies. A genuine visible Stop always wins,
        // even when another control and a completed response are present.
        if(readyButton && readyButton!==b && (!painted(b) || b.closest("[inert]") ||
           replacedStop(b,readyButton,form))){retiredStop=true;continue;}
        stopped=true;
      }
      else if(outsideChat(b))sidebarStop=true;
      else uncertainStop=true;
    }
    const ready=!!readyButton && !stopped;
    let label='', setting=false, localPhase=false;
    let separateSummary=false,lateSummary=false;
    let work=any(scope,workIndicators) || any(document,workSelector) ||
      !!(form && any(form,workIndicators)) || scope.dataset?.mode==="work" ||
      author?.dataset?.mode==="work" || last?.dataset?.mode==="work" || scope.dataset?.workMode==="true";
    for(const n of scope.querySelectorAll('button,summary,[role="button"],[data-testid*="worked"],[data-testid="work-summary"],[data-testid="agent-progress"]')){
      if(!shown(n) || n.closest('pre,code,[data-message-author-role="user"]'))continue;
      const caption=(n.textContent||n.getAttribute("aria-label")||"").trim();
      if(workLabel.test(caption))work=true;
      if(latest && role==="assistant" && /^(?:worked\b|working\b|ทำงานเป็นเวลา|กำลังทำงาน)/i.test(caption) &&
         !last.contains(n) && (last.compareDocumentPosition(n)&4) && !(n.compareDocumentPosition(last)&4))
        lateSummary=true;
      if(/^(worked\b|ทำงานเป็นเวลา)/i.test(caption) && user && latest &&
        !last.contains(n) && (user.compareDocumentPosition(n)&4) && (n.compareDocumentPosition(last)&4)){
        separateSummary=true;
        // A collapsed, duration-labelled history button can itself be named
        // "agent-progress". Never ignore an open step, its children, or any
        // other marker. The answer and its own footer are still required.
        if((n.getAttribute("aria-expanded")==="false" || (n.dataset.state==="closed" && n.getAttribute("aria-expanded")!=="true")) &&
           /^(?:worked for|ทำงานเป็นเวลา)\s*\d/i.test(caption) &&
           ["agent-progress","tool-progress"].includes(n.dataset.testid) &&
           (!n.dataset.state || n.dataset.state==="closed") && !n.dataset.status && !n.matches(stream) &&
           n.getAttribute("aria-busy")!=="true")closedSummaries.add(n);
      }
    }
    for(const area of new Set([scope,form,main])){
      if(!area)continue;
      for(const n of area.querySelectorAll(status)){
        if(area===main && scope!==main && n.closest('article,section[data-turn]') && !scope.contains(n))continue;
        if(!liveNode(n) || n.closest('pre,code,[data-message-author-role="user"],[contenteditable="true"]'))continue;
        // A live region can wrap the entire markdown response. Its first
        // sentence is user-visible prose, not a generation event.
        if(body && (n===body || n.contains?.(body)) &&
           !n.matches?.(live) && n.getAttribute("aria-busy")!=="true")continue;
        const hint=(n.innerText||n.textContent||'').trim();
        if(workLabel.test(hint))work=true;
        const next=phase(hint);
        if(!next)continue;
        // A mode picker can announce "Thinking" even on an untouched page.
        // It is never evidence of generation. Keep actual progress text.
        if(next==="Analyzing" && /^(thinking|reasoning|กำลังคิด)$/i.test(hint) &&
           n.closest('button[aria-haspopup],button[aria-pressed],[role="combobox"],[role="option"],[role="menuitemradio"]')){
          setting=true;
          continue;
        }
        label=next;
        localPhase=area===form || (area===scope && scope!==main);
        break;
      }
      if(label)break;
    }
    const markers=new Set([...scope.querySelectorAll(live),...main.querySelectorAll(
      stream+',[data-testid="agent-progress"],[data-testid="tool-progress"]')].filter(liveNode));
    const streaming=[...markers].some(n=>n.matches?.(stream));
    const activeTool=[...markers].some(n=>n.matches?.('[aria-busy="true"],[data-status="running"],[data-state="running"],[data-status="in_progress"],[data-state="active"]'));
    const rootBusy=scope.getAttribute?.("aria-busy")==="true" || form?.getAttribute("aria-busy")==="true";
    const childBusy=any(scope,'[aria-busy="true"]') || !!(form && any(form,'[aria-busy="true"]'));
    const runningTurn=[scope,author].some(n=>n && (
      /^(running|in_progress|streaming|generating)$/i.test(n.dataset?.turnStatus||"") ||
      n.matches?.(stream)));
    const busy=!!(stopped || uncertainStop || label || markers.size || rootBusy || childBusy || runningTurn);
    const content=role==="assistant" && latest ? (last.textContent||'').trim() : '';
    const authorContent=author && author!==last?(author.textContent||"").trim():"";
    const workedOnly=/^(?:worked(?: for)?|thought for|ทำงานเป็นเวลา|คิดเป็นเวลา)\s*[\d .:smhก-๙]*$/i.test(content) || /^(?:worked|thought)(?: for)?(?:\s+\d+\s*(?:[smh]|seconds?|minutes?|hours?))*[. …]*$/i.test(content);
    work ||= workLabel.test(content) || workLabel.test(authorContent) || label==="Executing" || label==="Working";
    const {explicit,blocked:turnBlocked}=proof(scope,author || last);
    const blocked=lateSummary || turnBlocked || (author && author!==last && proof(scope,last).blocked);
    const terminalProof=explicit && !blocked;
    // Find a coherent response toolbar. Independent of the wording and
    // placement of Worked, and of optional voice/share controls. Buttons
    // must follow the answer and share a container *outside* its body.
    const groups=new Map();
    function recordAction(n,id){
      for(let p=n.parentElement;p && p!==scope && !p.contains(last);p=p.parentElement){
        if(!groups.has(p))groups.set(p,new Set());
        groups.get(p).add(id);
      }
    }
    const controls=new Set();
    let copyLabel=false,share=false,readAloud=false,otherAction=false;
    const afterAnswer=n=>shown(n) && !n.disabled && n.getAttribute("aria-disabled")!=="true" &&
      !n.closest("pre,code,[data-testid=tool-progress],[data-testid=agent-progress],[data-message-author-role=user],[data-message-channel=commentary],[data-testid=work-summary]") &&
      !last.contains(n) && !!(last.compareDocumentPosition(n)&4);
    if(latest && role==="assistant"){
      for(const n of scope.querySelectorAll(action)){
        if(!afterAnswer(n))continue;
        controls.add(n.dataset.testid);
        const name=(n.getAttribute("aria-label")||"").trim();
        if(/^(?:Good response|คำตอบที่ดี)$/i.test(name))controls.add("good-response-turn-action-button");
        if(/^(?:Bad response|คำตอบที่ไม่ดี)$/i.test(name))controls.add("bad-response-turn-action-button");
        if(/^(Copy|Copy response|Copy message|คัดลอก)$/i.test(name))copyLabel=true;
        if(n.dataset.testid==="copy-turn-action-button" || /^(Copy|Copy response|Copy message|คัดลอก)$/i.test(name))recordAction(n,"copy");
        if(n.dataset.testid==="good-response-turn-action-button" || /^(Good response|คำตอบที่ดี)$/i.test(name))recordAction(n,"up");
        if(n.dataset.testid==="bad-response-turn-action-button" || /^(Bad response|คำตอบที่ไม่ดี)$/i.test(name))recordAction(n,"down");
      }
      for(const n of scope.querySelectorAll(toolbar)){
        if(!afterAnswer(n))continue;
        otherAction=true;
        recordAction(n,"extra");
        const name=n.getAttribute("aria-label")||"";
        if(n.dataset.testid==="share-turn-action-button" || /^(Share\b|แชร์)/i.test(name))share=true;
        if(n.dataset.testid==="read-aloud-turn-action-button" || /^(Read aloud\b|อ่านออกเสียง)/i.test(name))readAloud=true;
      }
    }
    let responseBar=false;
    for(const [group,items] of groups){
      if(!items.has("copy"))continue;
      const ratings=items.has("up") && items.has("down");
      const named=group.matches?.('[data-testid="turn-actions"],[data-testid="response-actions"],[data-testid="message-actions"],[role="group"][aria-label="Response actions" i],[role="toolbar"][aria-label="Response actions" i]');
      if((ratings && (items.has("extra") || named || (body && separateSummary))) ||
         (named && items.has("extra"))){responseBar=true;break;}
    }
    const feedback=controls.has("good-response-turn-action-button") &&
      controls.has("bad-response-turn-action-button");
    const copy=controls.has("copy-turn-action-button") || (copyLabel && (feedback || responseBar || (share && readAloud)));
    // A compact response toolbar can combine both feedback buttons.
    const withActions=!!(latest && role==="assistant" && userId && content && !workedOnly && copy &&
      !blocked && !scope.querySelector('[data-testid="conversation-turn-error"]') &&
      (feedback || otherAction));
    // A visible indeterminate progress wrapper alone does not establish live
    // generation. It still blocks the queue through busy and the Work guard.
    if([...markers].some(n=>["agent-progress","tool-progress"].includes(n.dataset.testid)))work=true;
    // Presentation only. A ready voice/send control and a rendered reply
    // take precedence over leftover status text, CSS and progress wrappers.
    // Never use these observations for candidate, terminal or final.
    const rendered=!!(latest && role==="assistant" && content && !workedOnly &&
      !scope.querySelector('[data-testid="conversation-turn-error"]'));
    const localStream=streaming && scope!==main && [...markers].some(n=>scope.contains(n) && n.matches?.(stream));
    const localTool=activeTool && scope!==main && [...markers].some(n=>scope.contains(n) &&
      n.matches?.('[data-status="running"],[data-state="running"],[data-status="in_progress"],[data-state="active"]'));
    const replyAtRest=rendered && (ready || (form && withActions));
    const direct=stopped || runningTurn || (!!user && (localStream || localTool)) ||
      (!replyAtRest && (localPhase || localStream || localTool));
    const replyVisible=!!(!direct && (replyAtRest || (withActions && !uncertainStop && !activeTool && !label)));
    const reason=stopped?"Composer Stop":uncertainStop?"Stop outside composer":runningTurn?"Turn in progress":streaming?"Streaming response":activeTool?"Active tool":
      label?label:rootBusy?"Busy chat or composer":markers.size?"Progress indicator":
      childBusy?"Busy page element":sidebarStop?"Sidebar Stop ignored":explicit?"End marker":withActions?"Answer actions":
      ready && rendered?"Composer ready with reply":setting?"Mode selector":"No live indicator";
    const candidate=!!(latest && role==="assistant" && userId && !busy && content && !workedOnly &&
      !blocked && copy && !scope.querySelector('[data-testid="conversation-turn-error"]'));
    // A Work response needs actual content and either a matched action bar
    // or the legacy summary/answer/audio/share sequence. Keep the composer,
    // turn identity and live checks in force through the last pre-send read.
    const identified=!!(rendered && user && scope!==main && !busy && !blocked &&
      answerId && requestId && (user.compareDocumentPosition(last)&4));
    // A missing toolbar is never automatic proof. Offer a local, deliberate
    // confirmation for this specific rendered answer, never a tool summary.
    const manualCandidate=identified && ready;
    const grouped=!!(responseBar && body && !/^(?:worked(?: for)?\s*\d|ทำงานเป็นเวลา)/i.test(content) &&
      !body.closest('[data-message-channel="commentary"],[data-message-channel="analysis"],[data-message-author-role="tool"]'));
    const footer=!!(identified && candidate && ((share && readAloud) || grouped));
    const footerReady=footer && ready;
    const workReply=footerReady && (separateSummary || grouped);
    const terminal=candidate && terminalProof;
    const end=terminal || workReply || (candidate && !work && (feedback || footerReady));
    const id=answerId || scope.id || (turns.length+':'+role);
    const blank=!last && !tail;
    const diagnostics={step:""};
    const onlyComposerStop=stopped && !uncertainStop && !label && !markers.size &&
      !rootBusy && !childBusy && !runningTurn;
    if(blank && (!busy || onlyComposerStop) && !blocked && !scope.querySelector('[data-testid="conversation-turn-error"]')){
      const pair=fromToolbar(main,editor,ready,busy?{}:diagnostics,expected);
      if(pair && !busy)return pair;
      // Carry identity only. A visible Stop always vetoes readiness, even
      // if the previously verified controls are still visible underneath.
      if(pair && onlyComposerStop)diagnostics.stopSignature=pair.signature;
    }
    const unmapped=!user && !busy && !blocked && !workedOnly &&
      (blank || (!last && !role && !work) ||
       (latest && role==="assistant" && rendered && copy && share && readAloud));
    return {busy,direct,replyVisible,composerStopped:stopped,onlyComposerStop,stopSignature:diagnostics.stopSignature,reason:footerReady && grouped?"Latest response toolbar · composer ready":
      workReply?"Reply after Worked · composer ready":reason,
      userId,userNode:user,phase:label,role,work,candidate,terminal,workReply,final:end,id,
      manualCandidate,identified,ready,footer,grouped,summaryBefore:separateSummary,
      // Fixed labels only. No DOM text, prompts, identifiers or URLs.
      evidence:[stopped?"Stop":ready?"Ready":editor?"No ready button":"No editor",
        retiredStop?"Hidden Stop replaced":"",
        !user?"No request":!latest || role!=="assistant"?"No latest reply":workedOnly?"Summary only":
        lateSummary?"Activity after answer":blocked?"Turn not final":!rendered?"Empty reply":!requestId || !answerId?"No turn ID":"Reply",
        !user?(blank?"No turns":role==="assistant"?"Assistant only":"No author"):"",
        diagnostics.step, separateSummary?"Worked before reply":"",grouped?"Matched toolbar":"",
        [copy?"Copy":"",readAloud?"Audio":"",share?"Share":"",feedback?"Ratings":""].filter(Boolean).join("+")||(diagnostics.step?"":"No actions")
      ].filter(Boolean).join(" · "),
      // Compare the actual reply across reads, excluding timers, tooltip
      // labels and other decorations outside the body. Never persist text.
      signature:JSON.stringify([userId,id,body?answerParts.map(n=>n.textContent.trim()):content,terminalProof,copy,feedback,share,readAloud,separateSummary,grouped]),
      blank,root:scope,unmapped,transcriptRoot:main};
  }
  return {read,transcript,composer,voiceReady,stop,composerStop,outsideChat,send,isSend,phase,beforeRequest,normalizePrompt,matchesPrompt};
})();
