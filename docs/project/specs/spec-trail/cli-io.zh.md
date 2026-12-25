# SpecTrail CLI 输入输出设计

文中 `cli` 均指 `node .agents/skills/spec-trail/cli.mjs`（当前处于设计阶段，尚未实现）。
所有命令默认输出紧凑中文纯文本（加 `--json` 输出单个 JSON 对象），错误诊断输出到 stderr；所有输出路径统一使用相对路径（如 `.spectrail/docs/...`、`../project-worktrees/...`）。
所有命令均以当前工作目录（`cwd`）所在 Git 仓库工作区为操作目标。
退出码：`0` 成功，`1` 参数错误、前置校验失败、同步冲突或网络/权限异常，`2` 主动作完成但有清理遗留。
顶层、各命令组与全部 31 个子命令的 `--help` 文案见 [cli-help.zh.md](./cli-help.zh.md)。

- `cli change sync-submodules [--id <id>] [--push]`：启用 `submodules.enabled` 且处于 `archived`（待合入）状态时，校验主/子工作区干净、主 PR 为 `OPEN`、全部已登记子模块 PR 均为 `MERGED` 且 `mergeCommit` 在子模块 `origin/<subTargetBranch>` 可达，校验防回退（`origin/<mainTargetBranch>` gitlink 为 `mergeCommit` 祖先），仅更新并提交已登记子模块 gitlink（`--push` 推送失败抛出退出码 2 `GIT_ERROR` 结构化错误）。
- `cli change handoff [--id <id>] [--ensure-submodule-base <路径>]`：先检出/复用并快进对齐目标 worktree 后读取该 worktree 的 `.spectrail/workflow.json` 执行文档仓同步与子模块初始化（确保父 Change / Topic 分支上的最新配置在主工作区调用时亦生效）；启用 `submodules.enabled` 时按白名单（跳过 `ignore`）复用主工作区 `.git/modules/<name>` 初始化受管子模块、对齐空分支快进后的干净子模块、创建本地 `change/<id>` 分支并安装动态定位宿主仓的共享 `pre-push` 护栏；传 `--ensure-submodule-base <路径>` 时以主仓 `origin/<targetBranch>` 的 gitlink SHA 原子懒建子模块远端上游 `change/<parent>` / `topic/<id>` 分支。
- `cli change register-pr` / `cli topic register-pr` 支持 `--submodule <路径>` 校验 PR URL 归属仓库并防止将子模块 PR 误登为主仓 PR（Change 登记子仓 PR 前须先登记主仓 PR）；登记时顺带核对主/子仓 PR 源/目标分支，偏离预期或无法查询时仅输出非阻断警告；`cli topic update --remove-pr` 同步支持 `--submodule <路径>`。
- `cli hook pre-push --submodule-cwd <dir>`：动态定位宿主仓，阻断受管子模块无 `[skip-spectrail]` 直推子模块集成分支/发版分支，并拦截任意与主仓当前分支不匹配的 `change/*`/`topic/*` 分支推送（无论主仓处于正式分支、集成分支还是 detached HEAD）。
- `cli ci check-pr`：启用 `submodules.enabled` 时纯离线从 `headRef` 解析 `.gitmodules`，通过三点 diff `baseRef...headRef` 判定改动受管子模块（浅克隆无 merge-base 或缺少引用时 fail-closed），校验 `change.json.submodulePrs` 登记完整性与仓库 URL 匹配。

```jsonc
// 任意命令加 --json 且失败（非 0 退出码）时，stderr/stdout 统一返回稳定结构化错误体（默认纯文本输出不变）
{
  "ok": false,
  "error": {
    "code": "DOC_REMOTE_TRAIL_UPDATED", // 稳定错误码，如 INVALID_ARGS | DOC_DIRTY | DOC_CONFLICT | DOC_REMOTE_TRAIL_UPDATED | NETWORK_ERROR | AUTH_ERROR | GATE_FAILED | MULTICA_BLOCKED | PLATFORM_ERROR | CONFIG_ERROR | ROLLBACK_FAILED
    "message": "远端文档仓已更新当前目标 Trail，请先查阅核对后再重试",
    "retryable": false,                 // 程序/Agent 可据此判断是否适合直接重试（如临时网络抖动为 true）
    "completedSteps": [],               // 可选：多步操作中已完成的步骤
    "nextCommand": "cli status token-rotate" // 可选：建议执行的下一条命令
  }
}
```

## 全局前置：Multica 熔断锁检查与自动同步远端文档仓

除 `--help`、`version` 与 `multica verify` 外，**所有 CLI 动作执行前都会最先检查主工作区、当前工作区及嵌套宿主仓是否存在 `.spectrail/multica-sync-failed.json` 熔断锁文件**（任意 Multica 同步/配置/接口故障或按属性回退命中多条未认领 Issue 时自动落盘至主工作区 `.spectrail/`）。若锁文件存在，立即以 `MULTICA_BLOCKED`（退出码 `1`）严厉拒绝执行，并要求用户先解决 Multica 环境/配置问题后执行无跳过参数的 `cli multica verify` 实测解锁（`nextCommand: "cli multica verify"`）。

通过熔断锁检查后，除 `version`、`--help`、`share link`、`multica verify`、`plugin`、`hook pre-commit`、`ci check-pr`（纯离线命令）以及 `hook pre-push` 仅推 `spike/*` 或纯删除远端分支外，**所有命令执行前都会加本地目录锁（串行化同一 `.spectrail/docs` 的同步与写操作）自动 `fetch` 并尝试快进同步 `.spectrail/docs/`**。目标 Trail 检测范围包括当前工作区分支对应项、命令显式传入的 `--id`/`--scope` 及其上游父项（`parent` / `topic`）：

```bash
# 情况 A：远端无更新，或可干净快进且未触及当前目标 Trail（含上游父项）-> 静默快进后继续执行命令

# 情况 B：可快进，但远端修改了当前目标 Trail（含上游父项）的文件
# -> 只读命令（status）快进后照常输出并高亮提醒；写命令与 hook pre-push 快进后直接退出码 1 阻断，要求 Agent 查阅核对后再重跑
提醒：远端文档仓已快进更新，以下属于当前目标项 `token-rotate`（或其上游）的 Trail 文件在远端有修改，请先查阅核对：
  - .spectrail/docs/changes/token-rotate/requirement.md
  - .spectrail/docs/changes/token-rotate/technical.md

# 情况 C：无法快进（本地与远端分叉，或本地未提交改动与远端更新冲突）
# -> status 提示暂停任务并询问用户是否先处理当前工作区的文档仓，继续展示本地状态，退出码 0
# -> doc publish 遇无文件重叠的非快进分叉会自动 fetch + rebase 重试（最多 3 次），有真实文件冲突则 rebase --abort 中止；
# -> 其余写命令直接退出码 1 中止，交由 Agent 在 .spectrail/docs 解决
提醒：文档仓 `.spectrail/docs` 无法快进同步（本地领先 1 个提交，远端领先 2 个提交；本地未提交改动与远端存在潜在冲突）：
  - 远端涉及文件：changes/token-rotate/plan.md, changes/token-rotate/change.json
  - 本地未提交文件：changes/token-rotate/plan.md
请先在 `.spectrail/docs` 处理同步与冲突后再继续执行。

# 情况 D：网络超时或远端认证失败
# -> 只读 status 降级展示本地状态并附待办提示；所有写命令退出码 1 中止（--json 标明 NETWORK_ERROR / AUTH_ERROR）
提醒：无法连接远端文档仓（fetch 超时或认证失败），当前展示本地缓存状态。
```

---

## 1. 引导与查询

