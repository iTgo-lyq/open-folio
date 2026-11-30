---
name: spec-trail
description: 管控项目需求澄清、技术方案、计划、执行、验收和归档流程，涉及推进或返工 Change、协调 Change 依赖、取消工作、同步 Specs 等必读
---

# SpecTrail

文中 `cli …` 均指 `node .agents/skills/spec-trail/cli.mjs …`。

本文覆盖接收任务、规划（创建、需求、提问、技术方案、计划）与返工。进入 execution 后读[执行与交付](./references/delivery/delivery.md)，它覆盖任务实施、关闭、合入与正式发布；涉及产品 UI 时读[原型说明](./references/prototype/prototype.md)。

## 接到任务时

用户派发任务时，先检查分支、工作区和相关 Change。

### 是否需要 Change

- **无需创建 Change**：纯问答、讨论、只读调查或评审；局部、无歧义的拼写、注释、格式等机械修正，或纠正、补录既有事实的文档描述。后两类必须不改变产品行为、既定要求、架构、共享契约、数据迁移、权限安全或难回退的外部状态。
- 其余情况按下节复用、拆分或新建 Change。

### 复用、拆分或新建

创建 Change 前先定向 fetch 集成分支，按最新远端记录检查关联 Change，再决定复用、延续或独立新建。

