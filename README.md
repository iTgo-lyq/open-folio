# open-folio

## 目录结构

- `skill/`：SpecTrail 技能文档源码（中英双语 `*.md` / `*.zh.md` 同目录维护，对外分发时剔除中文并打包压缩 CLI）。
- `docs/architecture-v2.md`：v2 工作流模型与文件约定。
- `docs/config-demos.md`：4 份配置文件与状态 JSON 示例（`workflow.json`、`topic.json`、`change.json`、`spike.json`）。
- `docs/cli-io.zh.md`：v2 CLI 输入输出设计。
- `docs/cli-help.zh.md`：v2 CLI 顶层与全部子命令 `--help` 输出设计。

## 工具命令

```bash
pnpm token-report   # 用 gpt-tokenizer (o200k_base) 统计 skill/ 文档 token 数
```
