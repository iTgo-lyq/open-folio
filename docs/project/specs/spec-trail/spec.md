# SpecTrail 工作流与 CLI 契约

本文件定义 SpecTrail 的工作流模型、文件约定、JSON Schema、Skill 分发管道与 CLI 契约。附属参考文件：[config-demos.md](./config-demos.md)、[cli-io.zh.md](./cli-io.zh.md)、[cli-help.zh.md](./cli-help.zh.md)。

## 1. 工作流模型

### 核心概念

1. **`Topic`**（长周期主题聚合，软机制）
   - 日常迭代默认不建 Topic；当近期持续围绕同一功能模块做多轮线上改进/修复时，Agent 主动询问是否新建 Topic 沉淀背景与长期目标，并将近期相关（含已归档）Change 一并关联。
   - 必须声明明确的**归档里程碑**（`milestone`），严禁作为无限期大桶。
   - **专属集成分支 `topic/<id>` 为可选项**：默认不建独立分支（`topic.json` 省略 `branch`，旗下 Change 直接合入 `integrationBranch` 如 `develop`）；仅在需多 Change 先汇合再分批进 `integrationBranch` 时，显式启用 `--branch` 创建 `topic/<id>` 并在活跃期保持不删（`cli status` 自动检查其 `upstream-gone` 及批次合入后的 `behind` 滞后）。
   - 达成归档里程碑且其下无活跃或待合入 Change / Spike（若有专属分支还需批次 PR 均已合入）后，归档至 `archive/topics/`（若有专属分支再经用户确认清理）。
2. **`Change`**（正式交付单元）
   - **取消规模档位枚举**（无 `small/medium/large/xlarge` 机选状态分支）。仅当整体方向已定、细节难以一次讨论清楚且明确部分可先行推进时，才拆分为**不限层级**的父子 Change（仅防成环；细节已明时不因代码体量大而拆分）；父 Change 只管整体需求、架构与拆分，子 Change 各自独立讨论、验收并逐层合入父分支。
   - **统一 4 阶段 + 轻量 `substage`**：`discuss`（出现明显迭代意图即先建 Change 写 `requirement.md` 梗概发布；需求澄清收敛后、进入技术方案与 Plan 前输出一屏决策摘要并经用户确认，长讨论中途同样输出一屏决策摘要收束；技术方案与 Plan 确定后再输出一次技术方案摘要，无阻断时直接 `handoff` 推进）→ `execute` ↔ `accept` → `archive`。活跃 Change 可按需设置可选 `substage: "agent"`（展示为 `Agent 主理中`，进入较重自主推进——含派发 subagent / 异构三方 Agent、成段设计开发与评审验收——前必须设置，交还人工前清除；跨阶段未显式指定或归档/取消时自动清除，禁日常轻量对话占用）。
   - **验收与归档的代码门禁**：进入 `accept` 和执行 `change archive` 时均须在该 Change 工作区，代码干净且 HEAD 与远端同名分支一致。递归检查已检出的子模块，即使配置了忽略也不能有未提交改动（含未跟踪文件）或上层记录与实际检出版本不符；若 `workflow.json.submodules.ignore` 配置了排除路径，跳过对应子模块的未暂存脏状态与推送检查（仍保留暂存区 gitlink 变更拦截）。子模块当前提交须可从其 `origin` 的分支或标签追溯，允许固定历史版本和分离 HEAD。不自动初始化或检出子模块（启用 `submodules.enabled: true` 时由 `change handoff` 按白名单初始化受管子模块、建本地 `change/<id>` 分支并安装动态定位宿主仓的共享 `pre-push` 护栏；对三点 diff `origin/<targetBranch>...HEAD` 改动的受管子模块强制要求位于同名分支、已推送、gitlink 一致并登记 `submodulePrs`）。无法核验时阻止流转，保留原阶段及子状态。单独切换子状态或回流不触发该门禁。
   - **归档与合入分离（4 态 `status`）**：`active`（推进中）→ `archived`（已归档待合入）→ `merged`（PR 已合入交付）或 `cancelled`。验收后**先归档再合入 PR**（归档先发布文档仓再自动将主仓与所有 `OPEN` 子模块 PR 转为非草稿，触发代码仓 `ready_for_review` CI；已提前 `MERGED` 且主仓 gitlink 对齐/包含 `mergeCommit` 的子模块 PR 放行并跳过 Ready 切换）；后续由 `cli status` 检查 `archived` 项的主/子 PR 状态，全部 `MERGED`（并在锁内精确比对 `path -> pr` URL 映射未变更）后同步定向更新为 `merged` 并推送（主仓已合但子仓未全合时高优告警阻止翻转）。归档前须拉取核对最新目标分支，仅在有冲突或上游触及重叠模块/契约/上层设计时先合码；归档前后遇不改语义的评审小修、机械子模块 gitlink 刷新（启用子模块协同时运行 `cli change sync-submodules --push` 精准刷至 `mergeCommit` 并校验防回退）或孤立机械冲突可就地解决并复验推送，遇重冲突、目标分支模块/上层设计明显变化或实质改行为须回流 `execute`/`discuss`（已归档项先经 `change stage` 解归档，若任一子模块 PR 已 `MERGED` 则硬阻断并引导恢复，否则先把主仓与全部 `OPEN` 子模块 PR 转回草稿锁死合入并移回 `changes/`），重新评估方案、评审、测试验收并复核 Specs 后再归档。父项进 `accept`、`dependsOn` 归档门禁均以 `merged`（平台 PR 已合入）为交付判据；`dependsOn` 不阻塞并行开发与部分验收，仅在 `archive` 时强校验，并在创建/更新时对「父等待子 + 前置依赖」统一等待图做防环校验。
