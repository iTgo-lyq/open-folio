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

独立文档仓库根目录直接跟踪 `changes/<id>/` 与 `archive/YYYY-MM-DD-<id>/`。代码集成分支上的 `changeStorage` 是文档来源声明。CLI 直接核对文档检出的 `origin` 与配置的规范地址和分支。服务通过平台适配器解析仓库稳定身份，按代码仓库与文档仓库共同界定快照和权限。初版使用 GitHub.com 来源，拒绝跨实例、同一仓库、凭据型 URL 和未经适配器解析的地址。CLI 使用 Git 的现有认证配置，地址校验兼容同一仓库的标准 HTTPS 与 SSH clone 地址。

文档 Git 内的 `closure.archive.path`、`previews` 中的 Git 产物路径和读取范围以文档仓库根目录为基准，例如 `archive/YYYY-MM-DD-<id>/`。本机也以文档检出的根目录解析这些路径。OpenFolio 的项目链接与 Change 内部的相对链接保持原有用户语义。同仓模式继续使用它的 `docs/project/` Git 路径。两种格式由显式模式和来源区分。

`change.json` 继续使用 `schemaVersion: 1`。`branch` 和任务的 `branch` 始终指代码分支，文档分支来自配置。外置完成归档须在 `closure.archive.codeCommit` 固定最终代码候选的完整提交号。更新 `specs/` 属于代码交付。取消归档无需候选提交。可选字段在共享结构校验、模式相关约束和服务解析中一致处理。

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
| `setup init`、`setup check` | `init` 初始化当前代码 worktree 内的 `docs/project/specs/.changes/`，检测或接入本地 hooks。`check` 只读检查两仓库配置、工作目录、分支、代码忽略规则和 hooks。`preview-routing` 仍用于同仓的历史路由预览。 |
| `setup pre-commit`、`post-checkout`、`pre-push` | 使用实际索引校验代码与文档的提交范围。代码分支检出后安全初始化或快进文档，代码推送前核实文档提交已发布。保留项目自己的 hook，异仓 Git 调用显式指定两套上下文。 |
| `documents status`、`sync`、`commit`、`push` | 给出文档路径、分支、修改和发布状态。`sync` 复用检出钩子的快进规则，`commit --change <id> --message <text>` 限定当前 Change，包括归档移动的两端。`push` 向配置的唯一文档分支普通推送。 |
| `change create`、`change show` | 在文档检出创建唯一记录。`show` 从已知的文档 ref 读取，返回文档仓库、分支、路径、提交及新鲜度，同时返回已登记代码分支。本地状态明确标为本地。重复 ID、live/archive 双记录及坏记录有诊断。 |
| `workspace handoff`、`locate`、`prepare` | `handoff` 从已核实的代码交付目标建立 worktree，由 hook 初始化其中的文档检出，之后推送代码分支并登记。`locate` 只读展示代码 worktree 和文档路径，`prepare` 准备并核实已登记的两侧检出。 |
| `clarify`、`stage`、`task`、`change depends`、`change follow-up` | 继续使用已有转换和校验。任务冻结、计划、确认、关闭结果取文档记录与历史。代码任务进入执行、合回或完成时校验相应代码分支，前置按已推送的流程证据及代码交付是否在当前目标可用判定。 |
| `change cancel` | `keep` 在文档分支一次完成，保留原阶段、任务、材料和代码分支归属。`delete` 先按现有规则核实并处理代码工作区与引用，再删文档记录。`mark` 只适用同仓模式。 |
| `close verify`、`accept`、`specs`、`archive` | 按既有顺序记录事实。先推送代码和最终 Specs，`close archive` 要求 Change 代码 worktree 干净且 HEAD 已推送，自动把该 HEAD 记为代码候选（技术 Q7），无需人工填写。归档以一次文档提交移动完整目录并更新 JSON。 |
| `stage rework` | 合入前核实旧候选未合入，禁用自动合并并确认 PR 为 Draft，之后恢复原 active 目录并清理失效状态。代码候选随关闭结果清除，重新归档并复验后才转为可审阅。 |
| `integration preflight`、`verify`、`cleanup`、`setup check-pr` | 组合文档归档和代码候选/PR 证据。预检重新读取远端文档分支，校验代码 PR 头。清理仅处理已验证交付的代码分支和 worktree，检查该 worktree 内的文档检出可安全重建后才移除它。CI 接收从可信配置定向获取的文档检出及固定修订。 |
| `share link` | 同仓模式沿用既有链接生成。独立模式提示从已登录工作台的项目导航进入，沿用工作台现有的带定位阅读链接。 |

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
cli close archive --change example --date 2026-01-31 --summary '验收通过，Specs 已同步'
# 在文档仓库提交目录移动和 JSON，一次普通推送发布归档。
cli integration preflight --change example
```

### 代码仓库本地 hooks

- **`post-checkout`** 在分支或提交检出后运行，`git worktree add` 建立并检出代码时也调用这个 hook。状态标志为 `0` 的文件检出直接跳过。使用本次代码检出的已提交配置和工作区根目录，有需要就同步初始化 `.changes/`。已有匹配的文档检出时定向 fetch 并仅快进；文档草稿、未发布提交、分叉或远端错误均保留现场。首次初始化失败时返回可诊断的错误，代码 worktree 保留，可在其中重跑 `cli setup init`。`git worktree add --no-checkout` 在首次实际检出时才初始化。新 clone 尚未接入本地 hooks 时，先运行 `cli setup init`。
- **`pre-push`** 从 Git 提供的实际推送引用及已提交工作流识别独立模式。待推本地分支在某个 worktree 检出时，检查该工作区的 `.changes/`，其他引用使用发起推送的工作区。多引用推送对涉及的文档检出去重检查。检查在对应的本地锁内定向读取文档远端分支，文档本地分支提交等于或是远端 tip 的祖先时放行。存在未发布提交、分叉、未初始化、路径归属异常或无法证明远端状态时拒绝代码推送并给出原因。其他 worktree 的草稿和不相关提交独立处理。该 hook 只验证发布状态。
- 和项目现有 hooks 串联时保留参数、`pre-push` 的 stdin 和退出行为。执行第二个 Git 上下文前清除代码仓库导出的 Git 环境变量，文档操作采用自己的锁和索引。`workspace` 等命令在调用会触发代码 hook 的 Git 操作之前释放文档锁，回到文档阶段时重新取得锁并核对状态。PR 校验继续检查远端归档和代码候选。 [Git hooks 文档](https://git-scm.com/docs/githooks)

## 并发和部分成功

- 写入前定向获取文档分支。工作区干净时快进，已有本地修改时核对它们的基线并保留其他会话编辑。带锁校验后复用现有原子文件写入与目录操作。提交仅包含当前 Change 本轮的正文、资产和状态，归档提交需同时包含源删除和目标新增。
- 文档分支只允许普通快进推送。非快进时 CLI 保留本地提交并提示同步，`documents sync` 只快进。分叉时由 Agent 或开发者核对范围，独立的 Change 使用标准 Git rebase 重放未推增量并重验。同一 ID 或受影响的关联状态基于最新记录重新执行语义命令，即使 Git 字面合并成功也要核对。推送响应未知时先查远端是否已包含本次提交。
- 已提交的文档检查点先发布，`pre-push` 检查它们是否已包含在远端。随后推送代码，成功后再新增 `done` 或归档记录。移交登记失败时用已知代码基线与分支归属恢复，已有匹配记录可直接继续。代码已推而文档未推时复验代码提交和任务最新状态后补提交。
- 文档归档成功后，CI/PR 的失败由对应的代码交付步骤恢复。对同一个已推候选可重新校验或继续合入。代码候选改变时校验证据失效，按返工重新归档。文档和代码的成功状态可各自确认，恢复依赖两侧已推事实。
- 清理代码 worktree 使用 `integration cleanup`。实测原生 `git worktree remove` 可以同时删除被代码 Git 忽略的文档检出及其中的草稿。SpecTrail 先验证该路径确为配置的文档检出，且无本地改动、未跟踪材料、stash 或未推送的本地工作，再按现有代码清理条件移除该检出与代码 worktree。无法确认时保留工作区与原因。文档检出可从已发布分支重新建立。

## 合入、依赖与发布

代码归档先确认工作分支已同步交付目标，含最终交付及 Specs 的代码候选已推送，并按需要复验。文档归档固定候选和已发生的验证事实。代码 PR 以同代码仓库、登记的 source、应交付的 target 和相同的 PR head 四项匹配。普通 Change 和父项的目标是代码集成分支，子项的目标是父项代码分支。历史状态以实际 PR 合并提交及其可达性为证。源分支清理后可使用平台 PR 记录和已合入提交继续核实。存在多候选、提交不符或证据不可用时显示原因，保留文档关闭状态。

`setup check-pr` 与 `integration preflight` 复用归档验证，核对文档分支当前提交的唯一归档、代码候选、PR 目标和关系。发布 PR 以代码候选和对应合入提交证明其包含的交付。OpenFolio 的 PR 检查继续由 `pull_request` 触发：校验器 CLI 取自 PR base，用文档仓只读 deploy key 检出文档分支，PR head 只作为 Git 数据（技术 Q5、Q6）。只读 deploy key 的私钥存为 Actions secret `SPEC_TRAIL_DOCUMENTS_KEY`。工作流沿用 `SpecTrail archive` 任务名，用三次 `actions/checkout` 分别检出 PR base 的校验器（`trusted`）、PR head（`source`，`fetch-depth: 0`）和文档仓 `main`（`documents`，`ssh-key` 取该 secret），再运行 `node trusted/.agents/skills/spec-trail/cli.mjs setup check-pr --repo source --integration-branch develop --documents-repo documents --documents-revision "$(git -C documents rev-parse HEAD)"`。能修改工作流的代码仓协作者可接触这把只读凭据，本项目接受这一边界。发布文档归档不会触发代码 PR 的检查，归档后重新运行该检查。通用 Actions 模板后续提供。GitHub 默认工作流令牌仅有本仓库权限。 [GitHub 工作流令牌文档](https://docs.github.com/en/actions/concepts/security/github_token) [可信校验步骤的安全要求](https://docs.github.com/en/actions/reference/security/secure-use)

归档推送后运行 `integration preflight`。启用了归档 CI 的项目还需核实当前归档对应的新检查结果。按已有授权合入时复查最新文档与代码候选，固定当次核实的 PR head 并使用普通 merge。返工前确认尚未合入，取消自动合并并维持 Draft，重新归档并复验后才转为可审阅。代码候选相同时也复验当前归档。代码已合入后建立后继 Change。核对时发现缺少归档支持的外部合入须标明异常。首版合入按即时预检执行。 [GitHub CLI 的 `--match-head-commit`](https://cli.github.com/manual/gh_pr_merge) [GitHub 的 Draft 规则](https://docs.github.com/en/pull-requests/how-tos/create-pull-requests/changing-the-stage-of-a-pull-request)

子项完成后保留各自的文档归档，父项关闭核实子项代码合入父代码分支的事实。父代码分支被清理后，从父 PR 的固定候选或可达提交验证子项。依赖用同一文档目录中的已关闭记录和实际代码集成证据判定。取消项只满足允许取消的父子结束条件。

## OpenFolio 来源与权限

项目身份、链接和现有偏好继续按代码仓库身份与集成分支定位。快照分别固定代码仓库和文档仓库的稳定身份、分支及提交。正文、普通图片、创建时间及作者从文档 Git 读取，代码比较、Specs、版本文件、PR 与发布历史从代码 Git 读取。两个来源各自刷新和验证，避免单侧推送被另一侧的缓存键遮蔽。合入差异沿用实际代码合并的父提交。发布以核实后的代码合并提交在当前发布分支可达为准，首个能够证明引入该提交的发布边界可用于日期和版本展示，证据不足时保留未知日期或版本。

使用同一个已验证工作台凭据分别授权两个仓库。缓存按工作台和稳定仓库身份隔离。工作台逐次在现有授权有效期内核对正文来源，覆盖旧快照、已热读的 blob、媒体和原型入口，发布新快照前复核来源。明确失权停止返回文档材料及其派生数据。临时网络失败在原权限仍有效时可展示同源的最近成功快照并标注过期。配置错误、分支缺失、权限失效及可重试失败分别诊断。项目 Specs 和当前代码原型仅依赖代码来源。

首版独立模式使用工作台现有登录导航及阅读链接。匿名网页、Agent 文字、资源 API 和历史短链接都按当前存储模式拒绝外置材料，避免旧快照或另一绑定代读。已显式公开的固定原型仍按现有发布与撤回规则处理。

## 原型与文档引用

项目当前原型从代码仓库读取。同仓模式沿用现有固定关联。独立模式遇到需要写入 Change 固定原型的入口时给出能力诊断，正文及其他材料继续可读。迁入归档保留固定原型引用。登录后的工作台从已核实的代码合并提交，或代码发布历史中的原归档读取固定原型。历史原型修正须在已发布代码中找到与迁入记录一致的原型清单，修正不改变归档的代码交付候选。Git HTML 通过鉴权的快照与原型入口读取，并在沙箱中运行。跨仓托管引用、Git HTML 快照与子模块关联后续交付。

同一 Change 中的正文和资源保留相对链接。新写的跨仓库链接使用明确的代码仓库或工作台链接，文档标明目标来自 Specs 或代码来源。工作台按所属仓库及固定提交解析资源，任意链接不能改变快照的读取范围。

## Skill 与接入规范

| 材料 | 必须补齐的可执行内容 |
| --- | --- |
| 主 `SKILL.md` | 从代码项目识别存储模式。说明唯一文档分支、各 worktree 独立检出、就地搜索和通过远端同步，区分本地与已推送状态。独立模式的检查点用 `documents commit` / `push` 限定普通提交，包含确认、并发重读、取消和分享。 |
| 接入说明及示例 | 创建以 `changes/`、`archive/` 为材料路径的文档仓库，配置 `workflow.json`。说明初始化到每个 worktree 的 `docs/project/specs/.changes/`、代码 Git 忽略规则、Change 搜索示例及 hooks 的接入。说明首次检出失败、目录占用、草稿保护及回退边界。示例只使用占位地址及凭据名称。 |
| 执行与交付 | 写明发布检查点与代码推送时序、候选固定、人工验收与 Specs 归属、归档复验、Draft 返工、父子/依赖、发布、清理和部分成功恢复。 |
| 公开安装说明与长期 Specs | 增加模式选择、接入示例和能力限制；实现验证后同步已生效的稳定契约，版本仍按根应用与 Skill 的统一约定处理。 |

新项目由 `setup init` 检出已经存在的文档远端分支，空仓可由维护者用一次空树初始化提交建立该分支。已有记录的项目按下节迁移。

## 从同仓模式迁移

`cli setup migrate --to <文档仓检出> [--ref <代码引用>]` 读取同仓模式的代码引用（默认 HEAD），只在目标检出本地提交，由维护者审阅后推送：

1. 用 `git fast-export` 导出 `docs/project/changes/`、`archive/` 的路径受限历史，去掉 `docs/project/` 前缀后 `git fast-import` 到目标仓库，再以无关历史合并进目标分支。提交、作者与时间保持原样，工作台的创建者、协作者和排序不受影响。在 OpenFolio 上实测导出 1058 个提交，导入后的目录树与代码仓一致。
2. 一次转换提交：完成归档的 `closure.archive.path` 改为 `archive/<目录>`；`codeCommit` 取集成分支第一父链上引入该归档的提交，merge 取第二父提交（PR 交付时即 PR head），直接提交取其本身。集成分支上的取消标记换成 `origin/<branch>` 中的取消归档。进行中的记录原样保留；已移交、权威状态在其他分支的记录，以及与目标已有 ID 冲突时拒绝迁移。`previews` 不改写。
3. 导入、转换及校验在临时文档 worktree 中完成。只有实际变化才创建转换提交。校验通过并再次确认目标检出干净（包括 ignored 文件）后，快进目标分支。

迁移后的兼容只针对旧记录：工作台在独立模式下认可文档归档的 `deliveryOverride`（历史补记）；旧固定原型按上节读取；`setup check-pr` 的发布校验用实际 PR 合并提交判定新增交付。已在发布基线且缺少新合并证据的历史候选沿用发布事实；依赖指向历史补记记录时视为已交付。两种模式不叠加读取。

OpenFolio 的切换顺序：在 Change 分支以同仓模式完成整体验证、验收与 Specs 同步；用工具导出到 `open-folio-changes`，并以普通提交移除其中的验收合成归档；在代码分支提交切换 S，内容包括写入 `changeStorage`、删除仓内 Change 材料、更新 `AGENTS.md` 和 CI；本 Change 自身由一次手工记录归档，`codeCommit` 为 S（技术 Q7）。CLI 在切换前后都无法为切换本身归档：合入前 develop 的配置与分支不一致，合入后已无可交付差异。之后先发布文档再推送 S，用管理员身份合入一次；develop 规则集已允许管理员跳过，不需要改配置（技术 Q5）。合入后执行 `integration verify` 与清理，再更新长期服务并做冒烟检查。合入前的全部操作都可丢弃；合入后回退切换提交即恢复同仓模式，文档仓不受影响。 首次发布到 `main` 时，发布 PR 仍从切换前的 `main` 加载校验器，维护者可在该次发布同样跳过检查。发布合入后，两个分支均运行新版校验器。

## 当前仓库的真实 GitHub 验收

私有文档仓库为 [`iTgo-lyq/open-folio-changes`](https://github.com/iTgo-lyq/open-folio-changes)，唯一文档分支 `main` 已初始化。验收代码分支和 PR 留在 `iTgo-lyq/open-folio`，以 `acceptance/single-branch-change-storage/` 为前缀建立隔离的集成、发布及 Change 分支。验收基线加载已验证的候选实现，在隔离分支上设置 `changeStorage` 和测试用分支名。隔离分支只使用合成 Change，已有活动和归档路径仅在该测试基线移除。正式分支、现有记录和分支规则由原流程继续维护。

由受信检出中的校验器使用验收操作者的授权读取私有文档仓。实际 GitHub PR 的 head 和归档提交以 Git 数据交给 `setup check-pr` 和 `integration preflight`，核实关闭、同一代码提交下返工、重新归档和普通合并。验收专用基线限定旧同仓 workflow 的触发范围，由受信本地归档校验记录实际结果。正式分支继续使用现有 required `SpecTrail archive` 规则和 CI。验收不向现有 PR workflow 注入可读私库的凭据。后续正式启用时另行验证自动归档检查。

功能验收记录文档提交、代码 PR、归档前后的预检结果、合并提交和进入隔离发布分支的证据，并用隔离工作台核对状态与双仓访问。权限正反例用受控凭据分别复现。真实仓库复验失败或权限前置不足时保留可审阅证据，按未验证报告。安全清理仅处理这次验收创建的本地工作区和临时访问材料，保留能复验的远端 Git 与 PR 证据。

## 简化取舍

| 决定 | 依据与影响 |
| --- | --- |
| 保留单一文档提交线和 Git 快进 | 足以解决多用户更新不同 Change 的情况。更新同一 Change 时保留真实冲突和语义校验。 |
| 合并状态逻辑 | 两种模式复用状态转换、关系和校验。存储位置、分支归属和交付证据在上下文边界分开。 |
| 保留归档时的一处代码候选提交 | 防止同名分支、旧 PR、验收后追加代码被误识别。候选由 `close archive` 从已推送的 HEAD 自动记录，日常任务与材料沿用已有 Git 历史。 |
| 旧记录一次性转换 | 代码提交在迁移时从 Git 历史推算并写入归档，后台只为历史补记和旧固定原型做读取兼容，不保留双模式读取。 |
| 延后额外交付形态和平台接入 | 首版聚焦代码交付、登录阅读与即时预检合入。纯材料交付、新的固定原型关联、离线登录链接、匿名分享、通用 CI 模板和合并队列分别评估。 |

现有代码依据见 [CLI 仓库路由](../../../../.agents/skills/spec-trail/scripts/core/repository.mjs)、[PR 归档校验](../../../../.agents/skills/spec-trail/scripts/setup/check-pr.mjs)、[工作台 Git 读取](../../../../src/server/git.ts)及[当前分享规范](../../specs/project-knowledge/access/spec.md)。
