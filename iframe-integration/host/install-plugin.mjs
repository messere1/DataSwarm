// 把 plugin/ 打成 ZIP，并经 DataSwarm 网关 WS 调用 extensions.v2.install 安装。
// DataSwarm 端口组为基座 +11000：网关 web 槽位 30000（基座 19000 对应位）。
// 用法：node host/install-plugin.mjs   （需先启动 DataSwarm 服务栈与网关 :30000）
// 仅依赖 Node 内置模块；网关 WS 适配器随交付提供（service/adapter/gateway-ws-adapter.js）。
// 可用环境变量：GATEWAY_BASE（默认 http://127.0.0.1:30000）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PKG_DIR = path.join(ROOT, 'plugin');
// ZIP 写到临时目录：避免覆盖仓内已交付的 plugin/dataswarm-iframe-1.0.0.zip
// （ZIP 头含生成时间，重写会让工作区变脏）。网关与本机同一台，临时绝对路径可读。
const ZIP_PATH = process.env.DS_PLUGIN_ZIP || path.join(os.tmpdir(), 'dataswarm-iframe-1.0.0.zip');
const ADAPTER_PATH = path.join(ROOT, 'service', 'adapter', 'gateway-ws-adapter.js');
const GATEWAY_BASE = process.env.GATEWAY_BASE || 'http://127.0.0.1:30000';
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
  // 固定 DOS 时间戳，保证同样源码每次打出的 ZIP 字节完全一致；
  // 否则网关会把重跑安装判成 "already installed with different content"。
  const dosTime = 0;    // 00:00:00
  const dosDate = 33;   // 1980-01-01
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
    ch.writeUInt16LE(0, 8);        // flags
    ch.writeUInt16LE(0, 10);       // compression: store
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([ch, name]));
    offset += local.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const entries = FILES.map((rel) => {
  const full = path.join(PKG_DIR, rel);
  if (!fs.existsSync(full)) throw new Error(`缺少扩展包文件: ${full}`);
  return { name: rel, data: fs.readFileSync(full) };
});
if (!fs.existsSync(ADAPTER_PATH)) {
  console.error('缺少网关 WS 适配器（应随交付提供）:', ADAPTER_PATH);
  process.exit(1);
}
fs.writeFileSync(ZIP_PATH, makeZip(entries));
console.log(`[zip] ${ZIP_PATH} (${entries.length} files)`);
if (process.argv.includes('--zip-only')) process.exit(0);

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
console.log(`[ws] connected to ${GATEWAY_BASE}`);
try {
  const res = await adapter.request('extensions.v2.install', { paths: [ZIP_PATH] }, { timeoutMs: 120000 });
  console.log(`[install] ${PACKAGE_ID}:`, JSON.stringify(res, null, 1).slice(0, 1600));
} catch (e) {
  const msg = String((e && e.message) || e);
  if (/already installed/i.test(msg)) {
    console.log(`[install] 同版本插件已安装，跳过: ${msg}`);
  } else {
    throw e;
  }
}
const q = await adapter.request('extensions.v2.query', { package_id: PACKAGE_ID }, { timeoutMs: 30000 });
console.log('[query]', JSON.stringify(q, null, 1).slice(0, 1600));
process.exit(0);
