---
name: spec-trail
description: 研发工作流，管控 Topic (长期项目)、Change（讨论 -> 执行 <-> 验收 -> 归档）、有界探索 Spike、长期 Specs 维护。涉及需求变更或现状确认必读。
---

# SpecTrail

## 工作流骨架

### 仓库与核心对象

- **Topic**：长周期主题聚合，**必设明确归档里程碑**；需多 Change 先汇合再分批合入时启用专属集成分支 `topic/<id>`；
- **Change**：正式交付单元。仅当整体方向已定、细节难以一次讨论清楚且明确部分可先行推进时，才拆分为**父子 Change**（仅防成环，父项管整体架构与拆分，子项独立讨论与交付）；细节已明时不因体量大而拆分。
- **Spike**：经用户确认后切出的探索分支（`spike/<id>`），用于画原型或大范围试改验链路；**严禁直合任何集成、Topic 或父 change 分支**。按用户思路自由探索并沉淀结论；**结论转入 Change 正式落地时，Spike 分支代码仅供参考、严禁照搬或直接复用，须按正式工程标准重新评估实现方案**。
- **代码仓规格（Spec）**：`<specsPath>/<capability-path>/spec.md`（路径由 `.spectrail/workflow.json` 的 `specsPath` 指定）。含 `spec.md` 的目录为能力节点（首个 H1 即展示名），其余中间目录仅作命名空间，附属文档或配图由对应 `spec.md` 相对引用；记录系统当前已实现的跨模块契约、业务口径与真实坑点。
- **Trail（过程档案）**：每个 Topic、Change、Spike 在指定路径存放全部过程资料（需求/技术/计划、实施进度记录、调研笔记、原型截图等）；换人接手时查看对应 Trail 目录即可无缝衔接。

### 工作区与通用约定

- **Multica 受管环境硬禁令**：若当前会话系统提示词注入了 Multica 平台流程协作引导，**绝对禁止**走 SpecTrail 研发流程或改动代码仓/文档仓，仅允许纯只读问答（研发诉求须由传话筒转派本机纯血 Agent；见 [references/multica-relay.zh.md](references/multica-relay.zh.md)）。
- **主工作区守集成分支**：主工作区固定检出集成分支（如 `develop`），仅做只读调查、安全快进与 Change 移交前文档整理；**不在集成或发布分支直接开发**。
- **独立 worktree**：Change（`cli change handoff`）与 Spike（`cli spike start`）须在同级 `<项目名>-worktrees/<change|spike>-<id>` 独立 worktree 推进（优先用绑定工具，如 Claude Code `EnterWorktree`、Codex `codex_app__attach_worktree`；缺 `.env`/`.env.local` 复用主工作区）。各 worktree 有独立 `.spectrail/docs/`，移交后统一在对应 worktree 读写并用 `cli doc publish` 发布。新建 Change 无需询问。
- **先同步查重**：接手或查现状前先同步文档仓并核对代码仓 Specs 与活跃项（需查近期已合入时用 `cli status --recent`）；目标已被覆盖或属已有 `Topic` 时先问复用或挂载；若发现近期持续对同一模块做多轮改进/修复，主动询问用户是否新建 `Topic` 梳理背景与长期目标，并将近期相关（含已归档）Change 一并关联。
- **单事实源与边界**：状态只记在 `*.json`，不在 Markdown 记状态表、勾选或 Q&A；正文按复杂度伸缩，省空章节、不建占位文件。`discuss` 不改正式代码；`dependsOn` 仅记前置交付依赖（可并行开发与部分验收，但前置 PR 均须合入交付为 `merged` 后方可 `archive`）。
- **独立 subagent 与外部 Agent 优先**：迭代流程中，凡各 Skill 建议派发独立 subagent（如方案评审、代码评审、黑盒验收等）时，**若用户有外部领域 Agent 推荐或指定，优先按用户提示执行**。
- **收尾与授权底线**：`Spike` 归档（转正/废弃）与 Change PR 合入后均按 `cli status` 提示清理分支/worktree；`Topic` 达里程碑且无活跃/待合入子项后归档（有专属分支时清分支）；`archive/` 默认只读（仅允许 CLI 维护合入状态、补关联 `topic` 与解归档回流）。创建 PR ≠ 合入、推荐/沉默 ≠ 确认；合入 PR、发版、取消（删/留）与清理分支/worktree（先核无未推代码/文档改动与进程占用，经确认后再删；若当前对话已绑定该 worktree，删前先解绑切回主工作区，如 Claude Code `ExitWorktree`、Codex `codex_app__remove_attachment` 配 `attachment_type: "worktree"`）均须用户明确确认。

