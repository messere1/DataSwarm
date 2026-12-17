// 一键安装 / 回退「宿主接线」：让 宿主原生数据页导航点击 -> 主区出插件 iframe。
//
//   node host/install-host-bridge.mjs install   <宿主 dist/index.html>  # 幂等安装
//   node host/install-host-bridge.mjs uninstall <宿主 dist/index.html>  # 从备份还原
//   node host/install-host-bridge.mjs status    <宿主 dist/index.html>  # 查看状态
// 宿主 index.html 路径必须用上面位置参数或 DS_DIST_INDEX 显式给出（不猜开发机路径）；
// DS_IFRAME_HOST / DS_IFRAME_PORT 可覆盖接线里的 :8399 地址（默认 127.0.0.1:8399）。
//
// 宿主侧唯一改动：frontend/dist/index.html 在 </head> 前插入一行
//   <script src="http://127.0.0.1:8399/host-bridge.js"></script>
// 脚本本体由 :8399 插件服务托管（service/ds-dist/host-bridge.js，随交付提供），
// 不改 DataSwarm 任何业务源码。
// app_web.py 的 _injected_index 每次请求 index.html 都重新 read_text，故即时生效、无需重启。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const BRIDGE_SRC = path.join(ROOT, 'service', 'ds-dist', 'host-bridge.js');
const SERVICE_HOST = process.env.DS_IFRAME_HOST || '127.0.0.1';
const SERVICE_PORT = process.env.DS_IFRAME_PORT || '8399';
const TAG = `<script src="http://${SERVICE_HOST}:${SERVICE_PORT}/host-bridge.js"></script>`;
const MARK = 'host-bridge.js';

const cmd = process.argv[2] || 'status';
const IDX = process.env.DS_DIST_INDEX || process.argv[3] || '';
const BAK = IDX ? IDX + '.pre-host-bridge' : '';
if (!IDX) {
  console.error('未指定宿主 index.html。用法：node host/install-host-bridge.mjs install <宿主 dist/index.html>');
  console.error('或设置环境变量 DS_DIST_INDEX=<宿主 dist/index.html>');
  process.exit(1);
}
if (!fs.existsSync(IDX)) {
  console.error('找不到宿主 index.html:', IDX);
  process.exit(1);
}
let html = fs.readFileSync(IDX, 'utf-8');
const hasTag = html.includes(MARK);

if (cmd === 'status') {
  console.log('index.html   :', IDX);
  console.log('bridge 脚本  :', BRIDGE_SRC, fs.existsSync(BRIDGE_SRC) ? '(存在)' : '(缺失!)');
  console.log('备份文件     :', BAK, fs.existsSync(BAK) ? '(存在)' : '(无)');
  console.log('接线状态     :', hasTag ? '已安装' : '未安装');
  process.exit(0);
}

if (cmd === 'install') {
  if (!fs.existsSync(BRIDGE_SRC)) { console.error('bridge 脚本缺失:', BRIDGE_SRC); process.exit(1); }
  if (!fs.existsSync(BAK)) {
    fs.writeFileSync(BAK, html, 'utf-8');
    console.log('已备份原 index.html ->', BAK);
  }
  if (hasTag) {
    console.log('接线已存在，跳过插入（幂等）');
  } else {
    if (!html.includes('</head>')) { console.error('index.html 找不到 </head>'); process.exit(1); }
    html = html.replace('</head>', '    ' + TAG + '\n  </head>');
    fs.writeFileSync(IDX, html, 'utf-8');
    console.log('已在 </head> 前插入接线 script 标签');
  }
  console.log('完成：宿主侧改动仅此一行；脚本由 :8399 托管。');
  process.exit(0);
}

if (cmd === 'uninstall') {
  if (fs.existsSync(BAK)) {
    fs.writeFileSync(IDX, fs.readFileSync(BAK, 'utf-8'), 'utf-8');
    console.log('已从备份还原 index.html（完全回退）');
  } else if (hasTag) {
    html = html.replace(new RegExp('\\s*' + TAG.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\n?'), '\n');
    fs.writeFileSync(IDX, html, 'utf-8');
    console.log('已移除接线 script 标签');
  } else {
    console.log('本就未安装，无需回退');
  }
  process.exit(0);
}

console.error('未知命令:', cmd, '(install | uninstall | status)');
process.exit(1);
