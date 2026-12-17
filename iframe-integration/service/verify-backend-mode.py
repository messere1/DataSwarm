"""实证：开启 DS_BACKEND_BASE 后，真实前端页面发出的请求是否原样到达"后端"。"""
import json, os, subprocess, sys, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

REQS = []
WS = 'ws_proxy_proof'

class FakeBackend(BaseHTTPRequestHandler):
    def _reply(self, method):
        n = int(self.headers.get('Content-Length', 0))
        raw = self.rfile.read(n).decode('utf8') if n else ''
        REQS.append({'method': method, 'path': self.path, 'body': raw})
        # /api/dataagent/workspaces 必须按真实后端 service.list_workspaces() 的契约返回，
        # 否则前端 store 抛 invalidResponse 并回退到默认空间 id（这正是需要验证的点）。
        if self.path.split('?')[0].rstrip('/') == '/api/dataagent/workspaces':
            payload = {'workspaces': [{'workspace_id': WS, 'name': '代理验证空间',
                                       'origin': 'ui', 'business': None, 'sources': [],
                                       'metadata': {}, 'description': ''}]}
        else:
            payload = {'ok': True, 'workspace_id': WS, 'status': 'ok',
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
    def log_message(self, *a): pass

backend = ThreadingHTTPServer(('127.0.0.1', 8401), FakeBackend)
threading.Thread(target=backend.serve_forever, daemon=True).start()

env = os.environ.copy()
env['DS_IFRAME_PORT'] = '8402'
env['DS_BACKEND_BASE'] = 'http://127.0.0.1:8401'
SVC_DIR = os.path.dirname(os.path.abspath(__file__))
proc = subprocess.Popen(['node', 'service.mjs'], cwd=SVC_DIR, env=env,
                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
EDGE = r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
try:
    for _ in range(30):
        try:
            with urllib.request.urlopen('http://127.0.0.1:8402/', timeout=1) as r:
                if r.status == 200: break
        except Exception: time.sleep(0.2)
    else: raise SystemExit('main service not ready')
    print('服务已启动: :8402  (DS_BACKEND_BASE=:8401)')

    # 静态资源必须仍由本地提供，不能被代理
    with urllib.request.urlopen('http://127.0.0.1:8402/embed-boot.js', timeout=5) as r:
        boot = r.read().decode('utf8')
    print('静态资源本地提供: /embed-boot.js', len(boot), 'bytes; 含 workspace 注入:', 'workspace_id' in boot)
    assert len(REQS) == 0, '静态资源不应被代理'

    # 用真实浏览器加载真实前端页面（代理模式下）
    url = f'http://127.0.0.1:8402/embed?page=glossary&workspace_id={WS}&embed=1'
    subprocess.run([EDGE, '--headless=new', '--disable-gpu', '--no-sandbox',
                    '--disable-extensions', '--no-first-run', '--virtual-time-budget=15000',
                    '--dump-dom', url], stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, timeout=120)

    print(f'\n假后端收到 {len(REQS)} 个请求：')
    for r in REQS[:30]: print(f"  {r['method']:5s} {r['path']}")
    if len(REQS) > 30: print(f'  ... 还有 {len(REQS)-30} 个')

    api = [r for r in REQS if '/api/' in r['path']]
    print(f'\n其中 /api 请求: {len(api)}')
    assert api, '真实前端没有向后端发任何 API 请求'

    with_ws = [r for r in api if f'workspace_id={WS}' in r['path']]
    print(f'带 workspace_id={WS} 的: {len(with_ws)}/{len(api)}')

    prefixes = ['/api/dataagent/analysis','/api/dataagent/builder','/api/dataagent/dashboard',
                '/api/dataagent/databases','/api/dataagent/datasource','/api/dataagent/glossary',
                '/api/dataagent/knowledge','/api/dataagent/lineage','/api/dataagent/metrics',
                '/api/dataagent/orchestration','/api/dataagent/plan','/api/dataagent/semantic',
                '/api/dataagent/sql','/api/dataagent/workspaces','/api/inspection']
    known = [r for r in api if any(r['path'].startswith(p) for p in prefixes)]
    print(f'落在 DataSwarm 后端 api.py/app_web.py 已声明前缀内的: {len(known)}/{len(api)}')
    assert len(known) == len(api), [r['path'] for r in api if r not in known]
    assert len(with_ws) == len(api), '有请求丢失 workspace_id'
    print('\nPROXY-MODE PROOF PASSED：页面代码零改动，请求原样到达后端，路径与后端声明前缀一致')
finally:
    proc.terminate()
    try: proc.wait(timeout=5)
    except Exception: proc.kill()
    backend.shutdown()
