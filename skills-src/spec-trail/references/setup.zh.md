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

3. 在代码仓 `.gitignore` 加入 `.spectrail/docs/`，将过程 Trail 仓与代码追踪的 `<specsPath>/`（系统 Specs）彻底分离；在 `.gitattributes` 加入 `.agents/skills/spec-trail/cli.mjs linguist-generated=true`，使 PR 默认折叠 CLI 更新 diff；另推荐在代码仓根目录添加 `.ignore`（`!/.spectrail/docs/`、`/.spectrail/docs/.git/`、`/.spectrail/docs/archive/`），并在文档仓根目录添加仅含 `archive/` 的 `.ignore`，使 IDE、`rg`/`fd` 与 AI 搜索工具无论从代码仓根目录还是定向检索 `.spectrail/docs/` 都可覆盖活跃 Trail 并屏蔽历史归档与嵌套 `.git/`。
4. 在项目 Agent 入口（如 `AGENTS.md`）登记：项目研发遵循 `spec-trail` skill，过程 Trail 目录位于 `.spectrail/docs/`。同源仓库 `iTgo-lyq/open-folio` 另配套发布 5 个可选专项 Skill（`requirement-clarify`、`tech-design`、`frontend-development`、`code-review`、`blackbox-acceptance`），可按需通过 `npx skills add iTgo-lyq/open-folio --skill '*' --agent universal claude-code --copy -y`（或 `--agent codex`）一并安装。

## 2. 初始化工作区与本地 Git Hooks

- 每个代码 clone 运行 `init` 检出最新 `.spectrail/docs/` 并接入 hooks（启用 `submodules.enabled: true` 时同时为本地已初始化的受管子模块安装 `pre-push` 护栏，不主动初始化未检出子模块）：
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

当文档仓存在 `.spectrail/docs/multica.json` 且本机 `multica` CLI 已登录时，SpecTrail 会在发布与终态检查点自动同步 `Topic`、`Change`、`Spike` 的状态、`Change.urgency` ↔ 原生 `priority`（`urgent`/`high`/`medium`/`low`/`none`；常规写/发布点以 Multica 为准静默回写，`cli change update --urgency` 实时核对冲突并支持 `--force` 覆盖推送）、跨项目父子与 `dependsOn` 关系、受管摘要区块（`## SpecTrail` … `*Managed by SpecTrail*`）、PR 关联与 `acceptance.html` / `acceptance.md` 附件。未配置 `multica.json` 时静默跳过；一旦启用，任意 Multica 配置或 CLI/接口故障均严格阻断后续操作并在主工作区写入 `.spectrail/multica-sync-failed.json` 锁文件，阻止后续 CLI 动作直至修复环境并运行 `cli multica verify` 实测通过解锁。

1. **创建唯一绑定自定义属性**（工作区管理员）：

```bash
multica property create --name "SpecTrail" --type text
```

2. **创建独立的 Change 工作流与看板标签**（`topic`、`change`、`spike` **必须**使用彼此不同的项目 ID；使用 `workflow create` 的内联 `new_status` 建状态可保持内置 `Default` 工作流不被改动；`multica workflow create` 缺省时会自动补充 `todo`/`done`/`cancelled`；初始状态 `discuss` 请勿配置自动派发 Agent 的 handoff，避免建单误唤醒）：

按看板列序保存 Change 工作流定义（`change-workflow.json`，共 4 个自定义状态）：

```json
[
  { "new_status": { "name": "Discuss", "category": "backlog", "color": "#64748b", "icon": "dotted" } },
  { "new_status": { "name": "Execute", "category": "started", "color": "#6366f1", "icon": "half" } },
  { "new_status": { "name": "Accept", "category": "started", "color": "#f59e0b", "icon": "three_quarters" } },
  { "new_status": { "name": "Pending Merge", "category": "started", "color": "#10b981", "icon": "three_quarters" } },
  { "status_key": "done" },
  { "status_key": "cancelled" }
]
```

创建并绑定工作流，然后把状态展示名与描述更新为中文（Key 保持不变）：

```bash
multica workflow create --name "SpecTrail Change" --steps-file change-workflow.json
multica project workflow set <CHANGE_PROJECT_ID> "SpecTrail Change"

multica issue-status update discuss       --name "讨论中"     --description "需求澄清或方案讨论中，等待人工确认或补充决策。"
multica issue-status update execute       --name "开发中"     --description "代码开发与自测阶段。"
multica issue-status update accept        --name "待人工验收" --description "自验与评审阶段，或等待人工验收确认。"
multica issue-status update pending_merge --name "待合入 PR"  --description "已归档并通过验收，PR 已转为 Ready 等待评审合入。"
```

创建 2 个原生看板标签（用于标记 `substage: "agent"` 与 `execute` 非 `agent` 的疑似阻塞态，避免拆分过多状态列）：