3. **`Spike`**（有界探索与原型验证）
   - 是否切入由用户自主决定；当出现**画原型/看 UI 效果**或**验证某链路需大范围试改代码**时，Agent 主动询问是否先切出探索工作区（`spike/<id>`）。不设并发硬上限。
   - 可独立创建、归属某个 `Topic`，或直接关联某个已有 `Change`（一个 Change 允许关联多个 Spike，双向记录在 `change.json.spikes` 与 `spike.json.change`）；也可在探索结束定型后再关联到新开 Change。
   - **严禁直接合入集成分支**；结论转入 Change 正式落地时，Spike 分支代码仅供参考、严禁照搬或直接复用，须按正式工程标准重新评估实现方案。静态截图或多文件 HTML 原型存放于 Trail 子目录（如 `assets/`、`proto/`），并可按需在文档仓根目录 `prototypes.json` 登记供 OpenFolio 聚合预览。
   - 无论定型转正还是证伪废弃，结束时一律归档至 `archive/spikes/` 并清理分支与 worktree。
4. **`Specs`**（代码仓 `<specsPath>/<capability-path>/spec.md`，路径在 `workflow.json.specsPath` 配置）
   - 面向 Agent 的高密度长期契约、业务口径、并发/权限不变量与真实历史坑点（静态现状）；每个能力节点的入口文件名固定为 `spec.md`（禁止随意命名替代），其余中间目录仅作命名空间且不建占位文件，附属文档与配图由对应 `spec.md` 相对引用；每次同步须主动删改过期旧口径，防只增不减。
5. **`Trail`**（独立文档仓 `.spectrail/docs/` 下每个 Topic / Change / Spike 对应的过程目录）
   - 承载某项工作的动态过程现场（状态 JSON、需求/技术/计划、验收报告、调研笔记、原型材料等），与代码仓静态 `Specs` 彻底隔离；**仅第一层文件作为主阅读材料加载展示**，子目录（如 `assets/`、`proto/`）仅作附件与静态资源引用；换人接手时查看对应 Trail 目录即可无缝衔接，结束后整体移入 `archive/`。

### 递归分支合流与 PR 追溯

```mermaid
flowchart LR
  S["Spike: spike/id（禁直合 · 仅迁结论）"] -. 结论引用 .-> C2
  C3["子 Change（无限层级）"] -->|PR 归档后合入| C2["父 Change: change/id"]
  C2 -->|PR 归档后合入| T["Topic: topic/id（可选独立分支）"]
  C1["独立/无独立分支 Topic 的 Change"] -->|PR 归档后合入| D["integrationBranch (develop)"]
  T -->|按批次提 PR 多次合入| D
  D -->|发版 PR| M["releaseBranch (master)"]
```

