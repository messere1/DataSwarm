// 连 CDP 读真实宿主页面 DOM，核验插件菜单与 iframe 是否真实渲染。
import http from 'node:http';

const CDP = 'http://127.0.0.1:9333';
function getJson(path) {
  return new Promise((resolve, reject) => {
    http.get(CDP + path, (r) => {
      let raw = ''; r.on('data', (c) => raw += c);
      r.on('end', () => { try { resolve(JSON.parse(raw)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

const targets = await getJson('/json/list');
const page = targets.find((t) => t.type === 'page' && t.url.includes('16173'));
if (!page) { console.log('NO_HOST_PAGE'); process.exit(2); }
console.log('target:', page.url);

// 用 node 内置 WebSocket（Node 22 有全局 WebSocket）
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
function send(method, params = {}) {
  return new Promise((resolve) => {
    const n = ++id;
    pending.set(n, resolve);
    ws.send(JSON.stringify({ id: n, method, params }));
  });
}
async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.text);
  return r.result?.result?.value;
}

const info = await evaluate(`(() => {
  const iframe = [...document.querySelectorAll('iframe')].map(f => ({ src: f.getAttribute('src'), title: f.title }));
  const body = document.body ? document.body.innerText : '';
  return {
    title: document.title,
    url: location.href,
    bodyLen: body.length,
    iframes: iframe,
    menuTexts: [...document.querySelectorAll('button,[role=button],a')]
      .map(e => (e.innerText || '').trim()).filter(Boolean).slice(0, 80),
    hasDsEmbed: body.includes('DataSwarm') || body.includes('数据'),
    htmlLen: document.documentElement.outerHTML.length,
  };
})()`);
console.log(JSON.stringify(info, null, 2));

const shot = await send('Page.captureScreenshot', { format: 'png' });
if (shot.result?.data) {
  const fs = await import('node:fs');
  fs.writeFileSync('D:/1209_iframe/DataSwarm/integration/proof-ds-host.png', Buffer.from(shot.result.data, 'base64'));
  console.log('screenshot: integration/proof-ds-host.png');
}
ws.close();
