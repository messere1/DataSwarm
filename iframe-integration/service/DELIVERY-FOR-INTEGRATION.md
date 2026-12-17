# 联调交付清单（iframe 插件侧 → 后端底座侧）

> 场景：另一位同学按 `D:\1209_iframe\jiuwenswarm`（v0.2.10 主干）重构 DataSwarm 业务后端底座后，由本侧提供 iframe 插件化页面并进行联调。
> 结论先行：**不止插件包，一共要交 3 样东西 + 一组配置约定**。插件包只是"宿主里的开关"，独立服务才是页面和接口的运行时本体。

## 0. 一句话分工

| 谁 | 提供 | 装/跑在哪 |
| --- | --- | --- |
| 本侧（iframe 插件化） | ① 插件包 ZIP ② 独立服务目录 ③ 本契约清单 | 插件装进 AgentServer worker；独立服务起在 :8399 |
| 后端底座侧 | 重构后的 `app_web.py` + `channels/web/dataagent/` 业务后端 | web channel 进程，按 `start_services.py:643` 启动 |
| 共同 | 保持 `/api/dataagent/*`、`/api/inspection/*` 契约不变 | 唯一会合点 |

两个进程由 `start_services.py:639/643` 分别启动，改动面不重叠。

---

## 1. 必须交付的 3 样

### ① 插件包（装进宿主，唯一会被 `extensions.v2.install` 消费的东西）

目录 `validation-packages/dataswarm-iframe/`，共 3 个文件；已打成 `validation-tests/iframe-plugin-service/dataswarm-iframe-1.0.0.zip`（17075 字节）：

| 文件 | 作用 |
| --- | --- |
| `manifest.json` | `package_type: extension`、`package.id=validation.dataswarm-iframe`、`domain: agentserver`、3 条 `web.slot.contribution`（`application.menu` / `application.menu.main` / `application.sidebar.footer`） |
| `dataswarm_iframe/extension.py` | 10 个页面菜单实例、`ui.ready` / `ui.change` Handler、取 `/api/workspace/current` 组 iframe src、切空间重渲染已挂载 Iframe |
| `dataswarm_iframe/__init__.py` | 包标记 |

打包清单以 `install_plugin.mjs:18` 为准：`FILES = ['manifest.json', 'dataswarm_iframe/__init__.py', 'dataswarm_iframe/extension.py']`。
依据 `extensions_v2/manifest_io.py:26`：缺省 domain 即 AgentServer，故 `domain: agentserver` 的装配域正确。

### ② 独立服务（运行时本体，必须整目录给）

目录 `validation-tests/iframe-plugin-service/`。**核心是这两块，缺一不可**：

| 文件/目录 | 作用 |
| --- | --- |
| `service.mjs` | 1145 行。静态分发 `ds-dist/`、SPA fallback、工作空间 API（`/api/workspace/*`）、101 条表驱动业务路由的有状态 mock、`DS_BACKEND_BASE` 反代 |
| `ds-dist/` | 253 文件 / 28M。iframe 里真正跑的 DataSwarm 真实 React SPA 构建产物；相对原始 `dist` 仅两处差异：多 `embed-boot.js`、`index.html` 加 1 行 |
| `ds-dist/embed-boot.js` | 写 `localStorage['dw.workspace']`、patch fetch 给 `/api/` 补 `workspace_id`、按 `page` 直达页面（点击隐藏但仍挂载的导航项）、**隐藏 iframe 内外壳侧边栏 + 连接态 toast 并把 app-shell 收成单列**（单侧边栏形态，见 `DataSwarm/integration/README.md`）；无预览态自动选首源，保留原生空态 |

配套运维/验证文件（建议一并给，服务本身不依赖它们运行）：

