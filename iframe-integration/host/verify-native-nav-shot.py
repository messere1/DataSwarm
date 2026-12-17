# -*- coding: utf-8 -*-
"""决定性截图：宿主真实加载接线后，点 DataSwarm 原生「数据资产」/「业务术语」，
用 playwright(系统 Edge) 合成跨域 iframe，输出「单侧栏 + iframe 业务页」整页图。"""
from playwright.sync_api import sync_playwright
HOST = "http://127.0.0.1:30002"
OUT = "D:/1209_iframe/DataSwarm/integration"

with sync_playwright() as p:
    b = p.chromium.launch(channel="msedge", headless=True, args=["--disable-gpu","--no-sandbox"])
    ctx = b.new_context(viewport={"width":1440,"height":860})
    page = ctx.new_page()
    page.goto(HOST, wait_until="domcontentloaded", timeout=30000)
    page.wait_for_timeout(11000)
    try:
        page.evaluate("""() => { const e=[...document.querySelectorAll('button,span,div')].find(x=>(x.innerText||'').trim()==='跳过引导'&&x.children.length===0); if(e){(e.closest('button')||e).click();} }""")
    except Exception as e: print("guide:", e)
    page.wait_for_timeout(1500)
    for variant, pid in [("data-management","data-management"), ("glossary","glossary")]:
        page.locator('[data-testid="session-sidebar-nav-item"][data-variant="%s"]'%variant).first.click(force=True)
        page.wait_for_timeout(5000)
        page.screenshot(path="%s/proof-native-host-%s.png"%(OUT,pid), full_page=False)
        print("saved proof-native-host-%s.png"%pid)
    ctx.close(); b.close()
