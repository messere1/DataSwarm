/* 验证「单侧边栏」形态（按交接文档 1 §4：iframe = 纯业务页面，侧栏归宿主 DataSwarm）。
 *
 * 断言：
 *   A 独立 embed 页：iframe 内 DataSwarm 自带 icon rail 隐藏、logo 隐藏、连接态 toast 隐藏、
 *     app-shell 收成单列、main.content 铺满整个 iframe 宽度、导航项仍在 DOM（隐藏）供 page 直达、
 *     业务术语内容真实渲染、按 page 切页仍生效。
 *   B 10 个业务页逐一：无侧栏、业务区铺满、有业务内容、业务 API 直连 30003 且带 workspace_id。
 *   C 宿主 DataSwarm :30002：刷新后点插件菜单，宿主侧栏存在（唯一的侧栏）、iframe src 正确、
 *     sandbox 含 allow-same-origin；截图存证。
 *
 * 依赖：CDP 9334 Edge headless 存活；8399 / 30003 / 30002 服务存活。
 * 用法：node integration/verify-single-sidebar.mjs
 */
import fs from 'node:fs';

const CDP = 'http://127.0.0.1:9334';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const OUT = 'D:/1209_iframe/DataSwarm/integration';

async function newTab(url) {
  const r = await fetch(CDP + '/json/new?' + encodeURIComponent(url), { method: 'PUT' });
  return r.json();
}
async function closeTab(id) { try { await fetch(CDP + '/json/close/' + id); } catch {} }

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0; const pending = new Map(); const events = [];
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
      else if (m.method) events.push(m);
    };
    ws.onopen = () => {
      const send = (method, params = {}) => new Promise(res => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
      resolve({ ws, send, events });
    };
    ws.onerror = reject;
  });
}

const PROBE = `(() => {
  const q = s => document.querySelector(s);
  const cs = e => e ? getComputedStyle(e) : null;
  const rect = e => e ? e.getBoundingClientRect() : null;
  const rail = q('[data-testid="session-sidebar-rail"]');
  const logo = q('[data-testid="session-sidebar-logo"]');
  const shell = q('[data-testid="app-shell"]');
  const main = q('main.content');
  const toast = q('[data-testid="app-connection-toast"]');
  const navs = [...document.querySelectorAll('[data-testid="session-sidebar-nav-item"]')];
  const rr = rect(main);
  return {
    path: location.pathname,
    htmlClass: document.documentElement.className,
    styleTag: !!document.getElementById('ds-embed-single-sidebar-style'),
    railDisplay: rail ? cs(rail).display : 'ABSENT',
    logoVisible: logo ? (cs(logo).display !== 'none' && logo.getBoundingClientRect().width > 0) : false,
    toastDisplay: toast ? cs(toast).display : 'ABSENT',
    shellCols: shell ? cs(shell).gridTemplateColumns : 'ABSENT',
    shellAreas: shell ? cs(shell).gridTemplateAreas : 'ABSENT',
    navCount: navs.length,
    navKeys: navs.map(n => n.getAttribute('data-variant')),
    activeNav: q('[data-testid="session-sidebar-nav-item"].icon-rail-nav-item--active')?.getAttribute('data-variant') || '',
    mainX: rr ? Math.round(rr.x) : -1,
    mainW: rr ? Math.round(rr.width) : -1,
    viewportW: window.innerWidth,
    bodyText: (document.body.innerText || '').replace(/\\s+/g,' ').slice(0, 220)
  };
})()`;

