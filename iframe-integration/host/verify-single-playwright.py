# -*- coding: utf-8 -*-
"""用 playwright 驱动系统 Edge，正确合成「宿主 DataSwarm 侧栏 + 跨域 iframe 业务内容」截图，
并在 iframe frame 内实测单侧栏形态（headless CDP 截图不合成 OOPIF，故用 playwright）。

用法：python integration/verify-single-playwright.py
"""
import time
from playwright.sync_api import sync_playwright

OUT = "D:/1209_iframe/DataSwarm/integration"
HOST = "http://127.0.0.1:30002"

PROBE = r"""() => {
  const q = s => document.querySelector(s);
  const cs = e => e ? getComputedStyle(e) : null;
  const rail = q('[data-testid="session-sidebar-rail"]');
  const shell = q('[data-testid="app-shell"]');
  const main = q('main.content');
  const toast = q('[data-testid="app-connection-toast"]');
  const rr = main ? main.getBoundingClientRect() : null;
  return {
    path: location.pathname,
    url: location.href,
    styleTag: !!document.getElementById('ds-embed-single-sidebar-style'),
    htmlClass: document.documentElement.className,
    railDisplay: rail ? cs(rail).display : 'ABSENT',
    shellCols: shell ? cs(shell).gridTemplateColumns : 'ABSENT',
    toastDisplay: toast ? cs(toast).display : 'ABSENT',
    mainX: rr ? Math.round(rr.x) : -1,
    mainW: rr ? Math.round(rr.width) : -1,
    vw: window.innerWidth,
    navCount: document.querySelectorAll('[data-testid="session-sidebar-nav-item"]').length,
    bodyHead: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 120)
  };
}"""

def find_iframe_frame(page):
    for f in page.frames:
        if "8399" in f.url and "/embed" in f.url:
            return f
    return None

with sync_playwright() as p:
    browser = p.chromium.launch(channel="msedge", headless=True, args=[
        "--disable-gpu", "--no-sandbox",
    ])
    ctx = browser.new_context(viewport={"width": 1440, "height": 860})
    page = ctx.new_page()
    api_urls = []
    page.on("request", lambda r: api_urls.append(r.url) if "/api/" in r.url else None)
    print("navigate host ...")
    page.goto(HOST, wait_until="domcontentloaded", timeout=30000)
    page.wait_for_timeout(12000)
    # 关引导
    try:
        page.evaluate("""() => { const e=[...document.querySelectorAll('button,span,div')].find(x=>(x.innerText||'').trim()==='跳过引导'&&x.children.length===0); if(e){(e.closest('button')||e).click();} }""")
    except Exception as e:
        print("guide skip:", e)
    page.wait_for_timeout(1200)
    # 点插件菜单「术语库」
    clicked = page.evaluate("""() => { const b=[...document.querySelectorAll('[data-testid="webui-button"]')].find(e=>(e.innerText||'').trim()==='术语库'); if(b){b.click();return true;} return false; }""")
    print("click 术语库:", clicked)
    page.wait_for_timeout(9000)

    print("\n=== 宿主页 DOM ===")
    host = page.evaluate("""() => ({
      meta: document.querySelector('meta[name="workswarm-iframe-host-isolation"]')?.getAttribute('content'),
      iframeCount: document.querySelectorAll('iframe').length,
      iframes: [...document.querySelectorAll('iframe')].map(f=>({src:f.getAttribute('src'),sandbox:f.getAttribute('sandbox'),w:f.clientWidth,h:f.clientHeight})),
      menus: [...document.querySelectorAll('[data-testid="webui-button"]')].map(e=>(e.innerText||'').trim()).filter(Boolean)
    })""")
    import json
    print(json.dumps(host, ensure_ascii=False, indent=1))

    frame = find_iframe_frame(page)
    print("\n=== iframe frame ===", "FOUND" if frame else "NOT FOUND")
    if frame:
        info = frame.evaluate(PROBE)
        print(json.dumps(info, ensure_ascii=False, indent=1))
        print("\n--- iframe 内单侧栏断言 ---")
        checks = [
            ("注入单侧栏样式", info["styleTag"] is True),
            ("iframe 内 icon rail 已隐藏", info["railDisplay"] == "none"),
            ("连接态 toast 已隐藏", info["toastDisplay"] == "none"),
            ("app-shell 收成单列(无 72px)", "72px" not in info["shellCols"]),
            ("业务内容区铺满 iframe 宽度", info["mainX"] <= 1 and abs(info["mainW"] - info["vw"]) <= 2),
            ("导航项仍在 DOM(隐藏但可点击直达)", info["navCount"] >= 8),
            ("业务术语内容渲染", "业务术语" in info["bodyHead"] or "术语" in info["bodyHead"]),
        ]
        for n, ok in checks:
            print("  %s  %s" % ("PASS" if ok else "FAIL", n))

    # 宿主整页截图（playwright 会合成跨域 iframe 内容）
    page.screenshot(path=OUT + "/proof-single-playwright-host.png", full_page=False)
    print("\nsaved proof-single-playwright-host.png")

    ds = [u for u in api_urls if "/api/dataagent/" in u]
    print("\n=== 抓到的业务 API（前 8）===")
    for u in ds[:8]:
        print(" ", u)
    print("直连 30003:", any(":30003/api/dataagent/" in u for u in ds))
    print("带 workspace_id=default-ws:", any("workspace_id=default-ws" in u for u in ds))

    ctx.close()
    browser.close()