### `cli status`
```bash
# 定位 .spectrail/docs 与 workflow.json.specsPath，自动同步远端文档仓、对代码仓当前分支与目标基线做轻量 fetch（不做自动 rebase）、核查已归档待合入 Change 的 PR 状态，并输出主仓库/文档仓同步态、活跃项与当前聚焦对象
# 约定：
#   - 不输出主仓库绝对路径，仅输出当前分支及同步状态（离线/fetch 失败降级为「远端状态未知」不阻断 status）
#   - 文档仓同步仅检查当前工作区的 `.spectrail/docs`。无法快进时，纯文本首行输出「阻塞：当前工作区的文档仓 `.spectrail/docs` 无法快进同步。请暂停当前任务，询问用户是否要先处理，并等待答复。」；--json 将对应消息置于 actions 首位。
#   - 每次检查 archive/changes/ 下 status === "archived" 的 Change 对应 PR 状态：
#       * 仍 OPEN：在「已归档待合入」区块展示（无待合入项时省略该区块）
#       * 已 MERGED：先核对平台返回的 PR 源分支（若有）匹配 change.branch 且文档仓在线未分叉，再带锁重读文件校验未并发变更后：若启用了 Multica 先同步对应 Issue 为 done 并清理受管标签（失败则不改文档仓、写熔断锁并以退出码 1 中止当次 status），再定向翻为 status: "merged" 并推送远端（不碰其他未提交改动，工作区脏遇竞态直接降级不跑 --autostash；推送完成后刷新本地文档仓同步态；离线或推送失败时降级提示不阻断 status）
#       * 已 CLOSED 未合入：在「待办」中提醒重登记 PR、解归档或取消
#   - 若文档仓存在损坏或目录与状态不一致的 JSON 文件，在「待办」中明确提示修复（写命令与 CI 遇到此类异常直接报错阻断）
#   - 默认不输出「近期已合入」列表（避免反复调用刷屏）；仅在显式传 --recent 时展示「近期已合入（最近 20 条）」（按北京时间归档日期倒序取最多 20 条 status === "merged" 归档 Change，排除聚焦项自身，默认仅含顶层 Change（无 parent），有 parent 的子 Change 仅在按实际父链与当前聚焦 Change 相关——为其后代或同属同一父 Change——时纳入），并在末尾附归档目录提示供查更早历史时自查
#   - 无异常且无待推送/待补前置时，不输出「待办」行（不做流程说教）
#   - 仅在以下情况输出一条或多条「待办」（同时有文档仓和代码仓待推时，固定先列文档仓发布、再列代码推送；主工作区输出的 doc publish 附完整 --scope）：
#       1) .spectrail/workflow.json 缺失或校验报错
#       2) .spectrail/docs 尚未初始化（提醒 cli init）
#       3) 文档仓离线失败，或本次同步拉取到当前目标 Trail 的远端修改
#       4) 文档仓可同步且存在未提交/未推送改动，或代码仓存在未提交/未推送改动、落后/分叉（behind/diverged）或远端跟踪分支已删除（upstream-gone，提醒先核对 PR 与归档状态、勿盲目重推）
#       5) 聚焦的 Change 处于 execute 阶段、代码分支相对目标分支已有可比较的实际提交差异、且尚未登记 PR（提醒 cli change register-pr）
#       6) 存在已归档但 PR 已关闭未合入的 Change
#       7) 启用独立分支的活跃 Topic 远端 topic/<id> 缺失（提醒从最新集成分支恢复），或已有已合入批次 PR 且 topic/<id> 落后于集成分支（提醒先回同步再开下一批）
#       8) 本地仍挂着已终结项（`merged`/`cancelled` Change 或已归档 `settled`/`dropped` Spike）的非主 worktree，且不存在同名活跃项/活跃目录、同名待合入 `archived` / `pendingMerge` 项或同名损坏 JSON（`store.errors`），提醒经用户确认后清理（当前正处于该 worktree 内运行时标记 `current: true`、`worktree: "."` 并提醒先解绑/切回主工作区）
#       9) 本机 SpecTrail 插件未配置、上游超前、配置异常、自动更新失败，或本次刚完成插件自动更新（要求 Agent 明确提醒用户在宿主重载/重启插件）；程序化后台调用可传 `--skip-plugin-check` 跳过插件检查与自动更新（同时跳过远端版本更新检查）
#   - 远端新版本检查：与文档仓同步并发执行（传入 `--skip-update-check` 或 `--skip-plugin-check` 时跳过），缓存于 `~/.config/spectrail/update-check.json`（成功 3 小时 / 失败冷却 15 分钟，单次超时 1.5s），受 `~/.config/spectrail/config.json` 的 `updateCheck.enabled`/`ignoredVersion` 控制（配置损坏时 fail-closed 不发请求）；仅在发现严格更高的稳定版时输出一行简洁提示 `- 更新：发现 SpecTrail 新版本 \`<ver>\`（当前 \`<cur>\`）`（不输出升级命令、不写入「待办」），`--json` 始终包含 `update` 字段（无检查或跳过时为 `null`）

# 场景 1：正常开发态（聚焦 Change，主仓库与文档仓均已同步，已登记 PR -> 无待办行；默认不输出「近期已合入」）
# 说明：
#   - 「活跃项」按 Topic -> 父 Change -> 子 Change / Spike 树状展开，独立项放顶层；无活跃项时输出 `- 活跃项：无`
#   - 「当前聚焦」与「Trail 目录」在绑定了 Topic 或父 Change 时附带上游归属与上游 Trail（多层父项按从近到远列出），无绑定省略
$ cli status

# SpecTrail 状态

- 分支：`change/token-rotate`（已同步）
- 文档仓：`.spectrail/docs`（已同步）
- 业务仓 Specs：`docs/project/specs`（查看此目录了解当前业务仓现状）
- 活跃项：
  - Topic `auth-v2`
    - Change `token-core`（execute）
      - Change `token-rotate`（execute）
        - Spike `ui-mock`
  - Change `fix-login`（discuss）
- 已归档待合入：
  - Change `key-store`（PR：https://github.com/org/repo/pull/98）
- 当前聚焦：Change `token-rotate`（阶段：`execute`，Topic：`auth-v2`，父 Change：`token-core`，目标分支：`change/token-core`，PR：https://github.com/org/repo/pull/101）
- Trail 目录：`.spectrail/docs/changes/token-rotate`（查看此目录了解当前进展；上游 Trail：`.spectrail/docs/changes/token-core`、`.spectrail/docs/topics/auth-v2`）
- 分享链接：https://folio.example.com/share?repository=https%3A%2F%2Fgithub.com%2Forg%2Frepo&kind=change&trail=token-rotate&integrationBranch=develop（当 `origin` 为可规整托管地址时输出，否则省略）

# 显式传 --recent 时，在「已归档待合入」之后附带「近期已合入（最近 20 条）」与归档目录提示：
$ cli status --recent
# ...（同上，额外输出以下区块）
- 近期已合入（最近 20 条）：
  - `2026-12-12-fix-auth-2`：修复 Token 刷新并发竞争（独立）
  - `2026-12-10-fix-auth-1`：补齐登录态失效兜底跳转（独立）
  - `2026-12-08-session-store`：抽离会话存储接口（Topic：`auth-v2`）
  （归档目录：`.spectrail/docs/archive/changes`，更多历史详情请自查该目录）