| 文件 | 作用 |
| --- | --- |
| `install_plugin.mjs` / `reload_plugin.mjs` | ZIP 打包 + 网关 WS `extensions.v2.install` / reload |
| `public/` + `start-preview.bat` | 一键预览台 `:8399/preview.html`（无宿主栈时模拟 iframe） |
| `verify-contract.mjs` | 25 项静态契约核验 |
| `verify-backend-mode.py` | 假后端 + 真浏览器，实证请求形态带 `workspace_id` |
| `verify-installed-plugin.mjs` | 安装后 4 层 10 项验收 |
| `INSTALL-AND-TEST.md` / `HANDOFF-COMPLIANCE.md` | 安装操作手册 / 交接文档符合性对照 |

依赖情况：`service.mjs:20-26` 只 import `node:http/https/fs/path/os/crypto/url`，**零第三方包、无 package.json、无 node_modules**，只需 Node（含内置 `fetch`/`WebSocket` 的版本）。`ds-dist/` 是构建产物，不需要 `npm ci`。

### ③ 接口契约清单（本文件 §6，给后端底座侧对齐用）

`service.mjs` 的 101 条路由即前端实际会发的业务请求面。重构后只要 method + path + `workspace_id` 参数语义 + 返回结构不变，`DS_BACKEND_BASE` 一设即可接上，页面零改动。

---

## 2. 明确不用交付的

| 项 | 原因 |
| --- | --- |
| `iframe-db.json` | 运行时生成的 mock 数据（当前 52K），服务首次启动会自动建；**不要交**，会带脏数据 |
| `*.zip` 之外的 `ds-dist` 源文件 / `node_modules` | dist 已是产物 |
| `validation-packages/dataswarm-iframe/` 裸目录 | 交接文档 2/4 事实 C2：`extensions.v2.install` 只收 ZIP 路径，裸拷目录不激活 |
| DataSwarm 仓的任何代码 | 按分工由后端底座侧在新仓上重构 |
| 前端 React 源码 | 页面本体是 `ds-dist` 构建产物，不重写组件 |

---

## 3. 配置约定（双方各要配什么）

### 本侧（独立服务）

| 环境变量 | 默认 | 用途 |
| --- | --- | --- |
| `DS_IFRAME_PORT` | `8399` | 服务监听端口（`service.mjs:29`） |
| `DS_BACKEND_BASE` | 空 | **联调关键开关**。设成重构后后端地址，`service.mjs:1124` 把 `/api/dataagent/*` 与 `/api/inspection/*` 原样反代，内置 mock 完全不参与 |
| `GATEWAY_BASE` | `http://127.0.0.1:19000` | notify 转发目标 |
| `JIUWEN_INTERNAL_TOKEN` | 空 | token 文件路径；存在时 `POST /internal/struct-change/notify` 才会发（`service.mjs:37,55-62`） |

### 插件侧 / 宿主侧

| 环境变量 | 默认 | 用途 |
| --- | --- | --- |
| `DS_IFRAME_SERVICE_BASE` | `http://127.0.0.1:8399` | `extension.py:47`，插件拼 iframe src 的基址；独立服务换机器时必须在 AgentServer worker 环境里改 |
| `GATEWAY_BASE` | `http://127.0.0.1:19000` | `install_plugin.mjs:15`，安装 RPC 的网关地址 |

端口形态：宿主 Web UI `:5173`、AgentServer `:18092`、Gateway `:19000/:19001`、独立服务 `:8399`。**独立服务与宿主 Web 应用必须跨源**；把 dist 同源挂到宿主上会破坏 origin 隔离形态（架构文档 1/4 §6）。

---

## 4. 反代边界（联调最容易踩的一条）

`service.mjs` 中**只有**这两类前缀走真后端：

```
if (p.startsWith('/api/dataagent/') || p.startsWith('/api/inspection/')) {
  if (BACKEND_BASE) return proxyRequest(req, res, url);   // :1124
}
```

始终由独立服务本地处理、**不反代**的：

