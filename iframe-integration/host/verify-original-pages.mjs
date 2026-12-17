// 核验「原本 DataSwarm 页面」与「插件 iframe 内页面」的差异：
// 非 embed 形态保留完整左侧栏（含 logo + 全部导航），embed 形态由 embed-boot.js 隐藏外壳。
import fs from 'node:fs';

const CDP = 'http://127.0.0.1:9334';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openTab(url) {
  const r = await fetch(`${CDP}/json/new?${new URLSearchParams({ url })}`, { method: 'PUT' });
  return r.json();
}
async function list() {
  return (await (await fetch(`${CDP}/json/list`)).json());
}
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0; const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const send = (method, params = {}) => new Promise((resolve) => {
    const n = ++id; pending.set(n, resolve);
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) return { __error: JSON.stringify(r.result.exceptionDetails).slice(0, 300) };
    return r.result?.result?.value;
  };
  await send('Runtime.enable'); await send('Page.enable');
  return { ws, send, evalJs };
}

const PROBE = `(() => {
  const navs = [...document.querySelectorAll('[data-testid="session-sidebar-nav-item"]')];
  const rail = document.querySelector('aside[data-testid="session-sidebar-rail"]');
  const logo = document.querySelector('[data-testid="session-sidebar-logo-image"]');
  return {
    title: document.title,
    dsEmbed: document.documentElement.classList.contains('ds-embed'),
    navCount: navs.length,
    navKeys: navs.map(e => e.getAttribute('data-variant')).filter(Boolean),
    railDisplay: rail ? getComputedStyle(rail).display : 'NO_RAIL',
    logo: logo ? { exists: true, src: logo.getAttribute('src'), variant: logo.getAttribute('data-variant') } : { exists: false },
    rootChildren: document.getElementById('root') ? document.getElementById('root').children.length : -1,
    textHead: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 180)
  };
})()`;

async function probe(url, shot) {
  const t = await openTab(url);
  const { ws, send, evalJs } = await connect(t);
  await send('Page.navigate', { url });
  await sleep(12000);
  const data = await evalJs(PROBE);
  const png = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  if (png.result?.data) fs.writeFileSync(shot, Buffer.from(png.result.data, 'base64'));
  ws.close();
  await fetch(`${CDP}/json/close/${t.id}`);
  return data;
}

const base = 'D:/1209_iframe/DataSwarm/integration';
console.log('=== A. 原本完整页面（非 embed，外壳未隐藏）===');
const a = await probe('http://127.0.0.1:8399/', `${base}/proof-original-full.png`);
console.log(JSON.stringify(a, null, 2));
console.log('\n=== B. 插件 iframe 内（embed=1，外壳被 embed-boot 隐藏）===');
const b = await probe('http://127.0.0.1:8399/embed?page=glossary&workspace_id=default-ws&embed=1', `${base}/proof-original-embed.png`);
console.log(JSON.stringify(b, null, 2));
