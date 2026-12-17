# open-folio

## 目录结构

- `skills/`：技能文档源码（按 `<name>/` 分目录维护中英双语 `*.md` / `*.zh.md`，不直接对外分发）。
- `.agents/skills/`：对外分发产物目录（纯英文技能文档；其中 `spec-trail/` 含单文件自包含 `cli.mjs`）。
- `apps/web/`：`@open-folio/web`（Next.js App Router）OpenFolio 工作台，浏览业务仓 Specs 与 SpecTrail v2 Trails。
- `packages/ui/`：`@open-folio/ui` 共享 React 基础组件库与样式 Token。
- `packages/core/`：`@open-folio/core` 核心领域模型、Schema 校验、Git/锁/同步引擎与可扩展 PR 平台适配层（`src/platform/`）。
- `packages/plugin/` 提供 [Codex 动态引用和 Thread 面板](packages/plugin/CODEX.md) 及 [Antigravity 内联卡片和辅助面板](packages/plugin/README.md)。
- `packages/cli/`：`@open-folio/cli` 全部 22 个子命令实现与参数/`--help`/格式化层。
- `docs/project/specs/`：本仓库业务规格树（`spec-trail/`、`workbench/`、`ui-kit/`）。

## 安装 SpecTrail Skill

```bash
npx skills add iTgo-lyq/open-folio --skill spec-trail --agent codex --copy -y
npx skills add iTgo-lyq/open-folio --skill spec-trail --agent universal claude-code --copy -y
```

## 工具命令

```bash
pnpm typecheck        # 全仓 TypeScript 严格类型检查
pnpm build:skill      # 同步 skills/ 英文产物至 .agents/skills/ 并打包 spec-trail/cli.mjs
pnpm ui:dev           # 启动 @open-folio/ui 独立组件预览（127.0.0.1:10683）
pnpm ui:build         # 构建 @open-folio/ui 组件预览产物
pnpm dev:web          # 启动 OpenFolio Web 工作台开发服务（127.0.0.1:10681）
pnpm build:web        # 构建 OpenFolio Web 工作台生产产物
pnpm test             # 构建并运行核心、CLI、插件与 Web 自动化测试
pnpm token-report     # 用 gpt-tokenizer (o200k_base) 统计 skills/ 与分发产物 token 数
pnpm release:prepare  # 发版前校验并按需自动补丁号 +1（支持 --minor / --major / --check）
```
