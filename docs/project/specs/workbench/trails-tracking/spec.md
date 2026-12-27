# Trails 统一追踪

Trails 统一追踪在[OpenFolio 工作台](../spec.md)中将独立文档仓内的 `Topic`、`Change`、`Spike` 聚合在同一空间内联动展示，不拆分独立一级导航，亦不提供服务端自定义 Tab 管理。

## 文档仓索引与身份消歧

- **目录与 Schema 校验**：按 [SpecTrail v2 契约](../../spec-trail/spec.md) 扫描活跃目录（`topics/<id>/`、`changes/<id>/`、`spikes/<id>/`）与归档目录（`archive/{topics,changes,spikes}/YYYY-MM-DD-<id>/`），对 `topic.json`、`change.json`、`spike.json` 执行严格 `schemaVersion: 2` 校验；单条损坏仅输出诊断，不阻断其他条目。
- **唯一键与重名消歧**：每条 Trail 以 `key = "<kind>:<active|archive>:<dirName>"` 作为全局唯一标识，兼容 v2 允许历史归档复用 ID。按 ID 解析关联（`topic`、`parent`、`children`、`dependsOn`、`spikes`）时统一执行 `resolveLatestById`：优先匹配活跃项，其次待合入归档项，再次按 `archiveDate` / `createdAt` 取最新归档（与 `packages/core` 依赖判定保持一致，防止陈旧已合入记录遮蔽当前活跃阻断项）。
- **Git 历史作者推导**：对文档仓主分支以原始字节 `0x1e` 流式解析无合并 `git log` 并持久化至 `trail-history.json`，后续刷新仅增量扫描 `lastDocCommit..docCommit`（非祖先/force-push 自动回退全量，异常时显式报错不静默清空旧历史），按 `<kind>/<id>` 合并活跃与归档路径的历史提交，推导 `createdAt`、`creator` 与按最近活跃排序的 `collaborators`（解析 GitHub noreply 邮箱提取数字 `subjectId` 与 `login`，支撑「与我相关」精确过滤）。

## 统一视图、看板与筛选

- **2 个固定系统 Tab**：
  - `进行中`（默认）：涵盖 `active` Topic、`active` 及 `archived`（阶段处突出「待合入」）Change、`active` Spike。
  - `历史归档`：涵盖 `merged` / `cancelled` Change、`archived` / `cancelled` Topic、`settled` / `dropped` Spike。默认按归档或创建时间倒序，在筛选结果内按归档日分隔，紧急度排序时逐行显示日期。归档日以目录中的北京时间为准，当年省略年份，缺失时标为「日期未知」。
  - **行内排版**：关联视图与历史归档共用同一种行。宽屏时标题左对齐，变更统计和主仓 PR 靠右，后接阶段或日期、协作者头像，其余徽标跟在标题后，不单独占列。窄屏时标题独占一行，阶段或类型、PR 和头像移到下一行。
  - 主仓 PR 处于预期状态（进行中为 Draft / Open，归档为 Merged）时只显示状态图标和编号，其余状态保留文字。归档行仅在 Change 与主仓 PR 均为 `merged` 时省略状态徽标。紧急、高、低优先级用图标区分。桌面端 ID 可截断，窄屏隐藏，协作者以头像组展示并可查看名单。探索摘要、取消原因或里程碑最多预览两行，详情保留完整内容。
- **关联视图与 4 阶段看板**：
  - `进行中` 默认使用**关联视图**：Topic 分组卡片（里程碑、可选分支/批次 PR、进度计数，内嵌 Change 父子树与关联 Spike，支持展开该 Topic 下已结束 Change）+ 独立 Change 父子树（行内紧邻关联 Spike 胶囊）+ 独立 Spike 区。同 ID 活跃与待合入 Change 并存时按完整 `key` 隔离父子与 Spike 挂载。
  - 桌面端可切至 **4 阶段看板**（`discuss 讨论` / `execute 执行` / `accept 验收` / `archive 待合入` 四列），顶栏附活跃 Topic 快捷聚焦条与未挂载到当前活跃 Change 的 Spike 快捷入口。
  - **轻量 `Agent 主理中` 徽标**：当活跃 Change 设置 `substage: "agent"` 时，在关联视图行、4 阶段看板卡片及 Trail 详情头/阶段进度条统一呈现 `Agent 主理中` 强调徽标（不扩展看板列数、不新增筛选控件）。
