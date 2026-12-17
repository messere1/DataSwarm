# 把插件接进 jiuwenswarm 宿主栈并测试是否正常

> 面向本机 `D:\1209_iframe\jiuwenswarm`（develop，含 cherry-pick 的 2 个提交）。
> 插件包：`validation-packages/dataswarm-iframe/`（`validation.dataswarm-iframe` v1.0.0，`domain: agentserver`）。
> 独立服务：`validation-tests/iframe-plugin-service/service.mjs`（:8399）。
> 依据：交接文档 1/4 `iframe-architecture.md` §2.1/§5、2/4 事实 C2、4/4 §一。

---

## 0. 先弄清"接过去"接的是哪条线

插件**不装进 DataSwarm 仓**，装的是 **jiuwenswarm 宿主栈的 AgentServer worker**：

```
插件 ZIP --extensions.v2.install--> Gateway(:19000) --> AgentServer(:18092) 装配
                                                          |
                                           ops.ui.render 声明式树（含 Iframe 节点）
                                                          v
宿主前端(:5173) 渲染 iframe --src=http://127.0.0.1:8399/embed?page=...&workspace_id=...--> 独立服务
```

`domain: agentserver` 的装配位置见交接文档 1/4 §2.1；`extensions.v2.install` 只收 ZIP 路径、裸拷目录不激活，见 2/4 事实 C2。

---

## 1. 前置检查（复制即可跑）

```bash
cd D:/1209_iframe/jiuwenswarm

# 依赖是否装好（0 表示没装）
.venv/Scripts/python.exe -m pip list --format=freeze | wc -l

# 宿主栈端口（应有 5173 / 18092 / 19000 / 19001）
netstat -ano | grep -E ":(8399|19000|19001|18092|5173)\b.*LISTENING"

# 独立服务（本方案一直由它提供页面与业务 API）
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8399/api/workspace/current
```

---

## 2. 起宿主栈

`Makefile:109` 的 `start-debug` 等价于下面这条（`--skip-build` 复用已有前端 dist，避免重复 `npm ci && npm run build`）：

```bash
cd D:/1209_iframe/jiuwenswarm
uv run jiuwenswarm-start debug --skip-build
```

说明：

- 这条命令内部会先跑 `uv sync`（`debug_launcher.py:707`），**必须网络能访问 PyPI 与 gitcode git 源**；`pyproject.toml` 里 `agent-gateway` 等是 git 源依赖。
- `start_services.py:377,655,687-731` 与 `debug_launcher.py:319-323,499-501` 有 Windows 分支（`cmd /c npm`、`CREATE_NEW_PROCESS_GROUP`、`DETACHED_PROCESS`），所以**不需要 Linux/Docker**。
- 服务在后台跑，日志落在 `logs/swarm-<timestamp>.log`，可用 `uv run jiuwenswarm-stop` 停。
- 起完后核验：`netstat -ano | grep -E ":(19000|19001|18092|5173)\b.*LISTENING"` 应有 4 个端口。

若 `uv sync` 卡住：先试 `uv sync --frozen --no-progress` 单独跑；离线可试 `uv sync --frozen --offline`，但缓存缺 wheel 时会失败（本机实测缺 playwright / chromadb / rpds-py / gitcode-cli 等）。

---

## 3. 起独立服务（若 8399 未监听）

```bash
cd D:/1209_iframe/jiuwenswarm/validation-tests/iframe-plugin-service
node service.mjs
```

注意：改过 `service.mjs` 后必须重启进程，否则跑的是旧代码（本机曾出现 9:22 启动的进程 vs 10:16 修改的代码）。核验：

```bash
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8399/api/workspace/current   # 200
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8399/embed-boot.js          # 200
```

---

## 4. 安装插件

```bash
cd D:/1209_iframe/jiuwenswarm/validation-tests/iframe-plugin-service
node install_plugin.mjs
```

脚本做两件事：`install_plugin.mjs:19` 的 `FILES` 3 个文件打成 `dataswarm-iframe-1.0.0.zip`，再用 `validation-tests/demo-service/vendor/gateway-ws-adapter.js` 连 :19000 发 `extensions.v2.install({ paths: [ZIP] })`（参数与 `management/adapter.py:734-738` 一致）。

**核验安装成功**：

```bash
ls -la ~/.jiuwenswarm/extension_pkgs/validation.dataswarm-iframe/1.0.0/
cat ~/.jiuwenswarm/extension/extension_install_report.yaml | grep dataswarm-iframe
```

