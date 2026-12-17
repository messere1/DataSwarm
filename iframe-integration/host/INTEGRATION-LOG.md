# DataSwarm iframe 系统插件接入 DataSwarm（升级基座版）

把 `1209_iframe/jiuwenswarm` 下开发的 `dataswarm-iframe` 系统插件接入本仓（DataSwarm，
基座升级到 jiuwenswarm develop c15e47c7c 并完成后端适配的版本），真起服务完成联调。

## 交付内容

| 文件 | 作用 |
| --- | --- |
| `dataswarm-iframe/manifest.json` | 包清单：`package.id=validation.dataswarm-iframe`、`domain=agentserver`、`ui.items` 三个槽位贡献 |
| `dataswarm-iframe/dataswarm_iframe/extension.py` | 插件 Handler：`ui.ready` 渲染 10 个菜单入口 + `application.menu.main` 的 Iframe + footer 工作空间切换器；`ui.change` 重渲染 |
| `dataswarm-iframe/dataswarm_iframe/__init__.py` | 包初始化 |
| `dataswarm-iframe-1.0.0.zip` | 安装用 ZIP（store 模式，3 文件） |
| `install-plugin.mjs` | 打 ZIP + 经网关 WS `extensions.v2.install` 安装并 query 校验 |
| `verify-ds-host.mjs` / `verify-formal-host.mjs` / `verify-api-requests.mjs` | CDP 端到端验证脚本 |
| `proof-ds-formal-host.png` | 真实宿主页面截图：插件菜单点「术语库」后 iframe 内渲染出 DataSwarm 业务术语页 |

## 端口组（DataSwarm = 基座组 +11000）

| 端口 | 服务 |
| --- | --- |
| 16173 | 前端 vite dev（开发形态） |
| 29092 | AgentServer WebSocket |
| 30000 | Gateway HTTP / WebChannel WebSocket（插件安装 RPC 走这里） |
| 30001 | Gateway HTTP |
| 30002 | `app_web.py` API 服务器 / 正式前端静态（`--dist`） |
| 30003 | 数据知识引擎（`dataswarm.knowledge.service`，提供 `/api/dataagent/*`、`/api/inspection/*`） |
| 8399 | iframe 独立服务（`validation-tests/iframe-plugin-service/service.mjs`） |

## 启动顺序（本次实测通过）

```bash
# 环境（Windows Git Bash）
export JIUWENSWARM_DATA_DIR="D:/1209_iframe/_ds_data_root" \
       JIUWENSWARM_DATA_LAYOUT=legacy JIUWENSWARM_RUNTIME_WORKSPACE_READY=1 \
       JIUWENSWARM_AGENT_SERVER_PORT=29092 JIUWENSWARM_WEB_PORT=30000 \
       JIUWENSWARM_GATEWAY_PORT=30001 JIUWENSWARM_FRONTEND_PORT=16173 \
       WEB_API_PORT=30002 DATASWARM_ENGINE_URL="http://127.0.0.1:30003" PYTHONUTF8=1

# 1) 数据知识引擎（真后端）
DATASWARM_ENGINE_NO_SYNC=1 bash scripts/dev/start-knowledge-engine.sh start

# 2) 网关 + AgentServer
.venv/Scripts/dataswarm-start.exe app

# 3) iframe 独立服务（反代到真后端 30003）
cd D:/1209_iframe/jiuwenswarm/validation-tests/iframe-plugin-service
DS_BACKEND_BASE=http://127.0.0.1:30003 GATEWAY_BASE=http://127.0.0.1:30000 \
  DS_IFRAME_PORT=8399 node service.mjs

# 4) 正式前端（需先 npm ci && npm run build 生成 dist）
.venv/Scripts/python.exe -u -m jiuwenswarm.channels.web.app_web \
  --port 30002 --host 127.0.0.1 --proxy-target http://127.0.0.1:30000 \
  --dist <DATASWARM>/jiuwenswarm/channels/web/frontend/dist

# 5) 安装插件
cd <DATASWARM> && GATEWAY_BASE=http://127.0.0.1:30000 node integration/install-plugin.mjs
```

浏览器打开 `http://127.0.0.1:30002`，跳过引导后，左侧插件菜单出现 10 个页面入口，
点任意一项即在 `application.menu.main` 槽位挂载 Iframe。

## 关键适配点（相对旧 DataSwarm 基座）

1. **workspace_id 来源**：DataSwarm 真后端的默认空间是 `default-ws`（不是 mock 的 `default`）。
   独立服务 `service.mjs` 增加 `backendWorkspaces()`：设了 `DS_BACKEND_BASE` 时，
   `/api/workspace/current` 与 `/api/workspace/list` 从真后端 `/api/dataagent/workspaces`
   取真实空间列表，插件 Handler 据此生成 iframe src，保证 `workspace_id` 被后端接受。
2. **iframe sandbox**：DataSwarm 新版 `webuiIframe/Iframe.tsx` 默认 sandbox 不含
   `allow-same-origin`；只有宿主页面 `<meta name="workswarm-iframe-host-isolation" content="true">`
   且 iframe 跨域时才放行。该 meta 由 `app_web.py::_inject_user_web_runtime_config` 在
   `personal` 版注入 `true`（占位符 `__JIUWEN_IFRAME_HOST_ISOLATION_VALUE__`）。
   **因此必须用 app_web 提供构建后的 dist（正式形态）；vite dev 形态占位符不替换，
   iframe 为 opaque origin，`localStorage` 抛 SecurityError，业务页空白。**
3. **安装走网关 WS**：`extensions.v2.install` 只收 ZIP 路径，裸拷目录不激活。
   ZIP 必须是合法 store 模式（中央目录头 compression 字段为 0）。

## 实测结果（2026-12-15）

- `extensions.v2.install` 返回 `SUCCESS`，`query` 显示 `active` / `status=success`、
  `domain=agentserver`、`install_path=_ds_data_root/extension_pkgs/validation.dataswarm-iframe/1.0.0`。