- `/api/workspace/current`、`/api/workspace/list`、`/api/workspace/current` POST —— 插件 Handler 取/切 `workspace_id` 用（`extension.py:228/246/305`）
- `/api/web-config`、`/auth-api/*`、`/share-api/*` —— DataSwarm 前端初始化探测的宿主能力端点（`:1083-1092`）
- `/embed`、`/embed-boot.js`、静态资源、SPA fallback

特别注意 `service.mjs:1097` 的限定条件：`GET /api/dataagent/workspaces` 只在**没有** `BACKEND_BASE` 时由本地 mock 兜底；对接真后端时工作空间列表必须由后端提供，否则前端 store 会拿本地 `default` 覆盖 iframe src 注入的 `workspace_id`，导致业务请求串空间。

`workspace_id` 注入规则：`embed-boot.js` patch `fetch`，给 `/api/` 请求补 `workspace_id`；`verify-backend-mode.py` 已实证请求形如 `GET /api/dataagent/glossary/terms?page=1&page_size=10&workspace_id=ws_proxy_proof`。后端必须接受并在该参数下做空间隔离。

---

## 5. 联调步骤（可复跑）

```bash
# 0) 后端底座侧：按新仓重构完成、宿主栈依赖装好
cd D:/1209_iframe/jiuwenswarm && uv sync --frozen
uv run jiuwenswarm-start debug --skip-build     # 核验 5173/18092/19000/19001 监听

# 1) 本侧：起独立服务（接真后端时加 DS_BACKEND_BASE）
cd validation-tests/iframe-plugin-service
DS_BACKEND_BASE=http://<重构后后端地址> node service.mjs

# 2) 本侧：装插件
node install_plugin.mjs                         # extensions.v2.install({paths:[zip]})

# 3) 验收
node verify-installed-plugin.mjs                # 期望 10 PASS
node verify-contract.mjs                        # 期望 25 PASS / 0 FAIL
python verify-backend-mode.py                   # 期望 PROXY-MODE PROOF PASSED
```

落盘核验点：`~/.jiuwenswarm/extension_pkgs/validation.dataswarm-iframe/1.0.0/` 与 `~/.jiuwenswarm/extension/extension_install_report.yaml`。
联调终验建议补一项尚未做过的：**真后端与 mock 双跑返回键集合对比**，确认 101 条路由的响应结构一致。

---

## 5.1 后端未就绪时的独立验证边界（可拆开，已实测）

两条线可以并行：插件侧**不需要**等 DataSwarm 后端写完。原因是新仓的
`extensions_v2/webui/schema.py` / `models.py` / `component_rules.py` 与 uv 缓存里真实的
`openjiuwen/core/extension/manifest.py` 全是纯标准库，可直接加载；
`extension.py` 只需 stub `openjiuwen.core.events` 的类型与注册常量。

`verify-plugin-offline.py`（`python verify-plugin-offline.py`）用宿主自己的校验器跑插件
Handler 完整事件流，**实测 40 PASS / 0 FAIL**：

| 层 | 用到宿主真实实现 | 验证内容 |
| --- | --- | --- |
| 0 | `webui/schema.py`、真实 core `parse_manifest_mapping` | 校验器零依赖可加载；manifest 规则非 stub |
| 1 | `manifest_io.read_manifest_document` / `package_domain` / `validate_slot` / `slot_spec` | domain=agentserver、3 个 application 槽、runtime=backend、module 存在 |
| 2 | `SessionSidebar/index.tsx` 的 `data-variant={item.key}` | 10 个 page_id 与真实前端导航键对齐、instance_key 映射、未知键回退 |
| 3 | `WebUIEvent` / `HandlerLevel` | 3 个 `ui.ready` + 1 个 `ui.change` 注册契约与过滤条件 |
| 4 | `validate_request` / `validate_root` / `validate_props` / `COMPONENT_RULES` | 模拟 `ui.ready` 三槽：10 个菜单实例、Iframe src 带 page/workspace_id/embed=1、instance_key 沿用、footer Select；**每一次渲染树都过宿主校验器** |
| 5 | 真实 :8399 服务 + 上述校验器 | 模拟 `ui.change` 切空间：POST 真实生效、所有已挂载 Iframe 重渲染且新 src workspace_id 更新、footer 同步、服务状态恢复 |

