// 更新 dataswarm_iframe/extension.py 后免重装热重载（改 manifest 仍需重新 install）。
// 用法：node reload_plugin.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const ADAPTER_PATH = path.join(REPO, 'validation-tests', 'demo-service', 'vendor', 'gateway-ws-adapter.js');
const GATEWAY_BASE = process.env.GATEWAY_BASE || 'http://127.0.0.1:19000';

globalThis.window = {
  location: {
    search: '?user_id=dataswarm-iframe-reloader',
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
const res = await adapter.request('extensions.v2.reload', { package_id: 'validation.dataswarm-iframe' }, { timeoutMs: 120000 });
console.log('[reload]', JSON.stringify(res).slice(0, 400));
process.exit(0);
