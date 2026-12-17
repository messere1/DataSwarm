# iframe 集成契约

## 元信息

| 项 | 值 |
|---|---|
| 类型 | spec |
| 关联模块 | `iframe-integration/plugin`、`iframe-integration/service`、宿主 `dist/index.html` 接线 |
| 最近一次修订日期 | 2026-12-16 |
| 关联 feature | F_08_iframe-integration.md |

## 范围 / 边界

本规约管：iframe 页面与宿主之间的参数、导航、布局、工作空间、API 与安装接线契约。

本规约不管：宿主基座内部实现（由 patch 归档）、知识引擎业务接口语义（S08 等）、
前端分析工作台内部状态（S14）、构建归档流程（S15）。

## 不变量

1. **侧栏唯一**：主界面只有宿主原生一套侧栏与导航；iframe 内 `app-shell` rail、
   `session-sidebar-rail`、`app-connection-toast` 与官方 iframe 控件条均不显示，业务区铺满。
2. **src 参数契约**：iframe 地址为 `<SERVICE_BASE>/embed?page=<page>&workspace_id=<ws>&embed=1`；
   `page` 决定直达路由，`workspace_id` 由插件显式写入，不依赖隐式会话推导。
3. **页面映射固定**：`data-management` → `/data-management`，`data-source` → `/data-source`，
   `metrics-v2` → `/dataagent/metrics-v2`，`glossary` → `/dataagent/glossary`，
   `business-knowledge` → `/dataagent/knowledge`；共 5 页，不动态扩展。
4. **原生导航转发**：`host-bridge.js` 在捕获阶段拦截宿主原生 5 个数据菜单点击并
   `preventDefault`，转发到隐藏的插件菜单实例触发 `application.menu.main` iframe；
   插件自身注入的菜单按钮不显示，但触发锚点保留。
5. **非数据页不拦截**：任务、技能、逆向工程、知识、设置等原生入口不产生 iframe。
6. **工作空间显式化**：iframe 内同源 `/api/` 请求统一补 `workspace_id`；
   需要工作空间的业务接口必须携带该参数；全局元数据接口不带属于后端契约。
7. **API 链路**：`/api/dataagent/*` 由前端 bundle 改写直连知识引擎（CORS 允许）；
   `:8399` 静态托管 `ds-dist/`、`/api/web-config`、workspace 映射，
   并在 `DS_BACKEND_BASE` 下保留原样反代兜底；两条链路都不得返回内置 mock 种子。
8. **剪贴板兜底**：宿主 sandbox 不授予 `allow-clipboard-write`；复制操作在
   `clipboard.writeText` 失败时必须回落 `document.execCommand('copy')`，不得直接判失败。
9. **宿主改动可逆**：宿主侧唯一改动为 `index.html` 的一行 `host-bridge.js` 脚本，
   由 `install-host-bridge.mjs` 安装并生成备份，`uninstall` 可完整还原；不改任何业务源码。
10. **安装自包含**：安装脚本不依赖绝对路径，宿主 index 用显式参数或 `DS_DIST_INDEX`，
    端口可配；网关 WS 适配器随交付提供；ZIP 时间戳固定可复现、同版本重复安装跳过。
11. **交付边界**：本次内容全部为新增文件，不含基座源码、dist 快照或
    `dataswarm/patch/dataswarm.patch` 变更；基座升级另走 patch 归档 MR 并声明合入顺序。
12. **运行前置**：需已启动 DataSwarm 服务栈（`:30003`、`:30000`）、`:30002` 宿主与 Node 18+，
    单独检出本仓不起服务。
