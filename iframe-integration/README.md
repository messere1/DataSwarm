# DataSwarm iframe 集成（跑通形态的增量交付）

本目录是**宿主之上的 iframe 集成层**，从已跑通的集成环境中提取，**只含 iframe 这一块的改动**。

> **不含基座升级**：宿主仓的 `jiuwenswarm/` 框架源码、`dataswarm/` 后端、
> `app_web.py`、前端 `App.tsx` / `Iframe.tsx` 等业务源码一律未改、也未复制进本目录。
> 核验依据：宿主仓 `git status` 只有 `?? integration/`，基座源码回到拉取时原样。
> 唯一触及已有产物的是宿主 `frontend/dist/index.html` 增加**一行**
> `<script src="http://127.0.0.1:8399/host-bridge.js"></script>`，
> 由 `host/install-host-bridge.mjs` 安装并自动备份 `index.html.pre-host-bridge`，
> 不改动任何业务源码；`uninstall` 可一键还原。

## 最终口径（2026-12-15 确认）

- 点 **宿主原生侧栏菜单**（数据资产 / 数据接入 / 指标语义 / 业务术语 / 业务知识）→
  主区直接出 iframe 业务页，**不在侧栏下面新增重复菜单**，全站只有一套宿主原生侧栏。
- iframe 内是「纯业务页面」：DataSwarm 自带 icon rail / logo / 连接态 toast 全部隐藏，
  业务内容区铺满 iframe。
- 弃用界面**不提供**：语义浏览器、数仓治理、BI 看板、分析追踪、数据开发。
- 任务、技能、逆向工程、知识、设置等不属于 DataSwarm 的页面保持宿主原生，不 iframe 化。

## 目录结构

| 路径 | 内容 |
|---|---|
| `plugin/` | 系统插件包：`manifest.json`、`dataswarm_iframe/extension.py`（`PAGES` 已收口为 5 页）、可安装 ZIP |
| `service/` | `:8399` 插件独立服务 `service.mjs` + `ds-dist/`（develop-refactor 前端构建产物）+ `adapter/gateway-ws-adapter.js`（插件安装用）+ 服务侧安装/验证脚本与文档 |
| `service/ds-dist/embed-boot.js` | iframe 内运行时引导：页面直达、补 `workspace_id`、隐藏内壳/侧栏/toast、剪贴板兜底 |
| `service/ds-dist/host-bridge.js` | 宿主侧最小接线：隐藏插件注入的重复菜单、转发宿主原生点击到插件实例、隐藏官方 iframe 控件条 |
| `host/` | `install-plugin.mjs`、`install-host-bridge.mjs`、收口验证脚本与证据截图 |
| `host/INTEGRATION-LOG.md` | 完整集成 / 排查记录（含各轮验证与问题定位） |

`service/ds-dist/` 是 develop-refactor 前端 `npm ci && npm run build` 的产物，**仅多两个脚本**
（`embed-boot.js`、`host-bridge.js`）与 `index.html` 的一行 `<script src="/embed-boot.js">` 注入；
其余文件为原构建产物，未修改。

## 运行链路

```
宿主原生侧栏点击
  -> host-bridge.js 捕获并 preventDefault，转发给隐藏的插件菜单实例
  -> 系统插件 ui.render / application.menu.main
  -> 宿主官方 Iframe.tsx 渲染 iframe
  -> src = http://127.0.0.1:8399/embed?page=<id>&workspace_id=default-ws&embed=1
  -> ds-dist/index.html + embed-boot.js（纯业务页）
  -> 业务 API：前端 bundle 的 fl() 直连 :30003 真后端（CORS 已允许），
     :8399 的 DS_BACKEND_BASE 反代为兜底；embed-boot 补齐 workspace_id
```

`:8399` 负责静态 dist、`/api/web-config`、workspace 映射 API 与 `/api/dataagent/*` 反代；
真后端是 `dataswarm-start.exe app` 拉起的 :30003 知识引擎。前端 bundle 自带 `30003`
常量（`VITE_DATASWARM_ENGINE_URL` 可覆盖），所以业务数据有「直连真后端」与「:8399 反代」
两条都通的链路。

## 启动（真实命令）

前提（交付目录**不含**这些基座，需已启动 DataSwarm 服务栈）：

- DataSwarm 启动命令 `dataswarm-start.exe app`（提供 :30003 知识引擎与 :30000 网关 web 槽位）
  与宿主命令 `app_web` 在 PATH 中可用；
- Node.js 18+（`service/service.mjs` 与两个安装脚本只用 Node 内置模块，无需 npm install）。

约定 `<REPO>` = 本仓根目录，`<DATASWARM>` = DataSwarm 基座根目录。

