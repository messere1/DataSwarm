/* 验证：基于 develop-refactor 最新源码重新构建的 ds-dist，
 * 在 iframe(embed) 形态下是否 1:1 复刻原本前端、并正确直连 DataSwarm 真后端。
 * 用法：node integration/verify-refactor.mjs
 * 依赖：CDP 9334 的 Edge headless 实例存活；8399 / 30003 服务存活。
 */
import fs from 'node:fs';

const CDP = 'http://127.0.0.1:9334';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function newTab() {
  const r = await fetch(CDP + '/json/new?about:blank', { method: 'PUT' });
  return r.json();
}
async function closeTab(id) {
  try { await fetch(CDP + '/json/close/' + id); } catch { /* ignore */ }
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const events = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      else if (m.method) events.push(m);
    };
    ws.onopen = () => {
      const send = (method, params = {}) => new Promise((res) => {
        const n = ++id; pending.set(n, res);
        ws.send(JSON.stringify({ id: n, method, params }));
      });
      resolve({ ws, send, events });
    };
    ws.onerror = reject;
  });
}

const PROBE = `(() => {
  const q = (s) => document.querySelector(s);
  const rail = q('[data-testid="session-sidebar-rail"]');
  const logo = q('[data-testid="session-sidebar-logo"] img') || q('.icon-rail-logo img');
  const navs = [...document.querySelectorAll('[data-testid="session-sidebar-nav-item"]')].map(e => ({
    key: e.getAttribute('data-variant') || '',
    label: (e.textContent || '').trim().slice(0, 16),
    disp: getComputedStyle(e).display
  }));
  return {
    title: document.title,
    htmlClass: document.documentElement.className,
    readyState: document.readyState,
    railDisplay: rail ? getComputedStyle(rail).display : 'ABSENT',
    logo: logo ? { src: (logo.getAttribute('src')||'').slice(0,50), w: logo.clientWidth, h: logo.clientHeight, disp: getComputedStyle(logo).display } : 'ABSENT',
    navCount: navs.length,
    navs: navs,
    rootChildren: q('#root') ? q('#root').children.length : -1,
    bodyText: (document.body.innerText || '').replace(/\\s+/g,' ').slice(0, 500)
  };
})()`;

async function probe(url, shot) {
  const t = await newTab();
  const { ws, send, events } = await connect(t.webSocketDebuggerUrl);
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Network.enable');
  await send('Log.enable');
  await send('Page.navigate', { url });
  await sleep(9000);
  const r = await send('Runtime.evaluate', { expression: PROBE, returnByValue: true });
  const data = r?.result?.result?.value;
  const png = await send('Page.captureScreenshot', { format: 'png' });
  if (shot && png?.result?.data) fs.writeFileSync(shot, Buffer.from(png.result.data, 'base64'));
  const requests = events.filter((e) => e.method === 'Network.requestWillBeSent').map((e) => e.params.request.url);
  const apiReqs = requests.filter((u) => /\/api\//.test(u));
  const dsApi = apiReqs.filter((u) => /\/api\/(dataagent|inspection)\//.test(u));
  const errors = events.filter((e) =>
    e.method === 'Runtime.exceptionThrown' ||
    (e.method === 'Log.entryAdded' && e.params.entry.level === 'error') ||
    (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')
  ).map((e) => {
    if (e.method === 'Runtime.exceptionThrown') {
      const d = e.params.exceptionDetails;
      return 'EXC: ' + (d.text || '') + ' ' + ((d.exception?.description || '').slice(0, 180));
    }
    if (e.method === 'Log.entryAdded') return 'LOG: ' + (e.params.entry.text || '').slice(0, 180);
    const a = e.params.args?.[0];
    return 'CONSOLE: ' + String(a?.value ?? a?.description ?? '').slice(0, 180);
  });
  ws.close();
  await closeTab(t.id);
  return { data, dsApi, apiReqs, errors, requests };
}

const BASE = 'http://127.0.0.1:8399';
const OUT = 'D:/1209_iframe/DataSwarm/integration';

console.log('=== A. 基准：新 dist 原本前端（非 embed）===');
const a = await probe(BASE + '/', `${OUT}/proof-refactor-baseline.png`);
console.log(JSON.stringify(a.data, null, 1));
console.log('dataagent 请求:', JSON.stringify(a.dsApi.slice(0, 6), null, 1));

console.log('\n=== B. iframe 形态：术语库页 ===');
const b = await probe(BASE + '/embed?page=glossary&workspace_id=default-ws&embed=1', `${OUT}/proof-refactor-embed.png`);
console.log(JSON.stringify(b.data, null, 1));
console.log('dataagent 请求:', JSON.stringify(b.dsApi.slice(0, 10), null, 1));
console.log('错误:', JSON.stringify([...new Set(b.errors)].slice(0, 12), null, 1));

console.log('\n=== C. iframe 形态：数据源页 ===');
const c = await probe(BASE + '/embed?page=data-source&workspace_id=default-ws&embed=1', `${OUT}/proof-refactor-datasource.png`);
console.log('navCount:', c.data?.navCount, 'bodyText:', (c.data?.bodyText || '').slice(0, 160));
console.log('dataagent 请求:', JSON.stringify(c.dsApi.slice(0, 8), null, 1));

console.log('\n=== 一致性判定 ===');
const ck = (name, cond) => console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}`);
ck('基准页 icon rail 可见', a.data?.railDisplay !== 'none' && a.data?.railDisplay !== 'ABSENT');
ck('基准页 logo 真实可见(>0px)', a.data?.logo !== 'ABSENT' && a.data.logo.w > 0);
ck('embed 页 icon rail 可见', b.data?.railDisplay !== 'none' && b.data?.railDisplay !== 'ABSENT');
ck('embed 页 logo 真实可见(>0px)', b.data?.logo !== 'ABSENT' && b.data.logo.w > 0);
ck('embed 与基准导航项数量一致', a.data?.navCount === b.data?.navCount && b.data?.navCount > 0);
ck('embed 与基准导航 key 列表一致', JSON.stringify(a.data?.navs.map(x => x.key)) === JSON.stringify(b.data?.navs.map(x => x.key)));
ck('embed 页带 ds-embed-full 标记', (b.data?.htmlClass || '').split(/\s+/).includes('ds-embed-full'));
ck('embed 业务区渲染业务术语内容', /业务术语|术语/.test(b.data?.bodyText || ''));
const allDs = [...b.dsApi, ...c.dsApi];
// 列工作空间与数据源类型枚举是全局接口，本就不带 workspace_id；其余业务数据接口必须带。
const needsWs = allDs.filter((u) => !/\/api\/dataagent\/(workspaces|datasource\/types)(\?|$)/.test(u));
ck('数据接口直连 30003 真后端', allDs.some((u) => u.includes(':30003/api/dataagent/')));
ck('业务数据接口带 workspace_id=default-ws', needsWs.length > 0 && needsWs.every((u) => u.includes('workspace_id=default-ws')));
ck('全局接口(workspaces/types)不带 workspace_id 属原生设计', allDs.some((u) => /\/api\/dataagent\/(workspaces|datasource\/types)(\?|$)/.test(u)));