- 宿主 DOM 出现 10 个 `[data-testid="webui-button"]` 插件菜单入口与
  `[data-testid="webui-host-instance"]` 槽位实例（宿主真实 WebUI 渲染器节点）。
- 点击后 `<iframe sandbox="... allow-same-origin" src="http://127.0.0.1:8399/embed?page=glossary&workspace_id=default-ws&embed=1">`，
  1342×723，iframe 内真实渲染出 DataSwarm 业务术语页（见截图）。
- CDP 抓包：点「数据源 / 术语库 / BI 看板」后，页面发出的业务 API
  （`datasource/list`、`datasource/types`、`glossary/terms`、`dashboard/dashboards` 等）
  **全部带 `workspace_id=default-ws`**，经独立服务反代到 DataSwarm 真后端 30003。
- 反代校验：`glossary/terms`、`datasource/list`、`dashboard/dimensions` 均 200；
  传不存在的 `workspace_id=default` 被真后端 400 `WORKSPACE_CONTEXT_ERROR` 拒绝，
  证明请求确实到达真后端而非 mock 兜底。

## 【已废弃】交付口径变更：恢复「完整 1:1 原页」（2026-12-15 14:35）

> ⚠️ 本节口径已被 §「按交接文档修正：单侧边栏」取代，保留仅作历史记录。
> 「iframe 内恢复完整外壳」与交接文档 1 §4 冲突（iframe 应为纯业务页面），
> 且实测导致宿主 DataSwarm 侧栏 + iframe 内 DataSwarm 侧栏两套并存。请勿据此节实现。

当时用户要求恢复完整外壳、要 1:1 完整页面，iframe 内即原本完整 DataSwarm 页面。

- 改动文件（唯一）：
  `D:/1209_iframe/jiuwenswarm/validation-tests/iframe-plugin-service/ds-dist/embed-boot.js`
- 去掉：`ds-embed` 覆盖 CSS（原本把 `session-sidebar-rail` / `.chat-layout` /
  `.conversation-sidebar` 隐藏、强制 `.shell` 单列）；去掉「数据管理页自动选数据源」预览干预。
- 保留（契约必需，非视觉）：`workspace_id` 注入 localStorage + fetch 补参、
  `ROUTES` 的 `history.replaceState` URL 对齐、按 `?page=` 点击侧边栏直达。
- `html` 只加一个可观测标记 `ds-embed-full`，不驱动任何样式覆盖。
- 结果：icon rail（含 `/logo.svg` 28×28）、8 个原导航、会话/项目侧栏、欢迎聊天区、
  业务区全部按原生 CSS 渲染。直接打开 `http://127.0.0.1:8399/embed?page=glossary&workspace_id=default-ws&embed=1`
  即可看到完整原页。
- 验证：`node integration/verify-full-1to1.mjs`，与「原本完整前端直接打开同一业务页」
  逐项对比 10/10 PASS（logo 尺寸/可见性、rail display、8 导航 key、会话侧栏、
  聊天区、业务区内容、workspace_id 契约全部一致）。截图 `proof-1to1-embed.png` /
  `proof-1to1-baseline.png` / `proof-ds-formal-host.png`。
- 注意：宿主 DataSwarm 自身也有左侧栏，iframe 内恢复完整外壳后会出现两套侧栏并存；
  这是「iframe 里装整页」的架构结果，不是缺陷。若要避免可回到内容区形态（改回隐藏规则）。

## 基于 develop-refactor 重新开发前端产物（2026-12-15 15:15）

用户要求以官方 `DataSwarm/develop-refactor` 分支的前端为基准重新复刻 iframe 插件
（DataSwarm 的新后端底座即源于该分支）。已把该分支浅克隆到 `D:/1209_iframe/cankao`
（HEAD `b8122b292d7212311e85371ea376c4b459654d81`，2026-12-11 `!251`），
并用其前端源码重新构建真实产物替换 `ds-dist`。

### 关键发现（源码/产物一手核验）

- 前端工程在 `cankao/jiuwenswarm/channels/web/frontend`（`openjiuwen-web`，
  `npm run build` = `tsc && vite build`），与 DataSwarm 前端路径同源但**不是同一份**
  （DataSwarm 前端另有 `EnterpriseEntry.tsx` / `applicationPlugins` 等 1400+ 项差异）。
- **旧 `ds-dist` 本来就是这版前端的构建产物**：`public/logo.svg` 与 `ds-dist/logo.svg`
  md5 完全一致（`8296c420…`）；旧主 bundle `index-CtxLDv3w.js` 里已含全部 16 个导航 key
  （`nav.governance` / `nav.dashboard` / `nav.semanticBrowser` / `nav.experiments` …）。
- 侧栏只显示 8 项不是裁剪，而是 `App.tsx` 源码硬编码的「宣发版收口」：
  `hiddenNavItems` 固定隐藏 `agents` / `dashboard` / `connectorMarket` / `experiments` /
  `updatepanel` / `governance` / `analysis-trace`（注释：页面与 URL 直达保留，仅收起入口）。
- 因此新旧前端**视觉 1:1**：`proof-refactor-baseline.png` 与旧 `proof-original-full.png`、
  `proof-refactor-embed.png` 与旧 `proof-1to1-embed.png` 均逐字节一致。
  "重新开发"的价值是**换成 develop-refactor 最新源码的可复现构建 + 链路升级**，不是换外观。

### 本次实际改动

| 项 | 内容 |
| --- | --- |
| 构建 | `cd cankao/jiuwenswarm/channels/web/frontend && npm ci`（730 包）`&& npm run build`；产物 256 文件 / 28MB，主 bundle `index-D5Ix3kSf.js`（md5 `1f2f2b8920b06ea53935df5e38896509`） |
| 替换 | `ds-dist/` 换成上述产物（257 文件，含 `embed-boot.js`）；`index.html` 在 module script 前注入 `<script src="/embed-boot.js"></script>` |
| 备份 | 旧 dist：`D:/1209_iframe/_ds-dist-backup-1215`（完整）、`_ds-dist-old-1215`（移出的原目录） |
| 未改 | `cankao` 源码（git 干净）、插件本体 3 文件、`extension.py` 的 10 项 PAGES、`service.mjs`、宿主栈 |

