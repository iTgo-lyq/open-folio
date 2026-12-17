# 在 Codex App 中使用 SpecTrail

在 SSH 开发机的本仓库根目录执行 `pnpm install:plugin:codex`（Node.js 20+，已安装依赖和支持本地 marketplace 的 Codex CLI）。安装脚本将插件复制到开发机的 `~/.local/share/spectrail-trails/codex`，注册本地市场 `spectrail-local`，安装并启用 `spectrail-trails@spectrail-local`。更新时重新运行同一命令。无需开放端口或安装 Antigravity。

只构建可运行 `pnpm build:plugin:codex`。产物位于 `packages/plugin/dist/codex/`，独立于 Antigravity 的默认构建。生成的 MCP 配置包含目标机器的插件入口绝对路径，移动目录后要重新构建或安装。请保留线程工作目录，不要给 stdio 指定固定的 cwd。

## 在输入框引用任务

在已接入 SpecTrail 的远端项目里新开对话，输入 `@`，选择 **SpecTrail**，按标题、ID、类型、阶段、分支或 PR 搜索。选择任务后继续编辑草稿。空查询列出当前工作区本地文档仓的进行中任务和待合入 Change。搜索与引用读取不会运行 CLI 或发送消息，引用失效后请重新选择。每个工作树独立定位，查找遇到 Git 根目录即停止。

入口展示由桌面宿主决定。只有支持 [OpenAI MCP Extensions](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#composer-at-mentions) 的宿主能提供动态选择。工作区未初始化时，先在目标仓库运行 `node .agents/skills/spec-trail/cli.mjs init`，再重开对话。
