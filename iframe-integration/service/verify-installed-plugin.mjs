// 插件安装后的端到端验收（在宿主栈 + 独立服务都起来之后跑）。
//
//   node verify-installed-plugin.mjs
//
// 环境变量（均有默认值）：
//   GATEWAY_BASE  http://127.0.0.1:19000
//   WEBUI_BASE    http://127.0.0.1:5173
//   SERVICE_BASE  http://127.0.0.1:8399
//   EDGE_PATH     msedge.exe 绝对路径（不设则自动探测常见安装位置）
//
// 检查分四层：独立服务 / 插件包落盘 / 网关 RPC / 浏览器里的 iframe。
// 任何一层 FAIL 都让进程以非 0 退出，便于 CI 或手工复跑判定。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const PKG_ID = 'validation.dataswarm-iframe';
const GATEWAY_BASE = process.env.GATEWAY_BASE || 'http://127.0.0.1:19000';
const WEBUI_BASE = process.env.WEBUI_BASE || 'http://127.0.0.1:5173';
const SERVICE_BASE = process.env.SERVICE_BASE || 'http://127.0.0.1:8399';
const WORKSPACE_DIR = path.join(os.homedir(), '.jiuwenswarm');
const INSTALL_DIR = path.join(WORKSPACE_DIR, 'extension_pkgs', PKG_ID, '1.0.0');
const REPORT_PATH = path.join(WORKSPACE_DIR, 'extension', 'extension_install_report.yaml');
const ZIP_PATH = path.join(HERE, 'dataswarm-iframe-1.0.0.zip');
const ADAPTER_PATH = path.join(REPO, 'validation-tests', 'demo-service', 'vendor', 'gateway-ws-adapter.js');

const results = [];
let PASS = 0, FAIL = 0, SKIP = 0;

function record(group, name, state, detail) {
  results.push({ group, name, state, detail });
  if (state === 'PASS') PASS++;
  else if (state === 'FAIL') FAIL++;
  else SKIP++;
  const tag = state === 'PASS' ? 'PASS' : state === 'FAIL' ? 'FAIL' : 'SKIP';
  console.log(`[${tag}] ${group} / ${name}${detail ? ' — ' + detail : ''}`);
}

async function check(group, name, fn) {
  try {
    const r = await fn();
    if (r && r.skip) return record(group, name, 'SKIP', r.detail || '');
    if (r && r.ok === false) return record(group, name, 'FAIL', r.detail || '');
    return record(group, name, 'PASS', (r && r.detail) || '');
  } catch (e) {
    return record(group, name, 'FAIL', `${e && e.message ? e.message : e}`);
  }
}

async function getText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
  const body = await res.text();
  return { status: res.status, body };
}