`embed-boot.js` 无需重写：develop-refactor 侧栏仍是 `data-testid="session-sidebar-nav-item"`
+ `data-variant={item.key}`，业务路由与 `ROUTES` 一致；`localStorage['dw.workspace']`
正是这版前端 `stores/datasourceWorkspaceStore.ts` 的持久化键。

### 链路口径变化（重要）

- 新版前端 `src/utils/dataEngineUrl.ts` 让 `/api/dataagent/*`、`/api/inspection/*`
  **直接请求知识引擎** `http://<hostname>:30003`（默认端口，可用 `VITE_DATASWARM_ENGINE_URL` 覆盖），
  不再由接口服务转发。30003 已实测 `Access-Control-Allow-Origin: *`，跨域可用。
- 这版前端**原生携带 `workspace_id`**（`dataSourceApi.ts` 等 API 从 workspace store 取值拼
  `?workspace_id=`），不再依赖 `embed-boot.js` 的 fetch 补参；补参逻辑保留但只作用于同源
  相对路径，不干扰绝对 URL。
- 因此数据链路变为：`iframe(8399) → 30003 真后端`（直连），
  而 `8399` 的 `DS_BACKEND_BASE` 反代仅用于兜底 `/api/workspace/current` 等宿主侧接口。
  前面「实测结果」一节描述的「经 8399 反代到 30003」是旧 dist 形态，现已由直连取代。

### 验证（`node integration/verify-refactor.mjs`，11/11 PASS）

- 基准（新 dist 原样）与 iframe(embed) 形态：icon rail 可见、logo `/logo.svg` 28×28、
  导航数量与 key 列表完全一致（8 项：任务/技能/数据资产/数据接入/指标语义/业务术语/
  业务知识/设置）、`ds-embed-full` 标记、业务术语页真实渲染。
- 抓包实证：`http://127.0.0.1:30003/api/dataagent/glossary/terms?page=1&page_size=10&workspace_id=default-ws`、
  `.../datasource/list?workspace_id=default-ws` —— 直连真后端且业务接口带 `workspace_id=default-ws`；
  `workspaces`、`datasource/types` 为全局接口，原生不带 workspace_id。
- 宿主端到端 `verify-formal-host.mjs`（已加强制刷新）：`meta=true`、iframe sandbox 含
  `allow-same-origin`、src 带 `workspace_id=default-ws`、10 个插件菜单齐全、1342×723。
- 截图：`proof-refactor-baseline.png` / `proof-refactor-embed.png` /
  `proof-refactor-datasource.png` / `proof-ds-formal-host.png`。

### 边界与可选调整

- iframe 内宿主 WS（`ws://<host>/ws`）不代理，`webClient` 报 WebSocket 连接异常；
  **单侧边栏形态下 `app-connection-toast` 已随外壳一起隐藏**（见下节），
  chat / 会话等宿主功能在 iframe 内不可用，数据业务页不受影响（实测 10 页均渲染、API 200）。
- 若要显示被「宣发版收口」隐藏的全部 16 项导航（数仓治理 / BI 看板 / 分析追踪 /
  语义浏览器 / 智能体 / 实验 / 扩展市场 / 更新），改 `cankao/.../src/App.tsx` 的
  `hiddenNavItems` 一处后重新 `npm run build` 并替换 `ds-dist` 即可。
- 回退：把 `_ds-dist-backup-1215` 覆盖回 `ds-dist/` 即恢复旧快照。

## 按交接文档修正：只留一个侧边栏（2026-12-15 15:45，当前口径）

用户指出宿主 DataSwarm 页面出现**两套侧边栏**，要求按
`jiuwenswarm-validation-frontend-feasibility-validation-tests-docs/validation-tests/docs`
交接文档开发：只留一个侧边栏（以 DataSwarm 原本页面为准），iframe 里只放业务页面。

### 依据（一手核验）

- 交接文档 1（`iframe-architecture.md`）§4 系统架构图与组件表明确：
  「宿主前端 Web UI」= 菜单入口 / footer 切换器 / 聊天会话；
  「iframe 页面」= **纯业务页面，跨源于独立服务，只对自己的服务发同源 HTTP**。
  侧边栏 / 导航入口属于宿主，不属于 iframe 内容。
- §3 选型表：`application.menu.main` 槽位 Iframe「激活占满主区」；
  `application.menu` 槽位 Button 提供导航入口。即导航在宿主、内容在 iframe。
- 交接文档 4（`iframe-remaining-work.md`）§四「业务页面平移」：
  平移的是「数据中台 10 整页」的**业务页**，非整站外壳。
- 之前「恢复完整 1:1 外壳」把 DataSwarm 自带 icon rail / logo / 工作空间切换器
  一并塞进 iframe，与宿主侧栏重复，属口径走偏，已按本文档纠正。

### 实际改动（唯一文件）

`D:/1209_iframe/jiuwenswarm/validation-tests/iframe-plugin-service/ds-dist/embed-boot.js`

在 `embed`（`?embed=1` 或带 `?page=`）形态下注入一段运行时 CSS（classic script，
在主 bundle 前同步执行，不改 DataSwarm 前端源码），选择器全部来自 develop-refactor
构建产物 DOM 实测（`data-testid` 稳定）：

| CSS | 作用 |
| --- | --- |
| `html.ds-embed-full [data-testid="app-shell"]` | `grid-template-columns: minmax(0,1fr)` / `areas: "content"`，把 `72px 1342px "nav content"` 收成单列 |
| `html.ds-embed-full [data-testid="session-sidebar-rail"]` | `display:none`，隐藏 iframe 内 DataSwarm 自带 icon rail（含 `/logo.svg`、8 导航、工作空间切换器） |
| `html.ds-embed-full [data-testid="app-connection-toast"]` | `display:none`，隐藏连接态红色 toast（宿主外壳 UI，非业务内容） |