```bash
multica label create --name "Agent Working" --color "#8b5cf6" --description "Agent 正在高强度主理当前任务"
multica label create --name "疑似阻塞"       --color "#ef4444" --description "处于开发阶段但当前无 Agent 推进，可能阻塞或等待人工介入"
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
    "change": {
      "projectId": "<CHANGE_PROJECT_UUID>",
      "summaryDocs": ["summary.md", "requirement.md"],
      "agentLabelId": "<AGENT_WORKING_LABEL_UUID>",
      "blockedLabelId": "<BLOCKED_LABEL_UUID>"
    },
    "spike":  { "projectId": "<SPIKE_PROJECT_UUID>",  "summaryDocs": ["notes.md"] }
  }
}
```

通过 `node .agents/skills/spec-trail/cli.mjs doc publish --scope multica -m "docs: configure multica sync"` 校验并发布。可选字段：`webUrl`（前端域名与 `serverUrl` 不同时指定）、`profile`（本机 `multica --profile`）及各项目 `statusMap` 覆写。

4. **开启看板卡片属性显示（推荐）**：进入各项目 Multica 看板右上角 **Display（显示）** 菜单，勾选自定义属性 `SpecTrail`，并确认已开启 **Priority**、**Labels** 与 **Pull Requests**，以便卡片直接露出 Trail 标识、优先级、标签与关联 PR。

## 5. 可选：接入 Multica 传话筒（纯血 Agent 转发）

如需在 Multica 任意项目的 Issue 或 Chat 中直接驱动本机原生「纯血」Coding Agent（以本地业务仓为 `cwd` 完整加载仓内 `AGENTS.md`、`.agents/skills/` 与本机插件），可配置轻量**传话筒 Agent** 经 `acpx` 转发：

1. **在项目内配置 acpx**（Node.js 20+，`acpx` 0.27+ 在传话筒 PATH 中）。把模型转发定义放在传话筒 `cwd` 下的 `.acpxrc.json`，从 `~/.acpx/config.json` 移除对应定义。两处的 Agent 会合并，项目同名项覆盖全局项。机器专用配置请在本地排除提交。

   同一个适配器使用不同环境时，acpx 要求持久会话的启动命令不同。仅改别名或会话名无效。以下 Unix 示例用 `env` 在完整 argv 中写入固定的 `RELAY_ID`，与下方 `relay_id` 一致。请替换为实际路径，勿把凭据放进 argv。

   ```json
   {
     "ttl": 1800,
     "agents": {
       "primary": {
         "argv": ["env", "RELAY_ID=primary", "codex-acp"],
         "env": { "CODEX_HOME": "/abs/home/.codex" }
       },
       "review": {
         "argv": ["env", "RELAY_ID=review", "codex-acp"],
         "env": { "CODEX_HOME": "/abs/home/.codex-review" }
       }
     }
   }
   ```

   在项目根目录用同一临时名称验收。每个 Agent 两次返回的 `acpxRecordId` 应相同，不同 Agent 的记录应不同。启动命令变更可能导致旧会话无法续接，迁移前先完成在途任务。

   ```sh
   name="relay-check-$$"
   for agent in primary review; do
     for pass in 1 2; do
       acpx --cwd "$PWD" --format json "$agent" sessions ensure --name "$name"
     done
   done
   for agent in primary review; do
     acpx --cwd "$PWD" "$agent" sessions close "$name"
   done
   ```

   `ttl` 是队列进程的空闲超时，单位为秒。传话筒依次使用项目配置、`~/.acpx/config.json` 和默认的 1800 秒（30 分钟）。设为 `0` 可让进程空闲时持续运行。已运行的进程沿用启动时的 TTL。传话筒提交消息时固定传入 `--approve-all`。会话数据存放在用户的 `~/.acpx/`。

2. **可选：启动平级宿主 Relay Broker**（推荐用于 DSH/Codex 传话筒，或纯血 Agent 需要宿主 `*TOKEN*`/`*KEY*`/`*SECRET*`/`*PASSWORD*` 环境变量的场景）：
   - 默认零配置下，`relay.mjs` 已自动剥离 Multica 任务态变量（`MULTICA_*` 仅保留 `MULTICA_CA_BUNDLE`、`multica-task-*` 临时/隔离目录、`DSH_*`、Claude/Codex/Cursor 嵌套标记与 Git 任务覆写）并在目标业务仓 `--cwd` 中拉起 `acpx`，开箱即可避免过期 task token 等污染。
   - 但 DSH / Codex 等外层传话筒运行时默认会提前剥离宿主凭据类环境变量（`/KEY|PASSWORD|SECRET|TOKEN/i`）。如需让纯血 Agent 100% 保留原生宿主环境并共享整机多仓库、多引擎异步并发派发，在**干净宿主终端**（切勿在 Multica 任务内）启动一次用户级 Broker 即可，`relay.mjs` 会自动探测并优先走 `~/.acpx/relay-broker.sock`：