```

```bash
# 场景 2：存在未提交/未推送改动或未登记 PR（同时触发多条待办，先发布文档再推代码）
# 状态括号可能值：
#   - 已同步                                   工作区干净且已与远端同步
#   - 未提交：N 个文件                          有未提交改动，无领先远端提交
#   - 未推送：N 个提交                          工作区干净，有 N 个本地提交未推远端
#   - 未提交：N 个文件，未推送：M 个提交         既有未提交改动，又有 M 个提交未推远端
#   - 落后：N 个提交                            远端领先本地 N 个提交（behind）
#   - 分叉：领先 M / 落后 N                     本地与远端提交历史分叉（diverged）
#   - 远端分支已删除                            曾追踪的远端分支已不存在（upstream-gone，先核对 PR/归档勿盲目重推）
#   - 远端状态未知                              离线或 fetch 失败时降级展示（unknown）
#   - 未推远端分支[，未提交：N 个文件]           当前分支尚未建立远端上游（仅主仓库）
$ cli status

# SpecTrail 状态

- 分支：`change/token-rotate`（未提交：2 个文件，未推送：1 个提交）
- 文档仓：`.spectrail/docs`（未提交：1 个文件，未推送：2 个提交）
- 业务仓 Specs：`docs/project/specs`（查看此目录了解当前业务仓现状）
- 活跃项：
  - Topic `auth-v2`
    - Change `token-core`（execute）
      - Change `token-rotate`（execute）
        - Spike `ui-mock`
  - Change `fix-login`（discuss）
- 当前聚焦：Change `token-rotate`（阶段：`execute`，Topic：`auth-v2`，父 Change：`token-core`，目标分支：`change/token-core`，PR：未登记）
- Trail 目录：`.spectrail/docs/changes/token-rotate`（查看此目录了解当前进展；上游 Trail：`.spectrail/docs/changes/token-core`、`.spectrail/docs/topics/auth-v2`）
- 待办：先发布文档仓改动到远端（`cli doc publish -m "..."`）。
- 待办：再提交并推送 `change/token-rotate` 分支代码改动到远端（`git push`）。
- 待办：创建 Draft PR 后登记链接（`cli change register-pr --url <url>`）。

# 若仅领先远端未推送（工作区干净），待办收敛为：
# - 待办：先推送文档仓 2 个未推提交到远端（`cli doc publish`）。
# - 待办：再推送 `change/token-rotate` 分支上 1 个未推代码提交到远端（`git push`）。
# 若在主工作区（develop）存在某 Change 未提交文档，输出的发布命令附带完整 `--scope`（如 `cli doc publish --scope change/token-rotate -m "..."`）。
# 若分支尚未建立远端上游（未推远端分支），提示使用 `git push -u origin <branch>`。
```

```bash
# 场景 3：通过 `cli status <id>` 指定聚焦对象（支持活跃与归档对象，输出「Trail 目录」引导 Agent 查看该目录了解现状）
# 差异仅在「当前聚焦」与「Trail 目录」两行：

# 3a) 指定 Change（例如在 develop 主工作区查看某 Change 现状；已归档时指向 archive/changes/YYYY-MM-DD-<id>）
$ cli status token-rotate

# SpecTrail 状态

- 分支：`develop`（已同步）
- 文档仓：`.spectrail/docs`（已同步）
- 业务仓 Specs：`docs/project/specs`（查看此目录了解当前业务仓现状）
- 活跃项：
  - Topic `auth-v2`
    - Change `token-core`（execute）
      - Change `token-rotate`（execute）
        - Spike `ui-mock`
  - Change `fix-login`（discuss）
- 当前聚焦：Change `token-rotate`（阶段：`execute`，Topic：`auth-v2`，父 Change：`token-core`，目标分支：`change/token-core`，PR：https://github.com/org/repo/pull/101）
- Trail 目录：`.spectrail/docs/changes/token-rotate`（查看此目录了解当前进展；上游 Trail：`.spectrail/docs/changes/token-core`、`.spectrail/docs/topics/auth-v2`）
- 分享链接：https://folio.example.com/share?repository=https%3A%2F%2Fgithub.com%2Forg%2Frepo&kind=change&trail=token-rotate&integrationBranch=develop（当 `origin` 为可规整托管地址时输出，否则省略）

# 3b) 聚焦 Spike（当前在 spike/ui-mock 分支，或执行 `cli status ui-mock`）
$ cli status ui-mock

# SpecTrail 状态

- 分支：`spike/ui-mock`（未推远端分支，未提交：3 个文件）
- 文档仓：`.spectrail/docs`（已同步）
- 业务仓 Specs：`docs/project/specs`（查看此目录了解当前业务仓现状）
- 活跃项：
  - Topic `auth-v2`
    - Change `token-core`（execute）
      - Change `token-rotate`（execute）
        - Spike `ui-mock`
  - Change `fix-login`（discuss）
- 当前聚焦：Spike `ui-mock`（登录页新版交互原型，Topic：`auth-v2`，关联 Change：`token-rotate`）
- Trail 目录：`.spectrail/docs/spikes/ui-mock`（查看此目录了解当前进展；上游 Trail：`.spectrail/docs/changes/token-rotate`、`.spectrail/docs/changes/token-core`、`.spectrail/docs/topics/auth-v2`）
- 待办：提交并推送 `spike/ui-mock` 分支到远端（`git push -u origin spike/ui-mock`）。

# 3c) 聚焦 Topic（当前在 topic/auth-v2 分支，或执行 `cli status auth-v2`）
$ cli status auth-v2

# SpecTrail 状态

- 分支：`topic/auth-v2`（已同步）
- 文档仓：`.spectrail/docs`（已同步）
- 业务仓 Specs：`docs/project/specs`（查看此目录了解当前业务仓现状）
- 活跃项：
  - Topic `auth-v2`
    - Change `token-core`（execute）
      - Change `token-rotate`（execute）
        - Spike `ui-mock`
  - Change `fix-login`（discuss）
- 当前聚焦：Topic `auth-v2`（里程碑："全量服务完成新 Token 切换并线上稳定运行一周"，活跃 Change：2，PR：3）
- Trail 目录：`.spectrail/docs/topics/auth-v2`（查看此目录了解当前进展）

# 3d) 未命中活跃项（例如在 develop 分支且未传 id -> 省略「当前聚焦」与「Trail 目录」两行）
$ cli status

# SpecTrail 状态

- 分支：`develop`（已同步）
- 文档仓：`.spectrail/docs`（已同步）
- 业务仓 Specs：`docs/project/specs`（查看此目录了解当前业务仓现状）
- 活跃项：
  - Topic `auth-v2`
    - Change `token-core`（execute）
      - Change `token-rotate`（execute）
        - Spike `ui-mock`
  - Change `fix-login`（discuss）
```

```bash
# 场景 4：环境未就绪（读不到文档仓，不输出「活跃项」与「当前聚焦」行）

# 4a) 缺少 .spectrail/workflow.json（若文件存在但校验失败，配置文件行改为「校验失败」并列出具体错误）
$ cli status

# SpecTrail 状态

- 分支：`develop`（已同步）
- 配置文件：`.spectrail/workflow.json`（缺失）
- 待办：创建 `.spectrail/workflow.json`（参考 `.agents/skills/spec-trail/references/setup.md`）。

# 4b) workflow.json 有效，但 .spectrail/docs 尚未初始化（主仓库若有未推改动同样照常提醒）
$ cli status

# SpecTrail 状态

- 分支：`develop`（未推送：1 个提交）
- 文档仓：`.spectrail/docs`（未初始化）
- 业务仓 Specs：`docs/project/specs`（查看此目录了解当前业务仓现状）
- 待办：运行 `cli init` 初始化 `.spectrail/docs`。
- 待办：推送 `develop` 分支上 1 个未推代码提交到远端（`git push`）。
```

```bash
# 场景 5：JSON 输出（供程序/测试消费；无待办时 actions 为 []，未聚焦时 focus 为 null；recentMerged 与 archiveDir 仅传 --recent 时输出）
# repo.state 取值：synced | dirty | unpushed | dirty+unpushed | behind | diverged | no-upstream | upstream-gone | unknown
# doc.state  取值：synced | dirty | unpushed | dirty+unpushed | diverged | missing | unknown
$ cli status token-rotate --recent --json