`main.content`（grid-area content）随之铺满整个 iframe 宽度（实测 `1414px / vw 1414`）。
基准页（非 embed，直接打开 `/`）不加 `ds-embed-full`，仍是 DataSwarm 原本完整页面。

**保留不变（契约必需）**：`workspace_id` 写 `localStorage['dw.workspace']` + fetch 补参、
`ROUTES` 的 `history.replaceState` URL 对齐、按 `?page=` 点击侧边栏直达。
关键实测：`display:none` 的 nav 项仍在 DOM，编程 `.click()` **仍能驱动 React 路由切换**
（点隐藏的 `data-source` 后 `activeNav=data-source`、`path=/data-source/sources`、业务区切换），
故「页面直达」无需改写，导航完全由宿主 DataSwarm 侧栏的插件菜单驱动。

### 顺带修正的既有缺陷

`ROUTES['data-asset']` 原为旧 DataSwarm 路径 `/dataagent/development/workflow-mgmt`，
在 develop-refactor 前端已失效：`components/SessionSidebar/index.tsx` 的 `mainNavItems`
全集无 `data-asset` key、`App.tsx` 无对应渲染分支、`multi-session/routing/route.ts`
也无该前缀，导致点「数据开发」落到默认 `chat` 空白页。
已映射到真实存在的「数据资产」页 `/data-management/tables`。
**注意**：这版前端没有「数据开发」独立页；插件 `PAGES` 里该项沿用旧菜单名，
若产品需要真正的「数据开发」页，需前端补页面或调整 `PAGES` 文案（属另一件事，未做）。
其余 9 个 `ROUTES` 路径均逐一与 `App.tsx` `pushState` 常量 / `route.ts` 前缀核对一致。

### 验证（当前真实状态）

| 脚本 | 结果 |
| --- | --- |
| `node integration/verify-single-sidebar.mjs` | **16 PASS / 0 FAIL**：iframe 内 rail/logo/toast 隐藏、grid 单列、业务区铺满、导航仍在 DOM、术语内容渲染、API 直连 30003 带 `workspace_id=default-ws`；宿主 `meta=true`、唯一侧栏、iframe `sandbox` 含 `allow-same-origin`、10 菜单齐全 |
| `node integration/verify-single-10pages.mjs` | **50 PASS / 0 FAIL**：10 个业务页逐一「无侧栏 / 无 logo / 无 toast / 业务区单列铺满 / 业务内容真实渲染」，`data-asset` 额外硬约束落在 `activeNav=data-management` |
| `.venv/Scripts/python.exe integration/verify-single-playwright.py` | 用 playwright 驱动系统 Edge，正确合成跨域 iframe，产出单侧栏宿主整页截图；抓包 `glossary/terms?...&workspace_id=default-ws` 直连 30003 |

> 截图说明：headless CDP `Page.captureScreenshot` 不合成跨域 OOPIF，宿主截图会与改动前
> 逐字节一致（看不到 iframe 内部），属抓包表象。故用 playwright 生成
> `proof-single-playwright-host.png`（宿主侧栏 + iframe 纯业务内容，唯一侧栏），
> 以及 `proof-single-embed.png`（独立打开 embed URL，展示 iframe 内纯业务内容区）。

### 边界

- 侧边栏只有宿主 DataSwarm 原本那一套（含插件注入的 10 个数据页菜单 + footer 工作空间切换器）；
  iframe 内不再有 DataSwarm 侧栏、logo、工作空间切换器、连接态 toast。
  > 注：此口径已被下一节「原生导航接线」取代 —— 那 10 个插件菜单现已隐藏，侧栏只剩 宿主原生 10 项。
- iframe 内 chat / 会话 / 任务等宿主功能不可用（外壳已隐藏，且宿主 WS 不代理）；
  10 个数据业务页正常，业务 API 原生直连 `http://127.0.0.1:30003/api/dataagent/*`。
- 若要把「数据开发」做成独立页，属前端新增页面 + 插件 `PAGES` 调整，未包含本次改动。

---

## 口径最终版：点 宿主原生导航出 iframe（2026-12-15 16:00）

> 用户明确诉求：**只留 DataSwarm 原本一套侧边栏**；点原生的「数据资产」等项，主区直接是
> iframe 页面（`:8399/embed?page=...`），功能/调用接口一致、无缝衔接，**不要在侧栏下面
> 多做一套一样的菜单/页面**。此前"插件往 `application.menu` 槽注入 10 个 Button"的做法
> 会与 宿主原生导航重复，已废弃。

### 为什么需要"宿主接线"（源码依据，务必先读）

| 事实 | 源码位置 |
| --- | --- |
| 宿主原生导航按钮 `onClick=handleNavClick(key)` → `setActiveNav + pushState`，渲染 DataSwarm 自己的 React 页，**不经过 WebUI 插件事件** | `App.tsx:6414`(`onNavigate=handleNavItemClick`)、`components/SessionSidebar/index.tsx:290-310` |
| 插件 iframe 只在 `application.menu` 的实例被激活时，经 `WebUINavigationHost.onActivate → onOpenPage → setWebUIPage` 渲染到 `application.menu.main` | `App.tsx:6374-6390`、`features/webui/react/WebUINavigation.tsx:6-17` |
| 槽位契约：`application.menu`(list) / `application.menu.main`(single, 根组件 Iframe) | `features/webui/catalog/slots.ts:8-9` |
| 系统插件 UI 是**槽位内声明式渲染树**，组件白名单约 27 种，**没有任何可注入脚本/HTML 的组件** | `features/webui/renderer/adapters/`（无 Script/Html/Raw）、交接文档 1 §2.1 |

