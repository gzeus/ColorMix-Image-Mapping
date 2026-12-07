// Run with Vite on port 5173 and a Chromium browser exposing CDP on port 9223.
// No additional test dependencies are required.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const tabs = await fetch('http://127.0.0.1:9223/json').then(r => r.json());
const socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
let id = 0;
const pending = new Map();
const errors = [];
socket.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data);
  if (message.id) {
    const callback = pending.get(message.id); pending.delete(message.id);
    if (message.error) callback.reject(new Error(JSON.stringify(message.error))); else callback.resolve(message.result);
  }
  if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
});
function send(method, params = {}) {
  return new Promise((resolve, reject) => { const next = ++id; pending.set(next, { resolve, reject }); socket.send(JSON.stringify({ id: next, method, params })); });
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
async function waitFor(expression, timeout = 60_000) {
  const start = Date.now();
  while (true) {
    try { if (await evaluate(expression)) return; } catch (error) { if (!/context|navigated/i.test(error.message)) throw error; }
    if (Date.now() - start > timeout) throw new Error(`Timed out: ${expression}`);
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}
const button = text => `Array.from(document.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(text)} || b.getAttribute('aria-label')===${JSON.stringify(text)})`;
async function click(text) { await evaluate(`${button(text)}.click()`); }
try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36'});
  await send('Browser.setDownloadBehavior', {behavior:'deny'});
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:5173/'});
  await waitFor('Boolean(document.querySelector("h1"))');
  console.log(await evaluate(`(async()=>{
    const check=(v,m)=>{if(!v)throw new Error(m)};
    window.prusa=await import('/src/lib/export/prusaImport.ts');
    for(const ua of ['Android Linux','iPhone','iPad']) check(!prusa.canOpenPrusaSlicer(ua,0),'Hide desktop action on '+ua);
    check(!prusa.canOpenPrusaSlicer('Macintosh',5),'Detect iPad desktop UA');
    check(prusa.canOpenPrusaSlicer('Windows NT',10),'Support touch Windows');
    check(prusa.canOpenPrusaSlicer('Macintosh',0),'Support Mac');
    check(prusa.canOpenPrusaSlicer('Linux x86_64',0),'Support Linux');
    window.uploadMode='hold';window.uploads=[];window.desktopLinks=[];window.opened=[];
    window.XMLHttpRequest=class {
      upload={};headers={};status=200;responseText='';
      open(method,url){this.method=method;this.url=url}
      setRequestHeader(k,v){this.headers[k]=v}
      send(data){
        window.uploads.push({xhr:this,data});window.lastXHR=this;
        setTimeout(()=>{
          this.upload.onprogress?.({lengthComputable:true,loaded:50,total:100});
          if(window.uploadMode==='hold')return;
          if(window.uploadMode==='network'){this.onerror();return}
          this.status=window.uploadMode==='error'?413:200;
          this.responseText=JSON.stringify(this.status===413?{error:'file-too-large'}:{easyprint_url:'https://www.printables.com/slice?file_url=test',prusaslicer_url:'prusaslicer://open?file=https%3A%2F%2Fslicer.printables.com%2Fimport%2Ftemp%2Ftest.3mf'});
          this.onload();
        },100);
      }
      abort(){this.onabort?.()}
    };
    window.open=()=>null;
    const nativeClick=HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click=function(){if(this.href.startsWith('prusaslicer:')){window.desktopLinks.push(this.href);return}nativeClick.call(this)};
    const nativeURL=URL.createObjectURL.bind(URL);
    URL.createObjectURL=b=>{if(b.type==='model/3mf')window.local3mf=b;return nativeURL(b)};
    const abort=new AbortController();abort.abort();
    try{await prusa.uploadPrusa3mf(new Blob(['x']),'test.3mf',{signal:abort.signal,onProgress:()=>{}});throw new Error('Abort ignored')}catch(e){check(e.name==='AbortError','Pre-aborted upload rejected')}
    try{await prusa.uploadPrusa3mf({size:prusa.PRUSA_MAX_FILE_SIZE+1},'test.3mf',{signal:new AbortController().signal,onProgress:()=>{}});throw new Error('Limit ignored')}catch(e){check(e.message.includes('100 MB'),'100 MB limit enforced')}
    check(window.uploads.length===0,'Size and abort checks happen before network');
    const THREE=await import('/node_modules/.vite/deps/three.js');
    const box=new THREE.BoxGeometry(20,20,20),p=box.getAttribute('position');let obj='';
    for(let i=0;i<p.count;i++)obj+='v '+[p.getX(i),p.getY(i),p.getZ(i)].join(' ')+'\\n';
    for(let i=0;i<box.index.count;i+=3)obj+='f '+[0,1,2].map(j=>box.index.getX(i+j)+1).join(' ')+'\\n';
    window.modelFile=new File([obj],'handoff-cube.obj');
    const select=Array.from(document.querySelectorAll('select')).find(s=>Array.from(s.options).some(o=>o.value==='custom'));select.value='custom';select.dispatchEvent(new Event('change',{bubbles:true}));
    return 'PASS: desktop/mobile detection, pre-aborted uploads, 100 MB size limit';
  })()`));
  await waitFor(`Boolean(document.querySelector('input[accept=".stl,.3mf,.obj"]'))`);
  await evaluate(`(()=>{const d=new DataTransfer();d.items.add(window.modelFile);const i=document.querySelector('input[accept=".stl,.3mf,.obj"]');i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await waitFor(`document.body.innerText.includes('Model ready. Add an image')`);
  await evaluate(`(async()=>{const c=document.createElement('canvas');c.width=32;c.height=32;const ctx=c.getContext('2d');ctx.fillStyle='#ff0000';ctx.fillRect(0,0,16,32);ctx.fillStyle='#0000ff';ctx.fillRect(16,0,16,32);const b=await new Promise(r=>c.toBlob(r));const d=new DataTransfer();d.items.add(new File([b],'handoff.png',{type:'image/png'}));const i=document.querySelector('input[accept="image/png,image/jpeg,image/webp"]');i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await waitFor(`!document.querySelector('.preview-progress') && !${button('Open in EasyPrint')}.disabled`);
  await evaluate(`document.querySelector('header .primary-button').click()`);
  await waitFor(`Boolean(window.local3mf) && !document.querySelector('aside').inert`);
  assert.equal(await evaluate('window.uploads.length'),0,'Local download never uploads');
  await click('Open in EasyPrint');
  await waitFor(`document.querySelector('progress')?.value===50`);
  assert(await evaluate(`document.querySelector('aside').inert && ${button('Open in PrusaSlicer')}.disabled`),'Editing and duplicate exports locked during upload');
  console.log(await evaluate(`(async()=>{
    const check=(v,m)=>{if(!v)throw new Error(m)};
    const {xhr,data}=window.uploads.at(-1),file=data.get('file');
    check(xhr.url===prusa.PRUSA_IMPORT_URL && xhr.method==='POST','Use official endpoint');
    check(xhr.headers.Accept==='application/json' && !xhr.headers['Content-Type'] && !xhr.withCredentials,'Anonymous multipart request');
    check(file.type==='model/3mf' && file.name.endsWith('.3MF'),'3MF name and MIME');
    check(data.get('file_source_name')==='ColorMix Image Mapper','Attribution name');
    const JSZip=(await import('/node_modules/.vite/deps/jszip.js')).default;
    const local=await JSZip.loadAsync(await window.local3mf.arrayBuffer()),uploaded=await JSZip.loadAsync(await file.arrayBuffer());
    for(const path of ['3D/3dmodel.model','Metadata/Prusa_Slicer_full_spectrum.json'])check(await local.file(path).async('string')===await uploaded.file(path).async('string'),'Preserve '+path);
    check((await uploaded.file('3D/3dmodel.model').async('string')).includes('mmu_segmentation'),'Native painting included');
    check((await uploaded.file('Metadata/Prusa_Slicer_full_spectrum.json').async('string')).includes('virtual_extruders'),'ColorMix metadata included');
    return 'PASS: local download stays offline; uploaded native painting and ColorMix metadata match local export';
  })()`));
  await click('Cancel upload');
  await waitFor(`!document.querySelector('progress') && document.body.innerText.includes('Prusa handoff cancelled.')`);
  assert(await evaluate(`!document.querySelector('aside').inert && !document.querySelector('.prusa-dialog').open`),'Cancel unlocks app without opening destination');
  await evaluate(`window.tabs=[];window.fakeTab=()=>{const t={closed:false,opener:window,document:document.implementation.createHTMLDocument(''),location:{replace:u=>window.opened.push(u)},close(){t.closed=true}};window.tabs.push(t);return t};window.open=u=>u==='about:blank'?window.fakeTab():null`);
  await evaluate(`window.uploadMode='error'`);await click('Open in EasyPrint');
  await waitFor(`document.body.innerText.includes('100 MB upload limit') && !document.querySelector('progress')`);
  assert(await evaluate(`window.tabs.length===1 && window.tabs[0].closed && window.tabs[0].opener===null && window.tabs[0].document.body.textContent.includes('Preparing')`),'Pre-opened placeholder tab is detached and closed on error');
  await evaluate(`window.open=()=>null`);
  await evaluate(`window.uploadMode='network'`);await click('Open in EasyPrint');
  await waitFor(`document.body.innerText.includes('Could not reach Prusa') && !document.querySelector('progress')`);
  await evaluate(`window.uploadMode='success'`);await click('Open in EasyPrint');
  await waitFor(`Boolean(document.querySelector('.prusa-dialog[open] .prusa-continue')) && !document.querySelector('progress')`);
  assert(await evaluate(`document.querySelector('.prusa-continue').target==='_blank' && document.querySelector('.prusa-continue').href.startsWith('https://www.printables.com/slice')`),'Handoff dialog offers Continue to EasyPrint link');
  await click('Done');
  await waitFor(`!document.querySelector('.prusa-dialog').open`);
  assert(await evaluate(`Array.from(document.querySelectorAll('.slicer-brand-button img')).every(i=>i.complete && i.naturalWidth>0)`),'Both official brand logos load');
  assert(await evaluate(`(()=>{const a=document.querySelector('.easyprint-button').getBoundingClientRect(),b=document.querySelector('.prusaslicer-button').getBoundingClientRect();return b.top>=a.bottom && a.left===b.left && a.width===b.width})()`),'Branded export buttons stack with equal widths');
  await mkdir('node_modules/.tmp',{recursive:true});
  const screenshot=await send('Page.captureScreenshot',{format:'png'});
  await writeFile('node_modules/.tmp/branded-export-bar.png',Buffer.from(screenshot.data,'base64'));
  await evaluate(`window.tabs=[];window.open=u=>u==='about:blank'?window.fakeTab():(window.opened.push('direct:'+u),null)`);
  await click('Open in EasyPrint');
  await waitFor(`window.opened.length===1 && !document.querySelector('progress')`);
  assert(await evaluate(`window.opened[0].startsWith('https://www.printables.com/slice') && window.tabs.length===1 && !window.tabs[0].closed`),'Navigate pre-opened tab to completed upload');
  await click('Done');
  await click('Open in PrusaSlicer');
  await waitFor(`window.desktopLinks.length===1 && !document.querySelector('progress')`);
  assert(await evaluate(`window.desktopLinks[0].startsWith('prusaslicer://open?')`),'Launch desktop protocol handler');
  await click('Done');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:900,deviceScaleFactor:1,mobile:true});
  await send('Emulation.setUserAgentOverride',{userAgent:'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36'});
  await send('Page.reload');
  await waitFor(`Boolean(${button('Open in EasyPrint')})`);
  assert(!await evaluate(`Boolean(${button('Open in PrusaSlicer')})`),'Hide desktop-only button on mobile');
  assert(await evaluate(`document.documentElement.scrollWidth<=window.innerWidth`),'No mobile horizontal overflow');
  assert.deepEqual(errors,[],'No browser exceptions');
  console.log('PASS: upload progress/cancel, server/network errors, popup fallback, new tab, desktop launch, mobile visibility and layout');
} finally {
  await send('Emulation.setUserAgentOverride',{userAgent:''});
  socket.close();
}
