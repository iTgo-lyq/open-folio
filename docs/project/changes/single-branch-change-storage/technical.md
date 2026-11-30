# 独立单分支文档仓库的开发规范

本方案以 [Requirement](requirement.md) 为基线，适用于 SpecTrail CLI、Skill 和 OpenFolio 的共同实现。

![SpecTrail、文档仓库、代码仓库与 OpenFolio 的职责](assets/repository-sources.svg)

## 配置、目录与身份

代码仓库集成分支的 `docs/project/workflow.json` 继续使用 `schemaVersion: 3`，增加可选字段 `changeStorage`。未声明时选择现有同仓模式。独立模式下 `repository` 和 `branch` 必填，文档分支与代码分支可同名。

```json
{
  "schemaVersion": 3,
  "integrationBranch": "develop",
  "releaseBranch": "main",
  "changeStorage": {
    "repository": "https://github.com/example/project-changes",
    "branch": "main"
  }
}
```

独立文档仓库根目录直接跟踪 `changes/<id>/` 与 `archive/YYYY-MM-DD-<id>/`。代码集成分支上的 `changeStorage` 是文档来源声明。一套独立文档来源服务一个代码项目的集成入口，CLI 初始化时检查规范远端身份并记录在本地 Git 管理区。服务通过平台适配器验证项目配置和文档仓库稳定身份，按两者共同界定快照与权限。初版使用现有 GitHub.com 来源，拒绝跨实例、同一仓库、凭据型 URL 和未经适配器解析的地址。CLI 使用 Git 的现有认证配置，规范地址校验兼容同一仓库的常用 HTTPS 和 SSH clone 地址。

文档 Git 内的 `closure.archive.path`、`previews` 中的 Git 产物路径和读取范围以文档仓库根目录为基准，例如 `archive/YYYY-MM-DD-<id>/`。本机也以文档检出的根目录解析这些路径。OpenFolio 的项目链接与 Change 内部的相对链接保持原有用户语义。同仓模式继续使用它的 `docs/project/` Git 路径。两种格式由显式模式和来源区分。

`change.json` 继续使用 `schemaVersion: 1`。`branch` 和任务的 `branch` 始终指代码分支，文档分支来自配置。普通代码交付的外置完成归档必须在 `closure.archive.codeCommit` 固定最终代码候选的完整提交号。只交付 Change 材料的 small、medium 或 large Change 可在创建时显式选择 `deliveryKind: "docs-only"`，记录留在代码集成分支归属，无代码移交、任务分支或 PR，可由文档归档关闭。更新 `specs/` 属于代码交付。取消归档无需候选提交。可选字段在共享结构校验、模式相关约束和服务解析中一致处理。

### `docs/project/specs/.changes/` 文档检出

`cli setup init` 使用当前代码 worktree 的根目录定位 `docs/project/specs/.changes/`，使用普通 Git clone 完整检出配置的文档分支。主工作区及各任务 worktree 各有一个普通文档检出和本地状态锁，使用同一文档远端及唯一长期分支。各检出的本地改动通过文档远端同步。在 `.changes/` 内可使用普通 `git` 检查分支、日志和改动，SpecTrail 的语义操作和检查点仍走 CLI。

```text
<当前代码 worktree>/docs/project/
├── workflow.json
└── specs/
    ├── <capability>/spec.md
    └── .changes/                独立文档 Git 检出
        ├── changes/
        └── archive/
```

初始化时，当前工作区的目标目录已有与配置匹配的普通文档检出便直接复用。CLI 核对真实仓库根目录、`origin` 和配置分支，目录被其他文件或仓库占用、指向另一工作区、身份不符或状态不明时保留现场并报告。代码仓库的 `.gitignore` 登记 `/docs/project/specs/.changes/`，代码提交校验拒绝把该路径或旧同仓 Change 材料纳入独立模式的代码树。Specs 扫描使用代码 Git 中的能力路径，跳过本地文档检出。

接入示例在代码根的 `.ignore` 写入 `!/docs/project/specs/.changes/` 和 `/docs/project/specs/.changes/archive/`，让每个代码 worktree 都能直接搜索该工作区里进行中的 Change。Skill 从当前代码 worktree 调用 `cli documents status` 查看本地文档路径与同步状态，也可以在当前检出的 `changes/` 内定向搜索。需要追溯历史时按 ID 用 `change show`，或者显式搜索 `archive/`。文档检出使用普通完整工作树，搜索范围规则只影响搜索工具。