- 目标分支唯一推导规则：`有 parent → parent.branch`；否则 `有 topic 且该 Topic 启用了独立分支（topic.branch 存在）→ topic.branch`；否则 `integrationBranch`。存在 `parent` 时 `topic` 由 `parent` 推导不可单独覆盖；改挂 `parent`/`topic` 时递归同步子树与关联活跃 Spike 的 `topic` 及新旧 `parent.children`，且仅在不会改变目标分支、或无已登记 `pr` 且无独有代码提交时允许直接改挂（自动重置空远端分支基线），否则需手动处理代码/PR 后带 `--force` 执行。
- **已归档 Change 补关联 Topic**：`cli change update --id <id|YYYY-MM-DD-<id>> --topic <topic-id>` 支持给已归档 Change 补写/改写 `topic`（仅允许改 `topic`，其余历史字段只读；`merged`/`cancelled` 始终允许，`archived` 待合入项在不改变其递归目标分支时亦允许；同 ID 多次归档时用目录名消歧）。
- **建分支与建工作区解耦**：`topic create --branch`（仅启用独立分支时）与 `change create` 先完成全部本地校验，再以“目标 ref 原先不存在”前提建好远端分支（主工作区保持在集成分支不切换）；若随后本地写入 JSON 失败，CLI 自动用基线 SHA 条件删除刚建的远端分支回滚（若回滚也失败则报错留待人工处理，绝不盲删不明分支）。进入开发再由 `change handoff`（前置仅要求目标及关联文档范围干净且已推送远端，不阻塞主工作区其他无关讨论）创建同级 `../<项目名>-worktrees/change-<id>` worktree 并初始化 `.spectrail/docs`（空分支自动快进对齐最新目标分支）；`spike start` 前置同样仅要求目标及关联文档范围无未提交改动且文档仓无未推送提交（防顺手推送无关本地提交），写入记录后自动提交推送远端再初始化 `../<项目名>-worktrees/spike-<id>` worktree。
- **ID 唯一性与归档路径规则**：创建时仅校验不与当前**活跃**的 Topic / Change / Spike 重名，允许复用已归档的历史 ID；`cli status <id>` 优先匹配活跃项，解归档回流仅允许在无同名活跃项且存在唯一 `status: "archived"` 记录时执行。归档目录 `YYYY-MM-DD-<id>` 统一使用 **北京时间（UTC+8）**，CLI 查找历史归档始终按末尾 `-<id>` 匹配。
- **直接登记 PR URL + 不限合并方式**：发起 Draft PR 时即把 PR URL 登记到独立文档仓（不改变代码 SHA）；换 PR 时自动把旧链接留存在可选 `previousPrs` 中；允许普通 merge / squash / rebase，编号、状态、diff 与时间均由第三方 PR 平台提供。
- `Topic` 下 PR 总数 = `topic.json.prs` + 其下所有 Change（含递归子项）的 `change.json.pr`。

## 2. 文件与目录约定

### 业务代码仓

```text
.spectrail/
├── workflow.json              # Git 追踪：工作流配置（含必填 openfolioUrl、specsPath 与独立文档仓）
└── docs/                      # .gitignore 忽略：独立文档仓本地检出（CLI 引导读取）
<specsPath>/                   # 如 docs/project/specs/，Git 追踪：高密度长期契约文档
└── <capability-path>/spec.md
```

### 独立文档仓（Trail 仓：单一长期分支，高频检查点推送）

```text
prototypes.json                # 可选：原型目录清单（schemaVersion: 2，嵌套分组/叶子树，引用 Change/Spike 具体文件或外链）
multica.json                   # 可选：Multica 自动任务同步配置（schemaVersion: 2，三类对象独立 projectId、摘要文档优先级与状态映射）
topics/<id>/                   # Topic Trail：topic.json（第一层主资料 + 子目录附件）
changes/<id>/                  # Change Trail：change.json（第一层主资料如 summary/requirement/technical/plan/acceptance.md|html + 子目录附件）
spikes/<id>/                   # Spike Trail：spike.json（第一层主资料如 notes.md + 子目录 assets/ proto/）
archive/                       # YYYY-MM-DD 统一使用北京时间（UTC+8），CLI 查找始终按末尾 -<id> 匹配
├── topics/YYYY-MM-DD-<id>/
├── changes/YYYY-MM-DD-<id>/
└── spikes/YYYY-MM-DD-<id>/
```

## 3. 核心 JSON Schema（`schemaVersion: 2`）