仍需要真宿主栈才能验的只剩：`extensions.v2.install` RPC 往返与 install report 落盘、
AgentServer worker 真实装配、Web UI 真正渲染出 `<iframe>` DOM、宿主 socket 的
`workspace.changed`。这一小块**与后端是否写完无关**；本机 `uv sync` 卡在构建阶段
（沙箱写入保护 + uv 缓存锁），换环境即可完成。

## 5.2 验收口径：插件接入 → iframe 显示 → 同样的 api / workspace_id（可拆开，已实测）

**这条验收不需要构建宿主栈、不需要等后端重构完成**，只依赖已在跑的 :8399 独立服务与真实
Edge 浏览器。可复跑：`python verify-iframe-runtime.py`（实测 **16 PASS / 0 FAIL**）。

| 段 | 要证明的事 | 实测结果 |
| --- | --- | --- |
| 0 | 隔离成立 | 19000/19001/18092/5173 全部未监听；:8399 与 `preview.html` 200 |
| A | **插件接入后页面以 iframe 正常显示** | 宿主壳截图 `proof-iframe-host.png`（可见菜单入口、`iframe src = /embed?page=...&workspace_id=...&embed=1`、框内真实「数据资产」页：数据源 `dw_prod`、库表 ODS/DWD/DWS/ADS 树）；内容页截图 `proof-iframe-glossary.png`（术语库表格：GMV/DAU/复购率、状态、操作列）；**10/10 页面**在 iframe URL 形态下真实渲染，DOM 329–374KB，无「应用加载出错」 |
| B | **页面调用同样的 api + workspace_id** | 起记录型假后端 + `DS_BACKEND_BASE` 反代，抓真实页面请求：`GET /api/dataagent/workspaces?workspace_id=...`、`GET /api/dataagent/glossary/terms?page=1&page_size=10&workspace_id=...`；两个工作空间各 2/2 带 `workspace_id`、路径 2/2 落在 `dataagent/api.py` 声明前缀内；切空间后请求里的值跟着变（非写死）；静态资源仍由独立服务提供、不产生后端请求 |
| C | 与后端重构隔离 | 插件链路 = 插件 3 文件 + `service.mjs` + `ds-dist/`；唯一会合点是 `DS_BACKEND_BASE` 开关 + `/api/dataagent/*` 契约，其余互不相干 |

链路中的接口一致性由两处保证：`embed-boot.js` 在 React 挂载前写 `localStorage['dw.workspace']`
并 patch `fetch`，给所有同源 `/api/` 请求补 `workspace_id`；`extension.py` 拼出的 iframe src
与 `preview.html` 完全一致（`/embed?page=<id>&workspace_id=<ws>&embed=1`）。
因此「插件接入后页面显式调用同样的 api / workspace_id」不依赖后端是否就绪：后端没写好时
由独立服务内置的 101 条 mock 兜底，后端写好时设 `DS_BACKEND_BASE` 原样反代，页面代码零改动。

## 6. 附录：101 条接口契约（从 `service.mjs` 路由表提取）

`{id}` 表示正则 `([^/]+)`；(a|b) 表示正则枚举分支。

