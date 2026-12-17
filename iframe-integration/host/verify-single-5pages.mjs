/* 单侧栏形态下 5 个在用业务页逐一验证：iframe 内无侧栏、业务区铺满、业务内容渲染、
 * 无连接态 toast、无 logo，且每个 page 直达生效。依赖 CDP 9334 + 8399 + 30003。
 *
 * 按用户 2026-12-15 确认口径收口：数据开发 / 数仓治理 / BI 看板 / 分析追踪 /
 * 语义浏览器为弃用界面，不再提供，故由原 10 页清单改为 5 页。
 */
const CDP = 'http://127.0.0.1:9334';
const BASE = 'http://127.0.0.1:8399';
const WS = 'default-ws';
const OUT = process.cwd();
const sleep = ms => new Promise(r => setTimeout(r, ms));

const PAGES = [
  ['data-management',    /数据管理|数据资产|数据源|表/],
  ['data-source',        /数据接入|快速接入|Doris/],
  ['metrics-v2',         /指标|度量|metric/],
  ['glossary',           /业务术语|术语/],
  ['business-knowledge', /业务知识|知识/]
];

async function newTab(url) { const r = await fetch(CDP + '/json/new?' + encodeURIComponent(url), { method: 'PUT' }); return r.json(); }
async function closeTab(id) { try { await fetch(CDP + '/json/close/' + id); } catch {} }
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl); let id = 0; const pending = new Map();
    ws.onmessage = ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    ws.onopen = () => { const send = (method, params = {}) => new Promise(res => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); }); resolve({ ws, send }); };
    ws.onerror = reject;
  });
}
const PROBE = `(() => {
  const q = s => document.querySelector(s);
  const cs = e => e ? getComputedStyle(e) : null;
  const rail = q('[data-testid="session-sidebar-rail"]');
  const logo = q('[data-testid="session-sidebar-logo"]');
  const shell = q('[data-testid="app-shell"]');
  const main = q('main.content');
  const toast = q('[data-testid="app-connection-toast"]');
  const rr = main ? main.getBoundingClientRect() : null;
  return {
    railDisplay: rail ? cs(rail).display : 'ABSENT',
    logoVisible: logo ? (cs(logo).display !== 'none' && logo.getBoundingClientRect().width > 0) : false,
    shellCols: shell ? cs(shell).gridTemplateColumns : 'ABSENT',
    toastDisplay: toast ? cs(toast).display : 'ABSENT',
    mainX: rr ? Math.round(rr.x) : -1,
    mainW: rr ? Math.round(rr.width) : -1,
    vw: window.innerWidth,
    activeNav: q('[data-testid="session-sidebar-nav-item"].icon-rail-nav-item--active')?.getAttribute('data-variant') || '',
    nodes: document.querySelectorAll('*').length,
    bodyText: (document.body.innerText || '').replace(/\\s+/g,' ').slice(0, 200)
  };
})()`;

let pass = 0, fail = 0;
const ck = (n, c, extra) => { console.log(`    ${c ? 'PASS' : 'FAIL'}  ${n}${extra ? '  ' + extra : ''}`); c ? pass++ : fail++; };

for (const [id, contentRe] of PAGES) {
  const t = await newTab(`${BASE}/embed?page=${id}&workspace_id=${WS}&embed=1`);
  const { ws, send } = await connect(t.webSocketDebuggerUrl);
  await send('Runtime.enable'); await send('Page.enable');
  await sleep(7000);
  const r = await send('Runtime.evaluate', { expression: PROBE, returnByValue: true });
  const d = r?.result?.result?.value;
  console.log(`\n=== ${id} === path=${d?.activeNav || '?'} nodes=${d?.nodes}`);
  console.log(`    body: ${(d?.bodyText || '').slice(0, 90)}`);
  ck('无 iframe 内侧栏', d?.railDisplay === 'none', `rail=${d?.railDisplay}`);
  ck('无 logo', d?.logoVisible === false);
  ck('无红色连接态 toast', d?.toastDisplay === 'none', `toast=${d?.toastDisplay}`);
  ck('业务区单列铺满', !/72px/.test(d?.shellCols || '') && d?.mainX <= 1 && Math.abs((d?.mainW||0)-(d?.vw||0)) <= 2, `cols=${d?.shellCols} mainW=${d?.mainW} vw=${d?.vw}`);
  var contentOk = contentRe.test(d?.bodyText || '') && (d?.nodes||0) > 40;
  // 硬约束：必须真正落在对应业务页 activeNav，不能是默认 chat 空白页
  contentOk = contentOk && d?.activeNav === id && d?.activeNav !== 'chat' && !/对话不存在或已删除/.test(d?.bodyText || '');
  ck('业务内容真实渲染', contentOk, `activeNav=${d?.activeNav}`);
  ws.close(); await closeTab(t.id);
}
console.log(`\n=== 5 页汇总: ${pass} PASS / ${fail} FAIL ===`);