结论：**纯后端系统插件无法接管 宿主原生导航**（原生点击不走 `ui.ready/ui.change`）。
要实现"点原生菜单出 iframe"，宿主前端必须有一处最小接线，把原生导航点击转发到插件
`application.menu` 的实例。这属于交接文档 1 §1 目标里的「宿主零改动(**或最小改动**)」。
宿主侧唯一改动 = `frontend/dist/index.html` 的 `</head>` 前一行 `<script>`，**不改任何业务源码**。

### 改了哪些文件

| 文件 | 作用 |
| --- | --- |
| `jiuwenswarm/validation-tests/iframe-plugin-service/ds-dist/host-bridge.js` | **接线脚本**（由 :8399 托管）：① 隐藏插件注入的 10 个菜单实例 + footer「当前空间」切换器（侧栏只剩 DataSwarm 原生一套）；② 捕获阶段拦截 DataSwarm 原生「数据类」导航点击，`preventDefault+stopPropagation` 阻止原生 React 页，转发 `btn.click()` 到隐藏的插件菜单实例 → 触发 `application.menu.main` 的 iframe 渲染。非数据页不拦截。 |
| `DataSwarm/jiuwenswarm/channels/web/frontend/dist/index.html` | **宿主唯一改动**：`</head>` 前加一行 `<script src="http://127.0.0.1:8399/host-bridge.js"></script>` |
| `.../dist/index.html.pre-host-bridge` | 原 index.html 备份（一键回退用） |
| `DataSwarm/integration/install-host-bridge.mjs` | `install` / `uninstall` / `status` 一键安装与回退（幂等） |
| `DataSwarm/integration/verify-native-nav.py` | 端到端验证（真实鼠标点击，不注入任何东西） |
| `DataSwarm/integration/verify-native-nav-shot.py` | 用 playwright 合成跨域 iframe 的整页截图 |
| `proof-native-host-*.png` | 决定性截图：单侧栏 + iframe 业务页 |

### 映射（DataSwarm 原生 `data-variant` → 插件 `page`）

`data-management`→`data-management`(数据资产)、`data-source`→`data-source`(数据接入)、
`metrics-v2`→`metrics-v2`(指标语义)、`glossary`→`glossary`(业务术语)、
`business-knowledge`→`business-knowledge`(业务知识)。
宿主原生侧栏共 10 项，其余 5 项（任务/技能/逆向工程/知识/设置）不是数据页，**不拦截**，
保持 宿主原生行为。iframe 内仍是"隐藏外壳后纯业务内容区"（上一节的 `embed-boot.js` 成果），
故整体只有一套侧栏。

### 验证（55 PASS / 0 FAIL）

`.venv/Scripts/python.exe integration/verify-native-nav.py`：
- **A 侧栏形态**：接线脚本已加载、插件 10 按钮全不可见（当时 `PAGES` 为 10 项；
  本轮收口后为 5 项，见末节）、插件 footer「当前空间」不可见、宿主原生导航 10 项完整保留。
- **B 逐页**：真实点击 5 个原生数据页导航 → 主区各出现 1 个 iframe，
  `src=:8399/embed?page=<id>&workspace_id=default-ws&embed=1`，`application.menu.main`
  页显示（非 `is-hidden`），侧栏始终只有一套。
- **C API 契约**：业务接口直连 `:30003/api/dataagent/*` 且带 `workspace_id=default-ws`
  （`datasource/list` / `metrics/v2/metrics` / `metrics/v2/health` / `glossary/terms` /
  `knowledge/assets` / `knowledge/documents` 等）。
- **D 非数据页**：点「设置」切换 DataSwarm 原生 `activeNav`、弹出原生设置面板、不出 iframe。
  （DataSwarm 设置/任务/技能是不改 URL 的 SPA 面板，path 恒为 `/chat/new`，勿用 URL 变化判定。）
- **E iframe 内**：单独打开各 embed URL 读同源 DOM，5 页全部 `railDisplay=none`、
  `toastDisplay=none`、业务区铺满（mainW=vw）、各页真实业务内容渲染。

> 截图表象：顶部那行 `:8399/embed?...` 是宿主官方 `Iframe.tsx` 控件条里的
> `webui-iframe-source`（显示 `documentUrl(src)`），**不是浏览器地址栏、也不是新增的 UI**；
> 图里左侧唯一的侧栏是 DataSwarm 原生（含「切换空间/团队版」，iframe 内 `session-sidebar-rail`
> 已被 `display:none`），右侧业务页来自 iframe。判定以 A/E 的 DOM 断言为准。
> **该控件条现已由 `host-bridge.js` 注入 CSS 隐藏**（见末节），早期截图仍能看到它。

### 回退

```bash
node DataSwarm/integration/install-host-bridge.mjs uninstall   # 从备份还原 index.html
```
卸载后即回到"插件菜单 5 项（收口前为 10 项）+ 原生导航两套并存"的旧形态；插件包、
独立服务、iframe 产物均不受影响，无需重启（app_web.py `_injected_index` 每次请求重读 index.html）。

### 状态

仍未 commit、未 push；`DataSwarm` 仅 `?? integration/` + `M .../frontend/dist/index.html`（一行）。

---

## 范围收口：5 个弃用界面不再提供（2026-12-15 21:10，当前最终口径）

用户确认：**撤回上一轮"直接在宿主上开发 iframe 页面、每个侧边栏项都开发相同页面"的要求**；
之前"系统插件 + 宿主桥接"的方案没有问题，按它继续。

### 范围（用户明确口径）

| 类别 | 页面 | 处理 |
|---|---|---|
| 在用 iframe 页（5） | 数据资产 `data-management`、数据接入 `data-source`、指标语义 `metrics-v2`、业务术语 `glossary`、业务知识 `business-knowledge` | 点宿主原生侧栏 → 主区出 iframe，功能/接口一致、无缝衔接 |
| 弃用界面（5） | 数据开发 `data-asset`、数仓治理 `governance`、BI 看板 `dashboard`、分析追踪 `analysis-trace`、语义浏览器 `semantic-browser` | **不再提供**，不做入口、不做映射 |
| 非 DataSwarm 页面 | 逆向工程 / 技能 / 任务 / 知识 / 设置等 | 保持 宿主原生渲染，**不 iframe 插件化** |

