# AGENTS.md

## 项目简介

- 本仓库维护 **OpenFolio** 与 **SpecTrail**：
  - **OpenFolio**：面向 AI 辅助研发的工程知识与交付协同工作台，用于浏览业务仓 Specs 与追踪研发过程档案。
  - **SpecTrail**：配套的 Agent 工程研发工作流 Skill 与自包含 CLI 工具（核心引擎与平台适配层位于 `packages/core`，CLI 位于 `packages/cli`）。
- 运行环境要求 Node.js 20+ 与 Git，依赖管理使用 `pnpm` Monorepo。
- 本仓库研发遵循 `spec-trail` skill。

## Skills 维护与分发

- `skills-src/<name>/` 为自建技能文档源码（中英双语 `*.md` 与 `*.zh.md` 同目录同步维护，不直接对外分发；刻意避开 `skills/` 目录名以免被 `npx skills add` 优先扫描劫持）。每次修改 `skills-src/` 后，须运行 `pnpm token-report`（`gpt-tokenizer` / `o200k_base`）并在交付说明中报告精确 token 变化，交付前自检删减重复、防御性及无必要的兼容表述。
- `.agents/skills/<name>/` 为对外分发与公开安装目录：修改 `skills-src/` 或 CLI 后运行 `pnpm build:skill` 全量构建（剔除 `*.zh.md`，仅保留纯英文文档；其中 `spec-trail` 另生成 `version.json`、统一插件包 `plugin/` 与未混淆单文件自包含 `cli.mjs`）。根目录 `skills-lock.json` 用于登记本仓开发自用的第三方 Skill（如 `frontend-design`、`shadcn`），使 `npx skills add` 对外分发列表仅暴露自建 Skill。
- **版本真源与发布**：仅根 `package.json` 维护项目版本号（唯一真源），全部自建 Skill 统一随版本演进。
  - **大/中版本主动升版**：涉及**不兼容更新**时主动将主版本号（major）+1，涉及**较大功能特性**时主动将次版本号（minor）+1，并运行 `pnpm build:skill` 同步分发产物。
  - **日常补丁自动 +1 与发布**：日常修复与小改动无需手动改版本；发起 `develop -> master` 发版 PR 前执行 `pnpm release:prepare`（若根 `package.json` 未高于最新 `v*` Tag，则自动补丁号 `+1` 并重建 `.agents/skills/`）。合入 `master` 后由 `.github/workflows/release.yml` 自动校验、打 `v<version>` Tag 并发布无附件的轻量 GitHub Release（含变更日志与全部自建 Skill 安装说明）。

## CLI 开发约定

- **平台与存储适配可扩展**：PR 平台交互收敛在 `packages/core/src/platform/`，对象存储交互收敛在轻量薄层 `packages/core/src/storage/`（默认提供零第三方依赖的 Cloudflare R2 实现，provider 专属配置由各实现自行校验），禁止将特定平台/存储逻辑散落到主流程，确保下游 fork 可方便替换为 GitLab 或企业内部平台/存储。
- **产物精简自包含**：CLI 打包为未混淆单文件 `.agents/skills/spec-trail/cli.mjs`（保持干净行级 diff 与可审计性），控制依赖规模，避免引入无必要的重型依赖。
- **接口与契约一致**：命令默认输出紧凑纯文本并支持 `--json`，所有输出路径统一使用相对路径，与对应 Specs 及 `skills-src/spec-trail/SKILL.md` 保持一致。

- **文档仓静态媒体素材规范**：图片、录屏、音频等二进制静态素材不要无脑堆砌进独立文档仓（`.spectrail/docs`），须优先通过 `node .agents/skills/spec-trail/cli.mjs media upload <file...> --rm` 上传至对象存储并在文档/原型中引用公开 URL；本地 `.env` 凭据（见 `.env.example`，仅 3 项 `R2_*`）放主工作区根目录（`chmod 600`，严禁入库或输出日志）；若凭据缺失，**必须先向用户确认**（补齐 `.env` 或经明确授权后再使用 `doc publish --allow-media`），严禁 Agent 擅自跳过检查。

## OpenFolio 开发机常驻服务运维

- 本仓库 OpenFolio Web（`apps/web`）常驻托管在当前开发机生产模式，默认监听 `[::]:11117`（复用本机现有 Merlin 代理链接），通过根命令 `pnpm service:start|stop|restart|status|logs` 管理（支持 `OPENFOLIO_HOST` / `OPENFOLIO_PORT` / `OPENFOLIO_DATA_DIR` 覆盖）。
- **合入 `develop` 后必须重启服务**：每次将涉及 `apps/web` 或 `packages/ui` 的 Change 合入 `develop` 并快进主工作区后，须在主工作区执行 `pnpm service:restart`（采用双槽无中断重建并平滑切换，待双栈探活通过）。
- **安全红线**：严禁将 Merlin 公开代理 URL 写入仓库代码、文档、Specs、Trail 或运行日志。

## 常用研发命令

- 目录布局：`skills-src/`（自建 Skill 双语源码）、`.agents/skills/`（纯英文分发产物）、`apps/web/`（`@open-folio/web`）、`packages/ui/`（`@open-folio/ui`）、`packages/core/`（`@open-folio/core`）、`packages/cli/`（`@open-folio/cli`）、`packages/plugin/`（Antigravity/Codex 任务选择插件）、`docs/project/specs/`（本仓 Specs）。

```bash
pnpm typecheck        # 全仓 TypeScript 严格类型检查
pnpm build:skill      # 同步 skills-src/ 英文产物至 .agents/skills/ 并打包 spec-trail CLI 与插件
pnpm ui:dev           # 启动 @open-folio/ui 独立组件预览（127.0.0.1:10683）
pnpm ui:build         # 构建 @open-folio/ui 组件预览产物
pnpm dev:web          # 启动 OpenFolio Web 工作台开发服务（127.0.0.1:10681）
pnpm build:web        # 构建 OpenFolio Web 工作台生产产物
pnpm test             # 构建并运行核心、CLI、插件与 Web 自动化测试
pnpm token-report     # 用 gpt-tokenizer (o200k_base) 统计 skills-src/ 与分发产物 token 数
pnpm release:prepare  # 发版前校验并按需自动补丁号 +1（支持 --minor / --major / --check）
```