## CLI 契约

`--repo` 继续指代码仓库或其 worktree。CLI 从同一已核对的项目配置确定来源，以两个独立 Git 上下文执行。文档状态校验按实际文档根目录和文档提交运行，要求工作分支、校验代码可用性等则访问代码仓库。沿用语义命令的参数习惯和 JSON 输出，`--dry-run` 只返回动作、路径和依据，不新建目录、提交、远端引用或 worktree。

| 命令 | 独立模式的行为 |
| --- | --- |
| `setup init`、`setup check`、`setup preview-routing` | `init` 初始化当前代码 worktree 内的 `docs/project/specs/.changes/`，检测或接入本地 hooks。`check` 检查两仓库配置、工作目录、分支、代码忽略规则和 hooks。路由预览分别报告文档来源、代码分支和本地工作区。后两个命令保留原有的只读和网络约定。 |
| `setup pre-commit`、`post-checkout`、`pre-push` | 使用实际索引校验代码与文档的提交范围。代码分支检出后安全初始化或快进文档，代码推送前核实文档提交已发布。保留项目自己的 hook，异仓 Git 调用显式指定两套上下文。 |
| `documents status`、`sync`、`commit`、`push` | 给出文档路径、分支、修改和发布状态。`sync` 复用检出钩子的快进规则，`commit --change <id> --message <text>` 限定当前 Change，包括归档移动的两端。`push` 向配置的唯一文档分支普通推送。 |
| `change create`、`change show` | 在文档检出创建唯一记录。`create --docs-only` 标记纯材料交付。`show` 从已知的文档 ref 读取，返回文档仓库、分支、路径、提交及新鲜度，同时返回已登记代码分支。需要查看本地状态时明确标为本地。重复 ID、live/archive 双记录及坏记录有诊断。 |
| `workspace handoff`、`locate`、`prepare` | `handoff` 复用代码仓库 worktree 逻辑，先从已核实的代码交付目标建立 worktree，由 hook 初始化其中的文档检出，随后推送代码分支并在该文档检出登记。`locate` 只读展示代码 worktree 和对应文档路径，`prepare` 准备并核实已登记的两侧检出。纯材料交付无需移交。 |
| `clarify`、`stage`、`task`、`change depends`、`change follow-up` | 继续使用已有转换和校验。任务冻结、计划、确认、关闭结果取文档记录与历史。代码任务进入执行、合回或完成时校验相应代码分支，前置按已推送的流程证据及代码交付是否在当前目标可用判定。 |
| `change cancel` | `keep` 在文档分支一次完成，保留原阶段、任务、材料和代码分支归属。`delete` 先按现有规则核实并处理代码工作区与引用，再删文档记录。`mark` 只适用同仓模式。 |
| `close verify`、`accept`、`specs`、`archive` | 按既有顺序记录事实。先推送代码和最终 Specs，再用 `close archive --code-commit <SHA>` 固定已验证的远端代码头。纯材料交付省略参数。归档以一次文档提交移动完整目录并更新 JSON。 |
| `stage rework` | 合入前先核实旧候选未合入且代码 PR 已关闭，之后在文档分支把完整归档恢复至原 active 目录并按现有规则清理失效状态。代码候选随关闭结果清除，重新归档后恢复 PR。 |
| `integration preflight`、`verify`、`cleanup`、`setup check-pr` | 组合文档归档和代码候选/PR 证据。预检重新读取远端文档分支，校验代码 PR 头。清理仅处理已验证交付的代码分支和 worktree，检查该 worktree 内的文档检出可安全重建后才移除它。CI 接收从可信配置定向获取的文档检出及固定修订。 |
| `share link` | 以代码项目、集成分支、Change ID 和材料位置生成登录后的链接。独立模式下匿名链接入口给出当前模式的明确诊断。 |

状态命令只修改本地相关文件。按 Skill 检查点规则审阅、提交、推送后，远端状态才可用于协作、依赖及 PR 校验。`workspace handoff` 沿用其编排职责，输出分别列出代码分支发布与文档登记是否完成。每次读写从配置明确选择一种模式，来源出错时报告对应仓库与可重试原因。

