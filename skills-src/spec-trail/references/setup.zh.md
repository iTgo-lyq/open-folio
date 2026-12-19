# SpecTrail 接入说明

SpecTrail 使用**独立文档仓库**存放过程档案，需 Git、Node.js 20+、代码仓与文档仓读写权限，以及本机平台 CLI（如已登录的 `gh`）读写 PR 状态。

## 1. 准备独立文档仓与 `.spectrail/workflow.json`

1. 创建独立文档仓库及一条长期分支（如 `main`，含初始提交）。
2. 在代码仓集成分支提交 `.spectrail/workflow.json`：

```json
{
  "schemaVersion": 2,
  "integrationBranch": "develop",
  "releaseBranch": "master",
  "openfolioUrl": "https://folio.example.com",
  "specsPath": "docs/project/specs",
  "documentRepo": {
    "repository": "https://github.com/example/project-docs",
    "branch": "main"
  }
}
```

3. 在代码仓 `.gitignore` 加入 `.spectrail/docs/`，将过程 Trail 仓与代码追踪的 `<specsPath>/`（系统 Specs）彻底分离；同时在 `.gitattributes` 加入 `.agents/skills/spec-trail/cli.mjs linguist-generated=true`，使 PR 默认折叠 CLI 更新 diff。
4. 在项目 Agent 入口（如 `AGENTS.md`）登记：项目研发遵循 `spec-trail` skill，过程 Trail 目录位于 `.spectrail/docs/`。

## 2. 初始化工作区与本地 Git Hooks

- 每个代码 clone 运行 `init` 检出最新 `.spectrail/docs/` 并接入 hooks：
  - `pre-push`：先解析待推引用（`spike/*` 与纯删除远端分支跳过文档仓同步直接放行）；推送正式 `change/*`/`topic/*` 前检查分支与当前工作区一致且 `.spectrail/docs/` 干净已推送；直推 `integrationBranch`/`releaseBranch` 时校验所有新增提交均含经用户确认的 `[skip-spectrail]` 标记；
  - `pre-commit`：校验暂存的 `.spectrail/workflow.json`（并禁止删除）及拦截误暂存 `.spectrail/docs/`。
- 使用 `core.hooksPath` 或 hook 管理器时，在项目自管入口串联 CLI 校验并透传非零退出码。

## 3. 代码托管平台（如 GitHub）保护规则与受信归档 CI

- **代码仓合并设置**：关闭“PR 合入后自动删除源分支”（`delete_branch_on_merge: false`），避免多批次合入期间误删活跃的专属 `topic/*` 分支。
- **代码仓分支保护 / Rulesets**：
  - `releaseBranch`（如 `master`）：禁止删除与强推，强制要求 `SpecTrail archive` 状态检查通过。
  - `integrationBranch`（如 `develop`）：禁止删除与强推，强制要求 `SpecTrail archive` 状态检查通过；若需保留经用户确认的 `[skip-spectrail]` 直推逃生口，可为仓库管理员开启该规则 bypass（本地 `pre-push` 仍会严格校验每个新增提交的标记）。
  - `topic/*`：禁止删除（可保留管理员 bypass，便于 `topic archive` 后经确认清理）。
- **文档仓分支保护 / Ruleset**（`documentRepo.branch`，如 `main`）：仅禁止删除与强推，**不要开启“必须走 PR”**，否则会阻断 `cli doc publish` 与 `cli status` 自动合入状态的直接快进推送。
- **受信归档 CI**：代码仓 PR 门禁工作流（检查名 `SpecTrail archive`）监听 `pull_request: [opened, synchronize, reopened, edited, ready_for_review]`：
  - 拦截来自 Fork 的 PR（`head.repo.id != repository.id`）；
  - 在受信 `base.sha` 检出校验器与 `workflow.json`（`fetch-depth: 0`），将 `base`/`head` 引用 fetch 到 `origin/<branch>`（供纯离线 `ci check-pr` 核验免建 diff 与提交标记）而不检出 PR 代码，并清除拉取凭据；
  - 将文档仓检出至 `<trusted>/.spectrail/docs/`（私有文档仓仅向该校验器授予只读 deploy key/token），通过 `env:` 传入参数运行 `node .agents/skills/spec-trail/cli.mjs ci check-pr --pr-url "$PR_URL" --head-branch "$HEAD_BRANCH" --base-branch "$BASE_BRANCH"`。

