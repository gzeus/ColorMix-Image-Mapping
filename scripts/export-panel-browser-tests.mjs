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
try {
  await send('Runtime.enable'); await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:'http://127.0.0.1:5173/'});
  await waitFor('Boolean(document.querySelector("[role=tab]"))');
  assert(await evaluate(`document.querySelector('.export-advanced').hidden`),'Advanced settings hidden by default');
  assert.equal(await evaluate(`getComputedStyle(document.documentElement).colorScheme`),'dark');
  await evaluate(`Array.from(document.querySelectorAll('select')).find(s=>Array.from(s.options).some(o=>o.value==='custom')).value='custom'; const s=Array.from(document.querySelectorAll('select')).find(s=>Array.from(s.options).some(o=>o.value==='custom'));s.dispatchEvent(new Event('change',{bubbles:true}))`);
  await evaluate(`document.querySelectorAll('[role=tab]')[1].click()`);
  await waitFor(`!document.querySelector('.export-advanced').hidden`);
  assert(await evaluate(`Array.from(document.querySelectorAll('.export-advanced label')).filter(l=>l.getClientRects().length).length>=7`),'All custom export settings visible under Advanced');
  await evaluate(`document.querySelectorAll('[role=tab]')[1].focus();document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}))`);
  await waitFor(`document.querySelector('.export-advanced').hidden`);
  assert.equal(await evaluate(`document.activeElement.textContent.trim()`),'Export','Home selects and focuses Export');
  await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))`);
  await waitFor(`!document.querySelector('.export-advanced').hidden`);
  assert.equal(await evaluate(`document.activeElement.textContent.trim()`),'Advanced','Arrow key selects and focuses Advanced');
  for (const width of [1440,1024,768,390]) {
    await send('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false});
    await new Promise(r=>setTimeout(r,150));
    assert(await evaluate(`document.documentElement.scrollWidth<=window.innerWidth`),'No horizontal overflow at '+width);
  }
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await mkdir('node_modules/.tmp',{recursive:true});
  const screenshot=await send('Page.captureScreenshot',{format:'png'});
  await writeFile('node_modules/.tmp/dark-advanced.png',Buffer.from(screenshot.data,'base64'));
  assert.deepEqual(errors,[]);
  console.log('PASS: Advanced settings hidden by default, full settings accessible, keyboard tabs, dark controls, responsive layout');
} finally { socket.close(); }