### 路径分流与分支合流

- **免建流程**：纯问答、只读调查、评审，或不改行为、契约、持久化数据、权限与外部状态的局部机械修正与直接纠正 Spec 错误描述；若需直推集成分支（或免建提 PR），须经用户明确确认后在每个新增提交信息中添加 `[skip-spectrail]` 标记（严禁擅自添加）。
- **主动询问切入 Spike**：当提出要画 UI 原型/看界面效果，或验证某条链路需大范围试改代码、或难以敲定方案时，主动询问用户是否先切出探索工作区。
- **递归分支合流**：任意 Change 的 PR 目标分支按 `父 Change 分支 -> (启用独立分支的 Topic 分支) -> 集成分支（如 develop）` 逐级推导；集成分支仅在用户明确要求发版时提 PR 合入发布分支（如 `master`）。改动受管子仓与主仓同走 Change 闭环：主仓 PR 最先开、最后合并互附链接；归档后先合子仓 PR，运行 `cli change sync-submodules --push` 刷 gitlink 再合主仓 PR。

### Change 四阶段闭环

```text
讨论（需求 / 技术方案 / Plan） -> 执行 <-> 验收 -> 归档
```

1. **讨论（`discuss`）**：出现明显迭代意图即先 `cli change create`、在 `requirement.md` 写梗概并发布，不必等细节澄清；方向偏移时及时 `update` / `rename` / `cancel`。不预设提问上限，先查清可验证事实再问实质取舍（必要时派生 `Spike`）。**与用户连续讨论中，进入正式开发（`execute`）前须先确认阶段性讨论已结束、可以开干**（回答问题或局部认同不等于放行）。
2. **执行（`execute`）**：在独立 worktree（`change/<id>`）按 Plan 推进并保持提交可运行；形成可比较提交后尽早建 Draft PR 并**立即登记 PR 链接到文档仓**。
3. **验收（`accept`）**：开发完成、提请人工验收前须先完成自我检查（可并发派发独立 subagent 推进），主动结合环境与业务仓库已有的配套 Skill（如验收、各领域 Code Review、真实环境/E2E Skill 等），将结论与证据统一归口到验收入口文档后再交人验收（用户可显式免除）。发现问题或被打回时回到 `execute` / `discuss`，按需追加 Plan、调整文档并对受影响项复验。
4. **归档（`archive`）**：验收、Specs 同步与目标分支合码检查通过后**先归档再合入 PR**（移入 `archive/changes/`、发布文档仓并将 PR 自动转为非草稿；合入后由 `cli status` 自动更新为 `merged` 并提示清理 worktree/分支）。遇重冲突或目标分支涉及重叠模块/上层设计明显变化时须当回流处理，绝不解完冲突了事。
- **`substage`（`Agent 主理中`）**：对活跃 Change 启动任意较重自主任务前**必须先标记** `cli change stage --substage agent`——明确包括**派发 subagent 或异构三方 Agent**、编写技术方案与计划、成段开发/测试、以及执行评审/验收闭环；**交还人工等待回复前务必**用 `--substage none` 清除（自动推送，跨阶段自动清）。仅纯问答或轻量对话跳过。

## Trail 资料约定

以下文件名仅为默认推荐；**若业务仓库或其 Skill 另有文档载体与组织约定（如飞书文档、Wiki 等），优先遵守业务约定，不必重复照抄**。但无论细节存放在何处，对应 **Trail 目录下必须保留清晰痕迹或链接指向**，确保换人接手或回溯归档时顺藤摸瓜即可找齐上下文。主阅读材料请放在 Trail **第一层目录**，子目录（如 `assets/`、`proto/`）仅作附件与静态资源引用，勿把关键文档埋进深层目录：