## 4. 可选：接入 Multica 任务自动同步（`.spectrail/docs/multica.json`）

当文档仓存在 `.spectrail/docs/multica.json` 且本机 `multica` CLI 已登录时，SpecTrail 会在发布与终态检查点自动同步 `Topic`、`Change`、`Spike` 的状态、跨项目父子与 `dependsOn` 关系、受管摘要区块（`## SpecTrail` … `*Managed by SpecTrail*`）、PR 关联与 `acceptance.html` 附件（零新增 CLI 子命令）。未配置时静默跳过，调用异常仅告警不阻断交付。

1. **创建唯一绑定自定义属性**（工作区管理员）：

```bash
multica property create --name "SpecTrail" --type text
```

2. **创建 Change 约定工作流状态并分别绑定独立项目**（`topic`、`change`、`spike` **必须**使用彼此不同的项目 ID；`multica workflow create` 缺省时会自动补充 `todo`/`done`/`cancelled`；初始状态 `discuss` 请勿配置自动派发 Agent 的 handoff，避免建单误唤醒）：

```bash
multica issue-status create --key discuss             --name "讨论中"            --description "需求澄清或方案讨论中，等待人工确认或补充决策。"       --category backlog   --color "#64748b" --icon dotted
multica issue-status create --key discuss_in_progress --name "讨论中（Agent）"   --description "Agent 正在进行需求调研、技术方案设计与评审。"        --category started   --color "#3b82f6" --icon half
multica issue-status create --key execute_in_progress --name "开发中（Agent）"   --description "Agent 正在独立工作区持续编码与自测。"               --category started   --color "#6366f1" --icon half
multica issue-status create --key accept_in_progress  --name "验收中（Agent）"   --description "Agent 正在执行独立白盒审查与黑盒自验。"             --category started   --color "#8b5cf6" --icon three_quarters
multica issue-status create --key accept              --name "待人工验收"        --description "自验与评审已完成，等待人工验收确认。"               --category started   --color "#f59e0b" --icon three_quarters
multica issue-status create --key pending_merge       --name "待合入 PR"         --description "已归档并通过验收，PR 已转为 Ready 等待评审合入。"   --category started   --color "#10b981" --icon three_quarters
multica issue-status create --key execute             --name "开发中（疑似阻塞）" --description "处于开发阶段但当前无 Agent 推进，可能阻塞或等待人工介入。" --category unstarted --color "#ef4444" --icon circle
```

按看板列序保存 Change 工作流定义（`change-workflow.json`，非 `agent` 的 `execute` 排在末尾作为疑似阻塞列）：

```json
[
  { "status_key": "discuss" },
  { "status_key": "discuss_in_progress" },
  { "status_key": "execute_in_progress" },
  { "status_key": "accept_in_progress" },
  { "status_key": "accept" },
  { "status_key": "pending_merge" },
  { "status_key": "done" },
  { "status_key": "execute" },
  { "status_key": "cancelled" }
]
```

```bash
multica workflow create --name "SpecTrail Change" --steps-file change-workflow.json
multica project workflow set <CHANGE_PROJECT_ID> "SpecTrail Change"
```

`Topic` 与 `Spike` 项目默认使用内置状态（`in_progress` / `done` / `cancelled`），如需自定义可通过 `statusMap` 覆写。

3. **创建并发布 `.spectrail/docs/multica.json`**：

```json
{
  "schemaVersion": 2,
  "serverUrl": "https://multica.example.com",
  "workspaceId": "<WORKSPACE_UUID>",
  "workspaceSlug": "my-workspace",
  "bindingProperty": "SpecTrail",
  "projects": {
    "topic":  { "projectId": "<TOPIC_PROJECT_UUID>",  "summaryDocs": ["overview.md"] },
    "change": { "projectId": "<CHANGE_PROJECT_UUID>", "summaryDocs": ["summary.md", "requirement.md"] },
    "spike":  { "projectId": "<SPIKE_PROJECT_UUID>",  "summaryDocs": ["notes.md"] }
  }
}
```

通过 `node .agents/skills/spec-trail/cli.mjs doc publish --scope multica -m "docs: configure multica sync"` 校验并发布。可选字段：`webUrl`（前端域名与 `serverUrl` 不同时指定）、`profile`（本机 `multica --profile`）及各项目 `statusMap` 覆写。