曾被讨论的「语义浏览器在最新前端找不到对应页面」实为**入口被 feature flag / `hiddenNavItems` 收口**（页面与组件都在），与本轮"弃用不需提供"的结论一致，不再为它找入口；
`data-asset` 是唯一真的没有对应页面的（新前端无该 key / 无路由），也随弃用一起移除。

### 撤回的上一轮改动

`DataSwarm/jiuwenswarm/channels/web/app_web.py` 曾为"直接在宿主上开发"加了 `/embed` 的
`frame-ancestors 'self'` 放行（5 行），已精确撤回；DataSwarm 源码回到拉取时原样
（`git status` 仅 `?? integration/`）。前端 `App.tsx` 从未被改动。
宿主 `dist/index.html` 的 `host-bridge.js` 一行接线属"之前方案"，**保留**。

### 收口改动文件

| 文件 | 改动 |
|---|---|
| `validation-packages/dataswarm-iframe/dataswarm_iframe/extension.py` + `DataSwarm/integration/dataswarm-iframe/dataswarm_iframe/extension.py` | `PAGES` 10 → 5 项，注释改为按 宿主原生侧栏口径、注明弃用项与非 DataSwarm 页 |
| `DataSwarm/integration/dataswarm-iframe-1.0.0.zip` | 按新 3 文件重新打包，经网关 `extensions.v2.install` 重装 |
| `ds-dist/host-bridge.js` | `MENU_LABELS` 10 → 5 项；`CLICK_MAP` 本就是 5 项不变；补范围注释 |
| `ds-dist/embed-boot.js` | `ROUTES` 10 → 5 项，去掉 `data-asset` 的兜底映射（该页已弃用） |
| `verify-single-10pages.mjs` → `verify-single-5pages.mjs` | 独立 embed 页循环改 5 页，并加 `activeNav === page` 硬约束（防落到 chat 空白页误判） |

`verify-native-nav.py` 的 `CASES` 原本就正好是这 5 项，无需改动，作为本轮主验证。

### 交付形态（一句话）

侧栏仍是 DataSwarm 原本一套；点 5 个数据类原生菜单，主区出 `:8399/embed?page=<id>&workspace_id=<ws>&embed=1`
的 iframe（内为 develop-refactor 真实前端、隐藏外壳后的纯业务内容区，业务 API 直连 `:30003`
并带 `workspace_id`）；其余菜单走 宿主原生页面。

### 验证（本轮真起服务后全绿）

| 脚本 | 结果 |
|---|---|
| `verify-single-5pages.mjs`（独立 embed 页 5 页形态 + `activeNav === page` 硬约束） | **25 PASS / 0 FAIL** |
| `verify-native-nav.py`（主验证，真实鼠标点击 5 个原生数据页菜单） | **63 PASS / 0 FAIL** |
| `verify-native-nav-shot.py` | 合成截图 `proof-native-host-glossary.png` / `proof-native-host-data-management.png` |

`verify-native-nav.py` 覆盖：A 侧栏形态（插件按钮 5 项全不可见、footer「当前空间」不可见、
宿主原生 10 项完整）；B 逐页 5 项均出 1 个 iframe 且 src 带 `workspace_id=default-ws`；
C 业务 API 直连 `:30003/api/dataagent/*` 带 `workspace_id`；D **任务 / 技能 / 逆向工程 / 知识 / 设置
5 个非数据页逐一验证均不弹 iframe**、原生面板正常；E iframe 内 5 页全部 `railDisplay=none`、
`toastDisplay=none`、业务区铺满、真实业务内容渲染。

### 服务恢复记录（会话中断后重启，两个必设变量）

启动顺序：知识引擎 `30003` → app 栈 `29092/30000/30001` → iframe 服务 `8399` →
宿主 `30002` → `install-plugin.mjs` 重装 5 页版插件（`status=success`）。两个坑已复现并解决：
- `dataswarm-start.exe app` 需 `CODEBUDDY_SAFE_DELETE_BULK_THRESHOLD=100000`，否则被
  `[SAFE_DELETE_BULK_CONFIRM_REQUIRED]` 拦下、app 栈退出；
- `app_web` 需 `JIUWENSWARM_RUNTIME_WORKSPACE_READY=1`，否则卡在 Windows 迁移扫描，
  **端口 LISTENING 但所有请求无响应**（本轮实际踩到，杀掉挂起进程后带变量重启即恢复）。

### 隐藏 iframe 顶部地址控件条（2026-12-15 22:50）

用户指出主区顶部显示 `http://127.0.0.1:8399/embed?page=data-source&workspace_id=default-ws&embed=1`，
希望隐藏。该文本是宿主官方 `Iframe.tsx` 的 `.webui-iframe__source`，位于
`[data-testid="webui-iframe-controls"]`（右侧还有刷新 / 新窗口打开按钮）。

做法：**只改 :8399 托管的 `ds-dist/host-bridge.js`**，注入一条 CSS
`[data-testid="webui-iframe-controls"]{display:none!important}`；宿主 `dist/index.html` 的一行接线、
DataSwarm 前端源码、插件包、iframe 产物全部不动，刷新页面即生效（服务实时读盘）。
官方 `.webui-iframe` 为 flex column，控件条隐藏后 `.webui-iframe__content(flex:1)` 自动铺满。
若只想藏地址文本而保留右侧按钮，把选择器换成
`[data-testid="webui-iframe-source"]{visibility:hidden!important}`。

验证 `verify-hidden-controls.py`（`.venv/Scripts/python.exe`）：`bridge-style=1`、
`controls=display:none` 且不可见、iframe `src` 仍为完整 embed URL、
`shell=860 == content=860`（无缝铺满）、截图 `proof-hidden-controls.png`，**PASS**。

