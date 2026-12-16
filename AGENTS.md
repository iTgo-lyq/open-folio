# AGENTS.md

## 项目与环境

- 本仓库维护 OpenFolio 与 SpecTrail 研发工作流工具，运行环境要求 Node.js 20+ 与 Git，依赖管理使用 `pnpm`。
- 协作分支为 `develop`，发布分支为 `master`；隔离开发与探索使用同级 worktree 目录 `../<项目名>-worktrees/<change|spike>-<id>`。
- 核心设计与契约文档位于 `docs/project/specs/spec-trail/`：[spec.md](docs/project/specs/spec-trail/spec.md)、[config-demos.md](docs/project/specs/spec-trail/config-demos.md)、[cli-io.zh.md](docs/project/specs/spec-trail/cli-io.zh.md)、[cli-help.zh.md](docs/project/specs/spec-trail/cli-help.zh.md)。代码实现与规格文档须保持同步一致。

## 工作流

- 接入独立文档仓后，本仓库研发遵循 `spec-trail` skill：过程 Trail 检出位于 `.spectrail/docs/`（`.gitignore` 忽略），系统 Specs 随代码提交至 `.spectrail/workflow.json` 中 `specsPath` 指定路径。
- **Skill 修改自检与 Token 统计**：每次修改 `skill/` 后，须运行 `pnpm token-report`（`gpt-tokenizer` / `o200k_base`）统计修改前后的精确 token 数及净增减，并在交付说明中报告（估算时须注明口径）。交付前自检并删减废话，重点检查重复描述、过度防御性措辞及不必要的兼容表述。

## SpecTrail 维护与分发

- `skill/` 是技能文档的源码目录，中英双语（`*.md` 与 `*.zh.md`）同目录同步维护，不直接对外分发。
- `.agents/skills/spec-trail/` 为对外分发与公开安装目录：每次修改 `skill/` 或 CLI 后全量同步构建至该目录，剔除全部 `*.zh.md`，仅保留纯英文文档、元数据与打包后的单文件自包含 `cli.mjs`（不做混淆压缩，保留可读多行以减小后续增量 diff；用户侧开箱即用，无需额外安装依赖）。
- **版本号统一**：根 `package.json`、`skill/version.json` 与分发目录中的 `.agents/skills/spec-trail/version.json` 保持同一版本号，对外发布使用该版本。

## CLI 开发约定

- **平台适配可扩展**：PR 平台交互（查询 PR 状态、切换草稿/非草稿等）必须收敛在独立的平台适配层接口中，禁止将 GitHub 特定逻辑散落到主流程代码；默认提供 GitHub 适配实现（可按需调用本机平台 CLI 或 HTTP API，不强限零 HTTP 依赖），确保下游 fork 本仓库时可方便替换或扩展为 GitLab、企业内部代码平台等其他基建。
- **产物精简自包含**：CLI 打包为未混淆的单文件 `.agents/skills/spec-trail/cli.mjs`（保持干净行级 diff 与可审计性），控制依赖规模，避免引入无必要的重型依赖。
- **接口与文档一致**：命令默认输出紧凑纯文本并支持 `--json`，所有输出路径统一使用相对路径；命令面、结构化错误体与 `--help` 文案须与 `docs/project/specs/spec-trail/cli-io.zh.md`、`docs/project/specs/spec-trail/cli-help.zh.md` 及 `skill/SKILL.md` 保持一致。