Skill 的独立模式示例从代码检出调用 `cli`。下列命令展示配置、移交和归档检查点，中间按规模执行确认、任务与关闭操作：

```bash
cli setup init
cli setup check
cli change create --change example --title '实现示例能力' --size medium
# 在当前工作区的文档检出写入已确认的 Requirement 和状态。
cli documents commit --change example --message '整理并确认示例需求'
cli documents push
cli workspace handoff --change example
cli workspace locate --change example
# 在任务 worktree 中实现、验收并推送最终代码候选，在该工作区的文档检出记录关闭结果。
cli close archive --change example --code-commit "$verified_code_commit"
# 在文档仓库提交目录移动和 JSON，一次普通推送发布归档。
cli integration preflight --change example
```

### 代码仓库本地 hooks

- **`post-checkout`** 在分支或提交检出后运行，`git worktree add` 建立并检出代码时也调用这个 hook。状态标志为 `0` 的文件检出直接跳过。使用本次代码检出的已提交配置和工作区根目录，有需要就同步初始化 `.changes/`。已有匹配的文档检出时定向 fetch 并仅快进；文档草稿、未发布提交、分叉或远端错误均保留现场。首次初始化失败时返回可诊断的错误，代码 worktree 保留，可在其中重跑 `cli setup init`。`git worktree add --no-checkout` 在首次实际检出时才初始化。新 clone 尚未接入本地 hooks 时，先运行 `cli setup init`。
- **`pre-push`** 从 Git 提供的实际推送引用及已提交工作流识别独立模式。待推本地分支在某个 worktree 检出时，检查该工作区的 `.changes/`，其他引用使用发起推送的工作区。多引用推送对涉及的文档检出去重检查。检查在对应的本地锁内定向读取文档远端分支，文档本地分支提交等于或是远端 tip 的祖先时放行。存在未发布提交、分叉、未初始化、路径归属异常或无法证明远端状态时拒绝代码推送并给出原因。其他 worktree 的草稿和不相关提交独立处理。该 hook 只验证发布状态。
- 和项目现有 hooks 串联时保留参数、`pre-push` 的 stdin 和退出行为。执行第二个 Git 上下文前清除代码仓库导出的 Git 环境变量，文档操作采用自己的锁和索引。`workspace` 等命令在调用会触发代码 hook 的 Git 操作之前释放文档锁，回到文档阶段时重新取得锁并核对状态。PR 校验继续检查远端归档和代码候选。 [Git hooks 文档](https://git-scm.com/docs/githooks)

## 并发和部分成功

- 写入前定向获取文档分支。工作区干净时快进，已有本地修改时核对它们的基线并保留其他会话编辑。带锁校验后复用现有原子文件写入与目录操作。提交仅包含当前 Change 本轮的正文、资产和状态，归档提交需同时包含源删除和目标新增。
- 文档分支只允许普通快进推送。收到非快进时，核对基线之后涉及的 Change 目录及命令依赖项。只有未推送增量与远端更新及语义前置互相独立时，才重放本地增量并重验。涉及同一 ID、归档移动或关联状态已变时，保留现场，重读最新记录并重新执行语义命令。推送响应未知时先查远端是否已包含本次提交。
- 移交先推代码分支，文档登记失败可用已知代码基线与分支归属恢复，记录已存在且匹配即视为登记完成。代码分支来源不明或含并发代码时停下核实。任务验证后先推代码，再提交 `done` 与验证证据。代码已推而文档未推时复验代码提交和任务最新状态后补提交，保留已推代码。
- 文档归档成功后，CI/PR 的失败由对应的代码交付步骤恢复。对同一个已推候选可重新校验或继续合入。代码候选改变时校验证据失效，按返工重新归档。文档和代码的成功状态可各自确认，恢复依赖两侧已推事实。
- 清理代码 worktree 使用 `integration cleanup`。实测原生 `git worktree remove` 可以同时删除被代码 Git 忽略的文档检出及其中的草稿。SpecTrail 先验证该路径确为配置的文档检出，且无本地改动、未跟踪材料、stash 或未推送的本地工作，再按现有代码清理条件移除该检出与代码 worktree。无法确认时保留工作区与原因。文档检出可从已发布分支重新建立。

## 合入、依赖与发布

代码归档先确认工作分支已同步交付目标，含最终交付及 Specs 的代码候选已推送，并按需要复验。文档归档固定候选和已发生的验证事实。代码 PR 以同代码仓库、登记的 source、应交付的 target 和相同的 PR head 四项匹配。普通 Change 和父项的目标是代码集成分支，子项的目标是父项代码分支。历史状态以实际 PR 合并提交及其可达性为证。源分支清理后可使用平台 PR 记录和已合入提交继续核实。存在多候选、提交不符或证据不可用时显示原因，保留文档关闭状态。

GitHub 模板从已受信的代码 ref 加载配置和校验器。PR head 及文档分支以 Git 对象作数据验证。私有文档仓库使用限定仓库的只读凭据，凭据只交给受信校验步骤，PR 代码、文档工作流与钩子均不在该步骤执行。`setup check-pr` 核对当前文档分支及唯一归档、候选、目标、关系和关联预览，缺少凭据或当前证据时使归档检查失败。发布 PR 以代码候选和对应合入提交证明其包含的交付，发布配置取可信来源。GitHub 默认工作流令牌仅有本仓库权限。 [GitHub 工作流令牌文档](https://docs.github.com/en/actions/concepts/security/github_token) [可信校验步骤的安全要求](https://docs.github.com/en/actions/reference/security/secure-use)

归档推送后显式重跑代码归档检查，并在最终合入前再次运行 `integration preflight`。按已有授权合入时固定当次核实的 PR head，使用普通 merge。独立模式首版由即时预检后的人工或 Agent 合入完成，要求能执行即时合并的代码规则。自动合并及必须使用合并队列的接入留待后续方案。返工先关闭相关 PR 并确认未合入，直至新归档推送前保持关闭。重新打开后运行新一轮检查。代码候选相同时，平台可能仍显示上次成功的检查，Skill 要验证本轮结果与最新归档相符。代码已合入后建立后继 Change。两仓库没有原子合并，项目需按此顺序协调同一 Change 的返工与合入。核对时发现未经当前归档支持的外部合入须标明异常。 [GitHub CLI 的 `--match-head-commit`](https://cli.github.com/manual/gh_pr_merge)

子项完成后保留各自的文档归档，父项关闭核实子项代码合入父代码分支的事实。父代码分支被清理后，从父 PR 的固定候选或可达提交验证子项。依赖用同一文档目录中的已关闭记录和实际代码集成证据判定，纯材料前置以有效已推归档为证。取消项只满足允许取消的父子结束条件。纯材料归档标明「仅文档」，无代码合入、差异和发布批次。

## OpenFolio 来源与权限

项目身份、链接和现有偏好继续按代码仓库身份与集成分支定位。快照分别固定代码仓库和文档仓库的稳定身份、分支及提交。正文、普通图片、创建时间及作者从文档 Git 读取，代码比较、Specs、版本文件、PR 与发布历史从代码 Git 读取。两个来源各自刷新和验证，避免单侧推送被另一侧的缓存键遮蔽。合入差异沿用实际代码合并的父提交。发布以核实后的代码合并提交在当前发布分支可达为准，首个能够证明引入该提交的发布边界可用于日期和版本展示，证据不足时保留未知日期或版本。

使用同一个已验证工作台凭据分别授权两个仓库。缓存按工作台和稳定仓库身份隔离。工作台逐次在现有授权有效期内核对正文来源，覆盖旧快照、已热读的 blob、媒体和原型入口，发布新快照前复核来源。明确失权停止返回文档材料及其派生数据。临时网络失败在原权限仍有效时可展示同源的最近成功快照并标注过期。配置错误、分支缺失、权限失效及可重试失败分别诊断。项目 Specs 和当前代码原型仅依赖代码来源。

首版独立模式使用登录阅读链接。离线 CLI 用规范代码仓库地址、集成分支、Change ID 和材料位置生成链接。服务在当前账号工作台内鉴权并解析成已有的稳定项目定位，沿用现有登录流程与材料参数。匿名网页、Agent 文字、资源 API 和历史短链接读取都应用当前存储模式，禁止从旧快照或另一绑定代读外置材料。已显式公开的固定原型仍按现有发布与撤回规则处理，新的公开版本须在准备与发布前核对两侧来源及权限。

## 原型与文档引用

原型配置、代码/子模块证明、当前清单和构建产物发布流程归代码仓库。先提交、推送可验证的当前清单，`prototype associate --entry <id>` 再将固定引用写到 Change，适用的 Git HTML 随 Change 正文一起提交到文档仓库。独立模式的 `upload` / `register` 只负责当前清单，原本同仓一步完成的 `--change` 提示改走关联入口。`associate` 同时支持代码仓库内的包和既有子模块。关联失败时从已发布清单重试，已提交的当前版本保持可用。归档/返工移动文档及 Git HTML，固定来源树仍按代码提交验证。宿主固定版本沿用当前验证方式。

同一 Change 中的正文和资源保留相对链接。新写的跨仓库链接使用明确的代码仓库或工作台链接，文档标明目标来自 Specs 或代码来源。工作台按所属仓库及固定提交解析资源，任意链接不能改变快照的读取范围。

## Skill 与接入规范

| 材料 | 必须补齐的可执行内容 |
| --- | --- |
| 主 `SKILL.md` | 从代码项目识别存储模式。说明唯一文档分支、各 worktree 独立检出、就地搜索和通过远端同步，区分本地与已推送状态。独立模式的检查点用 `documents commit` / `push` 限定普通提交，包含确认、并发重读、取消和分享。 |
| 接入说明及示例 | 创建以 `changes/`、`archive/` 为材料路径的文档仓库，配置 `workflow.json`。说明初始化到每个 worktree 的 `docs/project/specs/.changes/`、代码 Git 忽略规则、Change 搜索示例及 hooks 的接入。说明首次检出失败、目录占用、草稿保护及回退边界。示例只使用占位地址及凭据名称。 |
| 执行与交付 | 写明先推代码再推 `done`、归档前候选固定、人工验收与 Specs 归属、归档后重跑 CI、合入前返工、父子/依赖、发布和清理。给出只交付材料和部分成功恢复路径。 |
| 原型说明 | 代码清单先推、单入口关联、快照提交、权限、归档与恢复；覆盖本仓包和子模块。 |
| 公开安装说明与长期 Specs | 增加模式选择、接入示例和能力限制；实现验证后同步已生效的稳定契约，版本仍按根应用与 Skill 的统一约定处理。 |

首版启用路径针对新项目或没有待迁移记录的项目。`setup init` 检出已经存在的文档远端分支，空仓可由维护者用一次空树初始化提交建立该分支。没有记录时无需创建空目录占位。已有 Change 的仓库执行接入检查时报告待处理记录，实际切换需先对权威分支和归档逐项盘点，明确审计历史与候选证明如何承接。迁移时先暂停写入并验证目标记录及权限，再变更配置和路径归属。两模式没有叠加读取。配置上线前先让支持独立模式的 CLI、校验入口和工作台就绪。独立模式开始有新写入后，回切需先同步新事实再切配置。OpenFolio 自用数据的迁移计划和执行另行确认。

## 简化取舍

| 决定 | 依据与影响 |
| --- | --- |
| 保留单一文档提交线和 Git 快进 | 足以解决多用户更新不同 Change 的情况。更新同一 Change 时保留真实冲突和语义校验。 |
| 合并状态逻辑 | 两种模式复用状态转换、关系和校验。存储位置、分支归属和交付证据在上下文边界分开。 |
| 保留归档时的一处代码候选提交 | 防止同名分支、旧 PR、验收后追加代码被误识别。日常任务与材料沿用已有 Git 历史。 |
| 延后自动迁移、匿名 Change 分享和合并队列 | 这些能力涉及历史接续、公开权限或跨仓库门禁。首版用接入检查、登录阅读和即时合入覆盖日常工作。 |

现有代码依据见 [CLI 仓库路由](../../../../.agents/skills/spec-trail/scripts/core/repository.mjs)、[PR 归档校验](../../../../.agents/skills/spec-trail/scripts/setup/check-pr.mjs)、[工作台 Git 读取](../../../../src/server/git.ts)及[当前分享规范](../../specs/project-knowledge/access/spec.md)。
