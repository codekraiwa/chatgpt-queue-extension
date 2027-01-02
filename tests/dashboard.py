"""Run with Python Playwright and Chromium. All HTTPS requests are intercepted."""
from pathlib import Path
import tempfile, shutil, json
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
# Leave two intercepted fixtures without a static receiver, like pre-install tabs.
tmp=tempfile.TemporaryDirectory()
testing=Path(tmp.name)
for src in root.iterdir():
    if src.is_file() and src.suffix in ('.js','.html','.css','.png'): shutil.copy(src,testing)
manifest=json.loads((root/'manifest.json').read_text())
manifest['content_scripts'][0]['exclude_matches']=['https://chatgpt.com/c/Offline*']
(testing/'manifest.json').write_text(json.dumps(manifest))
root=testing
fixture = """<!doctype html><meta charset=utf-8><title>CHAT</title>
<header style="text-align:right;height:48px"><button aria-label="Share">Share</button></header>
<nav><a href="/g/g-p-123-business/project">Business</a></nav>
<main><form><textarea id="prompt-textarea"></textarea>
<input type=file multiple accept="image/*">
<button type=button data-testid="send-button">Send</button></form></main>
<script>
window.sent=[];
function addTurn(role,text){
 const article=document.createElement('article');article.dataset.turn=role;
 const msg=document.createElement('p');msg.dataset.messageAuthorRole=role;
 msg.dataset.messageId=crypto.randomUUID();msg.textContent=text;article.append(msg);
 if(role==='assistant'){
   const copy=document.createElement('button');copy.dataset.testid='copy-turn-action-button';
   copy.textContent='Copy';article.append(copy);
   for(const type of ['good','bad']){
     const rating=document.createElement('button');rating.dataset.testid=type+'-response-turn-action-button';
     rating.textContent=type;article.append(rating);
   }
 }
 document.querySelector('main').append(article);
}
if(location.pathname!='/'){addTurn('user','hello');addTurn('assistant','Ready');}
const f=document.querySelector('form'), editor=f.querySelector('textarea'), photo=f.querySelector('input');
photo.onchange=()=>{for(const file of photo.files){
 const img=new Image(24,24); img.src=URL.createObjectURL(file); f.append(img);
}};
f.querySelector('button').onclick=()=>{
 sent.push([location.pathname,editor.value,Array.from(photo.files,x=>x.name)]);
 addTurn('user',editor.value||'Image');
 photo.value=''; f.querySelectorAll('img').forEach(i=>i.remove()); editor.value='';
 const stop=document.createElement('button');stop.dataset.testid='stop-button';stop.textContent='Stop';f.append(stop);
 setTimeout(()=>{stop.remove();addTurn('assistant','Finished '+sent.length);},700);
};
</script>"""