{
  "branch": "change/token-rotate",
  "repo": {
    "state": "synced",
    "dirtyFiles": 0,
    "ahead": 0,
    "behind": 0,
    "hasUpstream": true
  },
  "workflow": {
    "path": ".spectrail/workflow.json",
    "valid": true,
    "specsPath": "docs/project/specs",
    "errors": []
  },
  "doc": {
    "path": ".spectrail/docs",
    "state": "synced",
    "dirtyFiles": 0,
    "ahead": 0,
    "behind": 0,
    "remoteUpdatedTrailFiles": []
  },
  "active": {
    "topics": ["auth-v2"],
    "changes": [
      { "id": "token-core", "stage": "execute", "topic": "auth-v2", "parent": null },
      { "id": "token-rotate", "stage": "execute", "topic": "auth-v2", "parent": "token-core" },
      { "id": "fix-login", "stage": "discuss", "topic": null, "parent": null }
    ],
    "spikes": [
      { "id": "ui-mock", "topic": "auth-v2", "change": "token-rotate" }
    ]
  },
  "pendingMerge": [
    { "id": "key-store", "pr": "https://github.com/org/repo/pull/98", "prState": "OPEN" }
  ],
  "autoMerged": [],
  "cleanupWorktrees": [],
  "plugin": null,
  "update": null,
  "recentMerged": [
    { "dir": "2026-12-12-fix-auth-2", "id": "fix-auth-2", "title": "修复 Token 刷新并发竞争", "topic": null },
    { "dir": "2026-12-10-fix-auth-1", "id": "fix-auth-1", "title": "补齐登录态失效兜底跳转", "topic": null },
    { "dir": "2026-12-08-session-store", "id": "session-store", "title": "抽离会话存储接口", "topic": "auth-v2" }
  ],
  "archiveDir": ".spectrail/docs/archive/changes",
  "focus": {
    "kind": "change",
    "id": "token-rotate",
    "stage": "execute",
    "status": "active",
    "topic": "auth-v2",
    "parent": "token-core",
    "targetBranch": "change/token-core",
    "trailDir": ".spectrail/docs/changes/token-rotate",
    "upstreamTrails": [
      ".spectrail/docs/changes/token-core",
      ".spectrail/docs/topics/auth-v2"
    ],
    "pr": "https://github.com/org/repo/pull/101",
    "share": {
      "webUrl": "https://folio.example.com/share?repository=https%3A%2F%2Fgithub.com%2Forg%2Frepo&kind=change&trail=token-rotate&integrationBranch=develop",
      "agentUrl": "https://folio.example.com/share/agent?repository=https%3A%2F%2Fgithub.com%2Forg%2Frepo&kind=change&trail=token-rotate&integrationBranch=develop"
    }
  },
  "actions": []
}
```

### `cli plugin`
```bash
# 管理本机用户级插件偏好（~/.config/spectrail/config.json）与多宿主（antigravity / codex）安装更新，不触发文档仓同步
cli plugin status [--json]
cli plugin install [--hosts <a,b,c>] [--preferred-origin <origin>] [--cli-priority <p1,p2>] [--force] [--json]
cli plugin disable [--json]
cli plugin ignore-upstream <version> [--json]
```
- 详见 [SpecTrail 任务选择插件 Spec](./plugin/spec.md)。

### `cli init` / `cli version`
```bash
# 幂等克隆或快进同步最新远端 .spectrail/docs 并补齐缺失 Git hooks（支持 --json）
# 约定：
#   - 配置文件有效时直接克隆/拉取最新文档仓，不输出接入指南
#   - 启用 submodules.enabled 时同时为本地已初始化的受管子模块幂等安装 pre-push 护栏（不主动初始化未检出子模块）；仅在新装子模块 hook 时输出提示行，JSON `hooks` 附带 `submodulesInstalled`
#   - 仅在 .spectrail/workflow.json 缺失或校验失败时输出接入指南（退出码 1）

# 场景 1：已配置 workflow.json（克隆或同步最新远端文档仓）
# 文档仓状态括号可能值：已克隆 | 已更新 | 已是最新 | 本地有未提交改动（已保留现场）
$ cli init

# SpecTrail 初始化

- 配置文件：`.spectrail/workflow.json`（有效）
- 文档仓：`.spectrail/docs`（已克隆，当前：`main@a1b2c3d`）
- 已安装子模块 `pre-push` 护栏：`packages/sub-a` # 可选：仅启用 submodules.enabled 且本次新安装时输出
- 下一步：工作区已就绪，运行 `cli status` 开始。

# 场景 2：缺少 .spectrail/workflow.json（或校验失败时，输出接入指南引导首次接入，退出码 1）
$ cli init

# SpecTrail 初始化

- 配置文件：`.spectrail/workflow.json`（缺失）
- 接入指南：`.agents/skills/spec-trail/references/setup.md`
- 待办：请按接入指南创建 `.spectrail/workflow.json` 后重新运行 `cli init`。
```

```bash
# 输出当前 SpecTrail 版本（支持 --json）
$ cli version

1.0.0
```

---

## 2. `topic` 命令组

> 约定：在 `topic/<id>` 分支下运行时，除 `create` 外各子命令的 `--id` 均可省略（自动取当前分支对应 Topic）；`create` 始终必传 `--id`。

### `cli topic create`
```bash
# 创建长周期 Topic（必传 --id 与明确归档里程碑，仅写 topic.json 不建占位正文）：
#   - 默认不建独立分支（topic.json 省略 branch，旗下 Change 直接合入 integrationBranch 如 develop）
#   - 可选 --branch：启用专属集成分支 topic/<id>（先完成全部本地校验且本地/远端无同名历史分支，再从最新远端集成分支建好远端分支，不切换主工作区；本地写 JSON 失败自动用基线 SHA 条件回滚删除刚建远端分支）

# 默认：轻量聚合型 Topic（沿用集成分支，不建独立分支）
$ cli topic create \
  --id login-stability \
  --title '登录稳定性持续治理' \
  --milestone '登录相关线上故障连续两周归零且关键路径补齐单测'

已创建 Topic `login-stability`
- 分支：无（沿用集成分支 `develop`）
- 里程碑：登录相关线上故障连续两周归零且关键路径补齐单测
- Trail 目录：`.spectrail/docs/topics/login-stability`
- 分享链接：https://folio.example.com/share?repository=https%3A%2F%2Fgithub.com%2Forg%2Frepo&kind=topic&trail=login-stability&integrationBranch=develop（`origin` 有效时输出；可用 `cli share link` 获取或指定文档）

# 可选：启用专属集成分支 topic/<id>
$ cli topic create \
  --id auth-v2 \
  --title 'Auth v2 改造' \
  --milestone '全量服务完成新 Token 切换并线上稳定运行一周' \
  --branch

已创建 Topic `auth-v2`
- 分支：`topic/auth-v2`（已建远端 `origin/topic/auth-v2`）
- 里程碑：全量服务完成新 Token 切换并线上稳定运行一周
- Trail 目录：`.spectrail/docs/topics/auth-v2`
```

### `cli topic update`
```bash
# 编辑活跃 Topic 元数据（按需传参，未传字段不变；支持移除误登记 PR）
# 可选：--title <文本>、--milestone <文本>、--remove-pr <url>
$ cli topic update \
  --id auth-v2 \
  --title 'Auth v2 认证体系改造' \
  --milestone '全量服务切新 Token 且稳定运行两周'