完整 JSON 示例与字段说明见 [config-demos.md](./config-demos.md)。关键设计原则：
- `workflow.json`：`openfolioUrl` 与 `specsPath` 为必填项，可选 `maxTrailSizeMb`（`(0, 500]`，默认 `20` MB，单 Trail 发布体积上限）、可选 `mediaStorage`（对象存储配置，通用层仅约束非空 `provider`，其余字段交由具体存储实现校验；内置 `r2` 支持 `bucket`、`publicBaseUrl` 与可选 `prefix`/`endpoint`，主工作区 `.env` 仅需 `R2_ACCOUNT_ID`/`R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY` 3 项，Web 端 `workflowV2Schema` 透传放行）与可选 `submodules`（`{ enabled, ignore?, branches? }`，显式开关控制子模块协同门禁，`ignore` 同时被工作区守卫跳过未暂存脏状态）；独立文档仓固定检出到 `.spectrail/docs`（仅支持独立文档仓模式）。
- `prototypes.json`（文档仓根目录可选）：统一递归 `nodes` 树（深度 ≤ 16、总数 ≤ 500、全树 `id` 唯一），节点严格互斥为分组（`children`）或叶子（`type: "image" | "html"`、`source: { kind: "change" | "spike", id } | { kind: "url" }`、`viewports: { pc?, ipad?, mobile? }` 至少一项；每个视口值为单字符串或 `{ light, dark }` 成对双链接）；非外链路径须指向 Trail 内具体普通文件（禁目录、禁符号链接、禁 `..`，允许附带 `?query`/`#hash` 后缀，存在性校验仅检查剥离后缀后的真实文件），外链禁止嵌入凭据（长度 ≤ 2048）。
- `change.json` 仅保留标识、层级/依赖/关联 Spike 关系、分支、阶段、可选 `substage`（仅 `active` 时允许 `"agent"`，无值省略）、4 态 `status`（`active` / `archived` / `merged` / `cancelled`）、`pr` URL 及可选 `previousPrs`/`submodulePrs`（`Record<规范化路径, { pr, previousPrs? }>`）/`types`/`urgency`/`cancelReason`/`multica`（`{ id, identifier, url }`）；不存 `archive` 嵌套对象（无需 `codeCommit`/`path`）、时间戳、`tasks`、`specs`、`review`/`acceptance`。
- `topic.json`：`branch` 可选（默认省略，沿用 `integrationBranch`；启用 `--branch` 时为 `topic/<id>`），`prs` 仅在启用独立分支时存批次 PR URL 字符串数组，可选 `submodulePrs`（`Record<规范化路径, string[]>`）与 `multica`，不存时间戳。
- `spike.json`：仅记录标题、可选 `topic`/`change` 关联、分支、状态、顶层 `summary`（`active` 时省略，`settled` / `dropped` 时必填）与可选 `multica`，不预设 `goal` / `exitCriteria` 与时间戳。
- `multica.json`（文档仓根目录可选）：配置 `serverUrl`、可选 `webUrl`/`profile`、`workspaceId`、`workspaceSlug`、`bindingProperty` 与 `projects.{topic,change,spike}`（三类已配置 `projectId` 必须互不相同，各自支持可选 `summaryDocs` 优先文档列表与 `statusMap` 覆写；`projects.change` 另支持可选 `agentLabelId` 与 `blockedLabelId` 绑定原生看板标签，两项不可相同）。启用后 `Change` 工作流使用 4 个自定义状态（`discuss` / `execute` / `accept` / `pending_merge`）加内置 `done`/`cancelled`，`substage: "agent"` 通过 `Agent Working` 标签标记，`active/execute` 且非 `agent` 通过 `疑似阻塞` 标签标记（不修改内置 `Default` 工作流）；`Change.urgency` 与 Multica 原生 `priority` 做 5 态 1:1 映射（`urgent`/`high`/`normal↔medium`/`low`/`缺省↔none`）：首次建单透传 `--priority`；常规写/发布同步点（含 `substage` 快路径）发现不一致时以 Multica 为准静默回写 `change.json`（`merged`/`cancelled` 终态、缺失 `priority` 字段的响应与 `cli status` 除外）；`cli change update --urgency` 实时核对远端当前值与本地旧值，不一致且无 `--force` 时返回 `GATE_FAILED` 业务拦截（不落锁），一致或带 `--force` 时先更新远端（混合参数/既有脏 `change.json` 复用 `syncMulticaEntities`）再执行分支 CAS 重置并定向提交推送（无 diff 强刷不造空提交，未提交前失败连同 JSON 一并回滚）。同步由 `doc publish`、`change stage`、`change update --urgency`、`change archive`、`change rename`、`change/topic cancel --mode delete`（所有门禁通过后先执行 `issue delete --yes` 再删 Trail/分支，404 幂等）、`spike start` 与 `status`（文档仓锁内一致性校验后先翻 `done` 并清理受管标签，再提交推送 `merged`）自动触发（Change 保持 Multica 原生 `prAutoComplete` 行为，存在 `submodulePrs` 时强制先关联主仓 PR，主仓 PR 未登记则暂不同步子仓 PR；Topic 固定设 `prAutoComplete: "off"`），全部状态/字段变更带 `--no-start` 防循环唤醒；纯描述更新省略 `--no-start` 并透传 `--description-base-revision`（含 `0`）以保持在 Multica 实时协同合并路径；通过 `## SpecTrail` … `*Managed by SpecTrail*` TipTap 兼容受管区块局部更新摘要、主/子 PR（统一渲染为显式 Markdown 链接 `#<n>` / `!<n>` / `查看 PR`，避免裸 URL 被 TipTap 自动改写）与 OpenFolio 链接；局部 `edit-description` 遇 `issue_description_edit_failed`（附带 live `content`）时基于服务端返回的最新 live `content` 重新定位受管区块有界重试（最多 2 次；已一致则跳过；若 live 中受管区块被删或重复且错误体返回有效非负安全整数 `actual_revision`，回退一次带 `--description-base-revision` 的实时协同合并更新；缺失 `actual_revision`、重试耗尽或其他错误仍严格 fail-closed 落锁），并用 Multica 原生 `issue metadata`（`spectrail_acceptance_{sha,card}` 与 `spectrail_acceptance_md_{sha,card}`，先写 `card` 再写 `sha`）按文件独立哈希幂等上传第一层非空 `acceptance.html` 与 `acceptance.md` 附件（存在哪个传哪个，并存时按 `acceptance.html` → `acceptance.md` 顺序单次调用重复 `--attachment` 一并上传；卡片提取限定于受管区块最后一个 `### 验收报告` 子区间及尾部回退；`acceptance.md` 仅对代码块外的本地相对路径图片/媒体嵌入输出非阻断提示，不误报常规文档互链）。未配置 `multica.json` 时静默跳过；一旦启用，**任何配置异常、CLI/接口报错（含标签、PR 关联、绑定属性、metadata、按属性查父子依赖）或删单/合入按属性回退命中多条未认领 Issue 均严格 fail-closed 阻断后续操作（退出码 `1`）并在主工作区写入 `.spectrail/multica-sync-failed.json` 熔断锁**（仅“父项/依赖尚未同步、主仓 PR 未登记、本地相对路径资源/上传后卡片提取失败提示”类非接口业务提示与既有 404 容忍不落锁）。锁文件存在期间，除 `--help`/`version`/`multica verify` 外的所有 CLI 动作（含任意 worktree 与 `hook pre-push`）执行前均统一检查主工作区、当前工作区与宿主仓 `.spectrail/` 并立即报 `MULTICA_BLOCKED` 严辞拒绝且禁止跳过；用户修复环境或配置后通过无跳过参数的 `cli multica verify` 对 `multica.json` 及全部已配置项目执行只读 `multica project get` 实时探测，全部通过后自动清除锁文件。

