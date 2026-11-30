# 接入 SpecTrail

SpecTrail 使用独立文档仓库维护 Change。接入需要 Node.js 20+、Git、可读写的代码与文档远端，以及读取代码 PR 的权限。本地 CLI 使用已登录的 `gh` 核对 GitHub PR。

## 独立文档仓库

准备文档仓库及一条长期分支。空仓可以先提交一次空树建立分支。文档仓根目录存放 `changes/` 和 `archive/`。

在代码集成分支提交 `docs/project/workflow.json`，填入文档仓的 GitHub HTTPS 地址和文档分支，以及名称不同的代码集成分支和发布分支。分支名称按项目约定填写。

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

`setup init` 在默认 hooks 目录补齐缺少的入口。使用项目自管 hooks 时，在各自入口串联以下命令，保留 Git 参数、`pre-push` 输入与退出状态。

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

`setup check` 只读报告配置、资源、已知引用和 hook 入口，也可从其他目录用 `--repo <代码仓目录>` 指定项目。使用隔离工作区验证实际 hooks，包括检出后创建文档仓、代码 push 遇到未发布文档时失败，以及发布文档后重试成功。登记配置和自管 hook 后，为新的 clone 记录本机启用命令。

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

## 受信归档校验

由受信 CI 或已获授权的本地校验器获取固定的文档远端提交，并按[交付指引](../delivery/delivery.md#独立文档仓库的交付)核对实际代码 PR。文档仓凭据由校验器使用，校验器从受信来源加载脚本，把 PR 的 Git 内容作为数据读取。验证未发布归档、归档发布、Draft 返工和重新归档。按项目的分支规则设置 required check，并核对 Change 和发布 PR 使用普通 merge。