- **复用已有 Change**：目标被现有 `active` Change 覆盖时询问用户是否复用。
- **讨论中先行交付**：讨论现有 Change 时，用户提出先实现相关内容、其余方案继续讨论，主动询问是否拆为独立 Change，并简述范围与依赖。确认后按[创建](#创建)建立新 Change，调整原 Change 范围；仅有实际交付依赖时按[依赖规则](#依赖)登记 `dependsOn`，不因执行先后而声明依赖。
- **延续交付**：修正或补充某次交付的具体决定或结果时，按[延续交付](#延续交付)在原 Change 返工或新建后继。
- **需要新建**：按[创建前确认](#创建前确认)完成简短确认，再建立 Change。

## 基本模型

### 文档位置

工程文档统一放在根目录 `docs/project/`。

若 `workflow.json.changeStorage` 指定独立文档仓库，`workflow.json` 和 Specs 仍在代码仓库。每个代码工作区的 `docs/project/specs/.changes/` 是自己的文档检出，根目录保存 `changes/` 与 `archive/`，所有检出跟踪配置中的同一远端分支。按[独立文档接入](./references/setup/setup.md#独立文档仓库)初始化和配置 hooks。日常搜索包含当前检出的 `changes/`，归档按需查找。用 `documents status` 定位材料与本地状态，用 `documents sync` 安全快进，用 `documents commit --change <id> --message <说明>` 和 `documents push` 发布检查点。

| 位置（相对 `docs/project/`） | 职责 |
| --- | --- |
| `workflow.json` | 集成分支、发布分支与项目配置 |
| `specs/<capability-path>/spec.md` | 当前已实现、验证且仍有效的产品能力与核心技术方案；内容范围见[Specs 同步](./references/delivery/delivery.md#specs-同步) |
| `changes/<id>/` | 进行中的 Change，以及指向工作分支的取消标记 |
| `archive/YYYY-MM-DD-<id>/` | 完成交付或取消留存的完整 Change，只读 |

### Change 文件与状态

`change.json` 是流程状态的唯一来源，并保存澄清问答；Markdown 保存正文与证据，Git 保存历史。Markdown 不维护阶段、完成勾选、任务或审批状态，也不能用正文证据替代 JSON 状态。协作者以推送到中心仓库的 Change 文档为准；本地工作区、暂存区及未推送提交不算已持久化的流程事实。

一个 Change 对应一个内聚目标。正文按阶段创建，省略空章节，不生成占位文件、额外索引、TODO、重复状态表或版本计数器，不按固定篇幅或评分凑内容；需求、技术和计划均不写逐文件操作说明。

| Change 内文件 | 内容 |
| --- | --- |
| `requirement.md` | 目标、范围、行为变化、验收；small 另含方案要点 |
| `technical.md` | medium 及以上：实现方案、契约、关键取舍、验证路径 |
| `plan.md` | medium / large：任务定义、执行顺序、验收和验证；xlarge：子 Change 拆分 |
| `research.md` | 按需保存跨会话引用的调查证据与实验结论 |
| `execution.md` | 按任务编号记录实际范围、验证命令与结果、未解决事项；large 必需，其余按需 |
| `review.md` | 评审问题的独立编号、证据、影响与复验结论；large 必需，其余按需 |
| `merge-technical.md` | 实质合码冲突的差异、决策、顺序与验证方法，按需创建 |

medium 及以上 Change 涉及数据结构、时序流程等明显变化时，建议按变更模块分别评估配图，并放入相关需求或技术方案。图片保存到所属文档旁的 `assets/` 目录，以 Markdown 相对图片链接引用。

已完成交付的归档在合入前可[恢复返修](./references/delivery/delivery.md#合入前返修)。已集成归档和取消归档保持只读。历史勘误仅限用户明确要求，在所属分支做最小人工修正，以独立提交说明原因，不改写已推送 Git 历史。

### 规模

按核心契约变化、预期实现范围及[任务粒度](#任务粒度)判断规模。局部修改通常为 small；只有实质改变核心契约，或预期实现规模较大时，才升级为 medium 及以上：

| 规模 | 判断（默认参考线） | 必需正文 |
| --- | --- | --- |
| small | 核心契约不变，预计不足 300 行有效实现代码，少于 3 个需联动修改的职责模块；通常一个局部任务 | Requirement，含方案要点 |
| medium | 实质改变核心契约；或预计达到 300 行有效实现代码；或至少 3 个职责模块需联动新增、重写逻辑 | Requirement、Technical、Plan |
| large | 预计达到 1000 行有效实现代码，或至少 5 项需要分阶段集成的独立交付任务 | 上述文档及 Execution、Review |
| xlarge | 需拆为可独立推进、验收和合入的子 Change | Requirement、Technical、Plan，按子 Change 规划 |

判断依据：

- **核心契约**：多个模块或外部调用方共同依赖的稳定接口、持久化数据结构或协议，其关键字段或语义变化需要协同适配、兼容设计或迁移。普通局部配置项和内部参数不自动属于核心契约。
- **有效实现代码**：估算新增或实质改写后的手写生产代码行数，替换同一段代码只计一次；不计空行、注释、配套测试、文档、生成代码，以及纯删除、格式化、搬移、批量替换等机械改动。
- **职责模块与交付任务**：模块按 API、存储、UI 等独立职责计数，不按文件或目录计数；只有需要新增、重写逻辑的模块才计入，同步调用、类型引用不单独计入。任务按[任务粒度](#任务粒度)划分，不把编码、测试、文档等步骤拆成多项凑数。
- 权限、安全、配置等主题，以及一次用户澄清或取舍，不单独构成升级理由；验证与实际操作授权仍按具体影响处理。

默认按满足的最高档位估算。上述数字是事前参考线，不要求逐行审计；临界情况结合职责边界与验证范围判断，偏离默认档位时说明具体依据。xlarge 由是否需要独立子 Change 决定，不仅凭行数升级。并行不是 large 的必要条件。

### 状态字段

```ts
type ISODateTime = string;

interface WorkflowConfig {
  schemaVersion: 3;
  integrationBranch: string; // 集中规划、预发布集成和默认合入目标
  releaseBranch: string; // 用户明确要求时提交发布 PR
  openfolioUrl?: string | null; // null 为无自建服务
  prototype?: PrototypeConfig; // 可选原型接入；缺失表示未选择
}

interface PrototypeConfig {
  status: "disabled" | "pending" | "enabled";
  packagePath?: string; // 每项目一个包
  hosting?: { provider: "openfolio" | "custom" | "git"; uploadUrl?: string };
}
interface Confirmation {
  at: ISODateTime;
  summary: string; // 阶段内容简述，优先 20–40 字符
  source?: string; // 实际确认原话或引用
}

interface Clarification {
  round: number; // 从 1 开始的轮次，同轮共享
  question: string;
  recommendation: string; // 推荐及简短理由
  answer?: string; // 用户最终有效回答或忠实摘要
  source?: string; // 回答来源
  withdrawn?: string; // 不再适用的原因，保留原问答
}

interface ClosureStep<Result extends string> {
  result: Result;
  at: ISODateTime;
  summary: string;
}

interface ChangeTask {
  title: string;
  status: "todo" | "doing" | "done" | "blocked";
  branch?: string; // 使用任务分支时填写
  reason?: string; // blocked 时说明解除条件
  verification?: string;
  commitTitle?: string; // 可选查找线索，不作为流程事实
}

interface ChangeState {
  schemaVersion: 1;
  id: string; // 小写 kebab-case
  title: string;
  size: "small" | "medium" | "large" | "xlarge";
  types?: string[]; // 自由多选类型；省略或 [] 为无标签
  urgency?: "urgent" | "high" | "normal" | "low"; // 紧急/高/普通/低；省略等同普通
  collaborators?: { name: string; login?: string; subjectId?: string }[]; // 补充协作者
  status: "active" | "completed" | "cancelled";
  stage: "requirement" | "technical" | "plan" | "execution" | "close";
  branch: string; // 新规划优先填集成分支；移交默认 change/<id>
  clarifications?: Record<`Q${number}`, Clarification>; // 实际问过的问题
  previews?: object[]; // 本次固定交付的原型引用，契约见原型说明；项目当前清单位于原型包 prototype.json
  dependsOn?: string[]; // 前置 Change id；全部满足后执行，xlarge 父 Change 不填
  followUpOf?: string; // 同仓库已归档的直接前序，仅表示延续交付，不是执行依赖
  followUpTitle?: string; // 后继声明的独立分组标题，概括共同目标；后续成员默认继承
  parent?: string; // 所属 xlarge 父 Change 的 id
  children?: string[]; // 子 Change id，按 Plan 展示顺序排列；不表示串行依赖
  confirmations: {
    requirement?: Confirmation;
    technical?: Confirmation;
    plan?: Confirmation;
    merge?: Confirmation & { sourceCommit?: string; targetCommit?: string; baseCommit?: string };
  };
  tasks: Record<`T${number}`, ChangeTask>; // T1、T2……
  waitingFor?: {
    kind: "confirmation" | "dependency" | "pause";
    summary: string;
  };
  rework?: { at: ISODateTime; reason: string; approach: string };
  closure: {
    verification?: ClosureStep<"passed" | "failed">;
    acceptance?: ClosureStep<"accepted"> & { source?: string }; // 验收方式按关闭规则；摘要注明方式与依据
    specs?: ClosureStep<"synced" | "not_needed">;
    archive?: ClosureStep<"done"> & { path: string }; // docs/project/archive/YYYY-MM-DD-<id>
  };
  cancellation?: { at: ISODateTime; reason: string };
}
```

## 分支与工作区

### 分支角色

- 集成分支由 `workflow.json.integrationBranch` 指定，承担集中讨论与持续交付；Change 关闭后默认通过 PR 交付到这里。`releaseBranch` 为正式版本基线，仅在用户要求正式发布时提交发布 PR。
- 主工作区使用项目实际配置的集成分支，不随 Change 或任务切换分支，Change 和任务切换在各自 worktree 内进行。主工作区仅安全快进；除恢复本次 amend 外，不为推送切换或重置主工作区。
- 工作分支只推进所属 Change；继承的其他记录按集中入口读取。只有所属分支更新完整状态，集中分支仅登记工作分支；任务分支仍可用 `task/<id>/T<n>`，只提交实现和证据。
- 普通 Change 不在集成分支进入实现，xlarge 父项在所属工作分支集成子项并关闭。

### 移交

新 Change 在集成分支整理需求，branch 指向自身；移交前的规划继续直接提交集成分支。需求文档提交并按规模确认后，从最新交付目标（子项为父分支，其余为集成分支）移交到独立工作分支（默认 `change/<id>`）和 worktree，不等待技术方案、Plan、任务或依赖交付。

```bash
cli workspace handoff --change example --dry-run
cli workspace handoff --change example
```

移交不授予阶段确认、不进入 execution。原型、技术方案、Plan 和实现都在该 worktree 中继续，Draft PR 按[Draft PR](#draft-pr) 创建。

已移交 Change 的修改误写到集成分支时，保留现场，核对归属后迁往正确工作区，不清空不属于本 Change 的修改。

### 工作区

新 worktree 默认放在主工作区同级的 `<项目名>-worktrees/<工作区名>`，Change 工作区名默认使用 id：

```text
workspace/
├── project/                         # 主工作区，使用配置的集成分支
└── project-worktrees/
    ├── change-a/                    # 独立工作分支
    └── change-b/
```

新 worktree 缺少 `.env` 或 `.env.local` 时，先到主工作区查找并按需复用。

```bash
cli workspace locate --change example
cli workspace prepare --change example --dry-run
cli workspace prepare --change example
```

在 worktree 中继续前，定向同步集成分支与所需工作分支，核对实际工作目录、分支和仓库身份。同一 worktree 有多个写入方时需协调。

### 并行

调查和规划可并行；实现边界独立时可使用分支或 worktree。共享行为、Spec、契约、迁移或核心文件重叠时串行协调。

## 读取现状

在主工作区回应涉及现状的任何询问前，先检查远端协作分支更新并安全快进本地分支；无法安全同步时保留现场并说明。

### 定位 Change

用 `change show` 读取 Change：它从集成分支按 id 定位，按 `branch` 读取所属工作分支的已推送状态，子项已合入父分支时读父分支归档；只有在所属分支才展示未推送的本地状态。本地缺少 ref 时定向拉取远端；本地工作区用 `workspace locate` 定位。

### 核对状态

读取 `change.json`，核对 `branch` 及当前工作区与已推送版本的差异，依次检查：

1. `status`：仅推进 active；completed 为已关闭归档，是否集成另查 PR 与 Git，cancelled 按取消规则处理。
2. `stage`、`size`、`confirmations`、`rework`：读取相关正文，按[阶段表](#阶段表)核对有效确认。
3. `dependsOn`：读取前置 Change 已推送的 JSON，检查[依赖条件](#依赖)。
4. `waitingFor`、任务状态和阻塞原因：small 从 JSON 读任务，medium / large 结合 Plan，xlarge 读取子 Change 状态。
5. `closure`：核对关闭各步的记录与证据。

### 搜索范围

日常调查与搜索默认排除 `docs/project/archive/`，优先读取当前 Specs、未归档 Change 和实现；仅明确需要追溯历史时，按相关 Change 或主题限定归档搜索范围。ID 查重、依赖及子 Change 状态核对可按 ID 定点读取归档元数据。

## 写入状态

### 语义命令

分支移交与工作区定位见[移交](#移交)与[工作区](#工作区)，其中 handoff 仅负责 branch 登记；其余常规 `change.json` 创建和修改使用语义命令 `cli <group> <command> --change <id>`，按职责分为 change、clarify、task、stage、close 五组。`cli --help` 列出命令组，`cli <group> --help` 列出组内命令，命令后加 `--help` 查看参数说明与示例。

脚本负责前置检查和失效状态清理；Agent 负责实际确认、验证证据、正文一致性与提交推送。进程异常退出可能遗留状态锁；确认持锁进程已结束、核对工作区后才能清理。

### 手动逃生通道

脚本无法满足当前操作时，先向用户说明脚本限制、拟改字段的前后值、关联目录变动及影响，取得用户针对本次手改的二次明确确认后再直接修改，无需先扩展脚本。此例外不豁免实际前置条件、确认与证据要求、归档只读约定；修改后核对关联失效状态与正文一致性，并在提交说明中记录原因与确认依据。

### 常用流程

```bash
cli change create --change example --title '具体目标' --size small
# 按实际需求编辑 requirement.md，然后登记任务。
cli task add --change example --title '实现目标行为'
# 需求提交并按规模确认后移交；small 沿用创建前确认。
cli workspace handoff --change example
cli stage execute --change example
cli task start --change example --task T1
# small 提交推送真实执行状态后创建 Draft PR，再开始实现。
# 完成实现与验证后，填真实结果；提交、推送与 done 一起完成。
cli task complete --change example --task T1 --verification '实际验证命令与结果'
cli close verify --change example --result passed --summary '实际整体验证与评审结论'
```

按[验收](./references/delivery/delivery.md#验收)规则决定自验收或 `stage wait --kind confirmation`。人工验收通过后用 `stage resume` 清除等待；`close accept` 记录真实依据，完成 Specs 同步后执行 `close specs`，再 `close archive`。

## 阶段推进

### 阶段表

核对当前规模所需的上游确认仍适用于正文；缺少有效确认时停在最早需处理的阶段。用户确认后用 `stage confirm` 记录，进入 execution 用 `stage execute`。

| 当前阶段 | 完成条件 |
| --- | --- |
| requirement，small | 创建前确认的方向未变，需求、方案要点及验收已写入并推送；移交，任务就绪后进入 execution，不记录阶段确认 |
| requirement，其余规模 | 用户确认完整目标、范围和验收，推送后移交 |
| technical，medium / xlarge | 用户一起确认 Technical 与 Plan，xlarge 的 Plan 为子 Change 拆分 |
| technical，large | 用户确认方案与必要契约 |
| plan，large | 用户确认整体计划，无需逐任务审批 |
| execution | 按[执行与交付](./references/delivery/delivery.md#执行)完成全部任务；xlarge 为所有子 Change 完成或取消 |
| close | 按[执行与交付](./references/delivery/delivery.md#关闭)完成整体验证、验收、Specs 同步与归档 |

`stage execute` 检查文档、确认、任务、依赖和单分支规则。有原型时，还须先通过[原型验收](./references/prototype/prototype.md#原型验收)，这一项由 Agent 把关。

### 确认

用户已明确的确认、授权或决定直接沿用，不重复询问；已确认范围内的推进与普通等价调整无需逐任务审批，只为尚未授权、改变目标、关键方案或风险的决策增加确认。创建后的阶段确认前，准备并推送可审阅结果，在会话中说明待确认事项和对应要求，暂停受影响实施。

确认记录使用实际发生时间与来源，不预填确认。`confirmations.*.summary` 全部写阶段内容简述，优先 20–40 字符：requirement 写目标与行为，technical 写机制与取舍，plan 写交付与顺序，merge 写合码策略与关键决策。省略“用户确认”“已同意”“按用户要求”等流程措辞及常规测试、评审、部署清单；确认原话或依据写 `source`，细节留正文。示例：requirement「支持浏览器多身份添加、切换和移除。」；technical「采用身份集合与两阶段切换，隔离读取并支持撤销。」；plan「先交付添加与切换，再完成移除和设备撤销。」；merge「保留新版身份机制，合并工作台改动。」。

### 等待

等待时填写 `waitingFor`，摘要说明解除条件，解除后移除。无等待项不等于已获确认。

### 返工

回到最早受影响的阶段修订原正文，不另建返工文档。用 `stage rework` 记录原因与处理方式；它清除该阶段起的确认、合码确认、关闭结果和等待项，保留已完成任务。

| 变化 | 回到 | 处理 |
| --- | --- | --- |
| 需求实质变化 | requirement | 按[需求](#需求)修订并重新确认，技术方案与计划随之复核 |
| 关键技术方案变化 | technical | 保留需求确认，按[技术方案](#技术方案)修订并重新确认方案与计划 |
| 已确认范围内的实现修正 | execution，规划中则留在当前阶段 | 保留确认，修改未完成任务或追加返修任务 |

返工时按[范围与规模调整](#范围与规模调整)复核实际影响。实现或行为变化后重新执行验证、验收及后续关闭步骤。用户新指令明确确认的部分可直接记录，文字澄清不自动使确认失效。已合入的修正新建 Change。

## 创建

### 创建前确认

读取当前对话和必要事实，按[规模](#规模)标准判断。信息不足时先做针对性调查或澄清，按已知影响给出暂定规模，并随证据调整。简述目标、暂定 `size`、具体判断依据和大致方案，请用户确认启动方向；意图模糊时只追问影响方向的问题。父 Change 已确认的拆分可作为子 Change 的启动确认。

此时无需建立文档或完成全部设计。创建前确认不替代后续阶段确认。

### 初始化

用户认可后：

1. 按字段约定生成 `id`。id 表达用户结果，不用纯日期或模糊名称，创建后不变；`title` 可调整。
2. 核对已配置的集成分支与主工作区，在集成分支运行 `create` 建立目录与初始 JSON。
3. 将已有目标、范围、方向、未决问题及外部材料写入 `requirement.md`，继续需求整理。

`title` 用简洁单行写清“交付对象 + 变化或结果”，覆盖当前完整范围，让用户一眼识别任务；避免「功能优化」等泛称和实现细节堆砌。例如「支持账号切换并保留各自工作台」。

类型用简短词概括实际工作，可多选，优先复用项目已有同义词；推荐「新功能、修复、体验、性能、重构、安全、适配、文档、测试、工程、流程、数据」。紧急程度按用户安排填写，无特别安排时省略；不从类型或规模推断。创建时可填，活动 Change 用 `labels` 更新。

Git 材料历史未覆盖实际参与者时，可用 `collaborators` 补充协作者；显示名 `name`，可选 `login` 为 GitHub 登录名、`subjectId` 为 GitHub 身份，不推测平台身份。创建时可传 `--collaborators`，活动 Change 用 `collaborators --members` 更新。

### 只记录、暂不启动

用户明确要求“只记录需求、短期不启动”时，只保存已知目标、范围、未决问题，并用 `stage wait --kind pause` 记录暂缓原因或恢复条件。暂缓期间可继续补充需求和澄清，不能因补充材料自动 `stage resume`。暂缓不是任务受阻，不用 `task block` 表达。

### 范围与规模调整

需求目标或范围变化时，复核 `title`、`size`、`urgency`，不合适时按最新范围和用户安排优化，并简述依据。标题用 `retitle` 更新，同步相关正文与 PR；优先级用 `labels --urgency` 更新，无新依据时保留，不随规模自动调整。已明确范围内的元数据优化无需单独审批；实质需求、关键方案或风险变化仍按[返工](#返工)处理。

规模随证据按[规模](#规模)标准校准；变化时在会话中说明具体契约变化或实现范围，用 `resize` 更新并补齐文档。small 升级为 medium 时，可一次补齐需求、技术与计划确认后继续受影响实施。

执行中才发现需要拆为子 Change 时，收窄当前范围作为其中一个子 Change，另建父 Change 规划其余部分，按新范围重新核对确认与验证。

## 需求

聚焦用户明确目标，以最小功能变更满足需求。隐含需求先以问题说明必要性和新增范围，经用户确认后再纳入需求、验收与计划。目标或范围变化时，执行[范围与规模调整](#范围与规模调整)。

读取对话、指定材料、相关 Specs 与活跃 Changes，从目标附近的项目规则、代码、配置、依赖和测试调查现状。需要用户取舍的问题按[提问](#提问)处理；其他事实继续调查，推断注明依据，未决项说明影响。

会话中说明目标、待确认内容、关键假设和限制。small 简述需求、方案与验收后按阶段表执行；其余规模先确认完整需求。

### 需求正文

Requirement 让读者理解问题、交付边界与完成条件。按阅读需要组织章节，同一信息尽量在一处说清；small 补方案要点。

- **目标**：写清谁在什么场景遇到什么困难，以及希望获得的结果；背景只留理解目标必需的现状和依赖。纯工程需求写明确的技术结果，不虚构业务收益。
- **范围与行为**：按用户能力或完整流程说明新增、修改和删除；修改写当前与目标，删除交代替代；涉及兼容或迁移时说明对既有使用和数据的影响。写清实际约束、容易误解的边界及取舍理由。任务清单、调查过程和通用项目规则各归其位。
- **验收**：覆盖全部已确认交付，可通过测试、演示或观察判断的行为直接作为依据。需要补充时写清条件、动作与预期结果，涵盖相关的异常、边界和不应发生的行为；允许帮助判断的必要复述，避免整段复抄。
- **效果**：已承诺的性能或效果要求须有交付证据，采用有依据的门槛或对比方法与判定方向，不自编指标或用代理指标替代目标。额外的上线后观察按需写方法与时机，默认不作为关闭条件。

Requirement 只保留影响目标、范围、行为或验收的结论与必要依据，区分材料陈述、推断和项目决策；未验证前提就地说明影响，较长证据放 Research 并引用。与 Specs、实现或已确认需求冲突时显式提出。影响判断的会话外材料在引用处注明标题与链接，时效影响结论时附读取日期。

当前 Change 产生的外部文档在 Requirement 相关内容处登记链接、用途、目标读者和同步状态；同用途资源优先复用，仓库文档仍为内容来源。外部文档的创建、更新、分享、权限调整和通知均按已有授权执行，不由“同步文档”推导额外授权。

## 提问

需求澄清与技术问询共用本章规则，范围与额度分开计算。**事实由 Agent 查，需要用户取舍的决策由用户定。**

### 提问范围

- **需求**：只追问会改变目标、范围、行为或验收的产品取舍。
- **技术**：Agent 先依据已确认需求、项目约定和调查证据形成推荐方案，常规选型与局部实现自行决定；只问确需用户或责任人取舍的体验、数据处理、兼容迁移、成本运维、安全边界或核心可行性问题。说明选择带来的实际差异、推荐理由和主要代价，避免让用户只凭框架、算法或数据库名称选方案；例如询问是否接受迁移期间短暂停用写入时，同时说明推荐方式及影响。
- **未知事实**：只有无法通过仓库、一手资料、只读外部状态或必要实验查明，无法可靠推理且实现或验证必需时，才说明缺失内容、影响和建议，向责任人澄清；不影响架构、安全、契约或可行性的任务内局部细节可留待执行。

每题按首次提问所要决定的内容归入需求或技术，只消耗一类额度，不按当前阶段归类。

### 分轮

将相关决策组织成**决策树**：每项决策向下连接依赖它的决策，围绕本次目标追问至达成共同理解。**frontier（就绪问题）**是前置已明确、现在可以回答而无需猜测其他答案的全部决策；已有结论直接复用，不重问已确认结论，只展开影响本次取舍的分支。

按轮处理 frontier：预算内将全部就绪问题集中提出；超过本轮额度时优先询问影响最大的，其余保留。逐题编号，给推荐及简短理由，然后等待回答。沿用以下格式：

```text
❓ **Q1** - **<问题标题>**：<问题及必要选项、取舍>

➡️ <推荐答案及简短理由>

---

❓ **Q2** - **<问题标题>**：<问题及必要选项、取舍>

➡️ <推荐答案及简短理由>
```

每轮回答都重塑决策树：已明确的决策推动 frontier 向外展开，重新计算后再问下一轮。同轮问题不能依赖本轮尚未回答的问题；依赖项留到后续轮次。部分回答只解锁相关分支，未答项保留，推荐和沉默均不算同意；用户可明确选择“全部按推荐，Q2 改为……”。

frontier 需要环境事实时自行调查；独立调查有并行收益且工具可用时派子 Agent。进行中的调查属于未决前置，只暂缓依赖它的问题，继续询问其他就绪问题。

### 额度与收敛

需求澄清与技术问询使用各自独立的额度，两类互不扣减，不设共用总额度：

| 规模 | 需求最多轮数 | 需求每轮最多问题 | 需求问题总上限 | 技术最多轮数 | 技术每轮最多问题 | 技术问题总上限 |
| --- | --- | --- | --- | --- | --- | --- |
| small | 2 | 3 | 6 | 2（在需求阶段完成） | 1 | 2 |
| medium | 4 | 3 | 12 | 2 | 2 | 4 |
| large | 6 | 4 | 24 | 4 | 2 | 8 |
| xlarge | 8 | 4 | 32 | 4 | 2 | 8 |

上限不是配额或固定问卷，明确时零追问。一个独立取舍算一个问题，不拆碎或藏题，也不将普通技术细节包装为决策凑题；创建前问题按所属类别计入，各类额度跨阶段、跨会话累计，返工不重置、撤回不退额度，不能通过切换阶段或改类重新获得，也不为额度升级规模。xlarge 只澄清整体目标、共享边界和拆分，子 Change 按自身规模补齐未决细节，继承结论不重问。

正常收敛须 frontier 为空、相关分支已检查，且没有仍在调查或被额度暂缓的关键缺口，不留下隐含假设。某类额度用尽时汇总已定结论与关键未决项（技术额度还需说明推荐方案），停止该类扩展，只有用户明确要求继续才追加该类轮次。另一类仍可在自身额度内询问前置已明确的问题；额度独立不解除依赖，关键缺口影响的推进仍暂停，不能以推荐或沉默代替回答。按[阶段表](#阶段表)完成共同理解确认后再实施。

### 问答记录

用 `clarify ask / answer / withdraw` 保存需求与技术阶段实际提过的问题、推荐和用户最终有效回答，便于回溯遗漏与澄清偏差，不记录用户思考过程。创建时补录创建前问答，`round` 在整个 Change 中递增，同轮共享，不随阶段重启；明确更正覆盖原答案，含糊冲突先澄清再更新。实质改变需求或关键方案按返工处理。问答不代替阶段确认。

每轮将需求结论写回 Requirement，技术结论写回 Technical（small 写入 Requirement 的方案要点），在对应取舍处注明问题类别并引用 Q 编号；未答或撤回问题也保留类别与引用，跨文档引用、回答引发需求返工均不改变原题归属。较长调查证据放 Research，不复制完整访谈。

分别取两类 Q 记录统计题数、每轮题数和不同 `round` 的数量，不以 `round` 最大值代替已用轮数。同轮含两类问题时，各自计一轮及本类题数，不重复计题。例如 medium 的需求问题已用 round 1、2，首次技术问题记录 round 3，仍只使用技术第 1 轮。继续会话先读问答与正文，重建决策树和各自剩余额度；命令保存已发生事实，预算在发问前由 Agent 执行，不因超额而漏记。

## 技术方案

对每项需求要点，权衡实现成本与长期架构健康，优先复用、保持简单。先查明技术事实；无法自主决定的实质取舍按[提问](#提问)请用户决定。

medium 及以上基于已确认需求、项目规则和 Research 编写 Technical；small 的方案留在 Requirement。技术澄清与规划阶段只修改文档，不提前修改正式交付代码；原型按[原型说明](./references/prototype/prototype.md#原型包与业务代码)修改业务代码除外。

凭证只记录引用、交付与注入方式、环境与权限范围、负责人、就绪及轮换约定，不索要或写入秘密值。

### 原型接入

涉及产品 UI 的 Change，先读 `workflow.json.prototype` 与现有用户选择：缺失时可提议并征求同意；disabled 不重复提议或启用追踪；pending 先完成接入；enabled 复用项目唯一原型包。同意接入后按[原型说明](./references/prototype/prototype.md)初始化，拒绝接入则记录 disabled。已启用时按其中的 UI 影响范围规则决定询问或先绘制原型；片段、构建、托管、当前清单与固定引用沿用其约定，原型专用上传地址按其约定保存到 workflow。子模块原型按[原型说明](./references/prototype/prototype.md#子模块中的原型包)接入。

### 技术问询

技术问询同时帮助用户理解本次实现重点。每轮先用简短说明串起“如何实现目标、主要复用或新增什么机制、对使用和维护有什么影响”，只介绍理解当前取舍所需的重点；后续轮次补充新信息，不重复完整方案。使用用户能理解的结果与影响解释必要术语，不展开内部代码细节。没有需要用户决定的问题时，也给出实现重点说明，然后按原阶段规则推进；说明本身不占问题额度，也不新增确认步骤，不把它改成理解测验。

**数据模型不兼容升级必须由用户取舍。** 先查明并说明受影响的数据与使用方式、可行处理选项及主要代价，询问用户是否接受不兼容、旧数据如何处理，再确定方案。直接接受不兼容是有效选项，按实际需要比较重建、一次性迁移或保留兼容，不默认要求向后兼容，不为假设性的兼容需要擅自加入兼容层、双版本读写或自动迁移等防御性机制。只落实用户选择所需的处理；未明确的取舍阻塞相关方案定稿与实施，不能以推荐或沉默代替回答。small 的方案要点同样适用。

收到回答后更新方案及 frontier。回答改变目标、范围、行为或验收时回到 Requirement 按[返工](#返工)处理；仅补齐技术证据或在已确认需求内选择实现方式时，继续完善 Technical。

### 就绪条件

Technical 引用 Requirement，围绕方案、影响与验证展开，保留方案、关键取舍、依据和验证路径，不写成任务清单；xlarge 说明拆分依据。按阅读需要概括关键取舍与就绪条件，列出影响方案判断的外部前置和未决问题。覆盖本次 Change 相关的以下内容后，才能请求方案确认：

- 每项目标行为的端到端实现路径、数据流及副作用明确，复用适用的现有架构与模式。
- 影响方案选择、核心可行性或验收的事实有足够证据，重要依赖的版本与能力已核对；区分“已验证 / 文档确认 / 合理推断 / 未确认”，不把平台能力存在写成项目已接通。
- 环境与部署差异、配置来源、数据与外部系统契约、安全边界、失败降级及回退明确，涵盖不可逆外部状态；兼容迁移按已确认需要设计，数据模型不兼容升级的处理取舍已有用户决定。
- 外部前置条件的接口、负责人、状态、完成信号、阻塞影响与失败处理明确，不隐藏方案选择，且用户接受其作为 Plan 依赖时，才不阻塞技术确认。
- 验证覆盖验收标准，数据、环境、自动检查与人工验收路径可用或有安排；不存在影响架构、安全、契约或核心可行性的未确认假设或未澄清契约。

未满足时留在 technical 补充调查或必要输入。补充证据不机械退回需求；目标行为变化才回到 Requirement。large 在技术确认后创建新 Plan，medium / xlarge 将 Technical 与 Plan 一起准备。

### 冗余审核

请你核对一下现在的方向是否正确，有没有过度设计、过度兜底、过度审核、
过度设定边界或者过多 Gate、过多哈希比对、SHA 比对等问题。
以第一性原理推进任务，规避冗余膨胀。

先重述用户真正要解决的问题、当前范围、非目标与最小验收标准。
逐项说明每个复杂机制保护的具体不变量、失败场景或真实需求；
区分「已知风险所需」与「尚无证据的预防性扩张」。

输出：保留 / 合并 / 延后 / 建议删除。每项附证据、影响和最小替代方案。
不因某处出现 Gate、SHA、测试、批准等词就认定它多余。
制品完整性、供应链校验、数据安全和用户明确批准要求应保留。

优先考虑带来最大实际差异的少量修改，不引入新的多层审核来审核审核。
如果建议改变了授权范围或削弱现有保护，必须显式标注。
以上建议随技术方案按既有阶段规则审阅。

## 计划

本章任务粒度适用于所有规模；small 直接在 JSON 列任务，medium / large 使用 Plan，xlarge 的拆分见[xlarge 父子](#xlarge-父子)。

Plan 引用 Requirement 与 Technical，说明交付目标、任务与整体验证；只有需要覆盖默认串行安排时才写执行顺序表。任务按编号列标题、交付、验收和验证方法，与 JSON 的编号、标题一致。首次计划应覆盖完整 Requirement，且没有方案级未决项。

### 任务粒度

一个任务对应一个可独立验证的用户场景或明确技术结果，连同必要实现、测试和文档，能在一轮聚焦实现、验证、提交中交付，差异能一次聚焦审阅。不按固定时长、文件数或代码行数设限。

- 包含多个可分别交付的结果、多个独立验证边界或需分批审阅时，继续拆分并列明依赖。
- 只是文件修改、字段或测试步骤，无法单独验证交付结果时，合回对应任务；同一场景必需的异常处理和测试通常不拆开。
- 优先从验收标准拆出端到端场景，不机械按前端、接口、数据库分层。“独立”允许前置依赖，不要求可并行。

优先验证高风险假设，稳定共享契约；前置重构仅覆盖后续交付所必需，保持中间版本可运行。

### 执行顺序

普通 Change 默认按任务编号数值递增串行执行，例如 `T1 → T2 → T10`，不取 JSON 属性顺序或正文排列。xlarge 按子 Change 组织。

需要并行或特殊安排时，在 Plan 中唯一的“执行顺序”章节提供一份“任务 / 前置任务”表，完整覆盖 JSON 任务，无前置时写“无”。该显式表覆盖默认串行安排；仅有标题或文字说明仍采用默认。前置关系只在此表维护，不在任务正文另设顺序或并行组。

前置已满足且实现边界独立的任务允许并行。前置关系既表达交付依赖，也表达执行安排；共享文件、契约或资源等要求串行时，应把先执行的任务列为后者的前置任务。

显式执行顺序表示例：

| 任务 | 前置任务 |
| --- | --- |
| T1 | 无 |
| T2 | T1 |
| T3 | T1 |
| T4 | T2、T3 |

### 编号与调整

任务在 Change 分支提交为 `done` 后冻结，返修追加新任务；此前可以修改、拆分、删除或重排。返修在 Plan 和 Execution 中关联原任务，不覆盖历史验证结论。

### Draft PR

Plan 在工作分支写完并推送后，通过平台工具创建或复用同仓库 Draft PR，子项目标为父项 branch，其余为 integrationBranch，不等待计划确认。small 无 Plan，在移交并推送真实执行状态后、实施前创建。正文说明范围与验证，不携带机器标记；合入见[执行与交付](./references/delivery/delivery.md#pr-合入)。

## 取消

取消前向用户确认是否需要归档留存。取消 xlarge 父项时，同时确认未完成子项的处理。

- **删除**：先核对关联 Change、分支归属和未提交内容，按需解除引用。在协作分支用 `change cancel --mode delete --dry-run` 检查入口，清理专属工作区及本地、远端分支后去掉 `--dry-run` 删除协作记录，提交并推送。
- **留存**：在所属分支用 `change cancel --mode keep --date <YYYY-MM-DD> --reason <原因>` 归档并及时提交推送，保留原阶段、任务和材料。已移交时回到协作分支用 `change cancel --mode mark` 标记取消，再提交推送。实际工作与完整归档以工作分支为准，保留该分支及任务分支，停止推进和合入。

## Change 之间的关系

### 依赖

small / medium / large 用 `change depends` 声明同仓库的前置 Change，在 Requirement 说明用途，与 `parent / children` 独立。

进入 execution 前，前置 Change 须已关闭归档，且所需交付已在当前分支可用，`stage execute` 会检查。默认等上游合入交付目标后同步；同父子项从父分支取得已合入交付，不必等待父项整体集成或正式发布。归档存在不代表代码未被回滚，集成交付仍需核对。

依赖未满足时可继续调查、澄清和规划；准备执行时仍未满足，保留当前阶段和有效确认，设置 dependency 等待，说明缺少的交付和解除条件。解除等待后保留 `dependsOn`；调整依赖时同步用途说明，涉及目标或关键方案变化时按返工规则处理。

### 延续交付

修正或补充某次交付的具体决定或结果时，尚未集成的 Change 在原范围内返工；已集成则新建 Change，通过 `create --follow-up-of <前序 id>` 或 active Change 的 `follow-up --target <前序 id>` 记录延续关系。Requirement 说明具体延续内容，仅属于同一模块或标题相似不构成关联。原目标已改变时独立新建。

`followUpOf` 指向直接前序，可形成多跳或多个后继。关联与规模、`dependsOn`、父子关系正交，不增加等待或关闭约束。正文是否描述同一目标由 Agent 核对。

首次建立延续组时，单独生成简洁、单行的分组标题，概括各次交付共同完善的用户目标，不直接复制某次局部修改的标题。各 Change 的 `title` 继续描述本次独立交付。通过 `create --follow-up-of <id> --group-title '<组名>'` 或 `follow-up --target <id> --group-title '<组名>'` 将 `followUpTitle` 保存在后继。

后续关联前读取完整延续组及已有组名，默认沿用，包括分叉延续；通常省略 `--group-title`，由关系组继承。旧组没有独立名称时，在当前后继补充声明。整体目标发生改变时重新判断是否应独立建 Change。多个声明不一致时核对共同目标。

active Change 可用 `follow-up --target none` 移除关联；更换前序后按新组决定是否命名。

### xlarge 父子

父 Change 只维护整体目标、架构、共享契约与拆分，不承担产品实现。Plan 列每个子 Change 的 id、目标、边界、依赖、执行顺序和预估规模；JSON 用 `children` 关联，不设实现任务。实际前置依赖由相关子 Change 在 `dependsOn` 声明，父 Plan 汇总，不在父 JSON 声明或向子 Change 自动继承。

父项在需求确认后移交到独立工作分支。子项在集成分支整理需求，用 `parent` 关联并引用父文档；需求就绪后分别从父分支[移交](#移交)，按 small / medium / large 独立推进、验收、归档，再通过 PR 合入父分支，不再向下拆分。

子状态只写自身 JSON；调整拆分同步父 Plan 与 `children`，整体目标或架构变化回到父项相应阶段。全部子项完成或取消，已完成交付在父分支核实并通过整体验收后，父项携所属子项归档整体合入集成分支。子项合入父分支即结束原 Change，后续修正使用后继 Change。

## 提交与推送

### 检查点

使用工作流推进 Change 即包含 Change / 任务分支上的提交推送。文档形成可审阅版本、收到确认、阶段调整、阻塞、任务完成、取消和归档都及时形成检查点，本轮结束前提交。同轮相关正文与状态一起提交，只暂存相关文件，不做空提交、不跳过 hooks；默认以 `git commit --only -m '<说明>' -- docs/project/changes/<id>` 限定提交范围，避免夹带其他会话的暂存内容。

每个检查点提交后立即推送同名分支，请求审阅或阶段确认前相关文档应已推送；创建前简短确认除外。普通推送非快进时保留现场，在独立工作区整合远端；推送失败时如实报告未同步。除[同阶段小补充](#同阶段小补充)与[归档前提交整理](./references/delivery/delivery.md#归档前提交整理)例外，不改写已推送提交，未推送的本地提交可 rebase。

完成操作后说明实际结果、位置、验证及提交推送状态；关闭时报告 Specs 范围与归档提交，取消时说明删除或留存结果。未完成、未验收或未推送时不宣称完成。

### 分享链接

材料提交推送后，使用 `workflow.openfolioUrl`（可含部署前缀）直接提供对应 Change 材料链接，不请求工作台接口、不验证内容或可访问性、不等待同步：

```bash
cli share link --change change-id --document technical.md
cli share link --change change-id --preview preview-id
```

主动贴出返回链接即可，无需分享账号、密码或 Token。未配置 `openfolioUrl` 时提供仓库材料链接。

### 同阶段小补充

同一 Change、同一阶段的小补充，提交前必须检查当前分支的最新提交。该提交是普通讨论提交、原提交与本次修改均只属于该 Change，且符合下述分支与推送条件时，必须 amend 该提交。不跨提交合并。适用分支为集成分支和独立工作分支，发布分支、阶段确认、任务完成、取消、归档、分支移交、合并及固定原型来源提交除外。

未推送时 amend 后正常推送；已推送时：

1. 记录原提交及本次增量。远端已变化则直接追加普通提交。
2. 远端未变才 amend，并仅尝试一次 `git push --force-with-lease=refs/heads/<branch>:<old-sha> origin HEAD:refs/heads/<branch>`。`old-sha` 固定为被替换的原提交，不随 fetch 更新；禁用裸 `--force`、无预期 SHA 的 lease 或换 SHA 重试。
3. 远端变化导致拒绝时，取消 amend，仅将本次增量普通提交、同步并推送。若 HEAD 仍为本次 amend 且无后续本地修改，可 `git reset --soft <old-sha>` 后普通提交；否则保留现场核对。同步须合并增量，不用旧文件覆盖远端内容。

响应未知时先查远端是否已包含 amend，再决定回退或重推。不满足 amend 条件时追加普通提交。改用普通提交时，必须在会话中说明具体原因。
