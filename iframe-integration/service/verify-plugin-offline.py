#!/usr/bin/env python3
"""离线分层验证：用宿主真实 webui 校验器跑 iframe 插件 Handler 的完整事件流。

不依赖 DataSwarm 后端、不依赖 Gateway/AgentServer/宿主栈、不依赖 playwright。
只用两样东西：新仓的 jiuwenswarm/extensions_v2/webui/*（纯标准库）+ 运行中的 :8399 独立服务。

用法：python verify-plugin-offline.py
"""
from __future__ import annotations

import asyncio
import importlib.util
import json
import sys
import types
import urllib.parse
import urllib.request
from pathlib import Path
from types import SimpleNamespace

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
PLUGIN = REPO / "validation-packages" / "dataswarm-iframe"
sys.path.insert(0, str(REPO))

# ── 宿主真实校验器（零第三方依赖，已实证可直接 import） ─────────────────────────
from jiuwenswarm.extensions_v2.webui.schema import (  # noqa: E402
    validate_request,
    validate_root,
    validate_slot,
)
from jiuwenswarm.extensions_v2.webui.models import (  # noqa: E402
    RenderNode,
    RenderStatus,
    RenderTarget,
    UiActionInput,
    UiActionOutput,
    UiRenderInput,
)
from jiuwenswarm.extensions_v2.webui.component_rules import COMPONENT_RULES, validate_props  # noqa: E402
from jiuwenswarm.extensions_v2.webui.constants import WebUIEvent, slot_spec  # noqa: E402

# ── 加载 openjiuwen core：优先用 uv 缓存里的真实 manifest 规则 ──────────────────
# 真实 core 的 extension/manifest.py 及其依赖链全是纯标准库，但若干 __init__.py 会拉
# pydantic（本机未装）。做法：把包注册为「有 __path__ 的空壳」，让 Python 按需加载真实
# 子模块文件而不执行 __init__.py；只 stub openjiuwen.core.events（插件仅用其类型/常量）。
import os  # noqa: E402


def _stub(name: str, pkg_path: Path | None = None) -> types.ModuleType:
    mod = types.ModuleType(name)
    if pkg_path is not None:
        mod.__path__ = [str(pkg_path)]
    sys.modules[name] = mod
    return mod


_CACHE = Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData/Local"))) / "uv/cache/git-v0/checkouts"
_HITS = sorted(_CACHE.glob("*/*/openjiuwen/core/extension/manifest.py")) if _CACHE.is_dir() else []
REAL_CORE = _HITS[-1].parents[1] if _HITS else None  # .../openjiuwen/core

_oj = _stub("openjiuwen", REAL_CORE.parent if REAL_CORE else None)
_core = _stub("openjiuwen.core", REAL_CORE)
_events = _stub("openjiuwen.core.events")
_extension = _stub("openjiuwen.core.extension", REAL_CORE / "extension" if REAL_CORE else None)
_oj.core = _core
_core.events = _events
_core.extension = _extension

if REAL_CORE:
    for _rel in ("common", "common/exception", "extension/data", "extension/schema"):
        _stub("openjiuwen.core." + _rel.replace("/", "."), REAL_CORE / _rel)



class Event:
    def __init__(self, event_input):
        self.event_input = event_input


class HandlerLevel:
    USER = "user"


class ExtensionRegistrar:
    def __init__(self):
        self.handlers = []

    def register_event_handler(self, event, handler, match, level):
        self.handlers.append({"event": event, "handler": handler, "match": match, "level": level})


for _name, _val in (
    ("Event", Event),
    ("EventHandler", object),
    ("EventHandlerOps", object),
    ("EventNext", object),
    ("HandlerLevel", HandlerLevel),
):
    setattr(_events, _name, _val)
_extension.ExtensionRegistrar = ExtensionRegistrar

# 无真实 core 时降级：仅提供 manifest_io 需要的最小符号（会在输出中标注降级）
if not REAL_CORE:
    _errors = _stub("openjiuwen.core.extension.errors")

    class ExtensionFailure(Exception):
        pass

    _errors.ExtensionFailure = ExtensionFailure
    _extension.errors = _errors
    _manifest = _stub("openjiuwen.core.extension.manifest")
    _manifest.MANIFEST_NAME = "manifest.json"
    _manifest.parse_manifest_mapping = lambda raw, root, **kw: None

from jiuwenswarm.extensions_v2.manifest_io import (  # noqa: E402
    package_domain,
    read_manifest_document,
)
from openjiuwen.core.extension.manifest import parse_manifest_mapping  # noqa: E402