- **URL 轻量筛选**：一键「与我相关」、对象类型、Topic（按 ID 去重）、状态、标签、紧急程度与排序均保存于 URL 查询参数；所有 Trail 链接携带真实查询地址并放行修饰键/中键新标签打开。

## 统一 Trail 详情、第一层材料、HTML 渲染与 PR 扩展

- **第一层全量材料、可配置优先级与全幅 HTML 渲染**：左侧材料目录严格仅收录 Trail **第一层**文件（不含 `change.json`/`topic.json`/`spike.json`），完整覆盖第一层 `.md`、`.html`/`.htm`、`.json`、顶层图片与不可预览文件（展示清晰格式与字节大小提示）；子目录文件不混入左侧主材料清单，仅子目录与顶层可读图片继续汇总于「截图与资源」画廊。内置默认高优顺序固定为 3 项：`summary.md`（决策摘要）→ `acceptance.html`（验收报告）→ `acceptance.md`（验收结论），其余第一层文件统一按原始文件名排序并显示原文件名；侧栏「文档」标题旁提供可视化配置入口，支持按仓库隔离地自定义高优文件顺序与可选显示名称（含显式空列表覆盖与一键恢复默认），按 `repoKey` 原子合并持久化至个人 `workspace.preferences.trailDocRules`，命中显示名称时悬浮 Tooltip 保留原文件名且 URL `?tdoc` 始终使用原文件名。点击第一层 `.html`/`.htm`（或在 Markdown 正文点击指向 Trail HTML 的相对链接打开 `DocumentSheet`）通过统一 `trail-files` 代理在全权限同源 `<iframe>` 中全幅无外包层铺满渲染（去局部刷新按钮，随工作台顶栏手动刷新同步重载，右下角悬浮「在新标签页打开」按钮），原生加载 Trail 子目录内的相对路径脚本、样式与图片（`.html` 与 `unsupported` 不落盘 `blobs/`，`/documents/[id]` 与 `useDocument` 均对其拦截）。
- **关联原型直达与 Multica 外链**：当文档仓 `prototypes.json` 存在引用当前 Change / Spike 的原型条目时，Trail 概览自动呈现「关联原型」区块，点击直接跳转对应原型详情；当 `topic.json` / `change.json` / `spike.json` 含可选 `multica: { id, identifier, url }`（`url` 禁内嵌凭据）时，详情页头部元信息栏直接渲染可新标签跳转对应 Multica Issue 的外链徽章（匿名分享视图同步生效）。
- **PR 状态、代码变更统计与内嵌扩展边界**：工作台不自研代码 Diff 解析与渲染。刷新时（含无提交快路径与全量路径）自动复用既有快照中已 `merged` 且含完整变更统计（`additions` / `deletions` / `changedFiles`）的不可变历史 PR，仅对未合入或尚缺统计的登记 PR（`change.pr`、`previousPrs`、`change.submodulePrs`、`topic.prs`、`topic.submodulePrs`）调用平台适配层批量读取（GitHub 适配层按 `owner/repo` 分组后通过 GraphQL `POST /graphql` 按 50 条/批查询，一次拉齐跨仓 PR 状态与 `additions` / `deletions` / `changedFiles`，限流复用统一冷却；无权限子仓或单条缺失仅局部降级为 `unknown` 不影响主仓与同批有效 PR），避免随归档历史增长反复拉取终态 PR；在关联视图列表、Topic 批次 PR、4 阶段看板卡片、历史归档列表以及 Trail 详情页历史 PR 行统一展示紧凑变更文件数（`Files` 图标 + 数字）与语义色增减行数（`+X -Y`），含子模块 PR 的 Change 额外呈现紧凑 `+N 子仓` 徽标，Trail 详情页主 PR 卡展示完整文件数（`N 个文件`）与增减行数（并在下方逐仓展示子模块 PR 卡片及历史 PR，悬停附带完整摘要，缺字段时不渲染占位）；详情页概览另提供外链（`查看 PR` / `Files Diff`）。适配层可按平台支持情况返回 `embedUrl`（服务端与前端双向校验仅允许 `https:` 或本机 `http:`），存在时自动激活带 `sandbox` 属性的 `<iframe>`「PR 变更」页签（支持 Topic 与子模块多 PR 按序号切换）；GitHub.com 因强制 `X-Frame-Options: deny` 与 `frame-ancestors 'none'` 固定不返回 `embedUrl`。
