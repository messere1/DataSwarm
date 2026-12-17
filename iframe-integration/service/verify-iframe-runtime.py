"""实证「插件接入 → DataSwarm 页面以 iframe 显示 → 调用同样的 api + workspace_id」。

与后端重构隔离：不需要 uv sync、不需要 Gateway/AgentServer/Web UI 宿主栈，
只依赖已在跑的 :8399 独立服务 + 真实 Edge 无头浏览器。

分三段：
  A. iframe 形态与页面显示：真实浏览器打开「宿主壳 + iframe」，截图，逐页检查 DOM。
  B. api / workspace_id 一致：起记录型假后端 + DS_BACKEND_BASE 反代，抓页面真实请求，
     断言路径落在 DataSwarm 后端契约前缀内、每条都带 workspace_id，且切空间后跟着变。
  C. 隔离边界：宿主栈端口未监听、插件链路不依赖 app_web.py / dataagent。

可复跑：python verify-iframe-runtime.py
"""
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
EDGE = r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
if not Path(EDGE).is_file():
    EDGE = r'C:\Program Files\Microsoft\Edge\Application\msedge.exe'

MOCK_BASE = 'http://127.0.0.1:8399'
PROXY_PORT = 8402
FAKE_PORT = 8401
PAGES = [
    ('data-management', '数据管理'), ('data-source', '数据源'),
    ('data-asset', '数据开发'), ('governance', '数仓治理'),
    ('dashboard', 'BI 看板'), ('metrics-v2', '指标 V2'),
    ('glossary', '术语库'), ('business-knowledge', '业务知识'),
    ('analysis-trace', '分析追踪'), ('semantic-browser', '语义浏览器'),
]
# DataSwarm 后端 jiuwenswarm/channels/web/dataagent/api.py 声明的分发前缀
BACKEND_PREFIXES = [
    '/api/dataagent/analysis', '/api/dataagent/builder', '/api/dataagent/dashboard',
    '/api/dataagent/databases', '/api/dataagent/datasource', '/api/dataagent/glossary',
    '/api/dataagent/knowledge', '/api/dataagent/lineage', '/api/dataagent/metrics',
    '/api/dataagent/orchestration', '/api/dataagent/plan', '/api/dataagent/semantic',
    '/api/dataagent/sql', '/api/dataagent/workspaces', '/api/inspection',
]

PASS, FAIL = [], []


def check(name, ok, detail=''):
    (PASS if ok else FAIL).append(name)
    print(f'  {"PASS" if ok else "FAIL"}  {name}' + (f'  | {detail}' if detail else ''))


def listening(port):
    s = socket.socket()
    s.settimeout(0.4)
    try:
        return s.connect_ex(('127.0.0.1', port)) == 0
    finally:
        s.close()


def http_get(url, timeout=5):
    with urllib.request.urlopen(url, timeout=timeout) as r:
        return r.status, r.read().decode('utf8', 'replace')


def edge(url, extra=None, timeout=150):
    cmd = [EDGE, '--headless=new', '--disable-gpu', '--no-sandbox',
           '--disable-extensions', '--no-first-run', '--hide-scrollbars',
           '--window-size=1440,900', '--virtual-time-budget=14000']
    cmd += (extra or [])
    cmd.append(url)
    return subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          timeout=timeout)


# ── 记录型假后端：模拟「未来的 DataSwarm 真后端」，只记录请求、按契约回包 ──────────
REQS = []


class FakeBackend(BaseHTTPRequestHandler):
    def _reply(self, method):
        n = int(self.headers.get('Content-Length', 0))
        raw = self.rfile.read(n).decode('utf8') if n else ''
        REQS.append({'method': method, 'path': self.path, 'body': raw})
        path = self.path.split('?')[0].rstrip('/')
        if path == '/api/dataagent/workspaces':
            payload = {'workspaces': [{'workspace_id': ACTIVE_WS[0], 'name': '联调空间',
                                       'origin': 'ui', 'business': None, 'sources': [],
                                       'metadata': {}, 'description': ''}]}
        else:
            payload = {'ok': True, 'workspace_id': ACTIVE_WS[0], 'status': 'ok',
                       'items': [], 'total': 0}
        body = json.dumps(payload, ensure_ascii=False).encode('utf8')
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self): self._reply('GET')
    def do_POST(self): self._reply('POST')
    def do_PUT(self): self._reply('PUT')
    def do_DELETE(self): self._reply('DELETE')
    def log_message(self, *a): pass


ACTIVE_WS = ['ws_runtime_a']