_stub("dataswarm_iframe")
_spec = importlib.util.spec_from_file_location(
    "dataswarm_iframe.extension", PLUGIN / "dataswarm_iframe" / "extension.py"
)
ext_mod = importlib.util.module_from_spec(_spec)
sys.modules[_spec.name] = ext_mod
_spec.loader.exec_module(ext_mod)

# ── 断言框架 ───────────────────────────────────────────────────────────────────
PASS, FAIL = [], []


def check(name: str, ok: bool, detail: str = "") -> None:
    (PASS if ok else FAIL).append(name)
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + (f"  | {detail}" if detail else ""))


def service(path: str, method: str = "GET", body: dict | None = None) -> dict:
    url = f"http://127.0.0.1:8399{path}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        url, data=data,
        headers={"Content-Type": "application/json"} if data else {},
        method=method,
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode())


# ── mock 宿主 ops：捕获每一次 ui.render ─────────────────────────────────────────
PKG = "validation.dataswarm-iframe"


class Ops:
    def __init__(self):
        self.package_metadata = SimpleNamespace(package_id=PKG)
        self.ui = self
        self.renders: list[tuple[RenderTarget, RenderNode]] = []

    async def render(self, inp: UiRenderInput) -> UiActionOutput:
        self.renders.append((inp.target, inp.root))
        return UiActionOutput(accepted=True, status=RenderStatus.DELIVERED)


async def next_handler(event) -> UiActionOutput:
    return UiActionOutput(accepted=True, status="ok")


def target(slot_id: str, instance_key: str = "", connection_id: str = "conn-1") -> RenderTarget:
    return RenderTarget(
        session_id="", slot_id=slot_id, package_id=PKG,
        instance_key=instance_key, connection_id=connection_id,
    )


def validate_captured(ops: Ops, label: str) -> None:
    """把插件产出的每一次 render 交给宿主真实校验器。"""
    bad = []
    for tgt, root in ops.renders:
        rep = validate_request(UiRenderInput(target=tgt, root=root))
        if not rep.ok:
            bad.append(f"{tgt.slot_id}/{tgt.instance_key}: {rep.code} {rep.message}")
        rep2 = validate_root(root)
        if not rep2.ok:
            bad.append(f"root {root.component}: {rep2.code} {rep2.message}")
    check(f"{label}：全部 render 树通过宿主 validate_request + validate_root",
          not bad, f"{len(ops.renders)} 次渲染" + ("" if not bad else "; " + "; ".join(bad[:3])))


def iframe_src(root: RenderNode) -> str:
    return root.props.get("src", "") if root.component == "Iframe" else ""


