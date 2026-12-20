# Git Submodule 协同交付指南

`cli status` 提示已开启子模块协同时按此执行（接入配置与 CI 见 [setup.zh.md](setup.zh.md)）。

- **分支与上游基线**：`cli change handoff` 初始化受管子模块（跳过 `ignore`）、创建本地 `change/<id>` 分支并安装 `pre-push` 护栏；未改动子模块无需建远端分支或提 PR。父 Change 或专属 Topic 分支下，首次提子模块 PR（目标 `change/<parent>` / `topic/<id>`）前先跑 `cli change handoff --ensure-submodule-base <path>`。
- **PR 登记**：须**先**开并登记主仓 Draft PR（`cli change register-pr --url <main-pr>`），再登记改动子模块 Draft PR（`--submodule <path>`；Topic 批次 PR 用 `cli topic register-pr --submodule`），并在主/子仓 PR 描述中互相附链接。
- **归档与合入顺序**（主仓 PR 先开后合）：`cli change archive` 校验改动子模块、放行已提前 `MERGED` 且 gitlink 对齐/包含 `mergeCommit` 的子模块 PR，并将主仓与其余 `OPEN` 子模块 PR 转为 Ready。归档后按序操作（机械刷 gitlink 无需解归档）：
  1. 先合入全部已登记子模块 PR；
  2. 在 `change/<id>` 工作区执行 `cli change sync-submodules --push` 刷齐 `mergeCommit`；
  3. 再合入主仓 PR。
- **解归档与清理**：`cli change stage --to execute|discuss` 遇任一子模块 PR 已 `MERGED` 时硬阻断（刷齐合入后另开 Change，或在子模块 revert 后重提）；均未合入时联动将主仓与 `OPEN` 子模块 PR 退回 Draft。`cli status` 翻为 `merged` 后，经用户确认再一并清理 worktree 与子模块 `change/<id>` 分支。
