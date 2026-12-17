// 正式形态（app_web :30002 提供构建 dist）端到端验证：点插件菜单 -> iframe -> 页面内容 -> API。
import http from 'node:http';
import fs from 'node:fs';

const CDP = 'http://127.0.0.1:9334';
function list() {
  return new Promise((resolve, reject) => {
    http.get(CDP + '/json/list', (r) => {
      let raw = ''; r.on('data', (c) => raw += c);
      r.on('end', () => { try { resolve(JSON.parse(raw)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let id = 0; const pending = new Map(); const reqs = []; const errors = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Network.requestWillBeSent') {
      const u = m.params?.request?.url || '';
      if (u.includes('/api/') || u.includes('8399')) reqs.push((m.params?.request?.method || 'GET') + ' ' + u);
    }
    if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
      errors.push((m.params.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 220));
    }
  };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const send = (method, params = {}) => new Promise((resolve) => {
    const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params }));
  });
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    return r.result?.result?.value;
  };
  await send('Runtime.enable'); await send('Network.enable'); await send('Page.enable');
  return { ws, send, evalJs, reqs, errors };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const host = (await list()).find(t => t.type === 'page' && t.url.includes('30002'));
if (!host) { console.log('NO_HOST'); process.exit(2); }
const H = await connect(host);

// 强制刷新宿主页，确保 iframe 重新加载刚替换的 ds-dist（否则 React 会复用已挂载 iframe）
await H.send('Page.reload', { ignoreCache: true });
await sleep(15000);

// 关引导
console.log('guide:', await H.evalJs(`(() => {
  const e=[...document.querySelectorAll('button,span,div')].find(x=>(x.innerText||'').trim()==='跳过引导'&&x.children.length===0);
  if(e){(e.closest('button')||e).click();return 'closed';} return 'none';
})()`));
await sleep(1500);

// 点插件菜单「术语库」
const click = await H.evalJs(`(() => {
  const b=[...document.querySelectorAll('[data-testid="webui-button"]')].find(e=>(e.innerText||'').trim()==='术语库');
  if(!b) return {ok:false};
  b.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window}));
  return {ok:true};
})()`);
console.log('click:', JSON.stringify(click));
await sleep(9000);

const hostState = await H.evalJs(`(() => ({
  meta: document.querySelector('meta[name="workswarm-iframe-host-isolation"]')?.getAttribute('content'),
  iframes: [...document.querySelectorAll('iframe')].map(f=>({src:f.getAttribute('src'), sandbox:f.getAttribute('sandbox'), title:f.title, w:f.clientWidth, h:f.clientHeight})),
  menus: [...document.querySelectorAll('[data-testid="webui-button"]')].map(e=>(e.innerText||'').trim()).filter(Boolean),
}))()`);
console.log('=== 宿主状态 ===');
console.log(JSON.stringify(hostState, null, 2));

// 找 iframe target 并连它
const frame = (await list()).find(t => t.type === 'iframe' && t.url.includes('8399'));
if (frame) {
  const F = await connect(frame);
  await sleep(3000);
  const info = await F.evalJs(`(() => ({
    url: location.href, path: location.pathname, title: document.title,
    htmlLen: document.documentElement.outerHTML.length,
    nodes: document.querySelectorAll('*').length,
    bodyText: (document.body?.innerText||'').slice(0, 600),
    dwWorkspace: (()=>{try{return localStorage.getItem('dw.workspace')}catch(e){return 'ERR:'+e.name}})(),
    embedClass: document.documentElement.classList.contains('ds-embed'),
    tables: document.querySelectorAll('table').length,
  }))()`);
  console.log('=== iframe 页面 ===');
  console.log(JSON.stringify(info, null, 2));
  const shot = await F.send('Page.captureScreenshot', { format: 'png' });
  if (shot.result?.data) { fs.writeFileSync('D:/1209_iframe/DataSwarm/integration/proof-ds-formal-frame.png', Buffer.from(shot.result.data, 'base64')); console.log('frame screenshot saved'); }
  console.log('=== iframe /api 请求 ===');
  console.log([...new Set(F.reqs)].slice(0, 30).join('\n'));
  F.ws.close();
} else {
  console.log('NO_IFRAME_TARGET');
}
const shot = await H.send('Page.captureScreenshot', { format: 'png' });
if (shot.result?.data) { fs.writeFileSync('D:/1209_iframe/DataSwarm/integration/proof-ds-formal-host.png', Buffer.from(shot.result.data, 'base64')); console.log('host screenshot saved'); }
console.log('=== errors ===', [...new Set(H.errors)].slice(0, 5).join(' | '));
H.ws.close();
