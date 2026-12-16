# open-folio

## 目录结构

- `skill/`：SpecTrail 技能文档源码（中英双语 `*.md` / `*.zh.md` 同目录维护，不直接对外分发）。
- `.agents/skills/spec-trail/`：对外分发产物目录（纯英文技能文档 + 单文件自包含 `cli.mjs`）。
- `packages/core/`：`@open-folio/core` 核心领域模型、Schema 校验、Git/锁/同步引擎与可扩展 PR 平台适配层（`src/platform/`）。
- `packages/cli/`：`@open-folio/cli` 全部 22 个子命令实现与参数/`--help`/格式化层。
- `docs/project/specs/spec-trail/spec.md`：SpecTrail 能力规格入口（工作流模型、文件约定、分发架构，并引用同目录附属契约 `config-demos.md`、`cli-io.zh.md`、`cli-help.zh.md`）。

## 工具命令

```bash
pnpm typecheck      # TypeScript 严格类型检查
pnpm build:skill    # 同步英文 Skill 并打包单文件 .agents/skills/spec-trail/cli.mjs
pnpm test           # 构建并运行核心单元测试与端到端 CLI 集成测试
pnpm token-report   # 用 gpt-tokenizer (o200k_base) 统计 skill/ 与分发产物 token 数
```