with sync_playwright() as pw:
    ctx = pw.chromium.launch_persistent_context('', executable_path=pw.chromium.executable_path, ignore_default_args=['--disable-extensions'], headless=True,
        args=['--no-sandbox','--disable-extensions-except='+str(root),'--load-extension='+str(root),
              '--disable-background-timer-throttling','--disable-renderer-backgrounding'])
    ctx.route('**/*',lambda r: r.fulfill(content_type='text/html',body=fixture.replace('CHAT',r.request.url.split('/')[-1] or 'New')) if r.request.url.startswith('https://chatgpt.com/') else (r.continue_() if r.request.url.startswith('chrome-extension:') else r.abort()))
    ctx.set_default_timeout(7000)
    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
    sw.evaluate('chrome.storage.sync.set({cqGlobalSettings:{notifyWhenFinished:false,playSound:false,loudSoundVersion:2,classicAlertVersion:1}})')
    def chat(path):
        p=ctx.new_page()
        p.goto('https://chatgpt.com'+path)
        return p
    a,b=chat('/c/Alpha'),chat('/g/g-p-123-business/c/Beta')
    panel=ctx.new_page()
    panel.on('pageerror',lambda err:print('ERROR',err))
    panel.set_viewport_size({'width':330,'height':700})
    panel.goto(sw.url.replace('background.js','popup.html'))
    panel.wait_for_timeout(1300)
    expect(a.locator("#cq-multichat")).to_be_attached()
    print(panel.locator('body').inner_text())
    def draft(title,msg):
        panel.click("#organize-page")
        panel.locator('button[title^="Quick queue"]').filter(visible=True).first.wait_for()
        panel.locator('button[title^="Quick queue"][title*="'+title+'"]').click()
        panel.fill('#prompt',msg)
    def submit(ok=True):
        if not ok:
            expect(panel.locator('#enqueue')).to_be_disabled()
            expect(panel.locator('#target')).to_contain_text('changed')
            panel.click('#cancel')
            return
        panel.click('#enqueue')
        expect(panel.locator('#notice')).to_contain_text('Queued ·')
        expect(panel.locator('#notice')).not_to_be_empty()
        print(panel.inner_text('#notice'))
        expect(panel.locator('#prompt')).to_have_value('')
    def sent(p): return p.evaluate('sent')
    draft('Alpha','one')
    b.bring_to_front()
    panel.bring_to_front()
    submit()
    draft('Alpha','two')
    submit()
    draft('Beta','picture')
    panel.set_input_files('#photos',root/'icon16.png')
    submit()
    panel.screenshot(path='/tmp/dashboard.png')
    a.wait_for_function('sent.length>=2',polling=50,timeout=32000)
    b.wait_for_function('sent.length>=1',polling=50,timeout=22000)
    assert sent(a)==[['/c/Alpha','one',[]],['/c/Alpha','two',[]]],sent(a)
    assert sent(b)==[['/g/g-p-123-business/c/Beta','picture',['icon16.png']]],sent(b)
    print('PASS parallel FIFO, background focus change, image')
    for page in (a,b):
        page.wait_for_function("""Object.entries(sessionStorage).some(([k,v])=>
            k.startsWith('cq_extension_state_v2_tab_') && JSON.parse(v).queue.length===0)""",
            timeout=18000,polling=100)
    # Tools and focus changes must not consume either result.
    review=panel.locator('#review-done')
    expect(review).to_contain_text('2 done',timeout=12000)
    for p in (a,b):
        p.bring_to_front()
        expect(p.locator("#cq-extension-header")).to_contain_text("✓ Done")
    panel.bring_to_front()
    expect(review).to_contain_text('2 done')
    review.click()
    expect(review).to_contain_text('1 done')
    panel.bring_to_front()
    review.click()
    expect(review).to_be_hidden()
    print("PASS 2 unread results, focus retained both, review once per tab, no extra sends",flush=True)
    for p in (a,b):
        expect(p.locator('#cq-extension-header')).to_have_text('Queue')
    assert len(sent(a))==2 and len(sent(b))==1
    panel.bring_to_front()
    panel.click('#organize-page')
    expect(panel.locator('.entry[data-state=working]')).to_have_count(0,timeout=11000)
    draft('Beta','stale')
    b.reload()
    panel.wait_for_timeout(1000)
    submit(False)
    panel.bring_to_front()
    b.evaluate("""editor.addEventListener('input',()=>{
        if(editor.value==='switch')setTimeout(()=>history.pushState({},'', '/c/Other'),50)
    })""")
    b.wait_for_timeout(10000)
    draft('Beta','switch')
    submit()
    b.wait_for_function("location.pathname==='/c/Other'",polling=50)
    b.wait_for_timeout(1500)
    assert not sent(b)
    print('PASS stale reload and route switch before click')
    panel.click("#organize-page")
    panel.fill("#find","Alpha")
    expect(panel.locator(".entry")).to_have_count(1)
    panel.locator('[title^=Edit]').first.click()
    panel.fill("#folder","Finance")
    panel.fill("#alias","Invoices")
    panel.check("#pin")
    panel.click("button[value=save]")
    panel.fill("#find","")
    panel.get_by_role("button",name="Pinned",exact=True).click()
    expect(panel.locator(".name")).to_contain_text("Invoices")
    expect(panel.locator(".group")).to_contain_text("Finance")
    assert panel.evaluate("document.body.scrollWidth<=innerWidth")
    print("PASS search, alias, pin, manual space, 330px width")
    new=chat('/')
    new.click('#cq-extension-header')
    # Use the original in-chat controls. Stop automatic dispatch until both items exist.
    new.evaluate("f.insertAdjacentHTML('beforeend','<button data-testid=stop-button>Stop</button>')")
    for text in ['first','review me','remove me']:
        new.fill('#cq-input',text)
        new.click('#cq-add')
    expect(new.locator('#cq-list > div')).to_have_count(3)
    new.locator('#cq-list > div').last.locator('button').last.click()
    expect(new.locator('#cq-list > div')).to_have_count(2)
    new.evaluate("""() => {
        f.querySelector('[data-testid=stop-button]').remove();
        addTurn('user','earlier');addTurn('assistant','Ready');
        f.querySelector('button').addEventListener('click',()=>history.pushState({},'', '/c/Unrelated'),{once:true});
    }""")
    new.wait_for_function("sent.length===1",timeout=16000,polling=40)
    expect(new.locator('#cq-recover')).to_be_visible()
    new.wait_for_timeout(4500)
    assert sent(new)==[['/','first',[]]],sent(new)
    new.evaluate("history.pushState({},'', '/c/Confirmed')")
    new.wait_for_timeout(1500)
    new.on('dialog',lambda d:d.accept())
    new.click('#cq-recover')
    expect(new.locator('#cq-status')).to_contain_text('Resume')
    expect(new.locator('#cq-list')).to_contain_text('review me')
    new.click('#cq-run')
    new.wait_for_function("sent.length===2",timeout=22000,polling=50)
    assert sent(new)==[['/','first',[]],['/c/Confirmed','review me',[]]],sent(new)
    print("PASS original header, Add, remove, new-chat isolation, explicit recovery and Run Next")
    # Simulate a real duration gap while a separate saved chat remains open.
    # No traffic leaves the intercepted page and no real messages are sent.
    work=chat('/c/WorkProbe')
    work.wait_for_selector("#cq-extension-header")
    work.evaluate("""()=>{
      editor.value='start manually'; f.querySelector('button').click();
    }""")
    work.wait_for_function("document.querySelectorAll('article').length===4")
    work.evaluate("""()=>{
      const last=document.querySelector('article:last-of-type');
      const badge=document.createElement('div');badge.setAttribute('role','status');
      badge.textContent='Worked for 42s';last.prepend(badge);
      last.querySelector('p').textContent='Intermediate result';
      window.gapStart=performance.now();
    }""")
    work.click('#cq-extension-header')
    work.fill('#cq-input','QUEUE-OK')
    work.click('#cq-add')
    work.wait_for_function("""Object.entries(sessionStorage).some(([k,v])=>
      k.startsWith('cq_extension_state_v2_tab_') && JSON.parse(v).workSeen)""",timeout=6000)
    work.evaluate("document.querySelector('[role=status]').remove()")
    work.wait_for_function('performance.now()-gapStart>12500',timeout=16000)
    assert len(sent(work))==1 and work.evaluate("editor.value")=='' , sent(work)
    expect(work.locator('#cq-verify')).to_be_visible()
    expect(work.locator('#cq-run')).to_be_hidden()
    work.evaluate("""()=>{
      const stop=document.createElement('button');stop.dataset.testid='stop-button';
      stop.textContent='Stop';f.append(stop);
    }""")
    work.wait_for_timeout(1200)
    assert len(sent(work))==1
    work.evaluate("""()=>{
      f.querySelector('[data-testid="stop-button"]').remove();
      addTurn('assistant','Final answer');
      document.querySelector('article:last-of-type').dataset.turnStatus='completed';
      window.doneAt=performance.now();
      f.querySelector('button').addEventListener('click',()=>window.delay=performance.now()-doneAt,{once:true});
    }""")
    work.wait_for_function("sent.length===2",polling=50,timeout=18000)
    assert sent(work)[1][1]=='QUEUE-OK' and work.evaluate("window.delay")>=8000
    print('PASS Worked + Copy + feedback, badge removed, 12.5s gap, Run Next, resumed work, terminal status, one send at',work.evaluate("window.delay"),'ms')
    # The active item is locked even after its tools stop. It should show
    # review, never Running. Simulate a previous tool still animating.
    work.wait_for_function("document.querySelectorAll('article').length===7")
    work.evaluate("""()=>{
      // Work detection is per request. The previous completed turn no longer
      // marks a plain subsequent reply as Work Mode. Identify this turn too.
      document.querySelector('article:last-of-type').dataset.mode='work';
      const past=document.querySelectorAll('article')[1];
      const tool=document.createElement('div');tool.dataset.testid='tool-progress';
      past.append(tool);tool.textContent='Running old job';
      window.clock=setInterval(()=>tool.textContent='Running '+performance.now(),300);
      const playback=document.createElement('button');playback.dataset.testid='stop-reading-button';
      playback.textContent='Stop reading aloud';document.body.append(playback);
    }""")
    expect(work.locator('#cq-list')).to_contain_text('Check ·',timeout=16000)
    assert 'Working ·' not in work.inner_text('#cq-list')
    assert not work.title().startswith('🔄') and len(sent(work))==2
    expect(work.locator('#cq-verify')).to_be_visible()
    work.evaluate("""()=>{
      document.querySelector('article:last-of-type').dataset.turnStatus='completed';
    }""")
    expect(work.locator('#cq-list')).to_be_empty(timeout=15000)
    work.wait_for_function("""Object.entries(sessionStorage).some(([k,v])=>
        k.startsWith('cq_extension_state_v2_tab_') && JSON.parse(v).doneUnread && !JSON.parse(v).startedAt)""")
    assert len(sent(work))==2
    work.evaluate('clearInterval(clock)')
    print('PASS older tool timer and Stop reading ignored, queued row moved from review to done without resending')
    # Synthetic Work response with a file card, compact toolbar, a static
    # Thinking picker and leftover progress outside the conversation.
    panel.get_by_role('button',name='All',exact=True).click()
    report=chat('/c/ReportFixture')
    report.wait_for_selector('#cq-extension-header')
    report.evaluate("""()=>{
      const tail=document.querySelector('article:last-of-type');
      const summary=document.createElement('button');
      summary.textContent='Worked for 7m 30s';tail.prepend(summary);
      const body=tail.querySelector('p');body.textContent='A report is available';
      const file=document.createElement('a');file.textContent='report.pdf';body.append(file);
      tail.querySelectorAll('button[data-testid$="response-turn-action-button"]').forEach(el=>el.remove());
      const share=document.createElement('button');share.setAttribute('aria-label','Share');share.textContent='Share';tail.append(share);
      const picker=document.createElement('button');picker.type='button';
      picker.setAttribute('aria-haspopup','menu');picker.dataset.testid='thinking-selector';picker.textContent='Thinking';f.append(picker);
      const widget=document.createElement('div');widget.dataset.testid='agent-progress';widget.textContent='Worked for 7m 30s';
      document.querySelector('main').append(widget);
    }""")
    report.click('#cq-extension-header')
    expect(report.locator('#cq-status')).to_contain_text('Answer visible')
    report.click('#cq-extension-panel details summary')
    expect(report.locator('#cq-evidence')).to_contain_text('Progress indicator')
    assert not report.title().startswith('🔄')
    expect(panel.locator('.entry[data-state="answered"]').filter(has_text="ReportFixture")).to_have_count(1)
    report.fill('#cq-input','HOLD')
    report.click('#cq-add')
    expect(report.locator('#cq-status')).to_contain_text('Waiting for ChatGPT')
    report.click('#cq-run')
    report.wait_for_timeout(9000)
    assert not sent(report) and report.evaluate('editor.value')==''
    report.evaluate("""()=>{
       const stop=document.createElement('button');stop.dataset.testid='stop-button';
       stop.textContent='Stop';f.append(stop);
    }""")
    report.wait_for_function("document.title.startsWith('🔄')")
    assert not sent(report)
    report.close()
    print('PASS completed-looking report, residual progress, compact actions, picker, held FIFO and real Stop')
    # Exercise the new controls using only the intercepted pages.
    panel.bring_to_front()
    panel.click("#more-tools > summary")
    panel.click("#device-link")
    panel.check("#sync-on")
    panel.fill("#device-name","Test desk")
    panel.click("#sync-save")
    expect(panel.locator("#sync-result")).to_contain_text("Saved")
    panel.click("#back-btn")
    sw.evaluate("""async()=>{
      const data=await chrome.storage.sync.get(null);
      const key=Object.keys(data).find(k=>k.startsWith('cqLive2.'));
      if(!key || !data[key].rows.length || data[key].rows.some(r=>r[3]))throw Error('status/title privacy');
      await chrome.storage.sync.set({'cqLive2.peer':{name:'Other desk',at:Date.now(),rows:[['Remote01','working','Imports','',Date.now()]]},
        'cqGroup2.conversation:Remote01':{folder:'Warehouse',alias:'Remote stock',pin:true}});
    }""")
    panel.get_by_role('button',name='Remote',exact=True).click()
    expect(panel.locator('.remote .name')).to_contain_text('Remote stock')
    expect(panel.locator('.remote .detail')).to_contain_text('Other desk')
    expect(panel.locator('.remote button[title^="Quick queue"]')).to_have_count(0)
    expect(panel.locator('.group')).to_contain_text('Warehouse')
    assert panel.evaluate("document.body.scrollWidth<=innerWidth")
    panel.get_by_role('button',name='All',exact=True).click()
    for old in list(ctx.pages):
        if old.url.startswith('https://chatgpt.com/'): old.close()
    offline=chat('/c/OfflineOne')
    offline.fill('#prompt-textarea','UNSENT')
    offline.evaluate('window.probe=true')
    old_draft=chat('/c/OfflineTwo')
    old_draft.evaluate("""()=>{
      const panel=document.createElement('div');panel.id='cq-extension-panel';
      panel.innerHTML='<textarea id="cq-input">KEEP</textarea>';document.body.append(panel);
    }""")
    idle_page=chat('/c/RefreshMe')
    protected=chat('/c/ProtectMe')
    protected.fill('#prompt-textarea','DRAFT-KEEP')
    idle_page.evaluate('window.probe=true')
    protected.evaluate('window.probe=true')
    panel.bring_to_front()
    panel.wait_for_timeout(11000)
    panel.on('dialog',lambda d:d.accept())
    panel.click('#reconnect')
    expect(panel.locator('#reload-result')).to_contain_text('1 restored',timeout=12000)
    expect(panel.locator('#reconnect')).to_be_enabled(timeout=8000)
    expect(offline.locator('#cq-multichat')).to_have_count(1)
    assert offline.evaluate("window.probe && editor.value==='UNSENT' && !sent.length")
    assert old_draft.input_value('#cq-input')=='KEEP'
    panel.click('#reconnect')
    expect(panel.locator('#reload-result')).to_contain_text('0 restored')
    expect(panel.locator('#reconnect')).to_be_enabled()
    assert idle_page.evaluate('window.probe')
    expect(offline.locator('#cq-multichat')).to_have_count(1)
    print('PASS reconnect missing receiver, no navigation, repeat click, unsaved editor preserved')
    # Headless can assign each page its own window. Place both fixture
    # pages in one Chrome window with the draft selected.
    sw.evaluate("""async()=>{
      const [idle]=await chrome.tabs.query({url:'https://chatgpt.com/c/RefreshMe'});
      const [keep]=await chrome.tabs.query({url:'https://chatgpt.com/c/ProtectMe'});
      if(idle.windowId!==keep.windowId)
        await chrome.tabs.move(idle.id,{windowId:keep.windowId,index:-1});
      await chrome.tabs.update(keep.id,{active:true});
    }""")
    panel.bring_to_front()
    print("Reload diagnostics",idle_page.evaluate("document.visibilityState"),
        sw.evaluate("""async()=>(await chrome.tabs.query({url:'https://chatgpt.com/*'}))
          .map(t=>[t.url,t.active,t.status,t.windowId])"""))
    panel.click('#repair summary')
    panel.click('#reload-all')
    panel.wait_for_timeout(1800)
    print("Recovery",panel.inner_text("#reload-result"),idle_page.evaluate("window.probe"))
    expect(panel.locator('#reload-result')).to_contain_text('1 refreshed',timeout=12000)
    idle_page.wait_for_function('!window.probe')
    assert offline.evaluate("window.probe && editor.value==='UNSENT' && !sent.length")
    assert old_draft.input_value('#cq-input')=='KEEP'
    assert protected.evaluate("window.probe && editor.value==='DRAFT-KEEP'")
    print("PASS opt-in sync, hidden titles, remote group, no remote queue, refresh, draft preserved",panel.inner_text('#reload-result'))
    ctx.close()


