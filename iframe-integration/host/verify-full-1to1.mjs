// 验证「恢复完整外壳 1:1」后的 iframe 页面：外壳元素（icon rail / logo / 会话侧栏）
// 是否与原本完整页面一致，业务区仍渲染、API 仍带 workspace_id。
import fs from 'node:fs';

const CDP = 'http://127.0.0.1:9334';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PROBE = `(() => {
  const q = (s) => document.querySelector(s);
  const rail = q('aside[data-testid="session-sidebar-rail"]');
  const logo = q('img[src="/logo.svg"]');
  const conv = q('.conversation-sidebar') || q('[data-testid="conversation-sidebar"]');
  const chat = q('.chat-layout');
  const navs = [...document.querySelectorAll('[data-testid="session-sidebar-nav-item"]')];
  const disp = (e) => e ? getComputedStyle(e).display : 'ABSENT';
  return {
    htmlClass: document.documentElement.className,
    path: location.pathname,
    railDisplay: disp(rail),
    logo: logo ? { w: logo.clientWidth, h: logo.clientHeight, display: disp(logo), parent: (logo.parentElement?.className||'').toString().slice(0,40) } : 'ABSENT',
    convDisplay: disp(conv),
    chatDisplay: disp(chat),
    navCount: navs.length,
    navKeys: navs.map(e => e.getAttribute('data-variant')).filter(Boolean),
    businessText: (q('.app-section')?.innerText || document.body.innerText).replace(/\\s+/g,' ').slice(0, 120)
  };
})()`;

async function probe(url, shot, wantReqs) {
  const t = await (await fetch(`${CDP}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  let id = 0; const pending = new Map(); const reqs = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Network.requestWillBeSent') {
      const u = m.params?.request?.url || '';
      if (u.includes('/api/')) reqs.push(u);
    }
  };
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const send = (method, params = {}) => new Promise((resolve) => {
    const n = ++id; pending.set(n, resolve);
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  await send('Runtime.enable'); await send('Network.enable'); await send('Page.enable');
  await send('Page.navigate', { url });
  await sleep(9000);
  const r = await send('Runtime.evaluate', { expression: PROBE, returnByValue: true });
  const data = r.result?.result?.value;
  if (shot) {
    const png = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    if (png.result?.data) fs.writeFileSync(shot, Buffer.from(png.result.data, 'base64'));
  }
  ws.close();
  await fetch(`${CDP}/json/close/${t.id}`);
  return { data, apiReqs: reqs.filter(u => u.includes('/api/')).slice(0, 8) };
}

const base = 'D:/1209_iframe/DataSwarm/integration';
console.log('=== A. 基准：原本完整前端直接打开同一业务页 /dataagent/glossary（无 embed）===');
const a = await probe('http://127.0.0.1:8399/dataagent/glossary', `${base}/proof-1to1-baseline.png`, false);
console.log(JSON.stringify(a.data, null, 1));

console.log('\n=== B. 交付形态：iframe embed 完整 1:1（page=glossary）===');
const b = await probe('http://127.0.0.1:8399/embed?page=glossary&workspace_id=default-ws&embed=1', `${base}/proof-1to1-embed.png`, true);
console.log(JSON.stringify(b.data, null, 1));
console.log('\n=== B 的 API 请求（核对 workspace_id）===');
b.apiReqs.forEach(u => console.log('  ', u.replace('http://127.0.0.1:8399','')));

console.log('\n=== 与原本完整页面逐项 1:1 对比（同一业务页）===');
const ck = (name, cond) => console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${name}`);
const cls = (s) => (s || '').split(/\s+/);
ck('无 ds-embed 裁剪类（精确 token 匹配）', !cls(a.data.htmlClass).includes('ds-embed') && !cls(b.data.htmlClass).includes('ds-embed'));
ck('embed 页带 ds-embed-full 标记', cls(b.data.htmlClass).includes('ds-embed-full'));
ck('icon rail display 与基准一致', b.data.railDisplay === a.data.railDisplay);
ck('logo 尺寸/可见性与基准一致', b.data.logo !== 'ABSENT' && a.data.logo !== 'ABSENT' && b.data.logo.w === a.data.logo.w && b.data.logo.h === a.data.logo.h && b.data.logo.display === a.data.logo.display);
ck('导航项数量与基准一致', b.data.navCount === a.data.navCount && b.data.navCount > 0);
ck('导航项 key 列表与基准一致', JSON.stringify(b.data.navKeys) === JSON.stringify(a.data.navKeys));
ck('会话/项目侧栏 display 与基准一致', b.data.convDisplay === a.data.convDisplay);
ck('聊天/欢迎区 display 与基准一致', b.data.chatDisplay === a.data.chatDisplay);
ck('业务区内容与基准一致(业务术语)', /业务术语/.test(a.data.businessText) && /业务术语/.test(b.data.businessText));
ck('API 全部带 workspace_id=default-ws', b.apiReqs.length > 0 && b.apiReqs.every(u => u.includes('workspace_id=default-ws')));
