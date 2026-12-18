# 在 Codex App 中使用 SpecTrail

在 SSH 开发机的本仓库根目录执行 `pnpm install:plugin:codex`（Node.js 20+，已安装依赖和支持本地 marketplace 的 Codex CLI）。安装脚本将插件复制到开发机的 `~/.local/share/spectrail-trails/codex`，注册本地市场 `spectrail-local`，安装并启用 `spectrail-trails@spectrail-local`。更新时重新运行同一命令。无需开放端口或安装 Antigravity。

只构建可运行 `pnpm build:plugin:codex`。产物位于 `packages/plugin/dist/codex/`，独立于 Antigravity 的默认构建。生成的 MCP 配置包含目标机器的插件入口绝对路径，移动目录后要重新构建或安装。请保留线程工作目录，不要给 stdio 指定固定的 cwd。

## 在输入框引用任务

在已接入 SpecTrail 的远端项目里新开对话，输入 `@` 并选择 **SpecTrail**。按界面提示用 `Tab` 进入选择器。可输入项目名的一部分，例如用 `folio` 查找 `open-folio`。选中任务后可继续编辑草稿。

按项目目录名筛选，忽略大小写和首尾空白。输入为空或匹配的项目没有任务时，显示全部可用候选。若空输入没有触发查询，输入一个不在项目名中的字符即可。结果依次为活跃 Change、待合入 Change、Topic、Spike。Tab 行为和何时请求候选由 Codex 控制。列出和读取引用不会运行 CLI 或发送消息，引用失效后请重新选择。

当请求来自项目线程时，只显示该工作树的任务。桌面端也可能在已有对话中使用共享线程查询。共享线程没有项目路径时，可搜索开发机上所有明确受信的 SpecTrail 项目的本地任务，在任务名前标明项目，同名项目显示完整路径。选择前请核对项目名。若宿主明确提供唯一受信项目根，则只显示该项目。

入口展示由桌面宿主决定。只有支持 [OpenAI MCP Extensions](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#composer-at-mentions) 的宿主能提供动态选择。工作区未初始化时，先在目标仓库运行 `node .agents/skills/spec-trail/cli.mjs init`，再重开对话。

## 打开会话面板

在对话的侧面板菜单选择 **SpecTrail**。

**新聊天草稿**可能暂时没有项目路径。此时面板按项目分组，直接展示所有受信项目进行中和待合入的任务。项目名相同时用完整路径区分。这里只读取开发机 Codex 配置中明确标为 `trusted` 且根目录有 `.spectrail/workflow.json` 的项目，刷新只重读本地快照。若宿主提供唯一受信项目根，面板仅展示该项目。若宿主提供的范围无效或有歧义，请在目标项目发送首条消息后重新打开面板。

**项目对话**按实际工作目录识别仓库。面板先读取本地快照，随后调用当前仓库的 `node .agents/skills/spec-trail/cli.mjs status --json`。可点击「刷新」或切回面板同步。请只在信任的仓库中使用。该命令会同步文档仓，并可在 PR 已合入时将对应状态写回远端文档仓。

- **点击条目主体**：在受信项目范围内按需调用对应仓库的 `cli share link --json` 生成 OpenFolio 分享链接并通过宿主打开（若宿主不支持打开链接，则在顶部展示可复制链接）。
- 「确认现状」与「检查合入」向当前对话发送指令。
- 「@ 附加」选择一项作为上下文，再次点击取消。直接在输入框移除后也会更新面板。
- 宿主缺少对应能力时隐藏该操作。同步失败时显示原因，保留本地快照。输入框的搜索词不影响侧栏。

## 排查入口

在开发机运行 `codex plugin list` 检查插件是否启用。在远程对话使用 `/mcp` 检查 `spectrail`。若 MCP 已连接且宿主未显示任务列表或会话面板，需核对当前客户端对 SSH 线程的 [动态引用](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#composer-at-mentions) 与 [Thread 入口](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#thread-entrypoint) 的支持。Codex 版没有内联卡片、斜杠命令或绑定 Hook。

卸载可运行 `codex plugin remove spectrail-trails@spectrail-local`。如需取消本地市场注册，运行 `codex plugin marketplace remove spectrail-local`。
