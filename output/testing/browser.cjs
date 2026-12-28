const {chromium}=require('playwright');
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'brainhub-browser-'));
 const server=spawn('python3',['-m','brainhub','--port','18767','--db',path.join(dir,'test.db')]);
 let browser;
 const results=[];
 try {
  await new Promise((resolve,reject)=>{server.stdout.once('data',resolve);server.once('exit',c=>reject(Error('server exit '+c)));});
  browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
  for(const width of [1350,390]){
   const page=await browser.newPage({viewport:{width,height:920}});
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.goto('http://127.0.0.1:18767');
   await page.waitForFunction(()=>document.querySelector('#connection').textContent.includes('Terhubung'));
   const send=async(signal)=>{await page.locator(`[data-signal="${signal}"]`).click();await page.waitForFunction(()=>!busy);};
   const run=async(name,fn)=>{try{await fn();results.push({width,name,status:'pass'});}catch(e){results.push({width,name,status:'fail',error:e.message});}};
   await run('preview and fault',async()=>{
    await send('neutral');await send('select');assert(await page.locator('#preview').isVisible());
    await page.locator('#troubleshoot summary').click();await page.locator('#fault').click();await page.waitForFunction(()=>!busy);
    assert(await page.locator('#preview').isHidden());
   });
   await run('blur cancels preview',async()=>{
    await send('neutral');await send('select');
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    await page.waitForTimeout(300);
    assert.equal((await page.evaluate(()=>fetch('/api/state').then(r=>r.json()))).pending,null);
   });
   await page.reload();await page.waitForFunction(()=>online&&!busy);
   await run('stream calibration and stimulus escape',async()=>{
    await page.locator('#source').selectOption('stream');await page.waitForFunction(()=>!busy);
    await page.locator('#calibrate').click();await page.waitForFunction(()=>!busy);
    assert((await page.locator('#metrics').textContent()).includes('24/24'));
    await page.locator('#experiment summary').click();await page.locator('#stimulus').click();
    assert(await page.locator('#visual').isVisible());await page.keyboard.press('Escape');
    assert(await page.locator('#visual').isHidden());
   });
   await run('viewport and runtime',async()=>{assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));assert.deepEqual(errors,[]);});
   await page.screenshot({path:`output/testing/browser-${width}.png`,fullPage:true});await page.close();
  }



 const timing=await browser.newPage();await timing.goto('http://127.0.0.1:18767');await timing.waitForFunction(()=>online&&!busy);
 await timing.locator('#source').selectOption('stream');await timing.waitForFunction(()=>!busy);
 await timing.locator('#experiment summary').click();await timing.locator('#stimulus').click();
 await timing.waitForFunction(()=>document.querySelector('#visual').hidden,{},{timeout:18000});
 results.push({name:'stimulus automatic termination',status:'pass'});
 await timing.locator('#rest').click();await timing.waitForFunction(()=>!busy);
 assert(await timing.locator('[data-signal="select"]').isDisabled());
 await timing.evaluate(()=>window.dispatchEvent(new Event('online')));await timing.waitForFunction(()=>!busy);assert(await timing.locator('[data-signal="select"]').isDisabled());
 await timing.locator('#rest').click();await timing.waitForFunction(()=>!busy);
 assert(!(await timing.locator('[data-signal="select"]').isDisabled()));
 results.push({name:'pause survives network recovery',status:'pass'});
 const boundaries=await timing.evaluate(()=>{
  const original=requestAnimationFrame;window.requestAnimationFrame=()=>123;
  const result=[];
  try{
   for(const gap of [35,36,120,121]){
    previous=100;epoch=100;frame=1;frameFault=false;totalFrames=0;misses=0;
    animate(100+gap);result.push({gap,fault:frameFault,stopped:frame===0});
   }
   for(const elapsed of [14999,15000]){
    previous=100+elapsed-16;epoch=100;frame=1;frameFault=false;
    animate(100+elapsed);result.push({elapsed,stopped:frame===0});
   }
  }finally{window.requestAnimationFrame=original;resetInput();}
  return result;
 });
 assert.deepEqual(boundaries,[{gap:35,fault:false,stopped:false},{gap:36,fault:true,stopped:false},{gap:120,fault:true,stopped:false},{gap:121,fault:true,stopped:true},{elapsed:14999,stopped:false},{elapsed:15000,stopped:true}]);
 results.push({name:'frame and duration boundaries',status:'pass'});
 for(const action of ['manual','blur','hidden','panel','mode']){
  await timing.locator('#source').selectOption('stream');await timing.waitForFunction(()=>!busy);
  await timing.evaluate(()=>document.querySelector('#experiment').open=true);
  await timing.locator('#stimulus').click();
  if(action==='manual')await timing.locator('#stimulus').click();
  if(action==='blur')await timing.evaluate(()=>window.dispatchEvent(new Event('blur')));
  if(action==='hidden')await timing.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));delete document.hidden;});
  if(action==='panel')await timing.evaluate(()=>document.querySelector('#experiment').open=false);
  if(action==='mode')await timing.locator('#source').selectOption('intent');
  await timing.waitForFunction(()=>document.querySelector('#visual').hidden&&!busy);
 }
 results.push({name:'all stimulus exit paths',status:'pass'});
 await timing.locator('#source').selectOption('intent');await timing.waitForFunction(()=>!busy);
 const beforeKeys=await timing.evaluate(()=>({version:state.version,selected:state.selected}));
 await timing.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'d',repeat:true})));
 assert.deepEqual(await timing.evaluate(()=>({version:state.version,selected:state.selected})),beforeKeys);
 await timing.locator('#source').focus();await timing.keyboard.press('d');
 assert.deepEqual(await timing.evaluate(()=>({version:state.version,selected:state.selected})),beforeKeys);
 results.push({name:'repeat and form focus ignore selection',status:'pass'});
 await timing.locator('#source').selectOption('stream');await timing.waitForFunction(()=>!busy);
 const frequencies=await timing.evaluate(()=>{
  const raf=requestAnimationFrame;window.requestAnimationFrame=()=>123;const measured=[];
  try{
   for(const rate of [60,120]){
    previous=0;epoch=0;frame=1;totalFrames=0;misses=0;paused=false;
    const values=[[],[]];
    for(let i=0;i<rate*10;i++){
     animate(100+i*1000/rate);
     for(const [j,id] of ['left','right'].entries())values[j].push(document.getElementById(id).getContext('2d').getImageData(27,27,1,1).data[3]);
    }
    for(const [channel,data] of values.entries()){
     const mean=data.reduce((a,b)=>a+b,0)/data.length;let best=0,frequency=0;
     for(let step=0;step<=80;step++){
      const hz=12+step*.05;let real=0,imag=0;
      for(let i=0;i<data.length;i++){real+=(data[i]-mean)*Math.cos(2*Math.PI*hz*i/rate);imag+=(data[i]-mean)*Math.sin(2*Math.PI*hz*i/rate);}
      const power=real*real+imag*imag;if(power>best){best=power;frequency=hz;}
     }
     measured.push({rate,channel,frequency});
    }
   }
  }finally{window.requestAnimationFrame=raf;resetInput();}
  return measured;
 });
 assert(frequencies.every(r=>Math.abs(r.frequency-(r.channel===0?13:15))<=.2));
 results.push({name:'rendered stimulus frequency at scheduled 60 and 120 Hz',status:'pass',frequencies});await timing.close();
 const perf=await browser.newPage();await perf.goto('http://127.0.0.1:18767');await perf.waitForFunction(()=>online&&!busy);
 for(const mode of ['intent','samples']){
 await perf.locator('#source').selectOption(mode);await perf.waitForFunction(()=>!busy);
 const times=[];
 for(let i=0;i<100;i++){
 await perf.evaluate(()=>input('neutral'));
 times.push(await perf.evaluate(async()=>{const t=performance.now();await input('next');await new Promise(requestAnimationFrame);return performance.now()-t;}));
 }
 times.sort((a,b)=>a-b);results.push({name:'browser feedback latency',mode,n:100,p95_ms:times[94],max_ms:times[99],status:times[94]<250?'pass':'fail'});
 }
 await perf.close();

 const delayedPage=await browser.newPage();await delayedPage.goto('http://127.0.0.1:18767');await delayedPage.waitForFunction(()=>online&&!busy&&!polling);
 let releaseResponse,receivedResponse;const hold=new Promise(r=>releaseResponse=r);const received=new Promise(r=>receivedResponse=r);let held=false;
 await delayedPage.route('**/api/state',async route=>{if(held){await route.continue();return;}held=true;const response=await route.fetch();receivedResponse();await hold;await route.fulfill({response});});
 const pendingPoll=delayedPage.evaluate(()=>poll());await received;
 await delayedPage.evaluate(()=>input('neutral'));await delayedPage.evaluate(()=>input('next'));
 const latest=await delayedPage.evaluate(()=>({version:state.version,cursor:state.cursor}));releaseResponse();await pendingPoll;
 assert.deepEqual(await delayedPage.evaluate(()=>({version:state.version,cursor:state.cursor})),latest);
 results.push({name:'late polling response cannot overwrite newer menu',status:'pass'});await delayedPage.close();
 const tabs=await Promise.all([browser.newPage(),browser.newPage()]);
 for(const p of tabs){await p.goto('http://127.0.0.1:18767');await p.waitForFunction(()=>online&&!busy);}
 const post=async(p,event)=>p.evaluate(async e=>{const r=await fetch('/api/input',{method:'POST',headers:{'Content-Type':'application/json','X-Hub-Token':document.querySelector('meta[name="hub-token"]').content},body:JSON.stringify(e)});return {code:r.status,data:await r.json()};},event);
 const event=async(signal)=>{const s=await tabs[0].evaluate(()=>fetch('/api/state').then(r=>r.json()));return {id:require('node:crypto').randomUUID(),source:'intent',signal,version:s.version,session:s.selected};};
 await post(tabs[0],await event('neutral'));await post(tabs[0],await event('select'));
 await post(tabs[0],await event('neutral'));
 const a=await event('select'),b={...a,id:require('node:crypto').randomUUID()};
 const before=await tabs[0].evaluate(()=>fetch('/api/state').then(r=>r.json()));
 const responses=await Promise.all([post(tabs[0],a),post(tabs[1],b)]);
 assert.deepEqual(responses.map(r=>r.code).sort(),[200,409]);
 const after=await tabs[0].evaluate(()=>fetch('/api/state').then(r=>r.json()));assert.equal(after.sessions.length,before.sessions.length+1);
 results.push({name:'two real tabs concurrent confirmation',status:'pass'});
 const stale=await event('select');await post(tabs[0],await event('neutral'));
 const sessionCount=after.sessions.length;
 await tabs[0].evaluate(e=>update('/api/input',e),stale);
 await tabs[0].waitForFunction(()=>online&&!busy&&!reconnectPending);
 const recovered=await tabs[0].evaluate(()=>JSON.parse(JSON.stringify(state)));
 assert.equal(recovered.sessions.length,sessionCount);assert.equal(recovered.pending,null);assert.equal(recovered.armed,false);
 results.push({name:'stale menu automatically resynchronizes without retry',status:'pass'});

 for(const p of tabs)await p.close();
 } finally {if(browser)await browser.close();const stopped=(server.exitCode!==null||server.signalCode!==null)?Promise.resolve():new Promise(r=>server.once('exit',r));if(server.exitCode===null&&server.signalCode===null)server.kill('SIGINT');await stopped;fs.rmSync(dir,{recursive:true,force:true});fs.writeFileSync(process.env.RESULT_PATH||'output/testing/browser-results.json',JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2));if(results.some(r=>r.status==='fail'))process.exitCode=1;}
})().catch(e=>{console.error(e);process.exitCode=1});
