"""系统插件 iframe：DataSwarm 侧边栏业务页面平移。

基于已实测的 workspace-demo 链路（交接文档 2 的 11/11 验收）扩展：

- ``application.menu`` 槽是 ``display: 'list'``，可以承载多个实例。本插件为每个
  业务页面渲染一个实例（一个 Button、一个独立 ``instance_key = ds.page.<id>``）。
- 宿主点击某入口时，``WebUINavigationHost.onActivate`` 把该实例的 target 原样带到
  ``application.menu.main``（只改 slot_id）。所以 menu.main 的 ``ui.ready`` 里
  ``request.target.instance_key`` 就是被点击的页面，Handler 必须**沿用该键**渲染，
  另起键名会渲染为空（交接文档 2 实测事实 4）。
- Iframe 的 src 指向独立服务的真实前端页面（DataSwarm develop_oss 的 Vite 构建产物），
  并携带 ``page`` 与 ``workspace_id``。workspace_id 来自宿主工作空间：Handler 调服务
  ``/api/workspace/current`` 取得，footer 切换器经 ``ui.change`` -> 服务 ``set_current``
  -> 重渲染所有已挂载 Iframe。
- iframe 页面只对独立服务发同源 HTTP，页面不持网关连接、不含网关凭证。
- 页面为**像素级 1:1**：直接托管 DataSwarm 前端的 ``dist/``（真实 React 组件与 CSS），
  由 ``ds-dist/embed-boot.js`` 在运行时注入 workspace_id、隐藏宿主外壳、按 page 直达业务页；
  不改动 DataSwarm 前端源码。``/?page=...`` 的形式保留为 ``/legacy`` 供对照。

独立服务：``validation-tests/iframe-plugin-service/service.mjs``。
环境变量：``DS_IFRAME_SERVICE_BASE``（默认 http://127.0.0.1:8399）。
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import urllib.parse
import urllib.request
from dataclasses import dataclass, field, replace

from jiuwenswarm.extensions_v2.webui.constants import CODE_DELIVERY_FAILED, WebUIEvent
from jiuwenswarm.extensions_v2.webui.models import (
    RenderNode,
    RenderStatus,
    UiActionInput,
    UiActionOutput,
    UiRenderInput,
)
from openjiuwen.core.events import Event, EventHandler, EventHandlerOps, EventNext, HandlerLevel
from openjiuwen.core.extension import ExtensionRegistrar

logger = logging.getLogger(__name__)

SERVICE_BASE = os.environ.get("DS_IFRAME_SERVICE_BASE", "http://127.0.0.1:8399").rstrip("/")
DEFAULT_WORKSPACE = "default"

SLOT_MENU = "application.menu"
SLOT_MENU_MAIN = "application.menu.main"
SLOT_FOOTER = "application.sidebar.footer"

MENU_INSTANCE_PREFIX = "ds.page."
FOOTER_INSTANCE_KEY = "ds.iframe.footer"
FOOTER_SELECT_CHANGE_ID = "ds.iframe.footer.select.change"

# 与 DataSwarm 宿主原生侧栏里 5 个数据类入口一一对应（按用户确认口径收口）。
# 已弃用且不再提供的界面：数据开发 / 数仓治理 / BI 看板 / 分析追踪 / 语义浏览器
# （前 4 个在新版前端里入口被收口，数据开发已无对应页面；用户确认不需要）。
# 非 DataSwarm 页面（逆向工程 / 技能 / 任务 / 知识 / 设置等）保持 DataSwarm 原生，不插件化。
# page_id 是 iframe 服务 embed URL 的 page 参数，由 ds-dist/embed-boot.js 定位点击，
# 宿主侧经 host-bridge.js 把原生导航点击转发到对应菜单实例。新增页面只需在此追加。
PAGES: tuple[tuple[str, str, str], ...] = (
    ("data-management", "数据管理", "Data Management"),
    ("data-source", "数据源", "Data Source"),
    ("metrics-v2", "指标 V2", "Metrics V2"),
    ("glossary", "术语库", "Glossary"),
    ("business-knowledge", "业务知识", "Business Knowledge"),
)
PAGE_LABELS = {page_id: (zh, en) for page_id, zh, en in PAGES}
PAGE_IDS = frozenset(PAGE_LABELS)
DEFAULT_PAGE = PAGES[0][0]


def page_from_instance_key(instance_key: str) -> str:
    """宿主带到 menu.main 的 instance_key -> 页面 id；未识别时回退首页。"""

    if instance_key.startswith(MENU_INSTANCE_PREFIX):
        candidate = instance_key[len(MENU_INSTANCE_PREFIX):]
        if candidate in PAGE_IDS:
            return candidate
    return DEFAULT_PAGE


# --- 独立服务 HTTP（阻塞调用放线程池；服务不可达时降级为默认工作空间） -------------

def _service_get(path: str, timeout: float = 3.0) -> dict | None:
    try:
        with urllib.request.urlopen(f"{SERVICE_BASE}{path}", timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:  # noqa: BLE001
        logger.warning("[dataswarm-iframe] service GET %s failed", path, exc_info=True)
        return None


def _service_post(path: str, body: dict, timeout: float = 3.0) -> dict | None:
    try:
        req = urllib.request.Request(
            f"{SERVICE_BASE}{path}",
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception:  # noqa: BLE001
        logger.warning("[dataswarm-iframe] service POST %s failed", path, exc_info=True)
        return None


async def _service_get_async(path: str) -> dict | None:
    return await asyncio.to_thread(_service_get, path)


async def _service_post_async(path: str, body: dict) -> dict | None:
    return await asyncio.to_thread(_service_post, path, body)


@dataclass
class PluginState:
    """按连接（connection_id）记忆工作空间与各槽渲染目标。"""

    current_workspace: str = DEFAULT_WORKSPACE
    menu_targets: dict = field(default_factory=dict)   # instance_key -> target
    main_targets: dict = field(default_factory=dict)   # instance_key -> target
    footer_target: object | None = None


class DataSwarmIframeExtension:
    """每页一个菜单实例 + menu.main Iframe + footer 工作空间切换器。"""

    def __init__(self) -> None:
        self._states: dict[str, PluginState] = {}

    def _state(self, connection_key: str) -> PluginState:
        return self._states.setdefault(connection_key, PluginState())

    def register(self, registrar: ExtensionRegistrar) -> None:
        for slot_id in (SLOT_MENU, SLOT_MENU_MAIN, SLOT_FOOTER):
            registrar.register_event_handler(
                WebUIEvent.READY.value,
                self._make_ready(slot_id),
                {"target.slot_id": slot_id},
                HandlerLevel.USER,
            )
        registrar.register_event_handler(
            WebUIEvent.CHANGE.value,
            self.on_footer_change,
            {"target.slot_id": SLOT_FOOTER, "payload.action_id": FOOTER_SELECT_CHANGE_ID},
            HandlerLevel.USER,
        )

    # --- 渲染工具 -------------------------------------------------------------------

    @staticmethod
    async def _render(ops: EventHandlerOps, target, root: RenderNode) -> bool:
        try:
            output = await ops.ui.render(UiRenderInput(target=target, root=root))
        except Exception:  # noqa: BLE001
            logger.warning("[dataswarm-iframe] ui.render failed", exc_info=True)
            return False
        return output is not None and output.status is RenderStatus.DELIVERED

    def _make_ready(self, slot_id: str) -> EventHandler:
        async def on_ready(
            event: Event,
            ops: EventHandlerOps | None,
            next_handler: EventNext,
        ) -> UiActionOutput:
            request = event.event_input
            if not isinstance(request, UiActionInput):
                raise TypeError("ui.ready requires UiActionInput")

            receipt = await next_handler(event)
            if not isinstance(receipt, UiActionOutput):
                raise TypeError("ui.ready must return UiActionOutput")
            if not receipt.accepted:
                return receipt
            if ops is None or ops.package_metadata is None:
                return UiActionOutput(accepted=False, status="context_unavailable")

            package_id = ops.package_metadata.package_id
            state = self._state(request.target.connection_id or "default")

            if slot_id == SLOT_MENU:
                # list 槽：每页一个实例。宿主点击时把该实例的 instance_key 带到 menu.main。
                delivered = 0
                for page_id, label_zh, _ in PAGES:
                    instance_key = f"{MENU_INSTANCE_PREFIX}{page_id}"
                    target = replace(request.target, package_id=package_id, instance_key=instance_key)
                    state.menu_targets[instance_key] = target
                    root = RenderNode(
                        "Box", {"direction": "column", "gap": "sm", "align": "center"},
                        children=(RenderNode("Button", {"value": label_zh, "size": "small"}),),
                    )
                    if await self._render(ops, target, root):
                        delivered += 1
                if delivered == 0:
                    return UiActionOutput(accepted=False, status="render_failed", code=CODE_DELIVERY_FAILED)
                return receipt

            if slot_id == SLOT_MENU_MAIN:
                # 必须复用宿主上报的 instance_key（菜单项的键），否则页面渲染为空。
                instance_key = request.target.instance_key.strip() or f"{MENU_INSTANCE_PREFIX}{DEFAULT_PAGE}"
                page_id = page_from_instance_key(instance_key)
                target = replace(request.target, package_id=package_id, instance_key=instance_key)
                state.main_targets[instance_key] = target
                root = await self.build_main_root(state, page_id)
                if not await self._render(ops, target, root):
                    return UiActionOutput(accepted=False, status="render_failed", code=CODE_DELIVERY_FAILED)
                return receipt

            target = replace(request.target, package_id=package_id, instance_key=FOOTER_INSTANCE_KEY)
            state.footer_target = target
            root = await self.build_footer_root(state)
            if not await self._render(ops, target, root):
                return UiActionOutput(accepted=False, status="render_failed", code=CODE_DELIVERY_FAILED)
            return receipt

        return on_ready

    # --- 数据 → 声明式树 -------------------------------------------------------------

    async def build_main_root(self, state: PluginState, page_id: str) -> RenderNode:
        current = await _service_get_async("/api/workspace/current")
        workspace_id = (current or {}).get("workspace_id") or DEFAULT_WORKSPACE
        state.current_workspace = workspace_id
        query = urllib.parse.urlencode({
            "page": page_id,
            "workspace_id": workspace_id,
            "embed": "1",
        })
        # /embed 走服务的 SPA fallback -> ds-dist/index.html -> 真实前端；
        # embed-boot.js 读 page/workspace_id 后直达对应业务页。
        src = f"{SERVICE_BASE}/embed?{query}"
        zh, en = PAGE_LABELS.get(page_id, (page_id, page_id))
        return RenderNode(
            "Iframe",
            {"src": src, "title": {"zh": zh, "en": en}, "minWidth": 320},
        )

    async def build_footer_root(self, state: PluginState) -> RenderNode:
        data = await _service_get_async("/api/workspace/list")
        items = (data or {}).get("workspaces") or []
        options = [
            {"value": w.get("workspace_id", ""), "label": w.get("name", w.get("workspace_id", ""))}
            for w in items
        ]
        if not options:
            options = [{"value": DEFAULT_WORKSPACE, "label": "默认空间"}]
        if state.current_workspace not in {o["value"] for o in options}:
            state.current_workspace = options[0]["value"]
        return RenderNode(
            "Box", {"direction": "column", "gap": "sm"},
            children=(
                RenderNode(
                    "Text",
                    {"value": f"当前空间：{state.current_workspace}", "size": "small", "type": "secondary"},
                ),
                RenderNode(
                    "Select",
                    {
                        "ariaLabel": "工作空间切换",
                        "options": options,
                        "value": state.current_workspace,
                    },
                    events={"ui.change": {"id": FOOTER_SELECT_CHANGE_ID}},
                ),
            ),
        )

    # --- ui.change（footer Select）---------------------------------------------------

    async def on_footer_change(
        self,
        event: Event,
        ops: EventHandlerOps | None,
        next_handler: EventNext,
    ) -> UiActionOutput:
        request = event.event_input
        if not isinstance(request, UiActionInput):
            raise TypeError("ui.change requires UiActionInput")

        receipt = await next_handler(event)
        if not isinstance(receipt, UiActionOutput):
            raise TypeError("ui.change must return UiActionOutput")
        if not receipt.accepted:
            return receipt
        if ops is None or ops.package_metadata is None:
            return UiActionOutput(accepted=False, status="context_unavailable")

        data = request.payload.get("data")
        workspace_id = data.get("value") if isinstance(data, dict) else None
        if not isinstance(workspace_id, str) or not workspace_id:
            return UiActionOutput(accepted=False, status="invalid_action")

        package_id = ops.package_metadata.package_id
        state = self._state(request.target.connection_id or "default")
        target = replace(request.target, package_id=package_id, instance_key=FOOTER_INSTANCE_KEY)
        state.footer_target = target

        result = await _service_post_async("/api/workspace/current", {"workspace_id": workspace_id})
        ok = isinstance(result, dict) and result.get("status") == "ok"
        if ok:
            state.current_workspace = workspace_id
            # 所有已挂载页面 iframe 都要换到新的 workspace_id（keep-mounted 不会自动卸载）。
            for instance_key, main_target in list(state.main_targets.items()):
                page_id = page_from_instance_key(instance_key)
                await self._render(ops, main_target, await self.build_main_root(state, page_id))

        await self._render(ops, target, await self.build_footer_root(state))
        return receipt


def create_extension() -> DataSwarmIframeExtension:
    return DataSwarmIframeExtension()