已更新 Topic `auth-v2`
- 标题：Auth v2 认证体系改造
- 里程碑：全量服务切新 Token 且稳定运行两周
- Trail 目录：`.spectrail/docs/topics/auth-v2`
```

### `cli topic register-pr`
```bash
# 仅对启用了 --branch（存在 topic.branch）的 Topic 有效：登记一次 topic/<id> -> integrationBranch 的批次合入 PR URL（跨多次发版可重复登记，按 URL 去重）
# 登记时顺带向 PR 平台核对源/目标分支（含 --submodule 子模块批次 PR），若偏离预期或无法查询，仅输出 `- 警告：...`（--json 含 `warnings`），退出码保持 0 不阻断
$ cli topic register-pr \
  --id auth-v2 \
  --url https://github.com/org/repo/pull/200

已登记 Topic `auth-v2` 的批次 PR
- PR：https://github.com/org/repo/pull/200
- 累计批次 PR：1
```

### `cli topic archive` / `cli topic cancel`
```bash
# 归档 Topic（要求其下无活跃或待合入 Change/Spike；若启用独立分支还要求 topic.json.prs 中无未合入批次 PR），按北京时间（UTC+8）日期移入 .spectrail/docs/archive/topics/YYYY-MM-DD-<id>/（CLI 查找归档始终按末尾 -<id> 匹配；无独立分支时省略待清理分支行）
$ cli topic archive --id auth-v2

已归档 Topic `auth-v2`
- 归档 Trail：`.spectrail/docs/archive/topics/2026-12-20-auth-v2`
- 累计 PR（含子 Change）：2
- 待清理分支：`topic/auth-v2`（含远端 `origin/topic/auth-v2`，请经用户确认后清理）
```

```bash
# 取消 Topic（公共前置：其下不得存在活跃或待合入 Change / 活跃 Spike）：
#   - --mode delete：仅要求未向业务仓实际合入代码（无已合入子 Change/批次 PR）且已登记 PR 均已关闭，直接删除记录
#   - --mode keep：必传 --reason，按北京时间（UTC+8）日期移入 archive/topics/YYYY-MM-DD-<id>/ 留存
# 若启用了独立分支，分支清理均在取消记录发布后、经用户确认执行（无独立分支时省略待清理分支行）
$ cli topic cancel --id auth-v2 --mode keep --reason '方案合并进其他专项'

已取消 Topic `auth-v2`（保留归档）
- 归档 Trail：`.spectrail/docs/archive/topics/2026-12-20-auth-v2`
- 原因：方案合并进其他专项
- 待清理分支：`topic/auth-v2`（含远端 `origin/topic/auth-v2`，请经用户确认后清理）
```

---

## 3. `change` 命令组

> 约定：在 `change/<id>` 工作区运行时，除 `create` 外各子命令的 `--id` 均可省略（自动取当前分支对应 Change）；在主工作区运行时须传 `--id`。

### `cli change create`
```bash
# 在 discuss 阶段新建 Change（必传 --id，仅写 change.json 并同步更新父 children 索引，不建占位正文）：
# 先完成全部本地校验（不与活跃项重名、本地/远端无同名 change/<id>、目标父/Topic 远端分支存在、「父等待子 + dependsOn」统一等待图无环），再建远端分支（不切换主工作区）；
# 若随后本地写 JSON 失败，自动用基线 SHA 条件删除刚建的远端分支回滚（回滚失败则明确报错留待人工处理）
# 可选：--topic <id>、--parent <id>、--depends-on <id,id>、--types '<json数组>'、--urgency urgent|high|normal|low
$ cli change create \
  --id token-rotate \
  --title '实现 Refresh Token 轮换' \
  --parent token-core \
  --types '["新功能","安全"]' \
  --urgency high

已创建 Change `token-rotate`（阶段：`discuss`）
- 归属：Topic `auth-v2` / 父 Change `token-core`
- 分支：`change/token-rotate`（已建远端 `origin/change/token-rotate`，目标分支：`change/token-core`）
- Trail 目录：`.spectrail/docs/changes/token-rotate`
- 分享链接：https://folio.example.com/share?repository=https%3A%2F%2Fgithub.com%2Forg%2Frepo&kind=change&trail=token-rotate&integrationBranch=develop（`origin` 有效时输出；可用 `cli share link` 获取或指定文档）
```

### `cli change update`
```bash
# 编辑 Change 元数据（按需传参，传 "" 或 '[]' 清空对应可选字段）：
#   - 活跃 Change：
#       * 改 --parent / --depends-on 时对「父等待子 + dependsOn」统一等待图做防环校验，成环直接拒绝并输出闭环路径
#       * 存在 parent 时 topic 由 parent 推导，禁止单独传冲突的 --topic
#       * 变更 parent 或顶层 topic 时自动递归同步子树 Change 与活跃关联 Spike 的 topic，并维护新旧父项 children
#       * 改挂导致目标分支变化时，仅在无已登记 pr 且无相对旧基线的独有代码提交时直接放行（自动对齐空远端分支基线）；否则默认拒绝，须先手动处理分支与 PR 后带 --force 执行（挂入无独立分支的 Topic 不改目标分支，直接放行）
#       * 启用 Multica 且显式传 --urgency（含 "" 清空）时，实时核对远端 priority 与修改前本地旧值：不一致且无 --force 时返回 GATE_FAILED 业务拦截（不改本地与远端、不落锁，空值命令显式带引号 --urgency ""）；一致或带 --force 时先带 --no-start 更新 Multica（混合参数或既有脏 change.json 复用 syncMulticaEntities），再执行分支 CAS 重置并定向提交推送（本地无 diff 强刷远端不造空提交）；配置异常、CLI/接口报错或按属性匹配多条未认领 Issue 均 fail-closed 落锁中止（CONFIG_ERROR/PLATFORM_ERROR/GATE_FAILED），未配置或未绑定时仅更新本地
#   - 已归档 Change（--id 支持传 <id> 或归档目录名 YYYY-MM-DD-<id> 消歧）：
#       * 仅允许补关联/解除 --topic（禁止修改其余历史字段）
#       * status === "merged" / "cancelled" 始终允许；status === "archived"（待合入）仅在不改变其递归目标分支时允许（如目标 Topic 无独立分支）
# 可选：--title <文本>、--topic <id>、--parent <id>、--depends-on <id,id>、--types '<json数组>'、--urgency urgent|high|normal|low|""、--force
$ cli change update \
  --id token-rotate \
  --title '实现 Refresh Token 轮换与吊销' \
  --depends-on key-store \
  --urgency urgent

已更新 Change `token-rotate`（已同步推送至 `main@<sha>`）
- 标题：实现 Refresh Token 轮换与吊销
- 依赖：key-store
- 优先级：urgent（Multica priority: urgent）
- Trail 目录：`.spectrail/docs/changes/token-rotate`

# 给已归档历史 Change 补关联 Topic（传归档目录名可直接消歧）
$ cli change update \
  --id 2026-12-12-fix-auth-2 \
  --topic login-stability

已更新归档 Change `2026-12-12-fix-auth-2`
- 归属：Topic `login-stability`
- 归档 Trail：`.spectrail/docs/archive/changes/2026-12-12-fix-auth-2`
```

### `cli change rename`
```bash
# 仅允许对活跃 Change 在业务仓库分支无任何变更（无 PR/previousPrs、无绑定 worktree、相对目标分支无独有提交）
# 且 ID 未被其他 Change（parent/dependsOn/children）、Spike 或 prototypes.json 引用时执行；
# 先做离线全校验、文档仓健康/体积/脏范围预检，再 CAS 建新远端分支、通过 moveAndPublishTrail 原子迁移发布文档仓
# （若挂在活跃父 Change 下同步更新父 children），最后 CAS 清理旧空分支
$ cli change rename --id draft-old --to draft-new --title '调整后的标题'

