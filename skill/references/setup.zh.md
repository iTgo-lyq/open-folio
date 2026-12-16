# SpecTrail v2 接入说明

SpecTrail v2 仅支持**独立文档仓库模式**，需 Git、Node.js 20+、代码仓与文档仓读写权限，以及本机平台 CLI（如已登录的 `gh`）读取 PR。

## 1. 准备独立文档仓与 `.spectrail/workflow.json`

1. 创建独立文档仓库及一条长期分支（如 `main`）。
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

## 2. 初始化工作区、Hooks 与受信归档 CI

- 每个代码 clone 运行 `init` 检出最新 `.spectrail/docs/` 并接入 hooks：
  - `pre-push`：先解析待推引用（`spike/*` 与纯删除远端分支跳过文档仓同步直接放行）；推送正式 `change/*`/`topic/*` 前检查分支与当前工作区一致且 `.spectrail/docs/` 干净已推送；直推 `integrationBranch`/`releaseBranch` 时校验所有新增提交均含经用户确认的 `[skip-spectrail]` 标记；
  - `pre-commit`：校验暂存的 `.spectrail/workflow.json` 并拦截误暂存 `.spectrail/docs/`。
- 使用 `core.hooksPath` 或 hook 管理器时，在项目自管入口串联 CLI 校验并透传非零退出码。
- **活跃 Topic 分支保护**：请勿对启用独立分支的活跃 `topic/*` 开启“PR 合入后自动删除源分支”（或在分支保护规则中禁止删除 `topic/*`），避免多批次合入期间丢失 Topic 集成分支。
- **受信归档 CI**：代码仓 PR 门禁工作流监听 `pull_request: [opened, synchronize, reopened, ready_for_review]`；在受信检出的代码仓目录下将文档仓检出到 `.spectrail/docs/`，传入 `--pr-url` / `--head-branch` / `--base-branch` 运行 `ci check-pr`，私有文档只读凭据仅授予校验器。
