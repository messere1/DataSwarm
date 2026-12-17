# -*- coding: utf-8 -*-
"""验证 host-bridge.js 已隐藏宿主官方 Iframe.tsx 的 embed 地址控件条，
且 iframe 内容区铺满、页面仍正常出图。"""
import os
from playwright.sync_api import sync_playwright

HOST = "http://127.0.0.1:30002"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "proof")

with sync_playwright() as p:
    b = p.chromium.launch(channel="msedge", headless=True, args=["--disable-gpu", "--no-sandbox"])
    ctx = b.new_context(viewport={"width": 1440, "height": 860})
    page = ctx.new_page()
    page.goto(HOST, wait_until="domcontentloaded", timeout=30000)
    page.wait_for_timeout(11000)
    try:
        page.evaluate("""() => { const e=[...document.querySelectorAll('button,span,div')].find(x=>(x.innerText||'').trim()==='跳过引导'&&x.children.length===0); if(e){(e.closest('button')||e).click();} }""")
    except Exception as e:
        print("guide:", e)
    page.wait_for_timeout(1500)

    print("bridge-style:", page.locator('style[data-ds-host-bridge-style]').count())
    page.locator('[data-testid="session-sidebar-nav-item"][data-variant="data-source"]').first.click(force=True)
    page.wait_for_timeout(6000)

    ctrl = page.locator('[data-testid="webui-iframe-controls"]')
    src = page.locator('[data-testid="webui-iframe-source"]')
    frame = page.locator('[data-testid="webui-iframe-frame"]')
    box = page.evaluate("""() => {
      const s=document.querySelector('[data-testid="webui-iframe"]');
      const c=document.querySelector('[data-testid="webui-iframe-content"]');
      const k=document.querySelector('[data-testid="webui-iframe-controls"]');
      return {shell:s&&s.getBoundingClientRect().height, content:c&&c.getBoundingClientRect().height,
              controls:k?getComputedStyle(k).display:'absent'};
    }""")
    print("controls count:", ctrl.count(), "visible:", ctrl.first.is_visible() if ctrl.count() else False)
    print("source text:", src.first.inner_text() if src.count() else "(none)")
    print("frame src:", frame.first.get_attribute("src") if frame.count() else "(none)")
    print("geometry:", box)
    page.screenshot(path="%s/proof-hidden-controls.png" % OUT, full_page=False)
    print("saved proof-hidden-controls.png")

    ok = (page.locator('style[data-ds-host-bridge-style]').count() == 1
          and box["controls"] == "none"
          and (not ctrl.count() or not ctrl.first.is_visible())
          and frame.count() == 1
          and "page=data-source" in (frame.first.get_attribute("src") or "")
          and abs(box["shell"] - box["content"]) < 2)
    print("RESULT:", "PASS" if ok else "FAIL")
    ctx.close(); b.close()
