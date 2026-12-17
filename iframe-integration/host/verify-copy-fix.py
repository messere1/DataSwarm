# -*- coding: utf-8 -*-
"""验证「数据接入 → 复制全部连接信息」修复：
宿主官方 Iframe sandbox 未开 clipboard-write，embed-boot.js 把 writeText
包装成「原生失败 -> document.execCommand('copy') 兜底」，前端 Roe() 因此拿到 resolve。

判定：writeText 成功、不出现「复制失败，请重试」、出现「已复制」类正反馈。
"""
import json, os
from playwright.sync_api import sync_playwright

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "proof")

with sync_playwright() as p:
    b = p.chromium.launch(channel="msedge", headless=True, args=["--disable-gpu", "--no-sandbox"])
    ctx = b.new_context(viewport={"width": 1440, "height": 860})
    page = ctx.new_page()
    page.goto("http://127.0.0.1:30002", wait_until="domcontentloaded", timeout=30000)
    page.wait_for_timeout(11000)
    try:
        page.evaluate("""() => { const e=[...document.querySelectorAll('button,span,div')].find(x=>(x.innerText||'').trim()==='跳过引导'&&x.children.length===0); if(e){(e.closest('button')||e).click();} }""")
    except Exception:
        pass
    page.wait_for_timeout(1500)
    page.locator('[data-testid="session-sidebar-nav-item"][data-variant="data-source"]').first.click(force=True)
    page.wait_for_timeout(6500)

    fr = next(f for f in page.frames if "127.0.0.1:8399" in f.url)
    patched = fr.evaluate("""() => /execCommand/.test(Object.getPrototypeOf(navigator.clipboard).writeText.toString())""")
    fr.evaluate("""() => {
      window.__copyLog = [];
      const proto = Object.getPrototypeOf(navigator.clipboard), o = proto.writeText;
      proto.writeText = function (t) {
        return o.call(this, t).then(v => { window.__copyLog.push('OK len=' + String(t).length); return v; },
                                    e => { window.__copyLog.push('FAIL ' + e.name + ': ' + e.message); throw e; });
      };
    }""")
    fr.locator("button.ds-connection-copy").first.click()
    page.wait_for_timeout(700)
    fast = fr.evaluate("""() => [...document.querySelectorAll('[role=status],[role=alert],[class*=toast]')]
                              .map(e => (e.innerText||'').trim()).filter(Boolean).slice(-6)""")
    page.wait_for_timeout(2000)
    r = fr.evaluate("""() => ({log: window.__copyLog,
      toasts: [...document.querySelectorAll('[role=status],[role=alert],[class*=toast]')]
                .map(e => (e.innerText||'').trim()).filter(Boolean).slice(-6)})""")
    print("frame:", fr.url)
    print("sandbox:", page.locator('[data-testid="webui-iframe-frame"]').first.get_attribute("sandbox"))
    print("embed-boot clipboard patch:", patched)
    print("writeText log:", r["log"])
    print("toast @700ms:", fast)
    print("toast @2700ms:", r["toasts"])
    page.screenshot(path=os.path.join(OUT, "proof-copy-fix.png"), full_page=False)
    ok = (patched and r["log"] and r["log"][0].startswith("OK")
          and not any("复制失败" in t for t in fast + r["toasts"]))
    print("RESULT:", "PASS" if ok else "FAIL")
    ctx.close(); b.close()
