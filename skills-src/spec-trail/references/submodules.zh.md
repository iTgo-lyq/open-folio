# Git Submodule 协同交付指南

当 `.spectrail/workflow.json` 开启 `submodules.enabled: true` 时读取本参考（未开启的仓库零影响）。

## 1. 配置与受管范围

- `.spectrail/workflow.json`：
  ```json
  "submodules": {
    "enabled": true,
    "ignore": ["third_party/restricted-creds"],
    "branches": { "packages/special": "main" }
  }
  ```
- `ignore` 同时从受管 PR 门禁与 `workspace-guard` 未暂存脏状态检查中排除受限凭证或非交付子模块（暂存区 gitlink 变更仍会拦截）。
- 子模块目标分支与主 Change 递归目标保持 1:1 一致（`change/<parent>` / `topic/<id>`）；主目标为 `integrationBranch` 时按 `workflow.submodules.branches[path] ?? .gitmodules branch ?? workflow.integrationBranch` 解析。

## 2. 移交、分支护栏与 PR 登记

- **`cli change handoff`**：按白名单仅初始化受管子模块（跳过 `ignore`，主工作区存在 `.git/modules/<name>` 时用 `--reference` 复用本地对象），主仓空分支快进后对齐干净无独有提交的子模块，创建**本地** `change/<id>` 分支（不预推远端），并安装动态定位宿主仓的共享 `pre-push` 护栏（禁止无 `[skip-spectrail]` 直推子模块集成分支/发版分支，禁止在 Change/Topic worktree 推送异名 `change/*`/`topic/*` 分支）。
- **改动判定**：通过三点 diff（`origin/<targetBranch>...HEAD`）精准判定本 Change 改动的受管子模块，天然排除回合目标分支带入的其他更新；未改动的子模块不要求建远端分支或提 PR。
- **上游分支懒创建**：子 Change 或 Topic 专属分支下首次改动某子模块时，运行 `cli change handoff --ensure-submodule-base <path>`，以主仓 `origin/<targetBranch>` 固定住的 gitlink SHA 为基线原子建出子模块远端目标分支。
- **PR 登记**：须先登记主仓 PR（保证主仓 PR 最先开启、最后合入），再使用 `cli change register-pr --submodule <path> --url <url>`（或 `cli topic register-pr --submodule <path> --url <url>`），自动跨 HTTPS/SSH/SCP/相对 URL 校验所属仓库并防止将子模块 PR 误登为主仓 PR；建议在主/子仓 PR 描述中互相附链接方便审阅。

## 3. 归档、合入顺序与解归档

- **`accept` 与 `archive`**：改动受管子模块须干净、位于同名 `change/<id>` 分支、已推送、与主仓 gitlink 一致并登记 `submodulePrs`（源/目标分支匹配）。已提前 `MERGED` 的子模块 PR 在主仓 gitlink 对齐或包含其 `mergeCommit` 时允许放行并跳过 Ready 切换（否则先手动更新 gitlink 并提交推送）。归档发布文档仓后联动将全部 `OPEN` 子模块 PR 与主仓 PR 转为 Ready。
- **归档后合入顺序**（机械刷新 gitlink 无需解归档）：
  1. 先合入全部已登记子模块 PR；
  2. 在 `change/<id>` 工作区运行 `cli change sync-submodules --push`，精准将已登记子模块 gitlink 刷至对应 PR 的 `mergeCommit`（校验防回退不低于 `origin/<targetBranch>`）；
  3. 再合入主仓 PR。仅当主仓 PR 与全部已登记子模块 PR 均为 `MERGED` 时，`cli status` 才自动翻为 `merged` 并提示清理（经用户确认后一并检查子模块 `change/<id>` 分支）。
- **解归档（`cli change stage --to execute|discuss`）**：任一子模块 PR 已 `MERGED` 时硬阻断（可刷新 gitlink 合入后另开 Change，或在子模块 revert 后重提 PR）；均未合入时先将主仓与全部 `OPEN` 子模块 PR 退回 Draft 再移回 `changes/<id>/`。
- **平台保护**：本地 hook 仅防误操作，子模块集成分支仍须在托管平台开启保护分支禁直推。
