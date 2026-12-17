// 打包并经网关 WS RPC 安装 dataswarm-iframe 扩展包。
// 用法：node install_plugin.mjs   （需先启动 jiuwenswarm 验证栈，Gateway 默认 :19000）
//
// 不依赖 python / zip 命令：用 Node 内置能力生成 store 模式 ZIP，
// 再走 extensions.v2.install（裸拷目录到 extension_pkgs 不会被激活，见交接文档 2 事实 C2）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const PKG_DIR = path.join(REPO, 'validation-packages', 'dataswarm-iframe');
const ZIP_PATH = path.join(HERE, 'dataswarm-iframe-1.0.0.zip');
const ADAPTER_PATH = path.join(REPO, 'validation-tests', 'demo-service', 'vendor', 'gateway-ws-adapter.js');
const GATEWAY_BASE = process.env.GATEWAY_BASE || 'http://127.0.0.1:19000';
const PACKAGE_ID = 'validation.dataswarm-iframe';

const FILES = ['manifest.json', 'dataswarm_iframe/__init__.py', 'dataswarm_iframe/extension.py'];

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    let c = (crc ^ buf[i]) & 0xff;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crc = c ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(entries) {
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = e.data;
    const crc = crc32(data);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);       // version needed
    lh.writeUInt16LE(0, 6);        // flags
    lh.writeUInt16LE(0, 8);        // compression: store
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    const local = Buffer.concat([lh, name, data]);
    locals.push(local);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([ch, name]));
    offset += local.length;
  }

  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, cd, eocd]);
}

const entries = FILES.map((rel) => {
  const full = path.join(PKG_DIR, rel);
  if (!fs.existsSync(full)) throw new Error(`缺少扩展包文件: ${full}`);
  return { name: rel, data: fs.readFileSync(full) };
});
fs.writeFileSync(ZIP_PATH, makeZip(entries));
console.log(`[zip] ${ZIP_PATH} (${entries.length} files)`);

if (process.argv.includes('--zip-only')) {
  console.log('[zip-only] 仅生成 ZIP，未连接网关安装。');
  process.exit(0);
}

// 网关 WS 客户端（classic-script adapter，Node 下补 window 桩）
globalThis.window = {
  location: {
    search: '?user_id=dataswarm-iframe-installer',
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
const res = await adapter.request('extensions.v2.install', { paths: [ZIP_PATH] }, { timeoutMs: 120000 });
console.log(`[install] ${PACKAGE_ID}:`, JSON.stringify(res, null, 1).slice(0, 1200));
process.exit(0);