- **Change Trail**：`change.json`（CLI 维护）；默认产出 `summary.md`（一屏决策摘要，随关键节点覆写为最新定稿态）、`requirement.md`（目标、范围与验收边界）、`technical.md`（核心方案、取舍与风险）、`plan.md`（实施步骤或子项拆分）；自检与验收结论统一以 `acceptance.md` 为默认入口（汇总实际改动范围、实测验证证据、代码评审结论与遗留项；内容较多时按专项主动拆分为独立子文件，主入口仅留摘要与相对链接）；另按需放 `research.md` 与 `assets/`（截图/附件）。
- **Topic Trail**：`topic.json`（CLI 维护）；默认按需补充 `overview.md`（总体目标、规划与里程碑进展）及 `assets/`。
- **Spike Trail**：`spike.json`（CLI 维护）；默认按需记录 `notes.md`（探索过程与结论），原型截图统一放 `assets/`。

## 一屏决策摘要

默认用户不会通读需求、技术方案与计划全文。**每次触发须同时做到两件事：① 在对话中完整输出摘要，② 同步覆写 Change Trail 下的 `summary.md`**。

- **表达原则**：**说人话优先，其次再控篇幅**。用直白结论和短句拆点（一条只讲一件事，不写长段散文，不堆黑话、缩写、括号套娃或代码细节），让用户扫一眼就能拍板，整体尽量落在一屏内。
- **触发时机**：① **长讨论中途**（澄清轮次多、上下文变长时）输出一屏决策摘要收束共识；② **需求澄清结束、进入技术方案与计划定制前**输出完整摘要并请用户确认理解无误；③ **技术方案与计划确定后**再输出一次技术方案摘要（补增量与核心方案，无阻断项时无需等待确认）。有 OpenFolio / PR 链接直接附上。
- **固定四块**：
  - **核心机制**：复用或新增了什么机制、改变了什么边界；
  - **关键取舍与不做项**：明确放弃了什么方案或兼容设计及理由；
  - **风险、不可逆影响与恢复**：数据结构、外部契约、安全权限、部署风险及失败恢复/回退路径；
  - **待拍板项 / 关键假设**：需用户决定的项，或当前默认假设（无阻断未决项时一句点明）。

## 归档与 Specs 同步

Change 归档、更新代码仓 Specs（`<specsPath>/`）或处理合码冲突与归档后 PR 返工前，先读取 [references/archiving.zh.md](references/archiving.zh.md)。

## CLI 使用方式

文中 `cli` 均指**对应业务仓库工作区内**的 `node .agents/skills/spec-trail/cli.mjs`；调用前须将 `cwd` 设为目标业务仓库工作区路径（不跨工作区调用其他目录副本）。

不手工猜文档仓路径、不直接手改状态 JSON：

- **开场与查现状**：接到任务、切换会话或核对状态先跑 `cli status`，再按其提示查阅业务仓 Specs 与对应 Trail 目录；除 `version`、`--help`、`plugin`、`media`、`link` 与纯离线门禁外，命令执行前均自动同步远端文档仓（离线/认证失败时 `status` 降级提示、写命令中止），若提示同步冲突或当前目标 Trail 在远端有修改（写命令将直接阻断）须先查阅处理后再继续。若 `cli status` 提示本机插件未配置或上游版本超前，须先向用户确认（绝不自动探测宿主）再按意愿执行 `cli plugin install|disable|ignore-upstream`。
- **状态与高频同步**：创建 Draft PR 或 Topic 批次 PR 后立即 `register-pr`；讨论定稿、阶段推进、登记 PR、归档后及时 `cli doc publish` 发布检查点。

顶层 `cli --help` 输出如下（子命令详细参数用 `cli <command> [subcommand] --help` 查看）：

```text
用法: cli <命令> [子命令] [选项]

引导与查询:
  status [id]          定位 .spectrail/docs 与业务仓 Specs，检查同步态与活跃项
  init                 克隆/同步最新 .spectrail/docs 与安装 hooks

状态与 Git/PR:
  topic    create | update | register-pr | archive | cancel
  change   create | update | rename | handoff | stage | register-pr | archive | sync-submodules | cancel
  spike    start | update | archive
  doc      publish
  media    upload | update | list | info
  link                 生成 OpenFolio 工作台短链（加 --share 输出只读分享与 Agent 文本链接）
  multica  verify

其他:
  plugin   status | install | disable | ignore-upstream
  version              查看 SpecTrail 版本
  --help               显示此帮助
```