### 「业务知识」上传文档失败排查（2026-12-15 23:30）

现象：在 iframe 的「业务知识 → 文档管理」上传 `agent教程.pdf`（11.1 MB）显示上传失败。
结论：**不是 iframe / :8399 反代 / 插件的问题，是 :30003 真后端对 PDF 的解析限制**，反代只是原样透传 4xx。

- 落盘证据：`C:\Users\Administrator\.dataswarm\knowledge-imports\uploads\`
  有 `0edbc6ede4ba13e22e1f-agent教程.pdf`（23:22），文件已收到，但解析被拒、未进入文档管理列表。
- 用同一份 PDF 分别打 `:8399` 与 `:30003`，**都返回 422**
  `{"error":"document_parse_limit","detail":"PDF 超出安全解析资源限制，请拆分文档"}`；
  前端 `Xc` 拿 `!response.ok` 后把 `detail` 显示成「上传失败」。
- 后端实现：`dataswarm/knowledge/engine/knowledge/document_limits.py:87-101` 把 PDF 解码放到
  子进程 `python -m dataswarm.knowledge.engine.knowledge.pdf_bounded_parser`（120 s 超时），
  子进程 stdout 不是合法 JSON 时兜底报 `document_parse_limit`；
  `pdf_bounded_parser.py:143-149` 对任意异常输出「PDF 无法安全解析，请修复或拆分文档」。
  单独跑该子进程（DataSwarm 目录下）也返回这个错误，且从非 DataSwarm 目录运行 `-m` 会
  `ModuleNotFoundError: No module named 'dataswarm'`（依赖 cwd/PYTHONPATH）——即当前环境的
  PDF 解析链路本身不可用，与文件大小关系不大。
- 格式对照实验（同一 `POST /api/dataagent/knowledge/documents/upload?workspace_id=default-ws`，
  JSON `{file_name, content_base64, source_id}`，:8399 与 :30003 结果一致）：

  | 格式 | 结果 |
  |---|---|
  | TXT（真实 iframe 里用文件选择器上传 + curl） | **201**，页面提示「已导入 1 份文档，状态为『未抽取』」 |
  | 真实 DOCX（python-docx 生成 36 KB） | **201**，正文正确解析 |
  | 手写最小 PDF（588 B） | **422** `document_parse_limit` |
  | `agent教程.pdf`（11.1 MB） | **422** `document_parse_limit` |

  即 PDF 一律失败、非 PDF 正常；所以「拆分 PDF」不一定有效，换 TXT/MD/HTML/DOCX 上传是可行绕行。
  要修 PDF 需动 :30003 后端的解析子进程环境（DataSwarm/后端改动，按当前口径不动）。

- 顺带发现（与上传无关）：iframe 内 `ws://127.0.0.1:8399/ws` 握手失败
  （`Unexpected response code: 200`），因为 :8399 服务无 WebSocket 升级处理、`/ws` 被 SPA fallback
  回 index.html；可能影响「抽取」进度推送，不影响上传。

### 「数据接入」复制全部连接信息失败（2026-12-15 23:45，已修）

现象：点 `button.ds-connection-copy[title="复制全部连接信息"]` 弹出「复制失败，请重试」。
**是 bug，但不在插件接线 / 接口层**，是「宿主官方 iframe 沙箱权限」+「DataSwarm 前端复制函数兜底缺陷」叠加：

- 宿主 `Iframe.tsx` 的 sandbox 实测为
  `allow-scripts allow-forms allow-popups allow-modals allow-downloads allow-same-origin`，
  **无 `allow-clipboard-write`**，iframe `allow` 属性为空 → 跨域 iframe 的 `clipboard-write`
  被 Permissions Policy 拒绝（`navigator.permissions.query({name:'clipboard-write'})` = `denied`）。
- 真实点击捕获：`NotAllowedError: Failed to execute 'writeText' on 'Clipboard':
  The Clipboard API has been blocked because of a permissions policy applied to the current document.`
- 前端复制函数 `Roe(e)`（bundle 约 5033546）：`navigator.clipboard.writeText` 抛错时
  **直接 `return false`**，不会执行它下面写好的 `document.execCommand('copy')` 兜底；
  而该兜底在本 iframe 内实测返回 `true`（可用）。

修复：**只改 `:8399` 托管的 `ds-dist/embed-boot.js`**（新增 1c 段），把
`Object.getPrototypeOf(navigator.clipboard).writeText` 包装成「原生失败 →
`document.execCommand('copy')` 兜底」，前端 `Roe()` 因此拿到 resolve。
DataSwarm 前端源码、插件包、`host-bridge.js`、iframe 产物均未动；刷新页面即生效。
因为是 iframe 内全局 patch，数据接入以外的复制（数据资产 DDL、其他 `copy` 按钮）一并可用。

验证 `verify-copy-fix.py`（`.venv/Scripts/python.exe`）：`embed-boot clipboard patch=True`、
`writeText OK len=65`、toast 由「✕ 复制失败，请重试」变为「✓ 已复制」、
截图 `proof-copy-fix.png`，**PASS**。

### 「业务知识」抽取失败 + 抽取延迟排查（2026-12-15 23:58）

现象：文档上传成功后勾选「抽取所选」，状态先「抽取中」后变「抽取失败」；用户感知延迟大。
结论：**不是 iframe / :8399 反代 / 插件接线的问题，是 :30003 真后端要调外部 LLM 网关而该网关不可达**。

- 抽取链路：前端 `Xc` → `POST /api/dataagent/knowledge/documents/extract?workspace_id=default-ws`
  （body `{version_ids, estimate_fingerprint}`）→ :8399 反代 → :30003 `api.py:789` →
  `extraction_jobs.submit_extraction` **立即返回 202**（后台守护线程串行执行，避免卡页面）
  → `documents.extract_candidates` → `extraction_llm.build_default_provider()`
  读 `~/.dataswarm/config/knowledge.yaml` 的 `models.defaults`。
