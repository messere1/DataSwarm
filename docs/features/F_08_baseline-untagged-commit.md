# 基线可锁定未打 tag 的上游提交

## 元信息

| 项 | 值 |
|---|---|
| 日期 | 2026-12-15 |
| 范围 | `scripts/dataswarm/fork/_fork_lib.py`、`scripts/dataswarm/fork/tests/test_fork_tools.py`、`docs/specs/S_15`、`scripts/dataswarm/AGENTS.md` |
| 测试基线 | `scripts/dataswarm/fork/tests` 51 项通过；真实基座仓按 commit 取未打 tag 的提交通过 |
| Refs | — |

## 背景

基座跟进上游开发分支时，需要的提交不一定有 tag。`baseline.json` 记录了精确 commit，构建入口
`assemble_build.py` 按 commit 取基座；开发恢复、归档、校验和基线升级经 `ensure_baseline_tag`
按 `ref` 取 tag，基座仓没有这个 tag 时无法继续。

## 决策

- `ensure_baseline_tag` 先按 `ref` 取基座仓的 tag。基座仓没有这个 tag、且所取名称就是 `baseline.json`
  的 `ref` 时，按 `baseline.json` 锁定的 commit 浅取该提交，并在本地建同名 tag。
- 调用方继续按名称解析基线，并保留“tag 解引用结果必须等于锁定 commit”的检查。基座仓有同名 tag 时以它为准，
  指向其他提交即拒绝。
- 未打 tag 的基线，`ref` 选用不与本仓分支重名的名称，例如 `develop-<commit 前 9 位>`，表明提交所在的上游分支。
- 归档 trailer 保持不变：`Baseline-Tag` 记录 `ref` 名称，`Baseline-Commit` 记录锁定 commit。校验时本地没有该 tag，
  按锁定 commit 补齐。
- `sync_baseline.py` 的新基线参数仍是 tag。基座跟进未打 tag 的提交时，在独立工作树完成子树合并，
  再通过普通 MR 更新 `baseline.json`。

## 拒绝的方案

- **所有脚本改为直接使用 commit**：要改恢复、归档、校验、升级四处入口和 trailer 语义；按名称解析加锁定 commit
  校验已能保证取到的基线一致。
- **要求基座仓先打 tag**：基座跟进节奏受上游发布节奏约束。
- **`baseline.json` 保持已有 tag、把上游新改动放进 patch**：patch 混入大量上游代码，评审无法区分产品对基座的改动，
  体积也可能超过托管平台的单文件限制。

## 验证

- 基座仓只有未打 tag、且不在分支末端的提交时，归档、推送与校验通过，本地生成指向锁定 commit 的 tag；
  删除本地 tag 后，校验按锁定 commit 补齐。
- 基座仓有同名但指向其他提交的 tag 时，归档拒绝。
- 基座仓没有该 tag、`baseline.json` 也没有为它锁定 commit 时，明确报错。
- 去掉 `ensure_baseline_tag` 的改动后，按 commit 取基线的用例失败。
- 真实基座仓：`baseline.json` 锁定 jiuwenswarm develop 分支上未打 tag 的提交，基座仓没有同名 tag，按 commit 浅取成功，本地 tag 指向锁定 commit，取到的树含 `jiuwenswarm/` 与 `jiuwenbox/`。