已重命名 Change `draft-old` -> `draft-new`
- 标题：调整后的标题
- 分支：`change/draft-old` -> `change/draft-new`（已切换远端分支并清理旧空分支，目标分支：`develop`）
- Trail 目录：`.spectrail/docs/changes/draft-new`（已自动发布文档仓）
```

### `cli change handoff`
```bash
# 进入开发时创建/复用本地同级 worktree（../<项目名>-worktrees/change-<id>）并初始化其 .spectrail/docs
# 前置：目标及关联文档范围（自身、上游 parent/topic 及直接关联项）干净且已推送远端，不阻塞无关未提交讨论或无关未推提交（否则退出码 1 并给出可直接执行的发布命令）
# 说明：若 change/<id> 尚无独有提交且远端目标分支已推进，自动将 change/<id> 快进对齐最新目标分支
$ cli change handoff --id token-rotate

已移交 Change `token-rotate`
- 分支：`change/token-rotate`（目标分支：`change/token-core`）
- 工作区：`../project-worktrees/change-token-rotate`（新建）
- 文档仓：`../project-worktrees/change-token-rotate/.spectrail/docs`
```

### `cli change stage`
```bash
# 阶段流转与轻量子状态 substage（--to 与 --substage 至少传一个；跨阶段切换未显式传 --substage 时自动清除 substage）：
# 1) discuss -> execute（校验已通过 handoff 绑定独立 worktree、且 Trail 目录下存在至少一份非空的过程资料或外部文档留痕；不因 dependsOn 未合入而阻塞并行开发）
$ cli change stage --id token-rotate --to execute

已推进 Change `token-rotate`：`discuss` -> `execute`

# 2) 仅切换轻量子状态（高强度自主推进任务前标记，交还人工时清除；涉及 substage 变更时自动仅提交推送 change.json，不影响同目录未发布草稿）
$ cli change stage --id token-rotate --substage agent

已更新 Change `token-rotate`（阶段：`execute`）：标记为 `Agent 主理中`（已同步推送至 `main@<sha>`）

$ cli change stage --id token-rotate --substage none

已更新 Change `token-rotate`（阶段：`execute`）：已清除 `Agent 主理中`（已同步推送至 `main@<sha>`）
```

```bash
# 进入 accept（父项要求全部直接子项 status 均为 merged 或 cancelled）
# 在对应 Change 工作区执行，要求代码干净且与远端同步，已检出的各级子模块干净且已推送；门禁失败保留原阶段和子状态
$ cli change stage --id token-rotate --to accept

已推进 Change `token-rotate`：`execute` -> `accept`

# 验收打回或修复时回流 execute 或 discuss
$ cli change stage --id token-rotate --to execute

已回流 Change `token-rotate`：`accept` -> `execute`

# 已归档待合入（status: "archived"，按末尾 -<id> 查找唯一记录）时解归档回流：
# 校验无同名活跃项、prototypes.json 合法/干净且目标文件与 Trail 体积达标、平台 PR 状态未合入（非 MERGED；无法查询时阻断），先将 PR 标回草稿（锁死合入），再将目录移回 changes/<id>/、恢复 status: "active"（同步将 prototypes.json 中 YYYY-MM-DD-<id> 还原为 <id>）并发布文档仓
$ cli change stage --id token-rotate --to execute

已解归档并回流 Change `token-rotate`：`archive` -> `execute`
- PR：已转回草稿（https://github.com/org/repo/pull/101）
- Trail 目录：`.spectrail/docs/changes/token-rotate`
```

### `cli change register-pr`
```bash
# 创建 Draft PR 后立即登记 PR URL 到文档仓（同一 URL 幂等；替换为不同 URL 时自动把旧 URL 留存到 change.json.previousPrs）
# 登记时顺带向 PR 平台核对源/目标分支（含 --submodule 子模块 PR 与幂等重复登记），若偏离推导目标分支（父 Change / 独立分支 Topic / 集成分支）或无法查询，仅输出 `- 警告：...`（--json 含 `warnings`），退出码保持 0 不阻断
$ cli change register-pr \
  --id token-rotate \
  --url https://github.com/org/repo/pull/101

已登记 Change `token-rotate` 的 PR
- PR：https://github.com/org/repo/pull/101
```

### `cli change archive` / `cancel`
```bash
# 归档：校验 status 为 active 且 stage === "accept"、全部直接子项均已闭环（merged/cancelled）、当前分支匹配且代码工作区干净并与远端同步、已检出的各级子模块干净且已推送、全部 dependsOn 最新状态均为 merged（且无同名待合入）、无活跃关联 Spike、已登记 PR URL、Trail 体积未超限且无阻塞的关联未提交文档
# 执行顺序：按北京时间（UTC+8）日期移入 .spectrail/docs/archive/changes/YYYY-MM-DD-<id>/（写入 stage: "archive"、status: "archived"；若 prototypes.json 引用该活跃 Change 则同次事务改写为 YYYY-MM-DD-<id>）-> 发布文档仓（提交前失败自动恢复现场）-> 自动将 PR 标为非草稿（触发 ready_for_review CI；若此步失败退出码 2，--json 遵循统一错误体并列出 completedSteps，提示手动切换）
$ cli change archive --id token-rotate

已归档 Change `token-rotate`（状态：`archived`，待合入）
- 归档 Trail：`.spectrail/docs/archive/changes/2026-12-15-token-rotate`
- PR：https://github.com/org/repo/pull/101（已转为非草稿，等待评审合入）
```

```bash
# 取消 Change（公共前置：无活跃或待合入子 Change、无活跃关联 Spike、未被其他活跃 Change 的 dependsOn 引用；自动从父 Change 的 children 摘除自身）：
#   - --mode delete：先离线检查 prototypes.json 不得仍引用该 Change（按 relDir 精确匹配），再校验未向业务仓实际合入代码（非 merged）且全部已登记 PR（含历史 previousPrs）均处于已关闭状态；若活跃 Change 业务分支完全无变更（无 PR/worktree/独有提交），自动通过同盘备份的 deleteAndPublishTrail 原子发布文档仓删除并 CAS 清理空远端/本地分支（纯本地未发布新建草稿直接清理不误推）；否则仅删除本地 Trail 并提示人工清理分支
#   - --mode keep：必传 --reason，自动清除 substage 并按北京时间（UTC+8）日期移入 archive/changes/YYYY-MM-DD-<id>/ 留存（若 prototypes.json 引用该项则本地同步改写为归档全名并提示合并 --scope change/<id>,prototypes 发布）
# 分支清理均在取消记录发布后、经用户确认执行
$ cli change cancel --id token-rotate --mode keep --reason '需求已被上级方案替代'

已取消 Change `token-rotate`（保留归档）
- 归档 Trail：`.spectrail/docs/archive/changes/2026-12-15-token-rotate`
- 原因：需求已被上级方案替代
- 待清理分支：`change/token-rotate`（含远端 `origin/change/token-rotate`，请经用户确认后清理）
```

---

## 4. `spike` 命令组

> 约定：在 `spike/<id>` 工作区运行时，`update` 与 `archive` 的 `--id` 可省略（自动取当前分支对应 Spike）。

### `cli spike start`
```bash
# 经用户确认后启动探索（必传 --id，仅写 spike.json 并同步更新关联 Change 的 spikes，不建占位正文）：
# 前置：目标及关联文档范围无未提交改动且文档仓无未推送提交（不阻塞无关未提交讨论；因需执行 git push 仍要求 ahead === 0）；校验不与活跃项重名且本地/远端无同名 spike/<id> 历史分支
# 流程：先切出远端/本地 spike/<id> 与同级 worktree（../<项目名>-worktrees/spike-<id>）-> 写 .spectrail/docs/spikes/<id>/spike.json（及关联 change.json）并自动提交推送文档仓远端 -> 初始化新 worktree 的 .spectrail/docs（任一步失败自动清理与条件回滚）
# 可选：--topic <id>、--change <id>、--base <基线分支>
# 说明：指定 --change 时自动双向同步到该 Change 的 spikes 数组（允许多个），并自动继承该 Change 的 topic；基线分支默认依次取 change.branch -> change 目标分支 -> topic.branch -> integrationBranch
$ cli spike start \
  --id ui-mock \
  --title '登录页新版交互原型' \
  --change token-rotate