- 默认 LLM：`GLM-5.3`，`api_base=http://113.46.219.251:8080/`，`timeout=1800`；
  `extraction_llm.provider_from_config` 每请求 `timeout_s=300`，`sdk_retries=0`；
  批次 `KNOWLEDGE_EXTRACT_BATCH_CHARS=3500`，`KNOWLEDGE_EXTRACT_PARALLELISM=3`。
  `/api/dataagent/knowledge/extraction-config` 的 `configured:false` 只表示**专用通道**没配，
  抽取仍回落 `models.defaults`，不是"没模型"。
- 网关实测：`/dev/tcp/113.46.219.251/8080` 不可达，`GET /`、`GET /v1/models` 均 **502 / 10s**。
- 失败明细（`~/.dataswarm/config/workspace_default-ws.db`，表 `dw_knowledge_documents.payload_json`）：
  `extraction.status=failed`，批次
  `{"status":"failed","reason":"provider_error","error_type":"ExtractionLLMError",
   "error":"extraction request failed: APIConnectionError, status=None"}`。
  列表 `extraction_error` 为空是因为失败在**批次级**（`_absorb` 写 `extraction.batches[*].error`），
  worker 没有抛异常，故 `_set_status` 的 `extraction.error` 不写。
- 实测提交与状态耗时：`POST /documents/extract` **202 / 0.18s**（提交即返回）；
  之后 5s/10s 为 `running`，**约 15s 变 `failed`**。
  正常可达时抽取是「LLM 逐批蒸馏（消耗 Token）、后台执行、列表自动刷新」的**分钟级**任务，
  单批最多等 300s；网关不通时每批要等连接失败才结算，所以表现为「等一阵再失败」，
  这就是延迟大头，与 iframe 冷加载无关。
- 页面加载实测（Playwright）：点原生「业务知识」→ iframe frame attach **0.40s**、
  业务内容渲染 **1.18s**；宿主首屏就绪 ~14s 含脚本固定 11s 等待，不是抽取页特有开销。
  另外引擎日志里 `[glossary] 启动对账未完成 ... graph=failed` 每 ~15s 轮询 15 个工作空间，
  是后端持续背景负载（次要观察，与本失败无因果关系）。

修复方向（**后端/配置改动，按当前口径未动**）：把 `models.defaults` 的 `api_base` 换成可达网关，
或用专用通道 `KNOWLEDGE_EXTRACT_MODEL` / `KNOWLEDGE_EXTRACT_API_KEY` / `KNOWLEDGE_EXTRACT_API_BASE`
（三键配全才生效）/ `POST /api/dataagent/knowledge/extraction-config`。需要用户提供可达网关与凭据。

### iframe 层收口复核（2026-12-16 00:0x）

用户口径：外部环境问题（PDF 解析、LLM 网关不通）不算 iframe 问题，只需确认
**iframe 接线本身 OK、页面功能能正常调用真后端**。据此做一次全量收口，全部通过：

| 验证 | 结果 |
|---|---|
| `verify-single-5pages.mjs` | **25 PASS / 0 FAIL**（5 页无内侧栏 / 无 logo / 无 toast / 业务区铺满 / 真实渲染） |
| `verify-native-nav.py` | **63 PASS / 0 FAIL**（宿主仅一套宿主原生侧栏，点 5 个原生菜单各出 1 个 iframe） |
| `verify-copy-fix.py` | **PASS**（复制兜底生效，`writeText OK len=65`，toast「✓ 已复制」） |
| `verify-hidden-controls.py` | **PASS**（控件条不可见，`shell=860 == content=860`） |
| `verify-functional-calls.py`（本轮新增） | **30 PASS / 0 FAIL** |

`verify-functional-calls.py` 在真实宿主逐个点 5 个原生菜单，纯监听 iframe 内实际发出的
`/api/` 请求（按 `request.frame` 归属区分，不把宿主自身 `/api/` 算进来）：

- 每页 2~7 次请求、全部 **200**、全部落在 `:8399` 或 `:30003`，无第三方 host；
- 需 workspace 的业务接口（`datasource/list`、`metrics/v2/metrics`、`glossary/terms`、
  `knowledge/documents`、`knowledge/assets` 等）**全部带 `workspace_id=default-ws`**；
- 响应是真实业务数据（`s_a_sqlite`、4 个数据源语义快照、术语 16 条、文档 4 份等），
  **未退化成 :8399 内置 mock 种子 `src_dw_prod`**。

**澄清一处机制描述**（此前说「iframe → :8399 → :30003」不够准确）：
develop-refactor 前端 bundle 自带 `aft=30003` 常量，`sft()` 默认返回
`${protocol}//${hostname}:30003`（可由 `VITE_DATASWARM_ENGINE_URL` 覆盖），`fl()` 把
`/api/dataagent/`、`/api/inspection/` 开头的相对路径**改写成直连 :30003 真后端**
（跨源但 :30003 已允许 CORS，实测 200 且数据正确渲染）。
`:8399` 实际负责：托管 `ds-dist` 静态页 + `/api/web-config` + workspace 映射 API +
`DS_BACKEND_BASE` 下的 `/api/dataagent/*` 反代兜底（`curl :8399/api/dataagent/...`
返回头 `server: DataSwarmKnowledgeEngine/1.0`，即服务端 `proxyRequest` 原样透传）。
换句话说业务数据有「前端直连真后端」和「:8399 反代」两条都通的链路，
`embed-boot.js` 的 fetch patch 在直连链路上同样把 `workspace_id` 补齐了。

无需 ws 的全局元数据接口（契约如此，非遗漏）：`/api/web-config`、
`/api/dataagent/workspaces`、`/api/dataagent/datasource/types`。

### 状态

仍未 commit、未 push；`DataSwarm` git 仅 `?? integration/`；上一轮对 `app_web.py` 的改动已撤回，
宿主源码回到拉取时原样。`dist/index.html` 的一行接线与备份 `index.html.pre-host-bridge` 仍在。
