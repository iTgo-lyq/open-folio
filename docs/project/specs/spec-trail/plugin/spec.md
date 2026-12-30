# SpecTrail 任务选择插件

Antigravity 与 Codex 共用零 `zod`/`ajv`/MCP SDK 运行时依赖的统一插件包（手写 JSON-RPC 2.0 stdio 服务端与 `postMessage` 客户端，仅保留轻量 `smol-toml` 解析 Codex 配置），随 `pnpm build:skill` 以未混淆单运行时产物（`server.mjs`、`ui.html`、`hook.mjs`、`meta.json` 与静态资产）打包分发至 `.agents/skills/spec-trail/plugin/`。各宿主通过 `--host antigravity|codex` 启动同一 `server.mjs`，不共享会话绑定或预取文件。

## 发行元信息、多 CLI 探测与自动更新

- **上下游版本真源**：根 `package.json` 的 `version` 与可选 `spectrail` 配置块决定 `plugin/meta.json` 中的 `origin`（上游默认 `"upstream"`）、`version`、`upstreamBaseVersion`（上游默认等于 `version`；下游 fork 必须显式声明合法 SemVer，否则构建失败）、`cliPriority` 与 `extraCodexEnvVars`。每个宿主安装目录均在 `dist/meta.json` 放置与 `server.mjs` 同目录的元信息。
- **用户级个人偏好**：集中存储于 `~/.config/spectrail/config.json`（支持 `SPECTRAIL_CONFIG` / `XDG_CONFIG_HOME` 覆盖，由同目录 `.plugin.lock` 串行保护写操作），不写入业务仓；同时承载可选的 `updateCheck` 偏好（`enabled` / `ignoredVersion`），所有插件写操作均保留该字段不覆盖。损坏时显式报错拒绝覆盖。
- **多 CLI 探测优先级**：插件刷新仓库状态时按「用户 `config.json` 的 `cliPriority` → 同目录 `dist/meta.json` 的 `cliPriority` → 兜底 `.agents/skills/spec-trail/cli.mjs`」依次查找首个安全相对路径存在的 CLI 入口，执行 `node <cli> status --json --skip-plugin-check` 避免程序化静默刷新触发全局插件写入，让插件自动更新集中由 Agent 交互调用 `cli status` 触发；新版 CLI 对 `--skip-plugin-check` 亦同步跳过远端版本更新检查，保持对旧版 CLI 仓库零破坏兼容。
- **`cli status` 检查与更新状态机**（仅读本地小文件，无额外网络开销；传入 `--skip-plugin-check` 时在全部路径直接跳过）：
  - **首次未配置**：绝不自动探测宿主目录或静默安装；输出待办提示 Agent 询问用户是否启用及明确支持的宿主（同意走 `cli plugin install --hosts <列表>`，拒绝走 `cli plugin disable` 后续静默）。
  - **偏好源自动更新**：`enabled: true` 且当前仓库插件属于 `preferredOrigin`，若存在更高 SemVer、已选宿主产物缺失，或从临时 `--force` 切回偏好源且 `upstreamBaseVersion` 不低于已装基线时，自动原子更新全部已选宿主、清空 `ignoredUpstreamVersion`，并同步在 `statusLine` 与 `actions`（待办）中要求 Agent 明确提醒用户在对应宿主重载或重启插件（宿主含 `antigravity` 时附带 `[SpecTrail](customization://spectrail-trails)` 快捷链接提示）。
  - **非偏好上游超前提醒**：当前仓库为 `upstream` 且 `version > installed.upstreamBaseVersion` 时，若尚未忽略该版本，输出提醒供用户决定同步下游、`cli plugin install --force` 临时切换或 `cli plugin ignore-upstream <version>` 忽略；此后任意一次实际插件安装/更新成功都会清空 `ignoredUpstreamVersion`。

## 任务与同步

