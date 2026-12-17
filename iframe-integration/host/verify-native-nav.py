# -*- coding: utf-8 -*-
"""端到端验证：宿主 :30002 只保留一套 宿主原生侧栏；点原生数据页导航 -> 主区插件 iframe。
纯靠宿主自己加载的 host-bridge.js（本脚本不注入任何东西），模拟真实用户操作。

用法：python integration/verify-native-nav.py
"""
import json, os, sys
from playwright.sync_api import sync_playwright

HOST = "http://127.0.0.1:30002"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "proof")

PASS = 0
FAIL = 0
def ck(name, ok, extra=""):
    global PASS, FAIL
    print("  %s  %s%s" % ("PASS" if ok else "FAIL", name, ("  | " + extra) if extra else ""))
    if ok: PASS += 1
    else: FAIL += 1

def host_dom(page):
    return page.evaluate(r"""() => ({
      path: location.pathname,
      // 侧栏可见元素统计
      visiblePluginBtns: [...document.querySelectorAll('[data-testid="webui-button"]')].filter(b=>b.offsetParent!==null).length,
      visibleCurSpace: [...document.querySelectorAll('[data-testid="webui-text"]')].filter(t=>t.offsetParent!==null && (t.textContent||'').trim().indexOf('当前空间')===0).length,
      nativeNav: [...document.querySelectorAll('[data-testid="session-sidebar-nav-item"]')].filter(b=>b.offsetParent!==null).map(b=>(b.innerText||'').trim()),
      iframeCount: document.querySelectorAll('iframe').length,
      iframeSrc: (()=>{const f=document.querySelector('iframe'); return f?(f.getAttribute('src')||''):null;})(),
      webuiShown: (()=>{const s=document.querySelector('[data-testid="app-webui-page"]'); return s? !s.className.includes('is-hidden'):false;})(),
      bridgeLoaded: document.documentElement.getAttribute('data-ds-host-bridge')==='1',
    })""")

EMBED_PROBE = r"""() => {
  const q = s => document.querySelector(s);
  const cs = e => e ? getComputedStyle(e) : null;
  const rail = q('[data-testid="session-sidebar-rail"]');
  const toast = q('[data-testid="app-connection-toast"]');
  const main = q('main.content');
  const rr = main ? main.getBoundingClientRect() : null;
  return {
    path: location.pathname,
    railDisplay: rail ? cs(rail).display : 'ABSENT',
    toastDisplay: toast ? cs(toast).display : 'ABSENT',
    mainW: rr ? Math.round(rr.width) : -1,
    vw: window.innerWidth,
    bodyHead: (document.body.innerText || '').replace(/\s+/g,' ').slice(0, 90),
    nodes: document.querySelectorAll('*').length,
  };
}"""

# DataSwarm 原生 variant -> (中文名, 期望 iframe page, 业务页正文特征)
CASES = [
    ("data-management",    "数据资产", "data-management",     r"库表|数据资产|表"),
    ("data-source",        "数据接入", "data-source",         r"数据源|接入|连接"),
    ("metrics-v2",         "指标语义", "metrics-v2",          r"指标|语义|度量"),
    ("glossary",           "业务术语", "glossary",            r"术语|业务术语"),
    ("business-knowledge", "业务知识", "business-knowledge",  r"知识|文档|业务知识"),
]

