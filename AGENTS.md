# AGENTS.md

## 项目简介

- 本仓库维护 **OpenFolio** 与 **SpecTrail**：
  - **OpenFolio**：面向 AI 辅助研发的工程知识与交付协同工作台，用于浏览业务仓 Specs 与追踪研发过程档案。
  - **SpecTrail**：配套的 Agent 工程研发工作流 Skill 与自包含 CLI 工具（核心引擎与平台适配层位于 `packages/core`，CLI 位于 `packages/cli`）。
- 运行环境要求 Node.js 20+ 与 Git，依赖管理使用 `pnpm` Monorepo。
- 本仓库研发遵循 `spec-trail` skill。

## SpecTrail 维护与分发

- `skill/` 为技能文档源码（中英双语 `*.md` 与 `*.zh.md` 同目录同步维护，不直接对外分发）。每次修改 `skill/` 后，须运行 `pnpm token-report`（`gpt-tokenizer` / `o200k_base`）并在交付说明中报告精确 token 变化，交付前自检删减重复、防御性及无必要的兼容表述。
- `.agents/skills/spec-trail/` 为对外分发与公开安装目录：修改 `skill/` 或 CLI 后运行 `pnpm build:skill` 全量构建（剔除 `*.zh.md`，仅保留纯英文文档、元数据与未混淆单文件自包含 `cli.mjs`）。
- **版本号统一**：根 `package.json`、`skill/version.json` 与 `.agents/skills/spec-trail/version.json` 保持同一版本号。

## CLI 开发约定

- **平台适配可扩展**：PR 平台交互必须收敛在独立的平台适配层接口中，禁止将 GitHub 特定逻辑散落到主流程，确保下游 fork 可方便替换为 GitLab 或企业内部平台（默认提供 GitHub 适配实现，不强限零 HTTP 依赖）。
- **产物精简自包含**：CLI 打包为未混淆单文件 `.agents/skills/spec-trail/cli.mjs`（保持干净行级 diff 与可审计性），控制依赖规模，避免引入无必要的重型依赖。
- **接口与契约一致**：命令默认输出紧凑纯文本并支持 `--json`，所有输出路径统一使用相对路径，与对应 Specs 及 `skill/SKILL.md` 保持一致。
