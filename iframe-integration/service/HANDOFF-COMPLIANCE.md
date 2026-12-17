# 交接文档符合性对照：DataSwarm 侧边栏 iframe 插件

> 2026-12-14 | 本文回答「有没有按交接文档开发」。逐条对照 `validation-tests/docs/` 下 4 份交接文档，标注实现位置、文档原文与偏差原因。
> 交接文档位置：`D:\1209_iframe\jiuwenswarm-validation-frontend-feasibility-validation-tests-docs\validation-tests\docs\`
> ①`iframe-architecture.md` ②`iframe-demo-validation.md` ③`iframe-issues.md` ④`iframe-remaining-work.md`
> 本次产物：`validation-packages/dataswarm-iframe/`、`validation-tests/iframe-plugin-service/`（均在工作区，git 状态 `??`，未 commit、未 push）。

## 0. 结论先行

- **主任务按文档做**：交接文档 4/4 §四「业务页面平移（数据中台 10 整页 → 独立服务托管）」是本次任务范围，10 个整页全部平移，且用 DataSwarm `develop_oss` 的真实 Vite 构建产物 `ds-dist/` 做到页面 1:1；业务 API 按前端真实调用方与后端源码逐条对齐。
- **架构与硬约束按文档做**：沿用文档 1/4 选定的「系统插件 iframe + 独立服务」路线，遵守文档 2/4 §5 的 9 条实测事实，特别是 agentserver 域、Button 菜单契约、instance_key 沿用、组件属性白名单、服务路径精确、get_current 组 src 带 workspace_id。
- **之前没有交付文档**：4 份交接文档是输入，不是我产出的文档；两个新目录里此前只有代码/脚本/预览台，无 README、无符合性说明。本文补上。
- **明确没做的**：文档标为「未开始 / 开放设计点 / 产品化未开始」的阶段一底座升级、阶段二后端产品化、宿主 patch 切换器、session_id 传递、企业形态、网关 WS 任务执行链；以及所有依赖宿主栈（`make start-debug` / Gateway / AgentServer / `extensions.v2.install`）的端到端验证（本机依赖网络不通，详见 §6 实跑记录）。
- **2026-12-14 补充**：插件 ZIP 已生成并核验内容、独立服务已用最新代码重启并通过 25 PASS/0 FAIL + 代理实证 + 4/4 页面真实渲染；但 `extensions.v2.install` 因依赖装不上仍未执行。

## 1. 交接文档 4/4 §四：业务页面平移（本次主任务）

文档原文（§四 表头与硬约束）：「业务页面平移（数据中台 10 整页 → 独立服务托管）」「平移的统一要求（实测得出的硬约束）：构建为 classic script/IIFE（P2 sandbox 下 ES module 被 CORS 拦）；iframe 页只对独立服务发同源 HTTP；需感知宿主会话时经服务中转……页面间共享状态（如 datasourceWorkspaceStore）的归属需逐个设计。」

| 文档条目 | 状态 | 实现与依据 |
| --- | --- | --- |
| 10 整页平移 | ✅ 10/10 | `dataswarm-iframe/dataswarm_iframe/extension.py:61-72` `PAGES` 列出 10 个 `page_id`；`ds-dist/embed-boot.js` `ROUTES` 映射真实路由；`verify-single-10pages.mjs` 实测 10 页单侧栏形态下 **50 PASS / 0 FAIL**。注：develop-refactor 前端 `mainNavItems` 全集无 `data-asset`（无「数据开发」独立页）且 8 项可见导航受 `hiddenNavItems` 收口，故 `PAGES` 与 `data-variant` **并非严格一一对应**——`data-asset` 已改映射到真实存在的 `/data-management/tables`，其余 9 项路径逐一与 `App.tsx` `pushState` 常量 / `route.ts` 前缀核对一致。文档表中「1 页已平移实测、1 页协议面实测、8 页待平移」已被补齐。 |
| 页面 1:1（用户追加要求） | ✅ | `validation-tests/iframe-plugin-service/ds-dist/` 为 `cankao`（官方 `DataSwarm/develop-refactor` 分支，`HEAD b8122b29`）前端 `npm ci && npm run build` 产物（256 文件 / 28MB，`diff -rq` 与构建产物仅差 `embed-boot.js` + `index.html` 一行注入），由 `service.mjs` 同源托管；`embed-boot.js` 不改任何组件/CSS/路由源码，只在运行时注入 workspace 契约、URL 对齐、页面直达，以及**隐藏 iframe 内外壳的 CSS**。 |
| 只留一个侧边栏（按交接文档 1 §4） | ✅ | 交接文档 1 架构图/组件表：iframe 是「纯业务页面」，侧栏/菜单/footer 归宿主 DataSwarm 原本那套。`embed-boot.js` 在 `embed` 形态下注入 CSS 隐藏 iframe 内 `[data-testid=session-sidebar-rail]`（含 logo、8 导航、工作空间切换器）与 `app-connection-toast`，并把 `[data-testid=app-shell]` 的 grid 收成单列让 `main.content` 铺满。宿主侧栏为唯一侧栏。详见 `DataSwarm/integration/README.md`「按交接文档修正：只留一个侧边栏」。 |
| 点 宿主原生导航出 iframe（用户最终口径 12-15 16:00） | ✅ | 用户要求：**侧栏只留 DataSwarm 原本一套**，点原生「数据资产」等项主区直接是 iframe，**不要插件另注入一套重复菜单/页面**。宿主原生导航走 `App.tsx:6414 / SessionSidebar:290` 的 `setActiveNav+pushState`，不经插件 `ui.ready/ui.change`，纯后端插件无法接管；故在宿主 `dist/index.html` 加一行 `<script src=":8399/host-bridge.js">`（交接文档 1 §1「宿主零改动**或最小改动**」）。`host-bridge.js` 隐藏插件注入的 10 个菜单实例 + footer「当前空间」，并把原生数据页导航点击转发到隐藏的插件菜单实例 → 触发 `application.menu.main` 的 Iframe 渲染；非数据页不拦截。`verify-native-nav.py` **55 PASS / 0 FAIL**。详见 `DataSwarm/integration/README.md`「口径最终版：点 宿主原生导航出 iframe」。 |
| classic script/IIFE 硬约束 | ⚠️ 前提被绕开，非违反 | 文档该约束的前提是「P2 sandbox 下 ES module 被 CORS 拦」（跨源加载自身资源）。本方案把**整个 dist 同源托管在独立服务**：`ds-dist/index.html` 的 `<script type="module" crossorigin src="/assets/index-*.js">` 与 iframe 同源，不触发跨源 ESM CORS。`embed-boot.js` 本身仍是 classic script/IIFE（`ds-dist/index.html:11` 在 module script 之前同步加载）。 |
| iframe 页只对独立服务发同源 HTTP | ✅ | `embed-boot.js:49-67` patch `window.fetch`，仅对 `/api/` 补 `workspace_id`；页面不持 WS、不含网关凭证（文档 1/4 §5.2 同款形态）。`verify-backend-mode.py` 断言真实 Edge 只发 `GET /api/dataagent/workspaces?workspace_id=ws_proxy_proof` 等。 |
| 页面间共享状态归属 | ✅ 部分 | `embed-boot.js` 写 `localStorage['dw.workspace']`（`datasourceWorkspaceStore` 的持久化键，模块加载时同步读），并 patch `fetch` 给同源 `/api/` 补 `workspace_id`。「预览模式自动选首个数据源」已按用户「保留原生空态、1:1」要求移除，现保留 DataSwarm 原生空态与手动选择流程。文档说「需逐个设计」，这里只处理了工作空间一处。 |
| 需感知宿主会话时经服务中转 | ⚠️ 部分 | `service.mjs` 有 `notifyWorkspaceChange()` 与 `INTERNAL_TOKEN_PATH`（对齐文档 2/4 事实 8），但 `session_id` 传递未解（见 §4）。 |

## 2. 交接文档 2/4 §5：9 个实测事实（开发/排障必读）

| # | 文档事实（摘） | 状态 | 实现与依据 |
| --- | --- | --- | --- |
| 1 | 网关槽位白名单不含 menu 槽；扩展包用 agentserver 域 | ✅ | `manifest.json:7` `"domain": "agentserver"`；`extension.py:3` 注释引用「交接文档 2 的 11/11 验收」。 |
| 2 | 扩展调独立服务的 HTTP 路径必须精确（404 会静默降级） | ✅ | Handler 只调 3 条：`/api/workspace/current` GET（`extension.py:228`）、`/api/workspace/list` GET（`:246`）、`/api/workspace/current` POST（`:305`）；`service.mjs:1051,1054,1057` 三条精确一一对应，无 404 降级面。 |
| 3 | 菜单入口必须含 `button/[role=button]`，用 Button 组件 | ✅ | `extension.py:195-198` `RenderNode("Box", ..., children=(RenderNode("Button", {"value": label_zh, "size": "small"}),))`。 |
| 4 | menu.main 必须复用宿主上报的 instance_key | ✅ | `extension.py:205-214`：「必须复用宿主上报的 instance_key…另起键名会渲染为空（交接文档 2 实测事实 4）」；`instance_key = request.target.instance_key.strip()`，并用 `page_from_instance_key()` 反解页面 id。 |
| 5 | 组件属性白名单严格（规约 S_17） | ✅ | 逐项核对 `jiuwenswarm/extensions_v2/docs/specs/S_17_webui-component-props.md`：Box §4.1（`direction`/`gap`/`align`）、Button §4.3（`value`/`size`）、Text §4.2（`value`/`size`/`type`）、Select §4.6（`ariaLabel`/`options`/`value`）、Iframe §4.18（`src`/`title`/`minWidth`，`title` 为完整 `{zh,en}` 映射）全部在册。 |
| 6 | 更新代码后必须重启栈 | ❌ 未验证 | 无 Linux/Docker 宿主栈，见 §5。 |
| 7 | `make restart` 静默失败需 kill -9 | ❌ 未涉及 | 同上。 |
| 8 | notify 端点鉴权与复用（`X-Jiuwen-Struct-Change-Token`） | ⚠️ 代码有，未端到端 | `service.mjs:37-38` `INTERNAL_TOKEN_PATH` 默认指向 `~/.jiuwenswarm/config/internal-struct-change.token`；`notifyWorkspaceChange()` 在 `/api/workspace/current` POST 与 `/api/workspace` POST 中调用。 |
| 9 | 注入目标必须是宿主实际订阅的会话 | ❌ 未解 | 对应文档 1/4 §7 未决事项 1 与 4/4 §三「session_id 传递设计（开放设计点）」，见 §4。 |

## 3. 交接文档 1/4：架构、四条通信链路、形态边界

| 文档条目 | 状态 | 实现与依据 |
| --- | --- | --- |
| §3 选定「系统插件 iframe + 独立服务」，不走应用插件 | ✅ | `manifest.json` 为 `package_type: extension` + `web.slot.contribution`；3 个槽位：`application.menu`（list，多实例入口）、`application.menu.main`（Iframe 根）、`application.sidebar.footer`（切换器）。 |
| §5.1 槽位渲染链 `ui.ready`/`ui.change` → `ops.ui.render` | ✅ | `extension.py:141-154` 注册 3 个 READY + 1 个 CHANGE；`:159-165` `_render()` 调 `ops.ui.render(UiRenderInput(...))` 并检查 `RenderStatus.DELIVERED`。 |
| §5.2 页面业务链（同源 HTTP、页面零凭证） | ✅ | 见 §1。 |
| §5.3 任务执行链（服务持网关 WS 客户端，`session.create`/`chat.send`/流式回流） | ❌ 未实现 | `service.mjs` 有 `GATEWAY_BASE` 但仅服务于 notify 转发，无网关 WS 客户端、无 `session.create`/`chat.send`。本次任务是页面平移与契约一致，巡检/聊天联动属 4/4 §二「网关 WS 客户端产品化（协议实测通过；产品化未开始）」。 |
| §5.4 宿主通知链（notify → `send_session_event` → 宿主 socket） | ⚠️ 服务侧有，宿主侧未验 | `notifyWorkspaceChange()` 存在；`chat.struct_change` / `kind=workspace_change` 对齐文档 2/4 事实 8；宿主 socket 送达未验证（需真实栈）。 |
| §5.5 状态与刷新恢复：`ui.ready` 调 `get_current` 组 iframe src（带 workspace_id） | ✅ | `extension.py:227-243` `build_main_root()` 先 `_service_get_async("/api/workspace/current")`，再 `urlencode({"page":..., "workspace_id":..., "embed":"1"})` 拼 `/embed?...`。与文档描述一致。 |
| §5.5 / 槽位 `keep-mounted` 下的空间切换 | ✅ | `extension.py:277-315` `on_footer_change` 调 `set_current` 后遍历 `state.main_targets` 重渲染所有已挂载 Iframe（注释：「keep-mounted 不会自动卸载」）。 |
| §6 个人版 + 跨源部署，origin 保留、`localStorage` 可用 | ✅ | `embed-boot.js:46` 依赖 `localStorage.setItem('dw.workspace', ...)`；S_17 §4.18「src 指向与工作台不同来源的 HTTP(S) 网页时，宿主添加 allow-same-origin，让网页保留自己的来源」正是其成立条件。企业版（opaque origin）未处理，代码里对 localStorage 有 `catch` 兜底。 |

## 4. 交接文档 3/4：issue 与能力边界

- **A1**（网关白名单缺 menu 槽）→ ✅ 按文档解法用 agentserver 域；未做上游反馈。
- **A2**（menu.main 无 URL 深链）→ ✅ 按文档解法「服务持有 current 状态，ui.ready → Handler get_current → 渲染恢复」；iframe 内部用 `/embed?page=` 不属于宿主路由深链，URL 分享仍不可用。
- **A3**（worker 懒启动、装载后不重发 ui.ready）→ ❌ 未处理，需宿主栈与上游装载通知。
- **A4/A5**（企业版 `Origin: null` / cookie 认证）→ ❌ 未触碰，本架构页面不直连网关，边界不触达（文档原话）。
- **B1/B2/B3**（fork 侧改动：kind 白名单、notify 路由挂载、内部 token 文件）→ ❌ 未改任何 JiuwenSwarm 源码；符合文档 1/4 §1「宿主零改动（或最小改动）」目标，也符合用户「目前不要 push」。
- **B4**（宿主切换器/事件消费 UI 为宿主源码改动，文档判定「机制A 槽位声明式 UI 无法承载全局切换器交互（决策②结论：patch 形态）」）→ ⚠️ **形态不同**：本实现用 `application.sidebar.footer` 槽的声明式 `Select`（对应文档 2/4 Demo 4 的 footer 切换器）+ `ui.change` 完成空间切换与 Iframe 重挂载，未做宿主 patch，也未做 `workspace.changed` 的宿主会话侧消费 UI。这是可核验的方案差异，不是等价实现。

## 5. 交接文档 4/4 其余阶段与跟踪机制

| 文档阶段/事项 | 文档原状态 | 本次状态 | 说明 |
| --- | --- | --- | --- |
| §一 底座升级（0.2.6 → develop，sync_baseline 干跑、patch 重放、形态决策、回归） | 「未开始（第一件事）」 | ❌ 未做 | 不在任务范围；用户明确「DataSwarm 仅作参考，不接入其仓库代码」。 |
| §二 后端代码适配（WS 客户端产品化、notify 转发、`send_session_event` 适配、workspace_id 参数链路、内部 token 管理、DDL 事件补发、巡检会话绑定） | 「产品化未开始」 | ⚠️ 部分 | 与用户「未来可接 DataSwarm 独立后端通信」直接相关的是 `DS_BACKEND_BASE`：`service.mjs:943` 反代分支对 `/api/dataagent/*`、`/api/inspection/*` 原样透传 method/query/body/workspace_id；`verify-backend-mode.py` 用假后端 + 真实 Edge 证明切换后请求正确携带 `workspace_id`。其余产品化项未做。 |
| §三 验收资产提交 | 「待提交」 | ❌ 未提交 | `git status --short` 显示 `?? validation-packages/dataswarm-iframe/`、`?? validation-tests/iframe-plugin-service/`；用户明确不 push，且未 commit 新文件。 |
| §三 宿主 patch 切换器产品化 | 「未开始」 | ⚠️ 见 §4 B4 | 用槽位 Select 替代。 |
| §三 session_id 传递设计 | 「开放设计点」 | ❌ 未解 | 文档 1/4 §7 未决事项 1；`notifyWorkspaceChange` 接受可选 `session_id`，但无宿主侧来源。 |
| §三 企业形态决策、每空间不同 URL 数据驱动 | 「待决策 / 低优先」 | ❌ 未做 | 10 个页面共用同一 `/embed` 入口，按 `page` 与 `workspace_id` 区分。 |
| §三 手动验证指南 `:8399/guide` 维护 | 「持续」 | ⚠️ 形态不同 | 提供 `public/preview.html` + `start-preview.bat` 一键预览台（10 页面按钮、工作空间下拉/新建、显示 iframe src），无 `/guide` 路由。 |
| §五 跟踪机制（进度在本文档各表状态列） | — | ✅ 本文补齐 | 本文即 4/4 状态列的本次更新记录。 |

## 6. 未覆盖的根因与 2026-12-14 实跑记录

**根因修正**：文档 2/4 §2 写的是 Linux 路径（`make start-debug`），但源码 `jiuwenswarm/start_services.py:377,655,687-731` 与 `debug_launcher.py:319-323,499-501` 有明确 Windows 分支（`cmd /c npm`、`CREATE_NEW_PROCESS_GROUP`、`DETACHED_PROCESS`），**宿主栈本身支持 Windows**。真正的阻塞是**依赖装不上**：本机 Python 环境（uv 管理的 `.venv`）为空，而 PyPI 与 gitcode git 源网络不通。

本轮（`2026-12-14 11:04-11:55`）实跑记录：

| 动作 | 结果 |
| --- | --- |
| 探测环境 | `uv` 可用（`.local/bin/uv`）、`node v22.23.4`、`python 3.13.14`、Docker daemon 未运行、WSL 被安全策略禁止；`~/.jiuwenswarm` 工作区存在但无 venv |
| `uv run --no-sync python -c "import jiuwenswarm"` | ✅ 源码可导入（仅基础导入，不含第三方依赖） |
| `node install_plugin.mjs --zip-only` | ✅ 生成 `dataswarm-iframe-1.0.0.zip`，3 文件：`manifest.json`(2180B)、`dataswarm_iframe/__init__.py`(73B)、`dataswarm_iframe/extension.py`(14432B)；解包核验 `domain=agentserver`、`id=validation.dataswarm-iframe`、3 个槽位 |
| 重启独立服务 | ✅ 原 :8399 进程（PID 472，9:22:47 启动）跑的是旧代码（`service.mjs` 10:16:06 修改），已停并用最新代码重启 |
| `node verify-contract.mjs` | ✅ **25 PASS / 0 FAIL**（最新代码服务） |
| `python verify-backend-mode.py` | ✅ PROXY-MODE PROOF PASSED，假后端收到 2/2 带 `workspace_id=ws_proxy_proof` 的请求 |
| 真实 Edge 无头加载 4 个嵌入页 | ✅ `glossary`/`governance`/`data-management`/`metrics-v2` 均 `ds-embed` 生效、无「应用加载出错」、DOM 342-383KB |
| `uv sync --frozen`（在线） | ❌ 跑 14 分钟无输出，`git-v0/checkouts` 最后写入 11:22:52 后 10 分钟无变化，CPU 仅 7.7s → 卡在网络 I/O |
| `uv sync --frozen --offline` | ❌ 缓存缺 `playwright`/`imageio-ffmpeg`/`chromadb`/`asgiref`/`dateparser`/`dnspython`/`caio`/`pytz`/`tzlocal`/`lxml-html-clean`/`more-itertools`/`rpds-py`/`gitcode-cli` 等 wheel；逐个 `--no-install-package` 排除后 `.venv` 仍为空 |
| `uv pip install --offline uvicorn websockets ...` | ❌ 离线缓存不含这些核心 Web wheel（archive-v0 910 项不覆盖宿主栈） |
| `uv pip install uvicorn websockets fastapi pydantic`（在线，60s） | ❌ EXIT=124 超时，`.venv` 仍 0 包 → **PyPI 不可达** |

**结论**：插件包已可打包且内容正确，独立服务已用最新代码起并验证有效，但 `extensions.v2.install` 仍未能真实执行——因为 `agent-gateway`（`pyproject.toml:31` 的 git 源依赖）等 80+ 依赖需要联网安装，而本机网络不通。因此仍未端到端验证：扩展包 ZIP 安装与热重载、槽位渲染帧、宿主 socket 的 `workspace.changed`、`extensions.v2.*`、11 项验收脚本与空间切换终验。

**在有网 / 已装依赖的机器上继续的步骤**（`install_plugin.mjs` 已按文档 2/4 事实 C2 走 ZIP + RPC）：
```bash
cd <jiuwenswarm 仓>
uv sync                        # 或 make start-debug（内部会跑 uv sync）
# 等 :19000 Gateway 就绪
cd validation-tests/iframe-plugin-service
node service.mjs &             # :8399，本轮已验证
node install_plugin.mjs        # extensions.v2.install({paths:[zip]})
# 核验：~/.jiuwenswarm/extension_pkgs/validation.dataswarm-iframe/1.0.0/
#       以及 install report（jiuwenswarm/extensions_v2/management/adapter.py:734-738 参数 {paths}）
```

### 6.1 口径纠正（2026-12-15）：「无法验证」的说法不成立

此前把「完整宿主栈端到端」当成唯一验证口径，据此把插件描述成「尚未验证」，**这是不准确的**。
后端底座与 iframe 插件是可拆开的两条线，插件侧完全可以在没有 DataSwarm 后端、没有
Gateway/AgentServer 的情况下独立验证 —— 因为新仓的 `extensions_v2/webui/schema.py`、
`models.py`、`component_rules.py` 以及 uv 缓存里的真实 `openjiuwen/core/extension/manifest.py`
全是纯标准库，可直接加载；`extension.py` 只需 stub 掉 `openjiuwen.core.events` 的类型/常量。

新增 `verify-plugin-offline.py` 用**宿主自己的校验器**跑插件 Handler 的完整事件流：
真实 `parse_manifest_mapping` 校验 manifest → `validate_slot` → registrar 注册契约 →
模拟 `ui.ready`（menu / menu.main / footer）与 `ui.change`，把每一次 `ui.render` 的
`(RenderTarget, RenderNode)` 交给 `validate_request` + `validate_root` + `validate_props`，
同时打真实 :8399 服务取/切工作空间。**实测 40 PASS / 0 FAIL**（详见 §7）。

因此仍未验证的只剩「宿主进程内的装配与浏览器帧」这一小块：
`extensions.v2.install` RPC 往返与 install report 落盘、AgentServer worker 真实装配、
Web UI 真正渲染出 `<iframe>` DOM、宿主 socket 的 `workspace.changed`。
它们需要宿主栈，但**与 DataSwarm 后端是否写完无关** —— 后端未就绪不构成插件侧的验证阻塞。

## 7. 可复核的证据清单

| 证据 | 位置 | 结果 |
| --- | --- | --- |
| 契约核验脚本 | `validation-tests/iframe-plugin-service/verify-contract.mjs` | 25 PASS / 0 FAIL（槽位、Iframe 组件、导航 instanceKey、manifest、extension workspace 注入、前端 API 字面量、后端源码、101 条 mock 路由、19 个代表端点） |
| 后端切换证明 | `validation-tests/iframe-plugin-service/verify-backend-mode.py` | PROXY-MODE PROOF PASSED（2/2 请求带正确 `workspace_id`） |
| 真实前端 | `validation-tests/iframe-plugin-service/ds-dist/` | 252 文件 / 28MB，来自 DataSwarm `develop_oss` 构建 |
| 页面与交互 | `public/preview.html`、`_shot_*.png`（工作区根目录） | 10/10 页面渲染；74 请求探针；55/55 写读一致；CDP 交互 10/10 |
| 安装/重载脚本 | `install_plugin.mjs`、`reload_plugin.mjs` | ZIP + 网关 WS `extensions.v2.install` / `extensions.v2.reload`（待宿主栈执行） |
| 插件 ZIP（本轮新增） | `dataswarm-iframe-1.0.0.zip` | `--zip-only` 生成，3 文件 16.6K；解包核验 domain/slots 正确；尚未安装 |
| **插件侧离线分层验证**（2026-12-15 新增） | `verify-plugin-offline.py` | **40 PASS / 0 FAIL**：真实 core `parse_manifest_mapping`、宿主 `validate_slot`/`validate_request`/`validate_root`/`validate_props`、registrar 4 条注册契约、10 个菜单实例、Iframe src 拼接与 instance_key 沿用、`ui.change` 切空间重渲染所有已挂载 Iframe、服务状态恢复 |
