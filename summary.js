// Toolbar only. No prompt editor, chat titles or remote queue controls.
(() => {
  const el=id=>document.getElementById(id);
  let windowId,revision=0,busy=false,stateId=0;
  const overlay=el("overlay"),manage=el("manage"),note=el("note");
  function showState(closed){
    overlay.setAttribute("aria-pressed",String(!closed));
    overlay.textContent=closed?"Show overlay":"Hide overlay";
    overlay.disabled=busy;
  }
  async function refresh(){
    const id=++revision;
    try{
      const data=await chrome.runtime.sendMessage({type:"CQ_SUMMARY"});
      if(id!==revision)return;
      if(!data?.ok)throw Error();
      for(const key of ["working","waiting","done","check"]){
        const value=data.counts[key];
        el(key).textContent=String(value);
        el(key).className=value?"":"empty";
      }
      const review=el("review");
      review.hidden=!data.review;
      review.textContent=data.review?"✓ "+data.unread+" done · Review →":"";
      review.onclick=data.review?async()=>{
        const response=await chrome.runtime.sendMessage({type:"CQ_REVIEW_DONE",...data.review}).catch(()=>null);
        if(response?.ok)window.close();
        else {note.textContent="Result changed. Check the latest list.";refresh();}
      }:null;
      el("total").textContent=data.total+" "+(data.total===1?"tab":"tabs");
    }catch{if(id===revision)note.textContent="Could not load status.";}
  }
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area==="local" && changes.cqOverlayClosed){
      stateId++;
      if(!busy)showState(!!changes.cqOverlayClosed.newValue);
    }
  });
  async function initOverlay(){
    const id=++stateId;
    try{
      const win=await chrome.windows.getCurrent();
      windowId=win.id;
      manage.disabled=!Number.isInteger(windowId);
      const {cqOverlayClosed}=await chrome.storage.local.get("cqOverlayClosed");
      const shown=!cqOverlayClosed && (await chrome.runtime.sendMessage({type:"CQ_OVERLAY_STATUS",windowId}))?.visible;
      if(id===stateId)showState(!shown);
    }catch{if(id===stateId)showState(true);}
  }
  initOverlay();
  overlay.onclick=async()=>{
    if(busy)return;
    const show=overlay.getAttribute("aria-pressed")==="false";
    busy=overlay.disabled=true;stateId++;
    note.textContent="";
    try{
      if(show){
        const ack=await chrome.runtime.sendMessage({type:"CQ_RESTORE_OVERLAY",windowId});
        if(!ack?.ok || !ack.visible){
          note.textContent=ack?.error||"Open ChatGPT and try again.";
          return;
        }
      }else await chrome.storage.local.set({cqOverlayClosed:true});
      showState(!show);
    }catch{note.textContent="Open ChatGPT and try again.";}
    finally{busy=overlay.disabled=false;}
  };
  manage.onclick=()=>{
    // Open synchronously in the click handler to preserve user activation.
    chrome.sidePanel.open({windowId}).then(()=>window.close(),
      ()=>{note.textContent="Press Alt + Q to open the queue.";});
  };
  chrome.runtime.onMessage.addListener(m=>{if(m.type==="CQ_CHANGED")refresh();});
  refresh();
})();