已启动探索 Spike `ui-mock`
- 归属：Topic `auth-v2` / 关联 Change `token-rotate`
- 分支：`spike/ui-mock`（基于 `change/token-rotate`，严禁直接合入）
- 工作区：`../project-worktrees/spike-ui-mock`
- Trail 目录：`.spectrail/docs/spikes/ui-mock`（已自动发布至文档仓）
- 分享链接：https://folio.example.com/share?repository=https%3A%2F%2Fgithub.com%2Forg%2Frepo&kind=spike&trail=ui-mock&integrationBranch=develop（`origin` 有效时输出；可用 `cli share link` 获取或指定文档）
```

### `cli spike update`
```bash
# 编辑活跃 Spike 元数据（探索改方向或补挂/换绑 Change 时随时可改；--topic / --change 传 "" 清空并同步清理旧 Change 的 spikes）
# 可选：--title <文本>、--topic <id>、--change <id>
$ cli spike update \
  --id ui-mock \
  --title '设置页双栏布局探索' \
  --change login-ui-refresh

已更新 Spike `ui-mock`
- 标题：设置页双栏布局探索
- 关联 Change：`login-ui-refresh`
- Trail 目录：`.spectrail/docs/spikes/ui-mock`
```

### `cli spike archive`
```bash
# 无论定型（settled）还是证伪废弃（dropped）一律按北京时间（UTC+8）日期移入 .spectrail/docs/archive/spikes/YYYY-MM-DD-<id>/（若 prototypes.json 引用该活跃 Spike 则本地同步改写为归档全名并提示合并 --scope spike/<id>,prototypes 发布），并提示待清理分支与 worktree
# 可选：--change <id>（若探索前未关联 Change，可在定型转正时顺手绑定并同步到对应 Change 的 spikes）
$ cli spike archive \
  --id ui-mock \
  --status settled \
  --summary '确认采用单栏布局，截图见 assets/' \
  --change login-ui-refresh

已归档 Spike `ui-mock`（状态：`settled`）
- 归档 Trail：`.spectrail/docs/archive/spikes/2026-12-15-ui-mock`
- 关联 Change：`login-ui-refresh`
- 待清理：`spike/ui-mock`、`../project-worktrees/spike-ui-mock`（请经用户确认后清理）
```

---

## 5. `doc` 命令组（独立文档仓发布）

```bash
# 带本地目录锁定向暂存、校验对应 JSON Schema（含 prototypes.json 目标文件与单 Trail maxTrailSizeMb 体积上限）、提交并推送文档仓至远端（绝不强推）：
# 约定：
#   - 在 change/<id>、spike/<id>、topic/<id> 工作区运行时自动推导 --scope，主工作区运行时须显式传 --scope
#   - 不再隐含夹带其他 scope；--scope 支持逗号分隔传入多个范围（含 `prototypes`）
#   - 若检测到文档仓中还有与当前 --scope 存在关联关系（parent/children/topic/change/spikes 或 prototypes.json 引用签名发生变化）的未提交改动，直接拒绝（退出码 1）并提示合并一次性发布
#   - 有未提交改动时必传 -m/--message；工作区干净仅存在未推提交时可省略 -m 直接推送
#   - 并发推送遇非快进拒推（或本地已有未推提交与远端分叉）时：自动执行 fetch + rebase origin/<branch>（最多重试 3 次），变基后重跑受影响 JSON Schema、原型引用与 Trail 体积校验再推；若出现真实文件冲突立即 git rebase --abort 恢复现场并退出码 1 列出冲突文件
#   - --scope 取值：topic/<id> | change/<id|YYYY-MM-DD-<id>> | spike/<id> | prototypes（支持逗号分隔多个；活跃项存在时 `change/<id>` 仅匹配活跃目录，不夹带同名历史归档；修改历史归档元数据请传 `change/YYYY-MM-DD-<id>`）

# 在 change/token-rotate 工作区提交并推送
$ cli doc publish -m 'token-rotate: 登记 PR'

已发布文档仓范围 `change/token-rotate`
- 提交：`d44201f`（1 个文件）
- 远端：已推送至 `main@d44201f`

# 存在关联未提交改动时被拒绝（exit 1，stderr）：
$ cli doc publish --scope spike/ui-mock -m 'ui-mock: 启动探索'
SpecTrail：检测到关联范围 `change/token-rotate` 存在未提交改动，请一次性合并发布：
  cli doc publish --scope spike/ui-mock,change/token-rotate -m 'ui-mock: 启动探索'

# 显式传入多个关联范围合并发布：
$ cli doc publish --scope spike/ui-mock,change/token-rotate -m 'ui-mock: 启动登录页布局探索'

已发布文档仓范围 `spike/ui-mock, change/token-rotate`
- 提交：`e8123a0`（2 个文件）
- 远端：已推送至 `main@e8123a0`

# 工作区干净、仅推送已有未推提交
$ cli doc publish

已推送文档仓 `.spectrail/docs`（`main@e8123a0`）

# 无未提交改动且无未推提交（幂等无操作）
$ cli doc publish

文档仓无待发布改动（已是最新：`main@e8123a0`）

# 配置了 mediaStorage 时拦截新增二进制媒体（exit 1，stderr；若本地缺凭据会额外提示先向用户确认）：
$ cli doc publish -m 'add screenshot'
SpecTrail：检测到待发布范围包含二进制媒体静态资源，已阻止发布以防文档仓膨胀：
待提交媒体文件：
  - .spectrail/docs/changes/token-rotate/assets/demo.png（42.3 KB）
建议操作：先执行 `cli media upload .spectrail/docs/changes/token-rotate/assets/demo.png --rm` 上传至对象存储，再将文档中的相对引用替换为返回的公开 URL。
如确有必要直接提交进文档仓，可显式追加 `--allow-media` 强制跳过本次检查。
```

---

## 5.2. `media` 命令组（对象存储媒体素材）

```bash
# 按 `<repoPrefix>/<kind-plural>/<YYYY-MM-DD>-<id>/<trail内路径>` 隔离存储；自动读取主工作区 .env（process.env > .env.local > .env）

# 上传并经公开回读校验通过后删除本地源文件（默认 If-None-Match: "*" 防覆盖）
$ cli media upload .spectrail/docs/changes/token-rotate/assets/demo.png --rm

已上传 1 个媒体文件（provider: `r2`）：
- `.spectrail/docs/changes/token-rotate/assets/demo.png` -> https://pub-example.r2.dev/my-app/changes/2026-12-17-token-rotate/assets/demo.png（42.3 KB，已删除本地文件）
请将文档/原型中的相对引用替换为上述公开 URL。

# 显式覆盖更新已有媒体对象
$ cli media update .spectrail/docs/changes/token-rotate/assets/demo.png --rm

已覆盖更新媒体对象（provider: `r2`）：
- `.spectrail/docs/changes/token-rotate/assets/demo.png` -> https://pub-example.r2.dev/my-app/changes/2026-12-17-token-rotate/assets/demo.png（45.1 KB，已删除本地文件）
- Key：`my-app/changes/2026-12-17-token-rotate/assets/demo.png`

# 列举当前 Trail 下已上传对象
$ cli media list