function zipEntries(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP 无 EOCD，文件损坏');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const names = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error('ZIP central header 异常');
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    names.push(buf.subarray(off + 46, off + 46 + nameLen).toString('utf8'));
    off += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

function findEdge() {
  if (process.env.EDGE_PATH) return process.env.EDGE_PATH;
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

async function connectGateway() {
  if (!fs.existsSync(ADAPTER_PATH)) throw new Error(`缺少网关 adapter: ${ADAPTER_PATH}`);
  globalThis.window = {
    location: {
      search: '?user_id=verify-installed-plugin',
      host: new URL(GATEWAY_BASE).host,
      protocol: 'http:',
      origin: GATEWAY_BASE,
    },
    setTimeout, clearTimeout, setInterval, clearInterval,
  };
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  (0, eval)(fs.readFileSync(ADAPTER_PATH, 'utf8'));
  const adapter = new window.GatewayWS.GatewayWsAdapter();
  await adapter.connect();
  return adapter;
}

console.log('=== 插件安装后端到端验收 ===');
console.log(`GATEWAY_BASE=${GATEWAY_BASE}  WEBUI_BASE=${WEBUI_BASE}  SERVICE_BASE=${SERVICE_BASE}`);
console.log('');

// ── 第 1 层：独立服务 ────────────────────────────────────────────────
await check('服务', '/api/workspace/current', async () => {
  const r = await getText(`${SERVICE_BASE}/api/workspace/current`);
  if (r.status !== 200) return { ok: false, detail: `HTTP ${r.status}` };
  const j = JSON.parse(r.body);
  if (!j.workspace_id) return { ok: false, detail: '响应缺 workspace_id' };
  return { detail: `workspace_id=${j.workspace_id}` };
});

await check('服务', '/embed 页面与 boot 脚本', async () => {
  const r = await getText(`${SERVICE_BASE}/embed?page=glossary&workspace_id=default&embed=1`);
  if (r.status !== 200) return { ok: false, detail: `embed HTTP ${r.status}` };
  if (!r.body.includes('/embed-boot.js')) return { ok: false, detail: 'index.html 未注入 embed-boot.js' };
  const b = await getText(`${SERVICE_BASE}/embed-boot.js`);
  if (b.status !== 200) return { ok: false, detail: `embed-boot.js HTTP ${b.status}` };
  return { detail: 'SPA fallback + boot 脚本均 200' };
});

// ── 第 2 层：插件包落盘 ──────────────────────────────────────────────
await check('包', 'ZIP 内容', async () => {
  if (!fs.existsSync(ZIP_PATH)) return { ok: false, detail: 'ZIP 不存在，先跑 node install_plugin.mjs --zip-only' };
  const names = zipEntries(fs.readFileSync(ZIP_PATH));
  const want = ['manifest.json', 'dataswarm_iframe/__init__.py', 'dataswarm_iframe/extension.py'];
  const missing = want.filter((n) => !names.includes(n));
  if (missing.length) return { ok: false, detail: `缺文件: ${missing.join(', ')}` };
  return { detail: `${names.length} 文件齐全` };
});

await check('包', 'extension_pkgs 落盘', async () => {
  if (!fs.existsSync(INSTALL_DIR)) return { ok: false, detail: `未安装: ${INSTALL_DIR}（需 extensions.v2.install）` };
  const need = ['manifest.json', path.join('dataswarm_iframe', 'extension.py')];
  const missing = need.filter((n) => !fs.existsSync(path.join(INSTALL_DIR, n)));
  if (missing.length) return { ok: false, detail: `安装目录缺: ${missing.join(', ')}` };
  const m = JSON.parse(fs.readFileSync(path.join(INSTALL_DIR, 'manifest.json'), 'utf8'));
  if (m.package?.id !== PKG_ID || m.package?.domain !== 'agentserver') {
    return { ok: false, detail: 'manifest 的 package.id / domain 不符' };
  }
  return { detail: `v${m.package.version}, domain=${m.package.domain}, ${m.ui?.items?.length} 槽位` };
});

await check('包', 'install report', async () => {
  if (!fs.existsSync(REPORT_PATH)) return { ok: false, detail: `缺 ${REPORT_PATH}（裸拷目录不会被激活）` };
  const txt = fs.readFileSync(REPORT_PATH, 'utf8');
  if (!txt.includes(PKG_ID)) return { ok: false, detail: 'report 中无本包记录' };
  return { detail: 'report 含本包记录' };
});

// ── 第 3 层：网关 RPC ────────────────────────────────────────────────
let adapter = null;
await check('网关', 'WS 连接 + connection.ack', async () => {
  adapter = await connectGateway();
  return { detail: `已就绪 (${GATEWAY_BASE})` };
});

if (adapter) {
  await check('网关', 'extensions.v2.query', async () => {
    const res = await adapter.request('extensions.v2.query', {}, { timeoutMs: 30000 });
    const s = JSON.stringify(res);
    if (!s.includes(PKG_ID)) return { ok: false, detail: `query 未列出本包: ${s.slice(0, 300)}` };
    return { detail: `query 含 ${PKG_ID}` };
  });

  await check('网关', 'extensions.v2.show', async () => {
    const res = await adapter.request('extensions.v2.show', { package_id: PKG_ID }, { timeoutMs: 30000 });
    const s = JSON.stringify(res);
    if (!s.includes(PKG_ID) && !s.includes('1.0.0')) {
      return { ok: false, detail: `show 未返回本包: ${s.slice(0, 300)}` };
    }
    return { detail: s.slice(0, 220) };
  });
} else {
  record('网关', 'extensions.v2.query', 'SKIP', 'WS 未就绪');
  record('网关', 'extensions.v2.show', 'SKIP', 'WS 未就绪');
}

// ── 第 4 层：浏览器里的 iframe ───────────────────────────────────────
await check('宿主', 'Web UI :5173', async () => {
  const r = await getText(WEBUI_BASE);
  if (r.status !== 200) return { ok: false, detail: `HTTP ${r.status}，宿主栈未起` };
  return { detail: 'HTTP 200' };
});

await check('宿主', '浏览器渲染出 iframe', async () => {
  const edge = findEdge();
  if (!edge) return { skip: true, detail: '未找到 msedge.exe，可设 EDGE_PATH 后重跑' };
  let dom;
  try {
    dom = execFileSync(edge, [
      '--headless=new', '--disable-gpu', '--no-sandbox',
      '--virtual-time-budget=10000', '--dump-dom', WEBUI_BASE,
    ], { encoding: 'utf8', timeout: 90000, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    return { ok: false, detail: `Edge 执行失败: ${e.message}` };
  }
  const hasIframe = /<iframe/i.test(dom);
  const hasEmbed = dom.includes('/embed?') || dom.includes('8399/embed');
  if (!hasIframe) return { ok: false, detail: `DOM 无 <iframe>（${dom.length} 字节），槽位渲染帧可能未到` };
  if (!hasEmbed) return { ok: false, detail: '有 iframe 但 src 不含 /embed?...，检查 build_main_root 的 workspace_id 注入' };
  const src = (dom.match(/<iframe[^>]*src="([^"]*)"/i) || [])[1] || '';
  return { detail: `iframe src=${src.slice(0, 160)}` };
});

console.log('');
console.log(`=== 汇总: ${PASS} PASS / ${FAIL} FAIL / ${SKIP} SKIP ===`);
if (FAIL > 0) {
  console.log('失败项：');
  for (const r of results.filter((x) => x.state === 'FAIL')) console.log(`  - ${r.group} / ${r.name}: ${r.detail}`);
}
process.exit(FAIL > 0 ? 1 : 0);