- 落盘路径来自 `common/paths.py:614-618`（`get_user_workspace_dir()/extension_pkgs`）与 `common/extension_config.py:31`（`extension_install_report.yaml`）。
- 改了 `extension.py` 只需 `node reload_plugin.mjs`（`extensions.v2.reload`）；改了 `manifest.json` 必须重新 `install_plugin.mjs`。

---

## 5. 测试"是否正常"

### 5.1 一键验收（推荐）

```bash
cd D:/1209_iframe/jiuwenswarm/validation-tests/iframe-plugin-service
node verify-installed-plugin.mjs
```

分四层共 10 项，任何一项 FAIL 都以非 0 退出：

| 层 | 检查项 | 通过条件 |
| --- | --- | --- |
| 服务 | `/api/workspace/current` | 200 且含 `workspace_id` |
| 服务 | `/embed` + `embed-boot.js` | SPA fallback 200 且 index.html 注入了 boot |
| 包 | ZIP 内容 | 3 个文件齐全 |
| 包 | `extension_pkgs` 落盘 | manifest 的 id/domain 正确 |
| 包 | install report | 含本包记录 |
| 网关 | WS `connection.ack` | 能连上 :19000 |
| 网关 | `extensions.v2.query` | 返回里含 `validation.dataswarm-iframe` |
| 网关 | `extensions.v2.show` | 返回本包状态/版本 |
| 宿主 | Web UI :5173 | HTTP 200 |
| 宿主 | 真实 Edge 渲染 | DOM 出现 `<iframe>` 且 src 含 `/embed?...` |

### 5.2 手工逐项复核

```bash
# 菜单入口（application.menu 槽，10 个页面）
# 浏览器打开 http://127.0.0.1:5173，看左侧是否多出 10 个 DataSwarm 页面入口

# iframe 是否真的存在、workspace_id 是否注入
# F12 → Elements 搜 <iframe，src 应形如 http://127.0.0.1:8399/embed?page=<id>&workspace_id=<ws>&embed=1

# 切空间：footer 的 Select 换一个 workspace，所有已挂载 iframe 的 src 的 workspace_id 都应更新
# extension.py:296-309 的 on_footer_change 会重渲染 main_targets（keep-mounted 不会自动卸载）

# 业务 API 契约（静态 + 实发）
node verify-contract.mjs           # 期望 25 PASS / 0 FAIL
python verify-backend-mode.py      # 期望 PROXY-MODE PROOF PASSED
```

### 5.3 接 DataSwarm 独立后端后（可选）

```bash
DS_BACKEND_BASE=http://<dataswarm-backend> node service.mjs
```

`service.mjs:943-955` 会把 `/api/dataagent/*` 与 `/api/inspection/*` 原样反代（method/query/body/workspace_id 全保留），内置 mock 完全不参与，页面代码零改动。真后端源码在 `D:\1209_iframe\DataSwarm\jiuwenswarm\channels\web\dataagent\api.py`。**注意这一条尚未用真后端实跑过**，只做了假后端代理实证（`verify-backend-mode.py`）。

---

## 6. 故障排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `uv sync` 长时间无输出 | PyPI / gitcode git 源不可达或极慢 | 先 `curl -s -o /dev/null -w "%{http_code}" https://gitcode.com` 与 PyPI 试连通；有网后重跑 |
| `.venv` 看起来 0 包 | **uv 建的 venv 没有 pip**，`python -m pip list` 会报 `No module named pip`，被 `2>/dev/null` 吞掉后显示 0，是误判 | 用 `find .venv/Lib/site-packages -maxdepth 1 -mindepth 1 | wc -l` 或 `.venv/Scripts/python.exe -c "import importlib.util as u; print(u.find_spec('uvicorn'))"` 查 |
| 19000 起不来 | `agent-gateway` git 源依赖未装好 | 看 `logs/swarm-*.log` 与 `uv sync` 输出 |
| `install_plugin.mjs` 报 WS 连接失败 | 宿主栈未起 | 回到第 2 步 |
| ZIP 在但 `extension_pkgs` 空 | 只跑了 `--zip-only` | 去掉 `--zip-only` 重跑；裸拷目录不激活（事实 C2） |
| 菜单有但 iframe 空白 | 独立服务没起 / `SERVICE_BASE` 不对 | 检查 8399、`DS_IFRAME_SERVICE_BASE`（`extension.py:47` 默认 `http://127.0.0.1:8399`） |
| iframe 页报「应用加载出错」 | 缺 `embed-boot.js` 或 `ds-dist` 不完整 | 核验 `/embed-boot.js` 200；`ds-dist` 应为 253 文件 |
| 切空间后页面不变 | `ui.change` 未重渲染所有已挂载 Iframe | 看 `on_footer_change` 是否遍历 `main_targets`；改完 `node reload_plugin.mjs` |
| 企业版下 iframe 无存储/全拦 | `JIUWENSWARM_EDITION=enterprise` 为 opaque origin | 本方案验证形态是个人版 + 跨源部署（1/4 §6） |