## 4. Skill 维护与对外分发管道

- **源码权威**：仓库根 `skills-src/<name>/` 目录中英双语同目录维护（`*.md` 英文 + `*.zh.md` 中文），不直接对外分发（避开 `skills/` 目录名以免被 `npx skills add` 优先扫描）；SpecTrail 位于 `skills-src/spec-trail/`。
- **对外分发**：`pnpm build:skill` 全量同步构建 `skills-src/<name>/` 到 `.agents/skills/<name>/`，剔除所有 `*.zh.md` 只保留纯英文对外版，并为 `spec-trail` 生成 `version.json`、统一插件包 `plugin/`、未混淆单文件自包含 `.agents/skills/spec-trail/cli.mjs`（保留清晰行级 diff 与可审计性）以及面向 Multica 传话筒、与 `cli.mjs` 彻底隔离的独立零依赖薄脚本 `.agents/skills/spec-trail/scripts/relay.mjs`（提供 `context`、`send`、`poll`、`set-wakeup`、`link-trail` 与 `broker <start|run|status|stop>` 原语，支持二维 `issue/chat-<id>-<relay_id>` 绑定隔离（支持 `--relay-id` 从 Multica 任务上下文自动推导会话键与 `--issue`，失败时报错并允许显式 `--key`/`--issue` 兜底）、默认 15 分钟短等与 `interim` 执行面板过程透出（`poll --wait` 同回合续等）、Issue wakeup 程序化阶梯退避（`3m→3m→5m→5m→10m*N`）、`acpx` `turn_result` 精准完工判定与仅末段纯 `Text` 提取及对话单末尾 `mention://issue/<uuid>` 弱关联卡片；配套主 `SKILL.md` 声明 Multica 受管环境硬禁令，完整指引位于按需加载的 `references/multica-relay.md`）。本仓自用的第三方 Skill 通过根目录 `skills-lock.json` 登记，使 `npx skills add` 对外仅暴露自建 Skill。