| Method | Path |
| --- | --- |
| `GET` | `/api/dataagent/datasource/list` |
| `GET` | `/api/dataagent/datasource/types` |
| `GET` | `/api/dataagent/datasource/probe` |
| `GET` | `/api/dataagent/datasource/catalog` |
| `GET` | `/api/dataagent/datasource/schema` |
| `GET` | `/api/dataagent/datasource/preview` |
| `POST` | `/api/dataagent/datasource/query` |
| `POST` | `/api/dataagent/datasource/test` |
| `POST` | `/api/dataagent/datasource/create-database` |
| `POST` | `/api/dataagent/datasource/create` |
| `POST` | `/api/dataagent/datasource/update` |
| `POST` | `/api/dataagent/datasource/delete` |
| `POST` | `/api/dataagent/datasource/infer` |
| `POST` | `/api/dataagent/knowledge/schema-enrichment/(run|cancel)` |
| `GET` | `/api/dataagent/databases` |
| `GET` | `/api/dataagent/databases/{id}/tables` |
| `GET` | `/api/dataagent/databases/{id}/tables/{id}/preview` |
| `GET` | `/api/dataagent/databases/{id}/tables/{id}` |
| `GET` | `/api/dataagent/lineage/{id}/tables/.*/columns` |
| `GET` | `/api/dataagent/lineage/{id}` |
| `GET` | `/api/dataagent/orchestration/tasks` |
| `GET` | `/api/dataagent/orchestration/workflows` |
| `GET` | `/api/dataagent/orchestration/instances` |
| `POST` | `/api/dataagent/orchestration/tasks/preview-lineage` |
| `POST` | `/api/dataagent/orchestration/(tasks|workflows)` |
| `GET` | `/api/dataagent/orchestration/(tasks|workflows|instances)/{id}` |
| `POST` | `/api/dataagent/orchestration/(tasks|workflows)/{id}/(update|delete|publish|unpublish|enable|disable|pause|debug|nodes)` |
| `GET` | `/api/dataagent/orchestration/instances/{id}/task-runs` |
| `GET` | `/api/dataagent/orchestration/task-runs/{id}/logs` |
| `POST` | `/api/dataagent/orchestration/instances/{id}/(approve|resume|cancel)` |
| `GET` | `/api/inspection/runs` |
| `POST` | `/api/inspection/runs` |
| `GET` | `/api/inspection/runs/{id}/manifest` |
| `POST` | `/api/inspection/runs/{id}/bind-session` |
| `GET` | `/api/inspection/runs/{id}` |
| `POST` | `/api/inspection/fix/plan` |
| `GET` | `/api/inspection/fix/plan` |
| `POST` | `/api/inspection/fix/context` |
| `POST` | `/api/inspection/fix/execute` |
| `GET` | `/api/inspection/findings/{id}` |
| `GET` | `/api/inspection/([a-z-]+)` |
| `GET` | `/api/dataagent/dashboard/dimensions` |
| `GET` | `/api/dataagent/dashboard/dimensions/{id}/values` |
| `GET` | `/api/dataagent/dashboard/dimensions/{id}` |
| `POST` | `/api/dataagent/dashboard/dimensions/{id}/(update|delete)` |
| `POST` | `/api/dataagent/dashboard/dimensions` |
| `GET` | `/api/dataagent/dashboard/dashboards` |
| `GET` | `/api/dataagent/dashboard/dashboards/{id}/cards` |
| `POST` | `/api/dataagent/dashboard/dashboards/{id}/reorder` |
| `POST` | `/api/dataagent/dashboard/dashboards/{id}/render` |
| `POST` | `/api/dataagent/dashboard/cards/{id}/render` |
| `POST` | `/api/dataagent/dashboard/dashboards/{id}/cards/{id}/(update|delete)` |
| `POST` | `/api/dataagent/dashboard/dashboards/{id}/cards` |
| `POST` | `/api/dataagent/dashboard/dashboards/{id}/(update|delete)` |
| `GET` | `/api/dataagent/dashboard/dashboards/{id}` |
| `POST` | `/api/dataagent/dashboard/dashboards` |
| `POST` | `/api/dataagent/dashboard/import-from-report` |
| `GET` | `/api/dataagent/metrics/v2/health` |
| `GET` | `/api/dataagent/metrics/v2/metrics` |
| `GET` | `/api/dataagent/metrics/v2/metrics/{id}/context` |
| `GET` | `/api/dataagent/metrics/v2/metrics/{id}/terms` |
| `POST` | `/api/dataagent/metrics/v2/metrics/{id}/terms` |
| `GET` | `/api/dataagent/metrics/v2/metrics/{id}` |
| `POST` | `/api/dataagent/metrics/v2/metrics/{id}/(update|revisions|delete)` |
| `POST` | `/api/dataagent/metrics/v2/metrics` |
| `GET` | `/api/dataagent/metrics/v2/releases` |
| `POST` | `/api/dataagent/metrics/v2/releases/publish` |
| `POST` | `/api/dataagent/metrics/v2/ossie/import` |
| `POST` | `/api/dataagent/metrics/v2/concept-map/{id}/confirm` |
| `POST` | `/api/dataagent/metrics/v2/query` |
| `POST` | `/api/dataagent/metrics/v2/query-log/{id}/feedback` |
| `GET` | `/api/dataagent/metrics/v2/query-log` |
| `GET` | `/api/dataagent/glossary/terms` |
| `GET` | `/api/dataagent/glossary/terms/{id}` |
| `POST` | `/api/dataagent/glossary/terms/import` |
| `POST` | `/api/dataagent/glossary/terms/{id}/(update|delete)` |
| `POST` | `/api/dataagent/glossary/terms` |
| `POST` | `/api/dataagent/glossary/reindex` |
| `GET` | `/api/dataagent/knowledge/assets` |
| `GET` | `/api/dataagent/knowledge/documents` |
| `GET` | `/api/dataagent/knowledge/retired/sources` |
| `POST` | `/api/dataagent/knowledge/retired/purge` |
| `GET` | `/api/dataagent/knowledge/extraction-config` |
| `POST` | `/api/dataagent/knowledge/extraction-config` |
| `DELETE` | `/api/dataagent/knowledge/extraction-config` |
| `POST` | `/api/dataagent/knowledge/documents/upload` |
| `POST` | `/api/dataagent/knowledge/documents/extract` |
| `POST` | `/api/dataagent/knowledge/documents/{id}/candidates/extract` |
| `DELETE` | `/api/dataagent/knowledge/documents/{id}` |
| `POST` | `/api/dataagent/knowledge/assets/{id}/clone-candidate` |
| `POST` | `/api/dataagent/knowledge/assets/{id}/(update|transition)` |
| `POST` | `/api/dataagent/knowledge/assets` |
| `GET` | `/api/dataagent/knowledge/schema` |
| `GET` | `/api/dataagent/analysis/sessions` |
| `GET` | `/api/dataagent/analysis/sessions/{id}` |
| `GET` | `/api/dataagent/semantic/browse` |
| `GET` | `/api/dataagent/semantic/runs` |
| `POST` | `/api/dataagent/semantic/runs` |
| `POST` | `/api/dataagent/workspaces` |
| `POST` | `/api/dataagent/workspaces/{id}/update` |
| `POST` | `/api/dataagent/workspaces/{id}/delete` |

按模块分布：knowledge 16、dashboard 16、metrics 15、datasource 13、orchestration 10、glossary 6、inspection 10、databases 4、semantic 3、workspaces 3、lineage 2、analysis 2。

---

## 7. 当前状态（2026-12-14 17:14）

- :8399 独立服务在跑（最新代码），`/preview.html`、`/api/workspace/current` 200。
- 插件 ZIP 已生成并核验（3 文件、`domain=agentserver`、3 槽位）。
- `verify-contract.mjs` 25 PASS / 0 FAIL；`verify-backend-mode.py` 代理模式 2/2；真实 Edge 4/4 页面渲染。
- 宿主栈 19000/19001/18092/5173 未监听，`.venv/Lib/site-packages` 仅 4 项，`extensions.v2.install` 从未执行。卡点为 `uv sync` 构建阶段（沙箱写入保护 + `pillow` 缓存锁），非本侧代码问题。
- `verify-installed-plugin.mjs` 本机基线 3 PASS / 5 FAIL / 2 SKIP，能正确区分"未安装"状态。
- 两个目录在 git 中仍为 `??`，未 commit、未 push。
