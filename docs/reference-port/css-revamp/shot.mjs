// Usage: node shot.mjs <outDir> <width> <route> [route...]
// Logs into the PayFlow panel at ${BASE} as the seeded admin, then for each route
// navigates, waits, takes a full-page screenshot <outDir>/<slug>-<width>.png and records console
// errors / failed requests / horizontal overflow in <outDir>/report-<width>.json.
// Route "auth/login" is shot without logging in. Extra: ROUTE@click=<css> clicks an element
// (e.g. a tab or a row) after load and shoots again as <slug>-click-<width>.png.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.PF_BASE || "http://localhost:4300";
const [outDir, widthArg, ...routes] = process.argv.slice(2);
const width = Number(widthArg || 1440);
mkdirSync(outDir, { recursive: true });
const userDir = join(outDir, `.chrome-${process.pid}`);
const chrome = spawn('google-chrome', [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--hide-scrollbars',
  '--remote-debugging-port=0', `--user-data-dir=${userDir}`, `--window-size=${width},900`, 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let wsUrl; let port;
const { readFileSync, existsSync } = await import('node:fs');
for (let i = 0; i < 75 && !wsUrl; i++) {
  await sleep(200);
  try {
    const f = join(userDir, 'DevToolsActivePort');
    if (!port && existsSync(f)) port = Number(readFileSync(f, 'utf8').split('\n')[0]);
    if (!port) continue;
    const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    wsUrl = list.find((t) => t.type === 'page')?.webSocketDebuggerUrl;
  } catch {}
}
if (!wsUrl) { console.error('chrome did not start'); chrome.kill(); process.exit(1); }
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map(); const log = [];
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  if (msg.method === 'Runtime.exceptionThrown') log.push({ type: 'exception', text: msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text });
  if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) log.push({ type: 'console.' + msg.params.type, text: msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400) });
  if (msg.method === 'Network.loadingFailed') log.push({ type: 'netfail', text: msg.params.errorText + ' ' + (msg.params.blockedReason || msg.params.corsErrorStatus?.corsError || '') });
  if (msg.method === 'Network.requestWillBeSent' && process.env.PF_DEBUG) log.push({ type: 'req', text: msg.params.request.method + ' ' + msg.params.request.url });
  if (msg.method === 'Network.responseReceived' && msg.params.response.status >= 400) log.push({ type: 'http', text: `${msg.params.response.status} ${msg.params.response.url}` });
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalJs = async (expr) => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
await send('Runtime.enable'); await send('Network.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });

async function go(url, wait = 3500) { await send('Page.navigate', { url }); await sleep(wait); }
const needsLogin = routes.some((r) => !r.startsWith('auth/'));
if (needsLogin && routes.some((r) => r.startsWith('auth/'))) console.error('NOTE: auth/ routes redirect once logged in; shoot them in a separate run.');
if (needsLogin) {
  // The UI login has an OTP step; sign in through the API and seed the panel's storage instead.
  const res = await (await fetch('http://localhost:4000/core/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.PF_EMAIL || 'admin@payflow.local', password: process.env.PF_PASSWORD || 'Admin@12345' }) })).json();
  const t = res.data.tokens;
  await go(`${BASE}/auth/login`, 1500);
  await evalJs(`localStorage.setItem('payflow.access_token', ${JSON.stringify(JSON.stringify(t.accessToken))}); localStorage.setItem('payflow.refresh_token', ${JSON.stringify(JSON.stringify(t.refreshToken))}); location.href + " " + localStorage.length`);
}
const report = {};
for (const spec of routes) {
  const [route, clickSel] = spec.split('@click=');
  log.length = 0;
  await go(`${BASE}/${route}`);
  const slug = route.replace(/[^a-z0-9]+/gi, '_') || 'root';
  const shoot = async (name) => {
    const { contentSize } = (await send('Page.getLayoutMetrics')).result;
    const h = Math.min(Math.ceil(contentSize.height), 6000);
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: h, scale: 1 } });
    writeFileSync(join(outDir, `${name}-${width}.png`), Buffer.from(shot.result.data, 'base64'));
  };
  await shoot(slug);
  const overflow = await evalJs(`(() => { const w = document.documentElement.clientWidth; const out = []; document.querySelectorAll('body *').forEach(el => { const r = el.getBoundingClientRect(); if (r.width && r.right > w + 1 && getComputedStyle(el).position !== 'fixed') out.push((el.tagName.toLowerCase() + '.' + [...el.classList].join('.')).slice(0, 80) + ' right=' + Math.round(r.right)); }); return { docScrollWidth: document.documentElement.scrollWidth, viewport: w, offenders: out.slice(0, 15), url: location.pathname }; })()`);
  if (clickSel) { await evalJs(`document.querySelector(${JSON.stringify(clickSel)})?.click()`); await sleep(2000); await shoot(slug + '-click'); }
  report[spec] = { overflow, errors: [...log] };
}
writeFileSync(join(outDir, `report-${width}.json`), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2).slice(0, 4000));
ws.close(); chrome.kill();