- **Relay 的 acpx 配置与双层环境隔离**：模型路由放在业务仓 `--cwd` 下的 `.acpxrc.json`。项目与用户级 Agent 定义按名称合并，项目同名项优先。不同环境复用同一适配器时，Unix 下通过静态 `argv: ["env", "RELAY_ID=<relay_id>", "<adapter>"]` 区分启动命令。更改命令可能影响旧会话续接。`ttl` 依次取项目、用户和缺省 1800 秒，提交消息固定传入 `--approve-all`，会话、绑定和附件存于用户级 `~/.acpx/`。`relay.mjs` 与 `acpx` 跨边界执行采用双层环境隔离（共用同一异步执行内核并始终切到目标业务仓 `cwd`、删除 `PWD`/`OLDPWD`）：（1）**可选平级宿主 Broker 优先**（`relay.mjs broker <start|run|status|stop>`，整机单用户共享 POSIX `0600` `~/.acpx/relay-broker.sock` 或 Windows named pipe，启动拒绝任何 Multica 任务态环境或任意祖先目录任务标记文件但放行个人非 `mat_` token，全异步多会话并发上限 64、客户端断连即时中止短命 `acpx` 子进程、`ping`/`shutdown` 版本无关、`SIGTERM`/`SIGINT` 优雅退出），可 100% 保留被 DSH/Codex 剥离的宿主 `*TOKEN*`/`*KEY*`/`*SECRET*`/`*PASSWORD*` 环境变量；（2）**无 Broker 时自动跨边界清洗直连**（仅 POSIX 不存在 socket 或建连前 `ENOENT`/`ECONNREFUSED` 回退；建连后异常、协议不匹配或 `acpx` 报错均显式失败不回退防重复提交），剥离 `MULTICA_*`（仅保留 `MULTICA_CA_BUNDLE`）、`multica-task-*` 与任务根锚点临时/隔离目录（含任务路径下的 `OPENCLAW_*` 与 `GIT_CONFIG_GLOBAL`/`SYSTEM`）、`OPENCLAW_INCLUDE_ROOTS` 任务项、任务态下 Managed Bot `ghs_` `GH_TOKEN`、`DSH_*`、精确 Claude/Codex/Cursor 嵌套标记及继承的 Git 覆写（含 `GIT_CONFIG_KEY_*`/`VALUE_*` 与任务态 `GIT_CONFIG_NOSYSTEM`），同时保持 `relay.mjs` 自身 `context`/`poll`/`link-trail` 调用 `multica` CLI 的当轮任务态环境变量不变。
- **传话筒边界**：Multica Instructions 显式限定转发职责。快速建单只用所给内容，接单后转发。acpx 失败优先取 stdout 的 JSON 错误消息，回退到 stderr 或错误码，对外仅给出步骤和经过滤的限长摘要。严禁传话筒自行执行 `relay.mjs broker start|run|stop`；遇 `BROKER_*` 失败时直接提醒用户亲手在干净宿主终端执行报错中的启动/重启命令并停止。转发失败即停止，不自行排障、重发或修改 Issue 状态。

## 5. CLI 命令面与契约

详细输入输出规范见 [cli-io.zh.md](./cli-io.zh.md)，全部顶层与子命令 `--help` 契约见 [cli-help.zh.md](./cli-help.zh.md)，配套多宿主任务选择插件契约见 [plugin/spec.md](./plugin/spec.md)。调用入口：`node .agents/skills/spec-trail/cli.mjs <command> ...`。PR 平台交互收敛在 `packages/core/src/platform/`，对象存储交互收敛在轻量薄层 `packages/core/src/storage/`（默认提供零第三方依赖的 Cloudflare R2 SigV4 + `fetch` 实现，不建重型插件框架，下游 fork 可直接替换存储实现或连同 `media` 命令重写）。除 `version`、`--help`、`plugin`、`media`、`link`、纯离线门禁与 `pre-push` 放行路径外，所有命令执行前均带本地目录锁自动快进同步远端文档仓（离线/认证失败时只读 `status` 降级、写命令退出码 1）；若远端修改了当前目标 Trail（含上游父项），`status` 高亮提醒、写命令与 `pre-push` 直接退出码 1 阻断交由 Agent 核对。

### A. Agent 引导与查询（默认紧凑纯文本，支持 `--json`）

