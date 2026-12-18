# Trails 统一追踪

Trails 统一追踪在[OpenFolio 工作台](../spec.md)中将独立文档仓内的 `Topic`、`Change`、`Spike` 聚合在同一空间内联动展示，不拆分独立一级导航，亦不提供服务端自定义 Tab 管理。

## 文档仓索引与身份消歧

- **目录与 Schema 校验**：按 [SpecTrail v2 契约](../../spec-trail/spec.md) 扫描活跃目录（`topics/<id>/`、`changes/<id>/`、`spikes/<id>/`）与归档目录（`archive/{topics,changes,spikes}/YYYY-MM-DD-<id>/`），对 `topic.json`、`change.json`、`spike.json` 执行严格 `schemaVersion: 2` 校验；单条损坏仅输出诊断，不阻断其他条目。
- **唯一键与重名消歧**：每条 Trail 以 `key = "<kind>:<active|archive>:<dirName>"` 作为全局唯一标识，兼容 v2 允许历史归档复用 ID。按 ID 解析关联（`topic`、`parent`、`children`、`dependsOn`、`spikes`）时统一执行 `resolveLatestById`：优先匹配活跃项，其次待合入归档项，再次按 `archiveDate` / `createdAt` 取最新归档（与 `packages/core` 依赖判定保持一致，防止陈旧已合入记录遮蔽当前活跃阻断项）。
- **Git 历史作者推导**：对文档仓主分支以原始字节 `0x1e` 流式解析无合并 `git log` 并持久化至 `trail-history.json`，后续刷新仅增量扫描 `lastDocCommit..docCommit`（非祖先/force-push 自动回退全量，异常时显式报错不静默清空旧历史），按 `<kind>/<id>` 合并活跃与归档路径的历史提交，推导 `createdAt`、`creator` 与按最近活跃排序的 `collaborators`（解析 GitHub noreply 邮箱提取数字 `subjectId` 与 `login`，支撑「与我相关」精确过滤）。

## 统一视图、看板与筛选

- **2 个固定系统 Tab**：
  - `进行中`（默认）：涵盖 `active` Topic、`active` 及 `archived`（突出「待合入」徽标）Change、`active` Spike。
  - `历史归档`：涵盖 `merged` / `cancelled` Change、`archived` / `cancelled` Topic、`settled` / `dropped` Spike，按归档/创建时间倒序展示并保留 `summary` 或 `cancelReason`。
- **关联视图与 4 阶段看板**：
  - `进行中` 默认使用**关联视图**：Topic 分组卡片（里程碑、可选分支/批次 PR、进度计数，内嵌 Change 父子树与关联 Spike，支持展开该 Topic 下已结束 Change）+ 独立 Change 父子树（行内紧邻关联 Spike 胶囊）+ 独立 Spike 区。同 ID 活跃与待合入 Change 并存时按完整 `key` 隔离父子与 Spike 挂载。
  - 桌面端可切至 **4 阶段看板**（`discuss 讨论` / `execute 执行` / `accept 验收` / `archive 待合入` 四列），顶栏附活跃 Topic 快捷聚焦条与未挂载到当前活跃 Change 的 Spike 快捷入口。
- **URL 轻量筛选**：一键「与我相关」、对象类型、Topic（按 ID 去重）、状态、标签、紧急程度与排序均保存于 URL 查询参数；所有 Trail 链接携带真实查询地址并放行修饰键/中键新标签打开。

## 统一 Trail 详情、动态材料与 PR 扩展

- **动态文档与资源画廊**：详情沿用三栏阅读布局，动态列出 Trail 目录内实际存在的 `.md` / `.json` 文件（推荐文件置顶，不报缺省材料错误）与原始状态 JSON；存在合法图片（如 Spike `assets/` 截图）时自动呈现「截图与资源」画廊及 Lightbox 放大查看。
- **PR 状态与内嵌扩展边界**：工作台不自研代码 Diff 解析与渲染。刷新时通过平台适配层批量读取登记的 `change.pr`、`previousPrs` 与 `topic.prs` 元信息，概览呈现 PR 状态卡与外链（`查看 PR` / `Files Diff`）。适配层可按平台支持情况返回 `embedUrl`（服务端与前端双向校验仅允许 `https:` 或本机 `http:`），存在时自动激活带 `sandbox` 属性的 `<iframe>`「PR 变更」页签（支持 Topic 多 PR 按序号切换）；GitHub.com 因强制 `X-Frame-Options: deny` 与 `frame-ancestors 'none'` 固定不返回 `embedUrl`。
