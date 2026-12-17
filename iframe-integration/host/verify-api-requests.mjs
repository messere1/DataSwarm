// 在正式宿主页面里点插件菜单，抓 iframe 子帧发出的 /api 请求，验证 workspace_id 契约。
import http from 'node:http';
const CDP = 'http://127.0.0.1:9334';
const targets = await new Promise((resolve, reject) => {
  http.get(CDP + '/json/list', (r) => { let s=''; r.on('data',c=>s+=c); r.on('end',()=>{try{resolve(JSON.parse(s))}catch(e){reject(e)}}); }).on('error', reject);
});
const page = targets.find(t => t.type === 'page' && t.url.includes('30002'));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map(); const reqs = [];
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Network.requestWillBeSent') {
    const u = m.params?.request?.url || '';
    if (u.includes('8399') || u.includes('/api/dataagent/') || u.includes('/api/inspection/')) {
      reqs.push({ type: m.params.type, method: m.params.request.method, url: u, frameId: m.params.frameId });
    }
  }
};
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
const send = (method, params={}) => new Promise(resolve => { const n=++id; pending.set(n,resolve); ws.send(JSON.stringify({id:n,method,params})); });
const evalJs = async (expr) => (await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true})).result?.result?.value;
const sleep = ms => new Promise(r=>setTimeout(r,ms));
await send('Network.enable'); await send('Runtime.enable'); await send('Page.enable');

// 逐个点 3 个不同页面，观察各自 API
for (const label of ['数据源', '术语库', 'BI 看板']) {
  console.log('\n--- 点击', label, '---');
  reqs.length = 0;
  await evalJs(`(() => { const b=[...document.querySelectorAll('[data-testid="webui-button"]')].find(e=>(e.innerText||'').trim()===${JSON.stringify(label)}); if(b) b.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,view:window})); })()`);
  await sleep(5000);
  const uniq = [...new Map(reqs.map(r=>[r.method+' '+r.url, r])).values()];
  const api = uniq.filter(r => /\/api\/(dataagent|inspection)\//.test(r.url));
  for (const r of uniq.slice(0, 12)) console.log(' ', r.method, r.url.replace('http://127.0.0.1:8399','').slice(0, 160));
  const withWs = api.filter(r => r.url.includes('workspace_id=default-ws'));
  console.log(`  => API ${api.length} 条, 带 workspace_id=default-ws 的 ${withWs.length} 条`);
  const f = await evalJs(`(() => { const x=document.querySelector('iframe'); return x?{src:x.getAttribute('src'),sandbox:x.getAttribute('sandbox')}:null; })()`);
  console.log('  iframe:', JSON.stringify(f));
}
ws.close();