- 各工作区的 `.spectrail/docs` 从同一配置远端独立克隆。`status` 只检查当前工作区的文档仓同步。无法快进时，输出顶部提醒 Agent 暂停任务并询问用户是否先处理，JSON 将提示置于 `actions` 首位。
- `status [id]`：定位 `.spectrail/docs/` 与 `workflow.json.specsPath`（若已配置 `mediaStorage`，附带提示已开启静态媒体上传工具并引导媒体资源优先外链），检查主仓库（含 `behind`/`diverged`/`upstream-gone`/`unknown`）与文档仓同步态（不做自动 rebase）、树状活跃项、已归档待合入 Change（检测到 PR 已合入时同步定向更新为 `merged` 并推送）与聚焦 Trail 目录；仅在显式传 `--recent` 时附带近期已合入 Change（最近 20 条：仅含顶层 Change 及与当前聚焦 Change 相关的子项，末尾附归档目录提示自查）；自动扫描本地非主 worktree，对已终结（`merged`/`cancelled` Change、已归档 Spike）且不与活跃项、待合入项或损坏状态文件冲突的残留工作区输出清理待办与 JSON `cleanupWorktrees`；同时按 `~/.config/spectrail/config.json` 检查本机插件偏好与上下游版本（首次未配置不自动探测宿主、偏好源更高版本自动更新并清空忽略记录同时在待办中要求 Agent 提醒用户重载插件、非偏好上游超前时提醒；程序化后台调用与插件子进程刷新通过 `--skip-plugin-check` 显式跳过），并发执行零依赖节流远端版本更新检查（读取仓内 `version.json`，支持构建期可选 `spectrail.updateCheckUrl` 且不写入 `plugin/meta.json`；上游默认请求 `releases/latest` 的 `redirect: "manual"` `Location` 头，自定义源兼容 `30x` 或上限 16 KB 的 `200` JSON 并拒绝预发布后缀；结果缓存于 `~/.config/spectrail/update-check.json`，成功 TTL 3 小时、失败冷却 15 分钟、单次超时 1.5s，异常/离线静默降级；遵守 `config.json` 的 `updateCheck.enabled`/`ignoredVersion` 且配置损坏时 fail-closed；传 `--skip-update-check` 或 `--skip-plugin-check` 均跳过；非 `upstream` 且无自定义源时返回 `unsupported-origin`；仅在发现更高稳定版时输出简洁 `- 更新：` 行，不附升级命令、不写 `待办`，JSON 始终含 `update` 字段）；仅在存在未同步、残留工作区、插件待确认/自动更新重载提醒或缺失前置时输出可执行待办（先发布文档、再推代码；`execute` 有实际代码差异后再提醒 Draft PR）。
- `init`：校验 `workflow.json`（缺失/无效时提示接入指南），克隆或同步最新远端 `.spectrail/docs/` 并补齐 Git hooks（启用 `submodules.enabled` 时一并为本地已初始化的受管子模块安装 `pre-push` 护栏，不主动初始化未检出子模块）。
- `plugin`：`status`, `install`, `disable`, `ignore-upstream`（管理本机用户级插件偏好、多 CLI 优先级与 Antigravity / Codex 安装更新，详见 [plugin/spec.md](./plugin/spec.md)）。

### B. 确定性状态、Git/PR 与门禁（默认紧凑中文纯文本，支持 `--json`）