```bash
# 1) 起 DataSwarm 服务栈：:30003 知识引擎 + :30000 网关（步骤 4 安装插件要连它）
CODEBUDDY_SAFE_DELETE_BULK_THRESHOLD=100000 JIUWENSWARM_RUNTIME_WORKSPACE_READY=1 dataswarm-start.exe app

# 2) 插件独立服务 :8399（在 <REPO>/iframe-integration/service/ 下）
DS_BACKEND_BASE="http://127.0.0.1:30003" DS_IFRAME_PORT=8399 node service.mjs

# 3) 起 DataSwarm 宿主 :30002
DATASWARM_ENGINE_URL=http://127.0.0.1:30003 JIUWENSWARM_RUNTIME_WORKSPACE_READY=1 \
  app_web --port 30002 --dist "<DATASWARM>/jiuwenswarm/channels/web/frontend/dist"

# 4) 安装插件（在 <REPO>/iframe-integration/host/ 下，需 :30000 网关在线）
GATEWAY_BASE=http://127.0.0.1:30000 node install-plugin.mjs

# 5) 安装宿主接线（同一目录，显式给出宿主 index.html 路径）
node install-host-bridge.mjs install "<DATASWARM>/jiuwenswarm/channels/web/frontend/dist/index.html"
```

然后打开 `http://127.0.0.1:30002`，点宿主原生侧栏的 5 个数据菜单即出 iframe。

要点：

- 步骤 4 用随交付的 `service/adapter/gateway-ws-adapter.js`，从 `plugin/` 读源码打包 ZIP 到临时目录，
  经 `extensions.v2.install` 安装；`GATEWAY_BASE` 可覆盖网关地址，`--zip-only` 只打包不安装。
- 步骤 5 只往宿主 `dist/index.html` 加一行
  `<script src="http://127.0.0.1:8399/host-bridge.js"></script>`，自动备份 `.pre-host-bridge`，
  `uninstall` 可还原；脚本本体由 :8399 托管，宿主无需重启
  （`app_web.py` 每次请求 index.html 都重新 read_text）。
  若 :8399 改端口，把 `DS_IFRAME_PORT` 同时传给服务与安装脚本，并用 `DS_IFRAME_HOST` 改主机名。
- `app_web` 必须带 `JIUWENSWARM_RUNTIME_WORKSPACE_READY=1`（否则 :30002 LISTENING 但请求无响应）。
- 插件生成的 iframe 地址由插件侧 `DS_IFRAME_SERVICE_BASE` 决定（默认 `http://127.0.0.1:8399`），
  与 :8399 端口保持一致即可。
- 所有路径通过相对目录或上述环境变量解析，**无开发机绝对路径硬编码**。

## 验证结果（收口复核 2026-12-16）

| 脚本 | 结果 |
|---|---|
| `host/verify-single-5pages.mjs` | **25 PASS / 0 FAIL** — 5 页无内侧栏 / 无 logo / 无 toast / 业务区铺满 / 真实渲染 |
| `host/verify-native-nav.py` | **63 PASS / 0 FAIL** — 仅一套宿主原生侧栏，点 5 项各出 1 个 iframe |
| `host/verify-copy-fix.py` | **PASS** — 复制兜底生效，toast「✓ 已复制」 |
| `host/verify-hidden-controls.py` | **PASS** — 控件条不可见，`shell == content` |
| `host/verify-functional-calls.py` | **30 PASS / 0 FAIL** — 每页 API 全部 200、落 :8399/:30003、需 workspace 的接口全带 `workspace_id`、真数据非 mock |

`verify-functional-calls.py` 的依赖：Playwright、Edge headless、
:30002 / :30003 / :8399 在线、CDP :9334（仅 `verify-single-5pages.mjs` 需要）。

## 已知外部环境问题（与 iframe 层无关）

- **PDF 上传 422 `document_parse_limit`**：:30003 后端 `pdf_bounded_parser` 子进程链路问题，
  TXT / MD / HTML / DOCX 实测 201 正常。
- **抽取失败 / 延迟大**：后端 `models.defaults` 指向外部 LLM 网关
  `http://113.46.219.251:8080/`，该地址当前不可达，失败批次为 `APIConnectionError`；
  网关可达时抽取本就是分钟级后台任务。

这两项属后端配置，按口径未修改。

## 说明

`host/INTEGRATION-LOG.md`、`service/*.md` 等历史文档里出现的 `D:/1209_iframe/...` 是开发机
绝对路径记录，不影响启动；启动链路（`service/service.mjs`、两个 `host/install-*.mjs`、
`plugin/dataswarm_iframe/extension.py`、`ds-dist/host-bridge.js` / `embed-boot.js`）与
README 验证表里列出的 5 个收口脚本均已去掉路径硬编码，截图输出到脚本所在目录。
运行态数据 `iframe-db.json`、临时诊断文件、历史「两套侧栏 / 1:1」截图未纳入本交付。
`install-plugin.mjs` 的 ZIP 采用固定时间戳（可复现打包），重复执行时若同版本已安装会跳过而非报错。
