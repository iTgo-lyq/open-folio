# SpecTrail 任务选择插件

Antigravity 与 Codex 共用本地快照、条目信息、CLI 同步和面板交互。两者分别构建安装，不共享会话绑定或预取文件。版本以根 `package.json` 为准。

## 任务与同步

- 首帧读取当前工作区 `.spectrail/docs` 的活跃 Change、Topic、Spike 及 `archive/changes` 下状态为 `archived` 的 Change。已定位项目的正常对话刷新运行目标仓库的 `node .agents/skills/spec-trail/cli.mjs status --json`。该命令可能向远端文档仓写回已合入状态，遵循 [CLI 契约](../cli-io.zh.md)。
- 同步后按当前快照和 CLI 清单展示。活跃 Change 和 Spike 的 ID 取自对象，Topic 直接返回 ID。待合入项不含归档目录，按 ID 和 PR 匹配归档元数据。保留真实相对目录以区分不同日期的同名记录。离线时展示本地快照和告警。
- 面板支持手动及切回可见时刷新。按宿主能力开放向当前对话发送「确认现状 / 检查合入」和单选上下文附加。没有文档预览或跳转。

## 宿主边界

- Antigravity 提供 `show_active_trails` 内联卡片及 `aux_pane` 入口。Hook 记录会话工作区并预取，支持手动绑定。
- Codex 在 SSH 开发机使用线程 cwd 启动 stdio。就近识别 `.spectrail/workflow.json`，止于 Git 根，不从插件位置推断仓库或接受工具覆盖路径。未接入的项目候选列表为空，面板显示未接入提示。
- Codex 通过 `openai/mentions` 声明 `search_trails`，接收字符串 `query`，去除首尾空白后按项目目录名做不区分大小写的子串匹配。空查询或无匹配任务时返回允许范围内全部任务。`structuredContent.items` 按活跃 Change、待合入 Change、Topic、Spike 的顺序返回 MCP 资源链接。列出和读取引用只用本地快照。Tab 行为和发起请求的时机由宿主控制。引用包含工作区摘要及任务目录身份，按当前快照完整匹配后返回精简文本。引用读取重新核验范围和完整 URI，拒绝过期、已撤信和超出当前范围的引用。
- 桌面输入框可能使用独立于当前对话的共享线程。普通项目线程只访问当前工作树。主目录共享线程没有工作区且未声明 MCP roots 或返回空根时，列出所有显式受信的 SpecTrail 项目的本地候选，标明项目名，同名项目改用完整路径。唯一受信根限定单个项目，多根、无效根或查询失败时不返回候选。面板临时选择不影响输入框。
- Codex 的 `open_trails_pane` 注册 `openai/ui` 的 `thread` 入口，空参打开 `ui://spectrail/pane.html`。普通项目面板空参调用 `sync_trails`，用 `openai/title` 标注附加内容并响应宿主移除通知。无内联卡片、斜杠命令或绑定 Hook。
- SSH 新聊天的临时线程可能从主目录启动。若主目录没有对应工作区，面板只检查 `$CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`）中显式受信的项目根。唯一的 MCP 本地根与可信项目准确匹配时直接预览，否则列出已接入项目让用户选择。即使只有一个候选也不猜测。
- 草稿通过 `sync_trails({previewId})` 读取项目的本地快照。每次按工作区摘要重新核验信任，不接受外部路径，不运行 CLI。切换项目或失去信任时清理本面板附加。选择不跨面板共享，不影响工作区动态引用或真实线程。