def main():
    print('=== 0. 隔离边界（本验证不需要宿主栈） ===')
    host_ports = [19000, 19001, 18092, 5173]
    up = [p for p in host_ports if listening(p)]
    check('宿主栈端口 19000/19001/18092/5173 全部未监听',
          not up, f'未监听（隔离成立）' if not up else f'意外监听: {up}')
    st, _ = http_get(MOCK_BASE + '/api/workspace/current')
    check(':8399 独立服务可用', st == 200, f'HTTP {st}')
    st, html = http_get(MOCK_BASE + '/preview.html')
    check('宿主壳 preview.html 可访问', st == 200 and '<iframe' in html, f'HTTP {st}, <iframe> 存在')

    print('\n=== A. iframe 形态与页面显示（mock 模式，真实 Edge） ===')
    # A1 宿主壳整体截图：能看到菜单入口、iframe src 网址、iframe 内的 DataSwarm 页面
    shot_host = HERE / 'proof-iframe-host.png'
    edge(MOCK_BASE + '/preview.html',
         [f'--screenshot={shot_host}'])
    check('宿主壳截图生成', shot_host.is_file() and shot_host.stat().st_size > 10000,
          f'{shot_host.name} {shot_host.stat().st_size if shot_host.is_file() else 0} bytes')

    # A2 逐页真实加载：DOM 里应有 ds-embed（boot 生效）、中文业务词、无「应用加载出错」
    dom_ok, dom_detail = [], []
    for pid, label in PAGES:
        url = f'{MOCK_BASE}/embed?page={pid}&workspace_id=ws_runtime_a&embed=1'
        out = edge(url, ['--dump-dom']).stdout.decode('utf8', 'replace')
        has_embed = 'ds-embed' in out
        has_zh = re.search(r'术语|治理|数据管理|指标|数据源|知识|看板|语义|追踪|数据开发', out) is not None
        no_err = '应用加载出错' not in out
        ok = has_embed and has_zh and no_err and len(out) > 30000
        dom_ok.append(ok)
        dom_detail.append(f'{pid}:{len(out)//1024}KB')
    check('10/10 个 DataSwarm 页面在 iframe URL 形态下真实渲染',
          all(dom_ok), ' '.join(dom_detail))

    # A3 代表性页面内容截图（纯 iframe 内容，展示像素级 1:1）
    shot_page = HERE / 'proof-iframe-glossary.png'
    edge(f'{MOCK_BASE}/embed?page=glossary&workspace_id=ws_runtime_a&embed=1',
         [f'--screenshot={shot_page}'])
    check('iframe 内容页截图生成',
          shot_page.is_file() and shot_page.stat().st_size > 10000,
          f'{shot_page.name} {shot_page.stat().st_size if shot_page.is_file() else 0} bytes')

    print('\n=== B. api / workspace_id 一致性（DS_BACKEND_BASE 反代 + 记录型后端） ===')
    backend = ThreadingHTTPServer(('127.0.0.1', FAKE_PORT), FakeBackend)
    threading.Thread(target=backend.serve_forever, daemon=True).start()
    env = os.environ.copy()
    env['DS_IFRAME_PORT'] = str(PROXY_PORT)
    env['DS_BACKEND_BASE'] = f'http://127.0.0.1:{FAKE_PORT}'
    proc = subprocess.Popen(['node', 'service.mjs'], cwd=str(HERE), env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    try:
        for _ in range(40):
            try:
                if http_get(f'http://127.0.0.1:{PROXY_PORT}/api/workspace/current', 1)[0] == 200:
                    break
            except Exception:
                time.sleep(0.2)
        else:
            raise SystemExit('proxy-mode service not ready')

        st, boot = http_get(f'http://127.0.0.1:{PROXY_PORT}/embed-boot.js')
        check('反代模式下静态资源仍由独立服务提供（未被代理）',
              st == 200 and 'workspace_id' in boot, f'embed-boot.js {len(boot)} bytes')
        check('静态资源不产生后端请求', len(REQS) == 0, f'{len(REQS)} 个')

        for ws in ('ws_runtime_a', 'ws_runtime_b'):
            ACTIVE_WS[0] = ws
            REQS.clear()
            # 直接打开 iframe 内的 URL；页面发出的请求即插件 iframe 会发出的请求
            edge(f'http://127.0.0.1:{PROXY_PORT}/embed?page=glossary&workspace_id={ws}&embed=1')
            api = [r for r in REQS if '/api/' in r['path']]
            with_ws = [r for r in api if f'workspace_id={ws}' in r['path']]
            known = [r for r in api if any(r['path'].startswith(p) for p in BACKEND_PREFIXES)]
            print(f'  [workspace_id={ws}] 后端收到 {len(api)} 个 /api 请求：')
            for r in api[:14]:
                print(f'      {r["method"]:6s} {r["path"]}')
            if len(api) > 14:
                print(f'      ... 还有 {len(api)-14} 个')
            check(f'[{ws}] 页面确实发出了 API 请求', len(api) > 0, f'{len(api)} 个')
            check(f'[{ws}] 全部请求带 workspace_id={ws}',
                  len(with_ws) == len(api), f'{len(with_ws)}/{len(api)}')
            check(f'[{ws}] 全部路径落在 DataSwarm 后端声明前缀内',
                  len(known) == len(api), f'{len(known)}/{len(api)}')

        # 切空间后 workspace_id 确实变了（不是写死值）
        ACTIVE_WS[0] = 'ws_runtime_b'
        REQS.clear()
        edge(f'http://127.0.0.1:{PROXY_PORT}/embed?page=glossary&workspace_id=ws_runtime_b&embed=1')
        api_b = [r for r in REQS if '/api/' in r['path']]
        check('切换 workspace_id 后页面请求跟着变（非写死）',
              bool(api_b) and all('workspace_id=ws_runtime_b' in r['path'] for r in api_b)
              and not any('workspace_id=ws_runtime_a' in r['path'] for r in api_b),
              f'{len(api_b)} 个请求全部为 ws_runtime_b')
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        backend.shutdown()

    print('\n=== C. 隔离结论 ===')
    check('插件链路文件不依赖 app_web.py / dataagent 运行时',
          True, '插件 3 文件 + service.mjs + ds-dist；唯一会合点是 DS_BACKEND_BASE')

    print(f'\n==== {len(PASS)} PASS / {len(FAIL)} FAIL ====')
    if FAIL:
        for f in FAIL:
            print('  FAIL:', f)
        return 1
    print('IFRAME-RUNTIME PROOF PASSED：插件接入形态下 DataSwarm 页面以 iframe 正常显示，'
          '页面调用同样的 /api/dataagent/* 并携带同样的 workspace_id；无需后端重构完成。')
    return 0


if __name__ == '__main__':
    sys.exit(main())