前缀 `my-app/changes/2026-12-17-token-rotate/` 共 1 个媒体对象：
- `my-app/changes/2026-12-17-token-rotate/assets/demo.png`（45.1 KB） https://pub-example.r2.dev/my-app/changes/2026-12-17-token-rotate/assets/demo.png

# 查询单个对象元数据（支持已删除的 Trail 内本地路径词法映射或完整对象 key）
$ cli media info .spectrail/docs/changes/token-rotate/assets/demo.png

媒体对象 `my-app/changes/2026-12-17-token-rotate/assets/demo.png`
- URL：https://pub-example.r2.dev/my-app/changes/2026-12-17-token-rotate/assets/demo.png
- 大小：45.1 KB
- 类型：image/png
- ETag：d41d8cd98f00b204e9800998ecf8427e
```

---

## 5.3. `share` 命令组（离线 OpenFolio 分享链接）

```bash
# 纯离线构造 OpenFolio 匿名只读网页与 Agent 文本分享链接（不访问服务端、不同步文档仓）
# 基于 OPENFOLIO_URL（process.env / worktree 或主工作区 .env.local/.env 覆盖）或 workflow.json.openfolioUrl（保留子路径前缀）、workflow.json.integrationBranch 与 git remote origin（自动规整 HTTPS/SSH）
$ cli share link --id token-rotate --kind change --doc requirement.md

OpenFolio 分享链接（Change `token-rotate` · requirement.md）
- 网页链接：https://folio.example.com/share?repository=https%3A%2F%2Fgithub.com%2Forg%2Frepo&kind=change&trail=token-rotate&integrationBranch=develop&tdoc=requirement.md
- Agent 文本：https://folio.example.com/share/agent?repository=https%3A%2F%2Fgithub.com%2Forg%2Frepo&kind=change&trail=token-rotate&integrationBranch=develop&document=requirement.md

# JSON 输出：
$ cli share link --id token-rotate --kind change --doc requirement.md --json
{
  "kind": "change",
  "trail": "token-rotate",
  "integrationBranch": "develop",
  "repository": "https://github.com/org/repo",
  "webUrl": "https://folio.example.com/share?repository=https%3A%2F%2Fgithub.com%2Forg%2Frepo&kind=change&trail=token-rotate&integrationBranch=develop&tdoc=requirement.md",
  "agentUrl": "https://folio.example.com/share/agent?repository=https%3A%2F%2Fgithub.com%2Forg%2Frepo&kind=change&trail=token-rotate&integrationBranch=develop&document=requirement.md",
  "document": "requirement.md"
}
```

---

## 5.4. `multica` 命令组（实测环境校验与熔断解锁）

```bash
# 校验 .spectrail/docs/multica.json 并对全部已配置项目执行只读 multica project get 实时探测；
# 仅当全部实测通过时自动删除主工作区及当前工作区的 .spectrail/multica-sync-failed.json 锁文件（不接受任何 --force / --skip 参数）。
$ cli multica verify

Multica 环境实时校验通过，已自动解除仓库锁定
- 服务地址：https://multica.example.com
- 工作空间：`ws-1`
- 已校验项目：topic(proj-topic)、change(proj-change)、spike(proj-spike)
- 已清理锁文件：`.spectrail/multica-sync-failed.json`

# JSON 输出：
$ cli multica verify --json
{
  "verified": true,
  "unlocked": true,
  "removedLocks": [".spectrail/multica-sync-failed.json"],
  "checkedProjects": [
    { "kind": "topic", "projectId": "proj-topic" },
    { "kind": "change", "projectId": "proj-change" },
    { "kind": "spike", "projectId": "proj-spike" }
  ],
  "serverUrl": "https://multica.example.com",
  "workspaceId": "ws-1"
}
```

---

## 6. `hook` 与 `ci` 命令组（隐藏于顶层 `--help`，仅 Git hooks / CI 使用）

### `cli hook`
```bash
# pre-push：先解析 stdin 全部待推引用，再决定是否同步文档仓（跨仓调用 git 操作 .spectrail/docs 时自动剥离继承的 GIT_DIR / GIT_WORK_TREE / GIT_INDEX_FILE 等环境变量）
# 规则：
#   1) 仅含删除远端分支（local sha 为全 0）或仅含 spike/*：跳过文档仓同步直接放行
#   2) 推送正式 change/* / topic/*：要求目标分支与当前工作区所在分支一致（跨工作区推别人分支直接拒绝）；同步文档仓（若远端修改了当前目标 Trail 直接退出码 1 阻断）并校验 .spectrail/docs 干净（无未提交改动）且无未推送提交
#   3) 直推 integrationBranch / releaseBranch（如 develop）：检查本次全部新增提交（remoteSha..localSha），要求每一个新增提交信息均包含经用户明确确认的 [skip-spectrail] 标记，否则退出码 1 拒绝
$ printf 'refs/heads/change/token-rotate a1b2... refs/heads/change/token-rotate 0000...\n' | cli hook pre-push

# 通过时（exit 0）
文档仓检查通过（`.spectrail/docs`）

# 文档仓有未提交改动或未推提交时（exit 1，stderr）
SpecTrail：推送代码前请确保文档仓 `.spectrail/docs` 干净且已全部推送远端

# 直推集成分支缺少用户确认标记时（exit 1，stderr）
SpecTrail：禁止直接向集成分支 `develop` 推送未经确认的提交（缺失 `[skip-spectrail]`：a1b2c3d）。常规改动请走 Change/Topic 与 PR；经用户确认的免建轻量修正须在每个新增提交信息中添加 `[skip-spectrail]`。
```

```bash
# pre-commit：校验暂存区 .spectrail/workflow.json 合法性，拦截误删 .spectrail/workflow.json 与误暂存 .spectrail/docs/（保留 GIT_INDEX_FILE）
$ cli hook pre-commit

暂存区检查通过（3 个文件）
```

### `cli ci check-pr`
```bash
# 受信归档 CI 门禁（纯离线零网络，强制 GIT_NO_LAZY_FETCH=1；自动从当前 cwd 的 .spectrail/workflow.json 读取分支配置，固定读取 .spectrail/docs 并拦截损坏/状态失配的 JSON）
# CI 步骤只需把代码仓受信分支检出到当前目录（确保 head/base 分支引用已检出供免建 diff 核验）、把文档仓检出到 .spectrail/docs，再传入 3 个平台无关 PR 参数
$ cli ci check-pr \
  --pr-url "$PR_URL" \
  --head-branch "$PR_HEAD_BRANCH" \
  --base-branch "$PR_BASE_BRANCH"

# 1) Change PR 通过（校验：唯一 status === "archived" Change、headBranch === change.branch、baseBranch === 递归目标分支、prUrl === change.pr、无活跃关联 Spike）
归档校验通过：Change `token-rotate`（`change/token-rotate` -> `change/token-core`，PR https://github.com/org/repo/pull/101）

# 2) 启用独立分支的活跃 Topic 批次 PR（topic.branch -> integrationBranch 且 PR URL 已登记进 topic.json.prs）通过
归档校验通过：Topic `auth-v2` 批次 PR（https://github.com/org/repo/pull/200）

# 3) 正式发版 PR（integrationBranch -> releaseBranch）通过
归档校验通过：发版 PR（https://github.com/org/repo/pull/300）

# 4) 免建路径通过（PR diff 全部文件仅位于 <specsPath>/ 内，或全部新增提交均包含经用户确认的 [skip-spectrail] 标记）
归档校验通过：免建修正 PR（https://github.com/org/repo/pull/305）

# 5) Spike 分支提 PR 时直接拒止（exit 1，stderr）
SpecTrail：探索分支 "spike/ui-mock" 严禁直接合入，请归档 Spike 后另开正式 Change
```
