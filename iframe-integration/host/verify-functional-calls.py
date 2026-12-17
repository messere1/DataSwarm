# -*- coding: utf-8 -*-
"""收口验证：真实宿主点 宿主原生 5 个数据页，抓 iframe 内实际发出的 API 请求，
确认功能调用链路正常、需 workspace 的接口显式带 workspace_id、返回 2xx，
且返回的是真后端业务数据而非 :8399 内置 mock 种子。

真实契约（由 develop-refactor 前端 bundle + service.mjs 共同决定）：
  - /api/web-config             -> :8399 插件服务（静态托管侧的宿主配置）
  - /api/dataagent/*            -> 前端 fl() 把相对路径改写成 http://<hostname>:30003
                                   直连真后端（CORS 已允许），:8399 同时保留反代兜底
  - 全局元数据接口 /api/dataagent/workspaces、/api/dataagent/datasource/types
    后端契约上无需 workspace_id；其余业务接口由 embed-boot.js 的 fetch patch 补齐。

纯监听，不注入任何东西，不改任何运行代码。
用法：python integration/verify-functional-calls.py
"""
import json
import sys
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright

HOST = "http://127.0.0.1:30002"
WS = "default-ws"
CASES = [
    ("data-management", "数据资产", "data-management"),
    ("data-source", "数据接入", "data-source"),
    ("metrics-v2", "指标语义", "metrics-v2"),
    ("glossary", "业务术语", "glossary"),
    ("business-knowledge", "业务知识", "business-knowledge"),
]

PASS = 0
FAIL = 0


def ck(name, ok, extra=""):
    global PASS, FAIL
    print("  %s  %s%s" % ("PASS" if ok else "FAIL", name, ("  | " + extra) if extra else ""))
    if ok:
        PASS += 1
    else:
        FAIL += 1


def main():
    calls = []

    with sync_playwright() as p:
        b = p.chromium.launch(channel="msedge", headless=True,
                              args=["--disable-gpu", "--no-sandbox"])
        c = b.new_context(viewport={"width": 1440, "height": 860})
        page = c.new_page()

        def on_response(r):
            u = r.url
            if "/api/" not in u:
                return
            try:
                frame_url = r.request.frame.url
            except Exception:
                frame_url = ""
            try:
                body = r.text()[:400]
            except Exception:
                body = ""
            calls.append({
                "url": u,
                "path": urlparse(u).path,
                "status": r.status,
                "method": r.request.method,
                "ws": parse_qs(urlparse(u).query).get("workspace_id", [None])[0],
                "body": body,
                "frame": frame_url,
            })

        page.on("response", on_response)
        page.goto(HOST, wait_until="domcontentloaded", timeout=30000)
        page.wait_for_timeout(11000)
        try:
            page.evaluate("""() => { const e=[...document.querySelectorAll('button,span,div')]
              .find(x=>(x.innerText||'').trim()==='跳过引导'&&x.children.length===0);
              if(e){(e.closest('button')||e).click();} }""")
        except Exception:
            pass
        page.wait_for_timeout(1500)

        for variant, label, page_id in CASES:
            start = len(calls)
            loc = page.locator('[data-testid="session-sidebar-nav-item"][data-variant="%s"]' % variant)
            loc.first.click(force=True)
            page.wait_for_timeout(5200)
            seg = calls[start:]
            # 只统计 iframe 内（:8399 插件服务）发出的业务 API；宿主自身 /api/ 不计入
            api = [x for x in seg if "8399" in x["frame"] and x["path"].startswith("/api/")]
            host_api = [x for x in seg if "8399" not in x["frame"] and x["path"].startswith("/api/")]
            # 全局元数据接口：后端契约上无需 workspace_id（返回全空间列表 / 类型字典）
            GLOBAL = {
                "/api/dataagent/workspaces",
                "/api/dataagent/datasource/types",
                "/api/web-config",
            }
            scoped = [x for x in api if x["path"] not in GLOBAL]
            # 同一路径去重展示
            paths = []
            for x in api:
                if x["path"] not in paths:
                    paths.append(x["path"])

            print("\n=== %s (variant=%s) ===" % (label, variant))
            print("  iframe API %d 次 / %d 个接口 (宿主自身 /api/ %d 次)" % (len(api), len(paths), len(host_api)))
            print("  接口: %s" % (", ".join(paths) or "(无)"))
            for x in api[:4]:
                print("    %s %s -> %s  ws=%s" % (x["method"], x["path"], x["status"], x["ws"]))
            ck("发出了业务 API 请求", len(api) >= 1, "n=%d" % len(api))
            ck("全部请求落在 :8399 插件服务或 :30003 真后端",
               all(urlparse(x["url"]).netloc in ("127.0.0.1:8399", "127.0.0.1:30003") for x in api),
               "hosts=%s" % str(sorted(set(urlparse(x["url"]).netloc for x in api))))
            ck("业务数据接口命中 :30003 真后端",
               any(urlparse(x["url"]).netloc == "127.0.0.1:30003" for x in api))
            ck("全部响应 2xx", all(200 <= x["status"] < 300 for x in api),
               str(sorted(set(x["status"] for x in api))))
            ck("需 workspace 的业务接口全部显式携带 workspace_id=%s" % WS,
               all(x["ws"] == WS for x in scoped),
               "scoped=%d ws=%s" % (len(scoped), str(sorted(set(str(x["ws"]) for x in scoped)))))
            print("  无需 ws 的全局接口: %s" %
                  (", ".join(x["path"] for x in api if x["path"] in GLOBAL) or "(无)"))

            # 真后端数据特征（非 8399 内置 mock 种子 src_dw_prod）
            joined = " ".join(x["body"] for x in api)
            mock = "src_dw_prod" in joined
            ck("返回真后端数据(未退化成内置 mock)", not mock)
            if joined.strip():
                print("  响应样例: %s" % joined[:220].replace("\n", " "))

        # 每页 iframe src 复核
        print("\n=== 汇总 ===")
        c.close()
        b.close()

    print("\n========== 汇总: %d PASS / %d FAIL ==========" % (PASS, FAIL))
    return 0 if FAIL == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