```bash
# 后台幂等启动（另支持 `broker status` / `broker stop`）
node /abs/path/to/repo/.agents/skills/spec-trail/scripts/relay.mjs broker start

# 前台模式（适合挂入 supervisord / launchd / systemd --user 常驻托管）
node /abs/path/to/repo/.agents/skills/spec-trail/scripts/relay.mjs broker run
```

3. **在 Multica 创建轻量传话筒 Agent**：
   - **推荐最佳实践（极简 DSH + 中等思考 + 原生 `AGENTS.md` 注入）**：
     - 推荐使用极简 **DSH（`dsh`）** 运行时搭配轻量快速模型与**中等思考**（`thinking_level: medium`）。在 `~/.dsh/profiles/multica/cordis.patch.yml` 禁用未使用的重型插件（`subagent`、`agent-team`、`ptc-runtime`、`workflow-ptc`、`plan-mode`、`tool-todo`、`goal`、`web`、`jobs`、`tool-fs-search`、`session-title-llm` 等），并将 `bash-sandbox.config` 设为 `timeoutMs: 960000`（16 分钟，覆盖 `relay.mjs` 默认 900s / 15 分钟短等窗口）与 `maxTimeoutMs: 1200000`（20 分钟；DSH 默认 `maxTimeoutMs` 为 `600000` 且会将 `timeoutMs` 截断到该上限）。
     - 通过独立 `DSH_AGENTS_HOME` 软链接把 `multica-relay.md` 原生注入为 `AGENTS.md`（启动即加载、零首轮读文件开销、原文件更新实时生效，且顺带屏蔽无关的 `~/.agents/skills/` 扫描）：

```bash
mkdir -p ~/.dsh/relay-agents-home
ln -sf /abs/path/to/repo/.agents/skills/spec-trail/references/multica-relay.md ~/.dsh/relay-agents-home/AGENTS.md
```

     - 设置传话筒环境变量 `{"DSH_AGENTS_HOME": "/abs/home/.dsh/relay-agents-home"}`。不支持原生注入时，在下方声明后补充首轮读取并遵守 `/abs/path/to/repo/.agents/skills/spec-trail/references/multica-relay.md` 的指令。

   所有运行时都在 Multica **Instructions** 中明确角色边界，避免平台通用研发流程覆盖传话职责。将下方参数换成实际值。

```markdown
You are a relay only. This role takes precedence over the generic coding workflow.
Quick-create: create one issue from the supplied input and exit. Keep the original request and links verbatim in the body.
Issue and Chat: follow the Multica Pure-Agent Relay Guide. Forward requests via relay.mjs send. Poll existing work on wakeup. Handle only the guide's platform and session operations directly.
Never investigate or implement tasks, open task links, inspect repositories or host configuration, start the host relay broker yourself, or search for credentials.
If forwarding fails, report the safe error summary (and if a host relay broker error occurs, remind the user to start or restart the broker manually in a clean host terminal) and stop. Do not retry, take over, or change issue status on your own.

- `cwd`: `/abs/path/to/repo`
- `agent`: `primary`
- `relay_id`: `primary`
```

4. **同一 Issue 多引擎/多角色协同（可选）**：
   - 为不同引擎或角色分别建传话筒并配不同的 `relay_id`（如 `neon` 配 `antigravity`、`codex` 配 `codex`），可按需在平台追加非通用自定义指令。拉入同一 Issue 时自动按 `issue-<id>-<relay_id>` 隔离会话；避免同时让两个传话筒并发修改同一份 Git worktree 代码。

## 6. 可选：接入 Git Submodule 协同交付

1. **在主仓 `.spectrail/workflow.json` 开启开关**：

```json
"submodules": {
  "enabled": true,
  "ignore": ["third_party/restricted-creds"],
  "branches": { "packages/special": "main" }
}
```

   - `ignore` 同时从 PR 门禁与 `workspace-guard` 未暂存脏状态检查中排除受限凭证或非交付子模块（暂存区 gitlink 变更仍会拦截）。
   - `branches` 可覆写指定子模块的集成目标分支（默认回退：`.gitmodules` 的 `branch` -> `workflow.integrationBranch`）。

2. **主仓 CI**：
   - `cli ci check-pr` 纯离线基于三点 gitlink diff 校验改动受管子模块是否均已登记 `change.json.submodulePrs`（须 `fetch-depth: 0` 并拉取 `base`/`head` 引用；无需检出子模块）。
   - 配套增加宿主仓联网校验：检查改动的 gitlink 提交已合入对应子模块远端目标分支且未回退历史。

3. **子模块仓库保护与 CI**：
   - 为每个受管子模块的集成分支开启保护分支 / Ruleset（禁直推、禁强推、禁删分支；启用专属 `topic/*` 时关闭 `delete_branch_on_merge`）——本地 `pre-push` hook 仅防误操作。
   - 子模块 PR 只需运行常规构建/测试 CI，**不要**在子模块内运行 `cli ci check-pr`。
   - 若启用 Multica，请将受管子模块仓库一并接入 Multica，以便 Change Issue 正确关联展示子模块 PR。