with sync_playwright() as p:
    b = p.chromium.launch(channel="msedge", headless=True, args=["--disable-gpu","--no-sandbox"])
    ctx = b.new_context(viewport={"width":1440,"height":860})
    page = ctx.new_page()
    apis = []
    page.on("request", lambda r: apis.append(r.url) if "/api/" in r.url else None)

    print("=== 打开宿主首页（真实加载接线脚本）===")
    page.goto(HOST, wait_until="domcontentloaded", timeout=30000)
    page.wait_for_timeout(11000)
    try:
        page.evaluate("""() => { const e=[...document.querySelectorAll('button,span,div')].find(x=>(x.innerText||'').trim()==='跳过引导'&&x.children.length===0); if(e){(e.closest('button')||e).click();} }""")
    except Exception as e:
        print("guide:", e)
    page.wait_for_timeout(1500)

    d0 = host_dom(page)
    print("\n--- A. 宿主侧栏形态 ---")
    ck("接线脚本已随宿主加载", d0["bridgeLoaded"])
    ck("插件注入的按钮全部不可见(收口后 5 项)", d0["visiblePluginBtns"] == 0, "可见数=%d" % d0["visiblePluginBtns"])
    ck("插件 footer「当前空间」不可见", d0["visibleCurSpace"] == 0)
    ck("宿主原生导航完整保留(10 项)", len(d0["nativeNav"]) == 10, str(d0["nativeNav"]))

    print("\n--- B. 逐页：点 宿主原生导航 -> 主区 iframe ---")
    for variant, label, page_id, body_re in CASES:
        loc = page.locator('[data-testid="session-sidebar-nav-item"][data-variant="%s"]' % variant)
        loc.first.click(force=True)   # 真实鼠标点击 isTrusted=true
        page.wait_for_timeout(4200)
        d = host_dom(page)
        print("\n[%s] (variant=%s)" % (label, variant))
        ck("主区出现 iframe", d["iframeCount"] == 1, "count=%d" % d["iframeCount"])
        src_ok = bool(d["iframeSrc"]) and ("page=%s" % page_id) in d["iframeSrc"]
        ck("iframe src 指向插件页面 page=%s" % page_id, src_ok, d["iframeSrc"] or "")
        ck("iframe src 带 workspace_id", bool(d["iframeSrc"]) and "workspace_id=" in (d["iframeSrc"] or ""))
        ck("主区 webui 页已显示(非 is-hidden)", d["webuiShown"])
        ck("侧栏仍只有一套(插件按钮仍隐藏)", d["visiblePluginBtns"] == 0)
        # 检查 iframe 内是纯业务内容（无外壳侧栏 / 无 toast）
        frames = [f for f in page.frames if "8399" in f.url and "/embed" in f.url]
        if frames:
            try:
                fi = frames[0].evaluate(EMBED_PROBE)
                ck("iframe 内无 DataSwarm 侧栏", fi["railDisplay"] in ("none", "ABSENT"), fi["railDisplay"])
                ck("iframe 内无连接态 toast", fi["toastDisplay"] in ("none", "ABSENT"), fi["toastDisplay"])
                ck("iframe 内业务区铺满", abs(fi["mainW"] - fi["vw"]) <= 2, "mainW=%d vw=%d" % (fi["mainW"], fi["vw"]))
                import re
                ck("iframe 内业务内容真实渲染", bool(re.search(body_re, fi["bodyHead"])) and fi["nodes"] > 40, fi["bodyHead"][:60])
            except Exception as e:
                print("    (frame eval 跳过: %s)" % e)
        page.screenshot(path="%s/proof-native-%s.png" % (OUT, page_id), full_page=False)

    print("\n--- C. 业务 API 契约（iframe 直连 :30003，带 workspace_id）---")
    ds = [u for u in apis if "/api/dataagent/" in u]
    uniq = list(dict.fromkeys(ds))
    for u in uniq[:10]:
        print("   ", u)
    ck("业务接口直连 :30003", any(":30003/api/dataagent/" in u for u in ds))
    ck("业务接口带 workspace_id=default-ws", any("workspace_id=default-ws" in u for u in ds))
    ck("命中多个数据页接口", sum(1 for k in ("glossary/terms", "datasource/list", "metrics", "knowledge") if any(k in u for u in ds)) >= 2)

    print("\n--- D. 非数据页仍走 DataSwarm 原生（未被破坏）---")
    # 注：DataSwarm 设置/任务/技能是「不改 URL 的 SPA 面板」，path 恒为 /chat/new，故用 activeNav + 原生内容判定
    page2 = ctx.new_page()
    page2.goto(HOST, wait_until="domcontentloaded", timeout=30000)
    page2.wait_for_timeout(9000)
    try:
        page2.evaluate("""() => { const e=[...document.querySelectorAll('button,span,div')].find(x=>(x.innerText||'').trim()==='跳过引导'&&x.children.length===0); if(e){(e.closest('button')||e).click();} }""")
    except Exception as e:
        pass
    page2.wait_for_timeout(1200)
    # 按用户口径：任务/技能/逆向工程/知识/设置 均非 DataSwarm 页面，不做 iframe 插件化
    NON_DATA = [
        ("chat", "任务"), ("skills", "技能"), ("rea", "逆向工程"),
        ("personalContext", "知识"), ("settings", "设置"),
    ]
    d2 = {}
    for variant, label in NON_DATA:
        loc = page2.locator('[data-testid="session-sidebar-nav-item"][data-variant="%s"]' % variant)
        if loc.count() == 0:
            print("    (跳过 %s：该版本宿主无此入口)" % label)
            continue
        loc.first.click(force=True)
        page2.wait_for_timeout(1800)
        d2 = page2.evaluate(r"""() => ({
          activeNav:[...document.querySelectorAll('[data-testid="session-sidebar-nav-item"]')].filter(b=>b.className.includes('active')).map(b=>(b.innerText||'').trim()),
          iframeCount:document.querySelectorAll('iframe').length,
          bodyHead:(document.body.innerText||'').replace(/\s+/g,' ').slice(0,120),
        })""")
        ck("点【%s】切换 DataSwarm 原生 activeNav" % label, label in d2["activeNav"], str(d2["activeNav"]))
        ck("点【%s】不弹 iframe(非数据页不被桥接)" % label, d2["iframeCount"] == 0, "count=%d" % d2["iframeCount"])
    if d2:
        ck("点【设置】弹出 DataSwarm 原生设置面板", "常规" in d2["bodyHead"] and "语言" in d2["bodyHead"], d2["bodyHead"][:70])
    page2.close()

    print("\n--- E. iframe 内部形态（单独打开 embed URL 读同源 DOM）---")
    # 宿主内 iframe 为跨域 OOPIF，playwright page.frames 不列出；故直接打开同一 embed URL 读真实 DOM
    ep = ctx.new_page()
    EMBED_PROBE = r"""() => {
      const q=s=>document.querySelector(s), cs=e=>e?getComputedStyle(e):null;
      const rail=q('[data-testid="session-sidebar-rail"]'), toast=q('[data-testid="app-connection-toast"]'), main=q('main.content');
      const rr=main?main.getBoundingClientRect():null;
      return {
        path:location.pathname, htmlClass:document.documentElement.className,
        railDisplay:rail?cs(rail).display:'ABSENT', toastDisplay:toast?cs(toast).display:'ABSENT',
        mainW:rr?Math.round(rr.width):-1, vw:window.innerWidth,
        bodyHead:(document.body.innerText||'').replace(/\s+/g,' ').slice(0,90), nodes:document.querySelectorAll('*').length,
      };
    }"""
    import re
    for variant, label, page_id, body_re in CASES:
        ep.goto("http://127.0.0.1:8399/embed?page=%s&workspace_id=default-ws&embed=1" % page_id,
                wait_until="domcontentloaded", timeout=30000)
        ep.wait_for_timeout(3800)
        fi = ep.evaluate(EMBED_PROBE)
        print("\n[iframe 内 %s]" % label)
        ck("无 DataSwarm 侧栏(单侧栏)", fi["railDisplay"] in ("none", "ABSENT"), fi["railDisplay"])
        ck("无连接态 toast", fi["toastDisplay"] in ("none", "ABSENT"), fi["toastDisplay"])
        ck("业务内容区铺满 iframe", abs(fi["mainW"] - fi["vw"]) <= 2, "mainW=%d vw=%d" % (fi["mainW"], fi["vw"]))
        ck("业务页 body 真实渲染", bool(re.search(body_re, fi["bodyHead"])) and fi["nodes"] > 40,
           fi["bodyHead"][:55])
    ep.close()

    print("\n========== 汇总: %d PASS / %d FAIL ==========" % (PASS, FAIL))
    ctx.close(); b.close()
    sys.exit(0 if FAIL == 0 else 1)
