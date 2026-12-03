# 接入 SpecTrail

接入需要 Node.js 20+、Git、双仓读写权限及代码 PR 读取权限。GitHub 项目使用已登录的 `gh` 读取 PR。

## 独立文档仓库

准备文档仓库及一条长期分支。空仓可以先提交一次空树建立分支。文档仓根目录存放 `changes/` 和 `archive/`。

在代码集成分支提交 `docs/project/workflow.json`，配置文档仓地址、文档分支及两个不同的代码分支。双仓须使用同一已注册的 Git 平台实例。

```json
{
  "schemaVersion": 3,
  "integrationBranch": "develop",
  "releaseBranch": "main",
  "changeStorage": {
    "repository": "https://github.com/example/project-changes",
    "branch": "main"
  }
}
```

主工作区使用配置的代码集成分支。OpenFolio 的「用仓库地址检查」填写该分支，工作台凭据需具备相应代码和文档仓库的读取权限。

代码仓库的 `.gitignore` 加入 `/docs/project/specs/.changes/`。使用 ripgrep 时可在 `.ignore` 中启用活动 Change 搜索，归档按需定向读取。

```gitignore
!/docs/project/specs/.changes/
/docs/project/specs/.changes/archive/
```

## 初始化工作区

每个代码 clone 执行以下命令。CLI 将文档仓检出到当前 worktree 的 `docs/project/specs/.changes/`，可在该检出上重复执行。

```sh
node .agents/skills/spec-trail/cli.mjs setup init
node .agents/skills/spec-trail/cli.mjs setup check
```

`setup init` 在默认 hooks 目录补齐缺少的入口。使用项目自管 hooks（如 `core.hooksPath`）时，在各自入口串联以下命令，保留 Git 参数、`pre-push` 输入与退出状态，并沿用项目的本机启用方式。

```sh
# post-checkout
node "$(git rev-parse --show-toplevel)/.agents/skills/spec-trail/cli.mjs" setup post-checkout --commit "$2" --kind "$3" >/dev/null || exit $?
# pre-push
node "$(git rev-parse --show-toplevel)/.agents/skills/spec-trail/cli.mjs" setup pre-push >/dev/null || exit $?
```

`git worktree add` 在代码检出后初始化对应的文档检出。后续检出安全快进，遇到本地编辑或分叉时保留现场。初始化失败后可从当前 worktree 重试。代码推送前，`pre-push` 核对待推分支所在 worktree 的文档提交已发布。

项目可在自管 `pre-commit` 入口保留代码暂存区校验，在会修改暂存区的步骤之后调用：

```sh
node "$(git rev-parse --show-toplevel)/.agents/skills/spec-trail/cli.mjs" setup pre-commit >/dev/null || exit $?
```

`setup check` 只读报告配置、资源、已知引用和 hook 入口，可用 `--repo <代码仓目录>` 从其他目录检查。用隔离工作区实测 hooks：新 worktree 检出文档，文档未发布时代码 push 失败，发布后重试成功。

## 从同仓模式迁移

已在代码仓 `docs/project/changes/`、`archive/` 维护 Change 的项目，先完成或取消已移交的 Change，再从集成分支或 Change 分支导出到文档仓的干净检出：

```sh
git fetch origin
node .agents/skills/spec-trail/cli.mjs setup migrate --to <文档仓检出>
```

命令保留原提交、作者和时间，把旧归档改为 `archive/` 路径，从集成分支历史推算 `codeCommit`，并把取消标记换成所属分支上的取消归档。结果只在本地提交，校验失败时目标检出恢复原状。审阅后推送文档分支，再在代码集成分支写入 `changeStorage`、删除 `docs/project/changes/` 与 `archive/`，然后按上文初始化各工作区。这次切换改变了受信文档来源，归档校验会拒绝，由维护者一次性跳过检查合入。

## 受信归档校验

从受信检出运行 CLI。由校验器配置集成分支，固定 PR HEAD 和文档提交。检出待校验代码时关闭 hooks。使用 `--event` 传入平台事件文件，GitHub 默认读取 `GITHUB_EVENT_PATH`。

```sh
git -C "$SPEC_TRAIL_PR_CHECKOUT" -c core.hooksPath=/dev/null checkout --detach "$SPEC_TRAIL_PR_HEAD"
node "$SPEC_TRAIL_TRUSTED_CLI" setup check-pr --repo "$SPEC_TRAIL_PR_CHECKOUT" \
  --event "$SPEC_TRAIL_PR_EVENT" --integration-branch "$SPEC_TRAIL_INTEGRATION_BRANCH" \
  --documents-repo "$SPEC_TRAIL_DOCUMENT_CHECKOUT" --documents-revision "$SPEC_TRAIL_DOCUMENT_COMMIT"
```

私有文档凭据只授予校验器。按项目分支规则设置 required check，验证未归档失败、归档发布后通过、Draft 返工后失败及重新归档后通过。首次接入须提醒：**Change 与发布 PR 均须普通 merge，不开启自动 squash**，按[合并方式检查](../delivery/delivery.md#合并方式检查)核对。

## 新增 Git 平台适配器

OpenFolio 在部署侧注册 `RepositoryProvider`。`parseRepositoryUrl` 限定当前连接的实例，将同仓地址别名解析为同一仓库选择器。

SpecTrail 在 `scripts/core/git-platforms.mjs` 注册 CLI 适配器，GitHub 实现见 `scripts/platforms/github.mjs`。

- `parseRepository(address)` 返回 `instance`、规范仓库名 `fullName` 和 `cloneUrl`。
- `readPullRequests(repo, base)` 返回稳定的 `repositoryId` 和完整 PR 集合，包含源目标仓库 ID、分支、提交及实际合并提交。
- `normalizePullRequestEvent(event)` 返回 `repositoryId` 及源目标 `{repositoryId, ref, sha}`。
- `repositoryIdentity(repo)` 为配置了 `openfolioUrl` 的项目提供生成工作台链接所需的仓库身份。

## 项目入口

在项目的 Agent 入口文件（例如 `AGENTS.md`）登记 SpecTrail：

```markdown
## 工作流

需求、方案、计划、执行与交付遵循 spec-trail skill。Change 和归档由独立文档仓库维护。
```

## 可选绘图 skill

接入时，从当前 Agent 的 skill 列表或全局 skill 目录核对已有安装，并沿用当前会话中的明确选择。尚未安装且尚未明确选择时，询问用户是否全局安装 `document-diagrams`，用于后续需求和技术方案中的文档绘图：

> 是否安装 document-diagrams 绘图 skill？它会安装到全局 skill 目录，方便后续需求和技术方案绘图；不安装也可以继续接入 SpecTrail。

询问时一并展示以下完整命令，用户明确同意后执行：

```bash
npx --yes skills add iTgo-lyq/document-diagrams --skill document-diagrams --global
```

`--yes` 只用于命令执行，不替代用户的安装授权。已安装时跳过。用户拒绝、暂未答复或安装失败时，继续基础接入，实际需要绘图时再处理；失败如实报告。本步骤由 Agent 交互执行，不加入只读 setup 检查器，也不新增项目配置字段。