async def main() -> int:
    print("=== Layer 0：宿主校验器与插件加载 ===")
    check("宿主 webui/schema.py 零依赖可加载", "Iframe" in COMPONENT_RULES,
          f"{len(COMPONENT_RULES)} 个在册组件")
    real_rule = REAL_CORE is not None and getattr(parse_manifest_mapping, "__module__", "") == "openjiuwen.core.extension.manifest"
    check("使用真实 openjiuwen core 的 parse_manifest_mapping（非 stub）", real_rule,
          str(REAL_CORE) if real_rule else "uv 缓存未找到，已降级")
    check("插件 extension.py 可在 stub 宿主 SDK 下加载", hasattr(ext_mod, "create_extension"))

    print("\n=== Layer 1：manifest 用宿主真实函数校验 ===")
    doc = read_manifest_document(PLUGIN)
    check("package_domain() 解析为 agentserver", package_domain(doc) == "agentserver", package_domain(doc))
    check("package_type=extension", doc.get("package_type") == "extension")
    items = [x for x in doc["ui"]["items"] if x["type"] == "web.slot.contribution"]
    slots = [x["slot"] for x in items]
    check("3 条 web.slot.contribution", len(items) == 3, ", ".join(slots))
    slot_bad = [s for s in slots if not validate_slot(s).ok]
    check("3 个槽位全部通过宿主 validate_slot", not slot_bad, str(slot_bad))
    check("3 个槽位均为 application 作用域",
          all(slot_spec(s) is not None and slot_spec(s).scope.value == "application" for s in slots))
    exts = doc.get("extensions", [])
    check("extensions runtime=backend 且 module 存在",
          len(exts) == 1 and exts[0]["runtime"] == "backend"
          and (PLUGIN / exts[0]["module"]).is_file(), exts[0]["module"] if exts else "")

    print("\n=== Layer 2：页面映射纯函数 ===")
    pages = ext_mod.PAGES
    check("PAGES 恰为 10 个业务页面", len(pages) == 10, ", ".join(p[0] for p in pages))
    ok_map = all(ext_mod.page_from_instance_key(f"ds.page.{p[0]}") == p[0] for p in pages)
    check("10 个 instance_key 均映射回自身 page_id", ok_map)
    check("未知 instance_key 回退首页",
          ext_mod.page_from_instance_key("other.key") == ext_mod.DEFAULT_PAGE)
    ids = {p[0] for p in pages}
    boot = (HERE / "ds-dist" / "embed-boot.js").read_text(encoding="utf-8")
    # 页面直达的 DOM 锚点在 iframe 内真实前端（ds-dist 构建产物）里，
    # 而不是宿主侧边栏 —— 宿主侧边栏在底座替换后会变成通用版（不含 DataSwarm 页面项）。
    assets_text = ""
    for asset in (HERE / "ds-dist" / "assets").glob("*.js"):
        assets_text += asset.read_text(encoding="utf-8", errors="ignore")
    found = {pid for pid in ids if ('"' + pid + '"') in assets_text}
    uses_variant = "data-variant" in assets_text
    check("10 个 page_id 与 iframe 内 ds-dist 前端的导航键对齐",
          found == ids and uses_variant,
          f"ds-dist 命中 {len(found)}/{len(ids)} 个页面键, data-variant={uses_variant}")

    print("\n=== Layer 3：registrar 注册契约 ===")
    ext = ext_mod.create_extension()
    reg = ExtensionRegistrar()
    ext.register(reg)
    check("注册 3 个 ui.ready + 1 个 ui.change", len(reg.handlers) == 4,
          ", ".join(h["event"] for h in reg.handlers))
    check("ui.ready 过滤条件按 3 个槽位精确匹配",
          all(h["match"] == {"target.slot_id": s}
              for h, s in zip(reg.handlers[:3], (ext_mod.SLOT_MENU, ext_mod.SLOT_MENU_MAIN, ext_mod.SLOT_FOOTER))))
    check("ui.change 绑定 footer Select 的 action_id",
          reg.handlers[3]["match"] == {
              "target.slot_id": ext_mod.SLOT_FOOTER,
              "payload.action_id": ext_mod.FOOTER_SELECT_CHANGE_ID,
          })
    check("全部为 HandlerLevel.USER", all(h["level"] == HandlerLevel.USER for h in reg.handlers))

    handlers = {h["match"].get("target.slot_id"): h["handler"] for h in reg.handlers if h["event"] == "ui.ready"}
    change_handler = reg.handlers[3]["handler"]

    print("\n=== Layer 4：ui.ready 完整事件流（真实 :8399 服务 + 宿主校验器） ===")
    ops = Ops()
    receipt = await handlers[ext_mod.SLOT_MENU](
        Event(UiActionInput(event_type=WebUIEvent.READY.value, target=target(ext_mod.SLOT_MENU))),
        ops, next_handler,
    )
    menu_renders = list(ops.renders)
    check("ui.ready(menu) 被接受", receipt.accepted, receipt.status)
    check("menu 槽渲染 10 个实例（每页一个）", len(menu_renders) == 10, f"{len(menu_renders)} 次")
    check("10 个 instance_key 均为 ds.page.<id>",
          {t.instance_key for t, _ in menu_renders} == {f"ds.page.{p[0]}" for p in pages})
    check("每个 menu 根为 Box + 一个 Button，Button.value 为中文页名",
          all(r.component == "Box" and len(r.children) == 1
              and r.children[0].component == "Button"
              and r.children[0].props.get("value") in {p[1] for p in pages}
              for _, r in menu_renders))
    validate_captured(ops, "ui.ready(menu)")

    ops = Ops()
    main_tgt = target(ext_mod.SLOT_MENU_MAIN, "ds.page.glossary")
    receipt = await handlers[ext_mod.SLOT_MENU_MAIN](
        Event(UiActionInput(event_type=WebUIEvent.READY.value, target=main_tgt)), ops, next_handler,
    )
    check("ui.ready(menu.main) 被接受", receipt.accepted, receipt.status)
    main_renders = list(ops.renders)
    check("menu.main 渲染 1 次且沿用宿主上报的 instance_key",
          len(main_renders) == 1 and main_renders[0][0].instance_key == "ds.page.glossary")
    root = main_renders[0][1] if main_renders else None
    check("menu.main 根为 Iframe（该槽唯一允许的根节点）", root is not None and root.component == "Iframe")
    if root is not None:
        q = urllib.parse.parse_qs(urllib.parse.urlparse(iframe_src(root)).query)
        cur = service("/api/workspace/current")
        check("Iframe src 指向 :8399/embed 且带 page/workspace_id/embed=1",
              iframe_src(root).startswith("http://127.0.0.1:8399/embed?")
              and q.get("page") == ["glossary"] and q.get("embed") == ["1"]
              and q.get("workspace_id") == [cur.get("workspace_id")],
              iframe_src(root))
        allowed = set(COMPONENT_RULES["Iframe"]["props"])
        prop_err = validate_props("Iframe", root.props)
        check("Iframe props 在宿主 COMPONENT_RULES 白名单内且 validate_props 通过",
              set(root.props) <= allowed and not prop_err,
              f"使用了 {', '.join(root.props)}；宿主允许 {len(allowed)} 项")
    validate_captured(ops, "ui.ready(menu.main)")

    ops = Ops()
    receipt = await handlers[ext_mod.SLOT_FOOTER](
        Event(UiActionInput(event_type=WebUIEvent.READY.value, target=target(ext_mod.SLOT_FOOTER))),
        ops, next_handler,
    )
    f_renders = list(ops.renders)
    check("ui.ready(footer) 被接受", receipt.accepted)
    check("footer 根为 Box 且含 Text + Select",
          len(f_renders) == 1 and f_renders[0][1].component == "Box"
          and [c.component for c in f_renders[0][1].children] == ["Text", "Select"])
    if f_renders:
        sel = f_renders[0][1].children[1]
        check("Select 绑定 ui.change 且 action_id 与注册过滤一致",
              sel.events.get("ui.change", {}).get("id") == ext_mod.FOOTER_SELECT_CHANGE_ID)
        check("Select options 来自 /api/workspace/list",
              len(sel.props.get("options", [])) >= 1)
    validate_captured(ops, "ui.ready(footer)")

    print("\n=== Layer 5：ui.change 切空间 → 重渲染所有已挂载 Iframe ===")
    cur_before = service("/api/workspace/current").get("workspace_id")
    # POST /api/workspace/current 只接受已存在的工作空间（不存在返回 404）。
    # 优先复用现有空间；没有则用 POST /api/workspace 创建一个（服务自动生成 ws id）。
    wl = service("/api/workspace/list")
    candidates = [w["workspace_id"] for w in wl.get("workspaces", [])
                  if w["workspace_id"] != cur_before]
    new_ws = candidates[0] if candidates else service(
        "/api/workspace", "POST", {"name": "offline-verify"}
    )["workspace_id"]
    ops = Ops()
    ev = Event(UiActionInput(
        event_type=WebUIEvent.CHANGE.value,
        target=target(ext_mod.SLOT_FOOTER),
        payload={"data": {"value": new_ws}, "action_id": ext_mod.FOOTER_SELECT_CHANGE_ID},
    ))
    receipt = await change_handler(ev, ops, next_handler)
    check("ui.change 被接受", receipt.accepted)
    after = service("/api/workspace/current").get("workspace_id")
    check("POST /api/workspace/current 真实改变服务当前工作空间",
          after == new_ws, f"{cur_before} -> {after}")
    main_again = [(t, r) for t, r in ops.renders if t.slot_id == ext_mod.SLOT_MENU_MAIN]
    check("所有已挂载 menu.main Iframe 被重渲染",
          len(main_again) >= 1, f"{len(main_again)} 次")
    check("重渲染后 Iframe src 的 workspace_id 为新值",
          bool(main_again) and all(
              urllib.parse.parse_qs(urllib.parse.urlparse(iframe_src(r)).query).get("workspace_id") == [new_ws]
              for _, r in main_again),
          iframe_src(main_again[0][1]) if main_again else "")
    foot_again = [(t, r) for t, r in ops.renders if t.slot_id == ext_mod.SLOT_FOOTER]
    check("footer 同步重渲染", len(foot_again) >= 1)
    validate_captured(ops, "ui.change")
    # 恢复服务状态
    service("/api/workspace/current", "POST", {"workspace_id": cur_before})
    check("服务状态已恢复", service("/api/workspace/current").get("workspace_id") == cur_before)

    print("\n=== 汇总 ===")
    print(f"  {len(PASS)} PASS / {len(FAIL)} FAIL")
    if FAIL:
        print("  FAILED: " + "; ".join(FAIL))
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
