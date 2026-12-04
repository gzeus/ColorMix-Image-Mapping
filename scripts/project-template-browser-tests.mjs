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
const button = text => `Array.from(document.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(text)})`;
async function click(text) { await evaluate(`${button(text)}.click()`); }
async function select(label, value) { await evaluate(`(()=>{const s=document.querySelector('[aria-label="${label}"]');s.value=${JSON.stringify(value)};s.dispatchEvent(new Event('change',{bubbles:true}))})()`); }
async function download() {
  const before=await evaluate('window.exportCount');await click('Export 3MF');
  await waitFor(`window.exportCount>${before} && !document.querySelector('aside').inert`);
}
try {
  await send('Runtime.enable');await send('Page.enable');
  await send('Browser.setDownloadBehavior',{behavior:'deny'});
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1050,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:5173/'});
  await waitFor('Boolean(document.querySelector("h1"))');
  await evaluate(`(()=>{window.exportCount=0;const native=URL.createObjectURL.bind(URL);URL.createObjectURL=b=>{if(b.type==='model/3mf'){window.exported=b;window.exportCount++}return native(b)};const s=Array.from(document.querySelectorAll('select')).find(s=>Array.from(s.options).some(o=>o.value==='custom'));s.value='custom';s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await waitFor(`Boolean(document.querySelector('input[accept=".stl,.3mf,.obj"]'))`);
  await evaluate(`(()=>{const d=new DataTransfer();d.items.add(new File(['v 0 0 0\\nv 10 0 0\\nv 0 10 0\\nv 0 0 10\\nf 1 3 2\\nf 1 2 4\\nf 2 3 4\\nf 3 1 4\\n'],'template-test.obj'));const i=document.querySelector('input[accept=".stl,.3mf,.obj"]');i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await waitFor(`document.body.innerText.includes('Model ready. Add an image') && !document.querySelector('.preview-progress')`);
  assert.equal(await evaluate(`document.querySelector('[aria-label="3MF export mode"]').value`),'neutral');
  await download();
  assert(await evaluate(`(async()=>{window.JSZip=(await import('/node_modules/.vite/deps/jszip.js')).default;const z=await JSZip.loadAsync(window.exported);return !z.file('Metadata/Slic3r_PE.config') && !z.file('Metadata/PrusaSlicer3_project.json')})()`),'Default download stays printer-neutral');
  await click('Advanced');await select('3MF export mode','ps3');
  await download();
  assert(await evaluate(`(async()=>{const z=await JSZip.loadAsync(window.exported);return (await z.file('Metadata/Slic3r_PE.config').async('string')).includes('printer_model = XL5IS')})()`),'Explicit XL project export');
  await select('Printer template','indx8');await download();
  assert(await evaluate(`(async()=>{const z=await JSZip.loadAsync(window.exported);return (await z.file('Metadata/Slic3r_PE.config').async('string')).includes('printer_model = COREONE_INDX8T') && JSON.parse(await z.file('Metadata/Prusa_Slicer_full_spectrum.json').async('string')).physical_extruders.length===8})()`),'Explicit INDX project and eight-slot recipe mapping');
  await select('Printer template','custom');
  const fixture=await readFile('node_modules/.tmp/ps3-export-tests/uploaded-template.3mf');
  await evaluate(`(()=>{const data=Uint8Array.from(atob(${JSON.stringify(fixture.toString('base64'))}),c=>c.charCodeAt(0));const d=new DataTransfer();d.items.add(new File([data],'my-printer.3mf'));const i=document.querySelector('[aria-label="Upload printer project"]');i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await waitFor(`document.body.innerText.includes('my-printer.3mf') && !document.body.innerText.includes('Reading project')`);
  await download();
  assert(await evaluate(`(async()=>{const z=await JSZip.loadAsync(window.exported),p=JSON.parse(await z.file('Metadata/PrusaSlicer3_project.json').async('string')),cc=p.config_containers[0];return JSON.stringify(cc.configuration.filament_settings.temperature)==='[191,192,193,194,195]' && cc.configuration.print_settings.layer_height===0.23 && !!z.file('Metadata/Slic3r_facets_annotation.json') && !z.file('Metadata/Slic3r_PE.config')})()`),'Uploaded template preserves custom filament and print settings in the actual app export');
  await evaluate(`(()=>{const d=new DataTransfer();d.items.add(new File(['not a zip'],'broken.3mf'));const i=document.querySelector('[aria-label="Upload printer project"]');i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}))})()`);
  await waitFor(`document.body.innerText.includes('not a readable 3MF archive')`);
  await click('Export 3MF');
  await waitFor(`document.body.innerText.includes('Choose a printer template or upload')`);
  await select('3MF export mode','neutral');await download();
  assert(await evaluate(`(async()=>{const z=await JSZip.loadAsync(window.exported);return !z.file('Metadata/PrusaSlicer3_project.json') && !z.file('Metadata/Slic3r_PE.config')})()`),'Switching back restores the original profile-free behavior');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:900,deviceScaleFactor:1,mobile:true});
  await select('3MF export mode','ps3');
  assert(await evaluate(`document.documentElement.scrollWidth<=window.innerWidth`),'Advanced project controls fit mobile screens');
  assert.deepEqual(errors,[]);
  console.log('PASS: printer-neutral default, XL/INDX project selection, uploaded native template, preserved filament/print settings, malformed template errors, mode reset, mobile layout');
} finally {socket.close();}