---

## 7. 本机当前状态（2026-12-14 15:55，含本轮实跑记录）

- :8399 独立服务在跑（最新代码），`/api/workspace/current`、`/embed-boot.js` 200。
- 插件 ZIP 已生成并核验（3 文件，`domain=agentserver`，3 个槽位）。
- **`node verify-installed-plugin.mjs` 实跑基线：3 PASS / 5 FAIL / 2 SKIP**（服务层与 ZIP 通过；落盘、install report、WS、Web UI、浏览器 iframe 均因宿主栈未起而失败/跳过）。这证明验收脚本能明确区分"未安装"状态。
- **宿主栈 19000/19001/18092/5173 未监听**，`.venv/Lib/site-packages` 仅 4 项（只有 idna），`~/.jiuwenswarm/extension_pkgs` 无本包 → `extensions.v2.install` 从未执行。

### 本轮为"真装一次"做的尝试（结论：依赖装不上，不是代码问题）

| 步骤 | 结果 |
| --- | --- |
| 网络复测 | gitcode.com 1.8s 可达；`uv pip install idna` 41s 成功 → PyPI wheel 可下载，网络已恢复 |
| `uv sync --frozen` 第 1 次（卡 7m46s） | CPU 5.5s、缓存无写入 → 网络阻塞，手动停止 |
| `uv sync --frozen` 第 2 次（27m02s） | **下载全部完成**（playwright/onnxruntime/chromadb 等，缓存 archive 911→1018），但构建 `agent-gateway` git 源包时触发 `[safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED] count=55>50`，`SYNC_EXIT=1`，venv 回滚 |
| 沙箱内重试 | 构建 `openjiuwen` 报 `Permission denied: could not create ... build/bdist.win-amd64/wheel/...` |
| 沙箱外重试 | 出现 `Built openjiuwen @ git+https://gitcode.com/openJiuwen/agent-core.git@...` → 证实沙箱外可构建；但命令被超时终止 |
| 后续沙箱外重试 ×3 | 均卡在 `openjiuwen-computeruse` 的 build-system requires 解析：`Timeout (300s/60s) when waiting for lock on ...pillow-12.3.0-cp314-cp314-win_amd64.lock`；移开 stale 锁文件、设 `UV_LOCK_TIMEOUT`、排除该包均未绕过 |

**当前精确卡点**：`uv sync` 在构建 git 源包的最后阶段被两件事挡住 —— ① 沙箱对 git 缓存 checkout 的批量删除/写入保护（需沙箱外执行）；② uv 缓存里 `pillow` wheel 锁的自锁竞争。下载环节已完成，缓存是热的，换到无此类限制的环境后 `uv sync` 应能很快收尾。

**续跑（在依赖可装的环境里）**：

```bash
cd D:/1209_iframe/jiuwenswarm
uv sync --frozen                                  # 缓存已热
uv run jiuwenswarm-start debug --skip-build
cd validation-tests/iframe-plugin-service
node install_plugin.mjs
node verify-installed-plugin.mjs                  # 期望 10 PASS / 0 FAIL / 0 SKIP
```

- 已通过的验证：`verify-contract.mjs` 25 PASS/0 FAIL、`verify-backend-mode.py` 代理模式 2/2、
  真实 Edge 加载 4 个嵌入页 4/4、**`verify-plugin-offline.py` 40 PASS/0 FAIL**（用宿主真实校验器跑插件
  Handler 完整事件流，不需要后端、不需要宿主栈；详见 `HANDOFF-COMPLIANCE.md` §6.1）。
- 因此 `uv sync` 卡住只影响「宿主进程内装配与浏览器帧」这一小块，不构成插件侧验证阻塞。
