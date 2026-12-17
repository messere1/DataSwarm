// 逐个打开插件菜单的 10 个 page，抓真实渲染文本，证明页面来自原厂前端组件而非手写占位。
import fs from 'node:fs';

const CDP = 'http://127.0.0.1:9334';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PAGES = [
  ['data-management', '数据管理'], ['data-source', '数据源'],
  ['data-asset', '数据开发'], ['governance', '数仓治理'],
  ['dashboard', 'BI 看板'], ['metrics-v2', '指标 V2'],
  ['glossary', '术语库'], ['business-knowledge', '业务知识'],
  ['analysis-trace', '分析追踪'], ['semantic-browser', '语义浏览器'],
];

const t = await (await fetch(`${CDP}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl);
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
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
  return r.result?.result?.value;
};
await send('Runtime.enable'); await send('Page.enable');

const PROBE = `(() => {
  const txt = document.body.innerText.replace(/\\s+/g,' ').trim();
  const imgs = [...document.querySelectorAll('img')].map(e=>e.getAttribute('src')||'').filter(s=>/logo/i.test(s));
  return {
    path: location.pathname,
    text: txt.slice(0, 150),
    hasLoadingStub: txt.includes('加载配置中'),
    logoImgs: imgs,
    rootOK: !!document.querySelector('#root')?.children.length
  };
})()`;

console.log('page'.padEnd(20), 'path'.padEnd(38), '渲染文本(前80字)');
for (const [key, label] of PAGES) {
  const url = `http://127.0.0.1:8399/embed?page=${key}&workspace_id=default-ws&embed=1`;
  await send('Page.navigate', { url });
  await sleep(5000);
  const d = await evalJs(PROBE);
  const text = (d?.text || 'ERR').slice(0, 80);
  console.log(`${key.padEnd(20)} ${String(d?.path || '').padEnd(38)} ${text}`);
  if (key === 'glossary') console.log('   [logo 元素]', JSON.stringify(d?.logoImgs), ' [加载配置中]', d?.hasLoadingStub);
}
ws.close();
await fetch(`${CDP}/json/close/${t.id}`);