- `topic`：`create`, `update`, `register-pr`（登记时顺带核对主/子仓 PR 源/目标分支，偏离预期或无法查询时仅输出非阻断警告）, `archive`, `cancel`
- `change`：`create`, `update`（已绑定 Multica 且显式传 `--urgency` 时实时核对远端 `priority`，冲突默认拦截，一致或带 `--force` 即时更新并定向推送；混合参数同步复用 `syncMulticaEntities`）, `rename`（仅允许业务分支无 PR/worktree/独有提交且未被其他 Change/Spike/原型引用时原子迁移 Trail、更新活跃父 `children` 并 CAS 切换远端空分支）, `handoff`（先检出并快进目标 worktree 后读取目标 worktree 自身的 `.spectrail/workflow.json` 驱动文档仓与子模块初始化；启用 `submodules.enabled` 时按白名单 `--reference` 初始化受管子模块、建本地 `change/<id>` 分支并装共享 `pre-push` 护栏，支持 `--ensure-submodule-base <path>` 懒建远端上游分支）, `stage`（支持 `--to` 与 `--substage agent|none`，跨阶段自动清除；涉及 `substage` 设置或清除时自动定向提交推送 `change.json`）, `register-pr`（支持 `--submodule <path>` 与防误登，登记子模块 PR 前须先登记主仓 PR；登记时顺带核对主/子仓 PR 源/目标分支，偏离推导分支或无法查询时仅输出非阻断警告）, `archive`, `sync-submodules`（归档后将已合入子模块 PR 的 `mergeCommit` 精准刷入主仓 gitlink 并校验防回退，可选 `--push`）, `cancel`（`--mode delete` 在业务分支无变更时自动原子发布删除并 CAS 清理空分支，含子模块 PR 全 `CLOSED` 校验）
- `spike`：`start`, `update`, `archive`
- `doc`：`publish`（带锁同步、多 `--scope` 含 `prototypes`/`multica` 显式校验提交并推送；校验 `prototypes.json`/`multica.json` Schema/文件存在性与单 Trail `maxTrailSizeMb` 体积上限，未发布 `prototypes.json` 时按 `HEAD:prototypes.json` 仅校验本次触及 Trail 防死链；按 `HEAD` 与工作区原始引用签名差异建立 `prototypes` 关联脏边；配置了 `mediaStorage` 且未传 `--allow-media` 时，在提交前检查待提交改动与未推送提交中的二进制图片/视频/音频文件，通过 `HEAD` blob SHA-1 比对自动豁免 `spike/topic archive`、`cancel --mode keep` 等纯目录移动，放行 `.svg`/`.html` 与删除操作，拦截时引导 `cli media upload ... --rm` 并在凭据缺失时强制要求 Agent 先向用户确认；若配置了 `multica.json`，在校验通过后、提交前自动按拓扑序同步命中实体并将新建 `multica` 引用回写 `*.json` 纳入同次原子提交；遇非快进拒推时自动 `fetch + rebase` 最多重试 3 次并重跑校验；`change archive`/解归档同次事务同步改写 `source.id`，`spike archive`/`change cancel --mode keep` 本地同步改写，`change cancel --mode delete` 离线按 `relDir` 阻断仍被引用的 Change；文档仓实际推送成功并释放本地锁后，复用 `OPENFOLIO_URL` > `workflow.json.openfolioUrl` 与规范化 `origin` 地址以 1.5s 短超时静默 `POST <base>/api/sync/notify` 唤醒 OpenFolio 后台刷新，覆盖 `doc publish`、`change stage/update/archive/rename/cancel`、`spike start` 与 `status` 批量自动合入（循环后合并通知 1 次），跳过保留示例域名与本地测试 remote，任何失败/超时/限流均静默忽略不阻断发布）
- `media`：`upload`, `update`, `list`, `info`（对象存储媒体素材管理；自动从主工作区按 `process.env > .env.local > .env` 加载凭据，任意 worktree 无需重复复制 `.env`；按 `<repoPrefix>/<kind-plural>/<YYYY-MM-DD>-<id>/<trail内路径>` 隔离存储，活跃 Trail 由 `HEAD` 存在性校验 + 文档仓创建提交推导北京时间日期防止复用 ID 撞旧归档；`upload` 默认 `If-None-Match: "*"` 防覆盖、`update` 显式覆盖 upsert，均在公开链接回读校验通过后才按 `--rm` 删除本地源文件；缺凭据时报错并要求 Agent 先向用户确认）
- `link`（基于 `OPENFOLIO_URL` 覆盖与 `workflow.json.openfolioUrl`、`origin` 规范仓库地址生成任意 Topic / Change / Spike 的 OpenFolio 链接，优先级 `process.env > 当前 worktree .env.local/.env > 主工作区 .env.local/.env > workflow.openfolioUrl`，忽略空值占位行，保留子路径部署前缀；默认以 1.5s 短超时向无认证 `POST <base>/api/cli/links` 换取工作台短链 `/w/<shortId>`，离线、`--offline`、保留示例域名或服务端不可达/未跟踪时静默回退离线拼装长链 `/open?...`；加 `--share` 时输出匿名只读分享网页与 Agent 文本链接，在线优先 `/s/<shortId>` + `/s/<shortId>/agent`，离线回退 `/share?...` + `/share/agent?...`；支持 `--id`、`--kind` 与安全第一层 `--doc`（拒绝 `__` 前缀哨兵键）；同时 `change create`、`change rename`、`topic create`、`spike start`、`status [id]` 聚焦及 Multica 同步在 `origin` 可规范化时均默认输出工作台链接）
- `multica`：`verify`（唯一无跳过参数的 Multica 实时环境校验与解锁命令：尽力只读同步文档仓后校验 `.spectrail/docs/multica.json`，并对全部已配置项目执行 `multica project get <projectId> --output json` 实时探测，仅全部通过时自动删除主工作区及当前工作区的 `.spectrail/multica-sync-failed.json` 熔断锁文件）
- `hook`：`pre-push`（先解析 stdin 全部待推引用并剥离继承的 `GIT_*` 环境变量；`spike/*` 与纯删分支跳过文档同步直放；正式 `change/*`/`topic/*` 要求与当前工作区匹配且文档仓干净已推；直推 `integrationBranch`/`releaseBranch` 要求全部新增提交带 `[skip-spectrail]`；传入 `--submodule-cwd <dir>` 时动态定位宿主仓，阻断受管子模块无 `[skip-spectrail]` 直推集成分支/发版分支与任意不匹配主仓当前分支的 `change/*`/`topic/*` 推送）, `pre-commit`
- `ci`：`check-pr`（拦截 `spike/*`；核验 Change PR 与 `archived` 状态/源分支/递归目标分支/PR URL，启用 `submodules.enabled` 时从 `headRef` 离线解析 `.gitmodules` 并以三点 diff 校验改动受管子模块均已登记 `submodulePrs` 且仓库 URL 匹配；放行已登记活跃 `Topic` 批次 PR、发版 PR、仅修改 `<specsPath>/` 的 PR 与全部新增提交带 `[skip-spectrail]` 的免建 PR）