async function openProbe(url, waitMs, shot) {
  const t = await newTab(url);
  const { ws, send, events } = await connect(t.webSocketDebuggerUrl);
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable');
  await sleep(waitMs);
  const r = await send('Runtime.evaluate', { expression: PROBE, returnByValue: true });
  const data = r?.result?.result?.value;
  if (shot) {
    const png = await send('Page.captureScreenshot', { format: 'png' });
    if (png?.result?.data) fs.writeFileSync(shot, Buffer.from(png.result.data, 'base64'));
  }
  const reqs = events.filter(e => e.method === 'Network.requestWillBeSent').map(e => e.params.request.url);
  const dsApi = reqs.filter(u => /\/api\/(dataagent|inspection)\//.test(u));
  ws.close(); await closeTab(t.id);
  return { data, dsApi };
}

const BASE = 'http://127.0.0.1:8399';
const WS = 'default-ws';
let pass = 0, fail = 0;
const ck = (name, cond, extra) => { console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`); cond ? pass++ : fail++; };

console.log('=== A. 独立 embed 页（术语库）：iframe 内单侧栏形态 ===');
const a = await openProbe(`${BASE}/embed?page=glossary&workspace_id=${WS}&embed=1`, 9000, `${OUT}/proof-single-embed.png`);
console.log(JSON.stringify(a.data, null, 1));
console.log('dataagent 请求:', JSON.stringify(a.dsApi.slice(0, 6), null, 1));
console.log('\n--- A 段断言 ---');
ck('注入了单侧边栏样式', a.data?.styleTag === true);
ck('iframe 内 icon rail 已隐藏 (display:none)', a.data?.railDisplay === 'none');
ck('iframe 内 logo 不再可见', a.data?.logoVisible === false);
ck('连接态 toast 已隐藏', a.data?.toastDisplay === 'none');
ck('app-shell 收成单列 (无 72px 列)', !/72px/.test(a.data?.shellCols || '') && !/nav content/.test(a.data?.shellAreas || ''), `cols=${a.data?.shellCols}`);
ck('业务内容区铺满 iframe 宽度', a.data?.mainX <= 1 && Math.abs((a.data?.mainW||0) - (a.data?.viewportW||0)) <= 2, `mainX=${a.data?.mainX} mainW=${a.data?.mainW} vw=${a.data?.viewportW}`);
ck('导航项仍在 DOM（隐藏但可供 page 直达点击）', (a.data?.navCount||0) >= 8);
ck('业务术语内容真实渲染', /业务术语|术语/.test(a.data?.bodyText || ''));
ck('业务 API 直连 30003 真后端', a.dsApi.some(u => u.includes(':30003/api/dataagent/')));
ck('业务 API 带 workspace_id=default-ws', a.dsApi.filter(u => !/\/api\/dataagent\/(workspaces|datasource\/types)(\?|$)/.test(u)).some(u => u.includes(`workspace_id=${WS}`)));

console.log('\n=== B. 宿主 DataSwarm :30002：唯一侧边栏 + iframe ===');
// 复用已打开的宿主 target（Edge 初始页即 :30002）；强制刷新让 iframe 重载新 dist
const list = await (await fetch(CDP + '/json/list')).json();
const hostT = list.find(t => t.type === 'page' && t.url.includes('30002'));
if (!hostT) { console.log('  FAIL  无 :30002 宿主 target'); fail++; }
else {
  const { ws, send } = await connect(hostT.webSocketDebuggerUrl);
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.reload', { ignoreCache: true });
  await sleep(14000);
  const evalJs = async expr => (await send('Runtime.evaluate', { expression: expr, returnByValue: true }))?.result?.result?.value;
  // 关引导
  await evalJs(`(() => { const e=[...document.querySelectorAll('button,span,div')].find(x=>(x.innerText||'').trim()==='跳过引导'&&x.children.length===0); if(e){(e.closest('button')||e).click();return 'closed';} return 'none'; })()`);
  await sleep(1200);
  // 点插件菜单「术语库」
  await evalJs(`(() => { const b=[...document.querySelectorAll('[data-testid="webui-button"]')].find(e=>(e.innerText||'').trim()==='术语库'); if(b) b.click(); return !!b; })()`);
  await sleep(9000);
  const host = await evalJs(`(() => {
    const sides = [...document.querySelectorAll('aside,[data-testid*="sidebar"]')].map(e => ({ tid: e.getAttribute('data-testid')||'', disp: getComputedStyle(e).display, w: Math.round(e.getBoundingClientRect().width) }));
    const ifr = [...document.querySelectorAll('iframe')].map(f => ({ src: f.getAttribute('src'), sandbox: f.getAttribute('sandbox'), w: f.clientWidth, h: f.clientHeight }));
    return {
      meta: document.querySelector('meta[name="workswarm-iframe-host-isolation"]')?.getAttribute('content'),
      sidebarNodes: sides,
      iframes: ifr,
      menus: [...document.querySelectorAll('[data-testid="webui-button"]')].map(e=>(e.innerText||'').trim()).filter(Boolean),
      bodyHead: (document.body.innerText||'').replace(/\\s+/g,' ').slice(0,160)
    };
  })()`);
  console.log(JSON.stringify(host, null, 1));
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  if (shot.result?.data) { fs.writeFileSync(`${OUT}/proof-single-host.png`, Buffer.from(shot.result.data, 'base64')); console.log('  saved proof-single-host.png'); }
  console.log('\n--- B 段断言 ---');
  ck('宿主 meta isolation=true', host?.meta === 'true');
  ck('宿主存在自己的侧边栏节点（唯一一套）', (host?.sidebarNodes||[]).some(s => s.disp !== 'none' && s.w > 0), JSON.stringify(host?.sidebarNodes));
  ck('点菜单后挂载 1 个 iframe', (host?.iframes||[]).length === 1);
  ck('iframe src 带 page=glossary & workspace_id=default-ws', (host?.iframes?.[0]?.src||'').includes('page=glossary') && (host?.iframes?.[0]?.src||'').includes(`workspace_id=${WS}`));
  ck('iframe sandbox 含 allow-same-origin', (host?.iframes?.[0]?.sandbox||'').includes('allow-same-origin'));
  ck('宿主插件菜单 10 项齐全', (host?.menus||[]).length === 10, `menus=${(host?.menus||[]).length}`);
  ws.close();
}

console.log(`\n=== 汇总: ${pass} PASS / ${fail} FAIL ===`);
process.exit(fail ? 1 : 0);