- 首帧读取当前工作区 `.spectrail/docs` 的活跃 Change、Topic、Spike 及 `archive/changes` 下状态为 `archived` 的 Change。已定位项目的正常对话刷新运行探测到的目标仓库 `cli status --json --skip-plugin-check`。该命令可能向远端文档仓写回已合入状态，遵循 [CLI 契约](../cli-io.zh.md)。
- 同步后按当前快照和 CLI 清单展示。活跃 Change 和 Spike 的 ID 取自对象，Topic 直接返回 ID。待合入项不含归档目录，按 ID 和 PR 匹配归档元数据。保留真实相对目录与目录名 `trailRef`（并用于 `key` 唯一标识）以区分不同日期的同名记录。活跃 Change 设置 `substage: "agent"` 时，阶段文案统一呈现 `<阶段> · Agent 主理中`（并使用强调胶囊样式）且透传至 `@` 引用与上下文芯片。离线时展示本地快照和告警。
- Antigravity 与 Codex 复用同一份未压缩 `ui.html`（服务端按宿主与视图注入 `data-host` 与 `data-surface`），支持手动及切回可见时刷新；按宿主能力开放向当前对话发送「确认现状 / 检查合入」与单选上下文附加。点击 Trail 主体区时不在插件内自行解析或内嵌渲染文档，而是通过 app-only 工具 `resolve_trail_share_link` 按需调用目标仓库探测到的 `cli link --id <trailRef> --kind <kind> --json`（仅在目标仓仍为旧版 CLI 不识别 `link` 时单次回退 `cli share link --id <trailRef> --kind <kind> --json`）并严格校验无凭据 `http(s)` `webUrl`：Antigravity（侧边面板与内联卡片）优先通过 `com.google.antigravity/toggle-aux-pane`（`browserView`，4 秒短超时）在内置浏览器新标签打开，失败或不支持时自动降级标准 `ui/open-link`；Codex 通过 `ui/open-link` 打开；若宿主均无法自动打开则在顶部内联展示可复制纯文本链接。

## 宿主边界

- **Antigravity（`--host antigravity`）**：安装至 `~/.gemini/config/plugins/spectrail-trails`，提供 `show_active_trails` 内联卡片及 `aux_pane` 入口；Hook 记录会话工作区并预取（同样传入 `--skip-plugin-check`），支持手动绑定；`resolve_trail_share_link` 只读解析工作区，不改写当前会话绑定。
- **Codex（`--host codex`）**：安装至 `~/.local/share/spectrail-trails/codex` 并注册本地市场 `spectrail-local`（`.mcp.json` 默认 `env_vars` 透传 `CODEX_HOME`、`XDG_CONFIG_HOME`、`SPECTRAIL_CONFIG`、`OPENFOLIO_URL`、代理变量及 `extraCodexEnvVars`；外部 `codex` CLI 注册失败降级为非致命告警不阻断文件更新）。
  - 在 SSH 开发机使用线程 cwd 启动 stdio。就近识别 `.spectrail/workflow.json`，止于 Git 根，不从插件位置推断仓库或接受工具覆盖路径。未接入的项目候选列表为空，面板显示未接入提示。
  - 通过 `openai/mentions` 声明 `search_trails`，接收字符串 `query`，去除首尾空白后按项目目录名做不区分大小写的子串匹配。空查询或无匹配任务时返回允许范围内全部任务。`structuredContent.items` 按活跃 Change、待合入 Change、Topic、Spike 的顺序返回 MCP 资源链接。列出和读取引用只用本地快照。引用读取重新核验范围和完整 URI，拒绝过期、已撤信和超出当前范围的引用。
  - 桌面输入框和新聊天侧栏可能使用主目录共享线程。主目录没有工作区且宿主未声明 MCP roots 或返回空根时，两个入口可读取 `$CODEX_HOME/config.toml`（默认 `~/.codex/config.toml`）中显式受信且根目录有 `.spectrail/workflow.json` 的项目；唯一受信根限定单个项目，多根、无效根或查询失败时不返回候选或项目清单。
  - `open_trails_pane` 注册 `openai/ui` 的 `thread` 入口，空参打开 `ui://spectrail/pane.html`；普通项目面板空参调用 `sync_trails`，用 `openai/title` 标注附加内容并响应宿主移除通知；共享线程未指定项目时首帧按项目展开并只读本地快照；`resolve_trail_share_link` 仅接受受核验的 `key`（不接受工作区路径覆盖），按对应受信项目调用其 CLI 生成分享链接。
