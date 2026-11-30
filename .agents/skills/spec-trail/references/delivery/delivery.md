# 执行与交付

进入 execution 后读取本说明，覆盖任务实施、关闭、合入、清理与正式发布。状态、确认、返工与提交推送规则见[主 skill](../../SKILL.md)，文中 `cli …` 同主 skill。

## 独立文档仓库的交付

代码和 Specs 通过代码 PR 交付。关闭证据在文档仓发布，归档固定交付的代码提交。按[检查点](../../SKILL.md#检查点)分别发布两边成果，并在[PR 合入](#pr-合入)前核对实际代码候选与已发布归档。

受信 CI 或已获授权的本地校验器从自身配置指定代码集成分支。校验器读取实际 GitHub PR 事件、精确的 PR 源提交与已获取的文档分支提交。在校验专用的代码检出中关闭仓库 hooks，使用受信检出中的 CLI。PR 和文档仓内容均作为数据读取：

```sh
git -C "$SPEC_TRAIL_PR_CHECKOUT" -c core.hooksPath=/dev/null checkout --detach "$SPEC_TRAIL_PR_HEAD"
node "$SPEC_TRAIL_TRUSTED_CLI" setup check-pr --repo "$SPEC_TRAIL_PR_CHECKOUT" \
  --event "$SPEC_TRAIL_PR_EVENT" --integration-branch "$SPEC_TRAIL_INTEGRATION_BRANCH" \
  --documents-repo "$SPEC_TRAIL_DOCUMENT_CHECKOUT" --documents-revision "$SPEC_TRAIL_DOCUMENT_COMMIT"
```

私有文档凭据只授予受信校验器。PR 合入时同时核对项目配置的必需检查。

## 执行

开始前按[核对状态](../../SKILL.md#核对状态)核对状态与有效确认，读取本任务相关的 Requirement、Technical、Plan、Execution、Specs 和项目规则。

原型阶段写下的业务代码不能直接当交付：实现时按正式标准重新优化，接入真实数据和后端，补齐错误处理和测试，清理临时写法和多余的 mock。

### 单任务循环

1. 按默认编号串行或 Plan 显式安排选择就绪任务，用 `task start` 将任务设为 `doing`，提交并发布文档检查点。
2. 复用项目模式，完成最小可验证交付并保持中间版本可运行；运行与改动相称的测试、类型检查、构建和必要交互验证；无新变化或疑点时不重复已有成功检查。
3. 对照 Requirement、Technical 与任务验收核对交付，有用户确认的原型时按[原型核对](#原型核对)检查本任务范围。将摘要写 `verification`；较长证据按任务编号写 Execution，记录范围、命令、结果和未验证限制。
4. 先确认文档检查点已发布，再提交并推送已验证的代码。用 `task complete` 记录结果，以 `documents commit --change <id> --message <说明>` 提交状态和证据，再执行 `documents push`。文档发布后任务完成。文档推送失败时以已推代码和最新文档状态继续，按[检查点](../../SKILL.md#检查点)处理。

同一分支串行推进，当前任务的实现或状态检查点提交成功后，可切换到其他就绪任务；并行实施使用[任务分支](#任务分支)与隔离工作区。未完成任务保留 `doing` / `blocked`，可提交真实状态与证据；可运行的中间实现需先调整成独立交付。所有任务完成后按[关闭](#关闭)继续。`commitTitle` 建议用 `<id> T<n>:` 开头，不为记录提交 hash 另造提交。

### 原型核对

有用户确认的原型时，实现保持原型确认的布局、状态与关键交互。重点核对重写过的原型阶段代码、接入真实数据后的状态，以及原型包内轻量实现的部分；可以重新构建原型，与评审时记录的原型地址或截图对照。有意调整须有用户决定。

### 阻塞

发现技术缺口时停止受影响实施，设置 `blocked`，在 `reason` 写证据与解除条件；继续调查，其他不依赖未确认行为或契约的任务可继续。

### 任务分支

只在有并行收益且实现边界不重叠时使用，一个任务至多一个分支。在 Change 的 worktree 用 `task update --task <Tn> --branch task/<id>/T<n>` 登记代码分支，再用 `task start` 更新状态。发布文档检查点后，从包含前置交付的代码 Change 分支创建任务分支。

任务代码验证后普通 merge 回 Change 分支并推送。回到 Change 的 worktree 记录 `done` 和验证摘要，再发布文档。代码冲突在 Change 的 worktree 中处理，实质冲突按[冲突处理](#冲突处理)记录。

## 关闭

按 **整体验证 → 验收 → Specs 同步 → 归档** 顺序执行，各步按实际结果记录，未完成不预填成功；命令检查顺序和前一步结果。

### 整体验证

核对确认仍适用于正文、任务均已提交推送、无未解释阻塞；运行与改动相称的整体验证，覆盖需求、验收、必要失败路径及边界，记录实际证据，有用户确认的原型时一并按[原型核对](#原型核对)检查。xlarge 父 Change 还须核实已完成子项的 PR 交付在父分支可用。

| 规模 | 评审要求 |
| --- | --- |
| small | Agent 自查 |
| medium | 默认独立评审，用户可免除 |
| large | 必须独立评审，用户可亲自评审代替 |
| xlarge | 父 Change 核对整体目标与跨子 Change 集成，不重复子 Change 评审 |

独立评审与实现上下文隔离（如 subagent），覆盖整个差异、需求与验收对应及测试证据；在摘要中记录评审方式，需跟踪的问题写 Review。

用 `close verify` 记录结果，它同时检查文档、确认、任务完成与顺序，并进入 close。通过后按下述验收规则继续，需等待用户时用 `stage wait --kind confirmation` 并提交推送；失败按最早受影响阶段[返工](../../SKILL.md#返工)。

### 验收

small 默认自验收后归档；用户要求人工验收或人工验收提出问题后，该 Change 后续均须用户确认，并在 Requirement 保留此要求。其余规模人工验收。

自验收时逐项核对 Requirement 与交付证据，无未解决验收项后用 `close accept --mode agent` 记录通过，摘要注明“Agent 自验收”及依据。

向用户提供实现摘要、验收对应结果、验证证据和已知限制。用户实际验收或明确要求将当前交付归档、合入指定目标分支后，用 `close accept --mode user` 记录，摘要引用原话或附 `source`。Agent 自查、测试通过和事先“做完就行”的笼统指示不等于用户验收。

请求用户确认验收或合入集成分支时，必须提示合入集成分支（如 `dev` / `develop`）即视为验收通过，变更可随下次发布进入正式环境。

等待人工验收时，原范围内的调整继续在原 Change 按[返工](../../SKILL.md#返工)规则处理。

### Specs 同步

Specs 以任意深度的稳定业务能力树组织，完整相对路径是能力身份，每段使用小写 kebab-case；含 `spec.md` 的路径代表能力，其余是命名空间。父级写共同行为和边界，子级写细节；不按页面、技术层或源码目录机械拆分。核心技术方案写在其约束的能力下，跨能力方案可用独立路径；移动或重命名时同步引用。

在代码仓库的 `docs/project/specs/` 同步能力说明。以最终验收实现为准，重读当前 Specs，结合 Requirement 中新增、修改、删除的行为与长期核心方案，按能力路径合并；small 的方案取自 Requirement，其余取自 Technical：

- 只描述已实现、验证且仍有效的产品行为，以及架构、共享契约、数据模型、安全边界等长期约束；未来目标留在 Change。
- 用当前时态，不放 Delta、任务状态、评审过程或变更日志。普通技术修正、重构、性能调优、实现细节和恢复既有行为的缺陷修复不写入 Specs。
- 涉及 API、数据或共享契约时核对对应文档；发现冲突或实现不一致时停止归档。
- 仅纠正文档对当前实现的错误描述或补录既有行为时可直接改 Spec；改变实现则通过 Change。新项目首次 Change 关闭时才产生第一批已实现 Specs。

用 `close specs` 记录 `synced` 和影响范围；无需变更时记 `not_needed` 并说明理由。

### 归档前提交整理

归档前必须检查本 Change 短期工作/任务分支的提交历史，判断是否有值得压缩的提交，例如试错、纯格式调整或反复修测试。将值得压缩且可安全改写的提交按交付内容合并，保留有效交付与流程检查点。

仅整理本次短期代码分支上可安全改写的提交。保护文档分支、代码集成和发布分支、已合入提交及他人依赖的历史。已推送的代码确需整理时，记录原提交和远端 SHA，仅尝试一次绑定该 SHA 的 `git push --force-with-lease=refs/heads/<分支>:<原远端SHA>`。远端变化时保留现场并协调。

整理前后核对最终内容、Change 文档与状态、任务定位及 PR 源目标分支；追踪缺失按原始证据补齐，保留真实确认、验收、验证与时间，无法恢复则暂停归档。内容有变重新验证，推送后复查 CI；交付仍使用普通 merge。

归档时必须在会话中简要汇报实际合并了哪些提交及合并依据。保留了待整理的提交，或本次没有整理时，必须结合检查结果说明具体原因。

### 归档

归档前同步代码交付目标，按[归档前提交整理](#归档前提交整理)检查历史，并确认代码和 Specs 已推送到验收过的代码提交。用 `close archive --change <id> --code-commit <已推代码HEAD> --date <YYYY-MM-DD> --summary <说明>` 将完整 Change 移到文档仓的 `archive/YYYY-MM-DD-<id>/`。用 `documents commit --change <id> --message <说明>` 提交目录移动和最终状态，再通过 `documents push` 发布。归档证据以文档提交为准，代码合入以实际 PR 合并提交为准。

实现须归档并通过预检后才可合入交付目标：归档推送后按[PR 合入](#pr-合入)交付，再按[清理](#清理)处理来源。

## 合码与集成

### 合码方向

代码分支按以下方向合入。各方向的 Change 状态都在文档仓核对。

| 方向 | 方式与条件 |
| --- | --- |
| 任务分支 → Change 分支 | 普通 merge，不 squash；任务已验证，合回后更新任务状态 |
| 集成分支 → Change 分支 | 在独立 worktree 内 merge；Change 分支未取消 |
| 子 Change → 父分支 | 归档后通过已有 PR 普通 merge，保留子项交付边界 |
| 独立 Change / xlarge 父分支 → 集成分支 | 归档后通过已有 PR 普通 merge；父项的代码交付包含已合入父分支的子项 |
| 集成分支 → 发布分支 | 用户要求正式发布后提交 PR，普通 merge 保留已集成的代码历史 |
| 发布分支 → 集成分支 | 回流独立修复时使用 `--no-ff`，保留集成分支 first-parent 历史 |

先只读核实仓库、源目标分支、worktree、workflow 分支职责、两侧提交、merge base、工作区与相关 Change / Specs，定向同步，以代码和文档各自的远端提交为准。用 diff、log 和可用的 merge-tree 评估代码与语义冲突，在隔离工作区试合并。

### 合并方式检查

代创建、更新、合并 Change 或发布 PR/MR，以及配置自动合并时，核对仓库/目标分支规则、本次选项及自动合并/队列的实际方式，显式使用普通 merge 并取消本次 squash。平台允许 squash 或使用普通 merge 自动合并不构成受阻；无法使用普通 merge 或核实实际方式时报告受阻，不擅改全局规则或直推绕过。本地预检和 CI 不代替此项平台检查。

### 冲突处理

有大量冲突、行为分歧或共享契约变化时，在尚未归档 Change 的 `merge-technical.md` 记录确切源 / 目标 / base 提交、需保留的行为、冲突决策、顺序、失败恢复和验证方法。只对新决策请求确认，用 `stage confirm --phase merge` 记录，可附三侧提交。实质改变需求或方案时按[返工](../../SKILL.md#返工)更新原文；新的实现修正追加任务。

先在 Change 工作区同步交付目标、解决冲突并验证，再归档推送。

### PR 合入

Draft PR 在规划阶段按[主 skill](../../SKILL.md#draft-pr)创建，交付时更新同一 PR 的标题、说明与验证证据。未归档时归档 CI 失败是预期门禁，不绕过。归档推送后执行：

```bash
cli integration preflight --change example
```

预检通过后将已有 Draft 转为可审阅；缺失时补建，已接入的归档 CI 须通过。先做[合并方式检查](#合并方式检查)；已有授权且检查通过后普通 merge，并传入预期源 SHA，允许平台生成默认合并消息；未授权时先准备可审阅 PR，再请求最终授权，创建 PR 不授权合并 PR。源或目标推进后重新预检并核对 CI 与受影响验证。只允许 squash/rebase 或平台合并受阻时报告受阻，不回退直推。

合入响应未知、排队或受理时先查平台 PR 状态与远端 Git，不能据此宣称成功。合入后核实：

```bash
cli integration verify --change example
```

它按关联 PR 定位双亲合并提交 M，核实 M 属于实际目标历史、远端目标包含来源提交；整体 diff 为 `git diff M^1 M`。父项的 M 表示整体交付，各子项保留自己的 M，进入父分支与进入项目集成历史分别核实。证据留在 PR / Git / CI；本地核实使用已登录的 `gh`，需 Pull requests: read 权限。

### 合入前返修

已完成交付且尚未合入的归档可返修。先核实 PR 未合入、取消已有自动合并并转为 Draft，再用 `cli stage rework --change <id> --stage execution --reason <原因> --approach <处理方式>` 恢复文档仓的活动 Change 并发布，追加返修任务。文档修正后即使代码 SHA 相同，也须重新归档并核对实际 PR。已集成后的修正建立新 Change。

### 清理

核实远端目标已包含来源且项目交付验证后，在干净的目标工作区同步并验证；子项合入父分支只验证父分支。移出待删 worktree，确认没有进程、后台任务或服务还在写入，再执行：

```bash
cli integration cleanup --repo /path/to/primary --change example --verified-commit <已验证的交付提交> --idle-worktree /path/to/source
```

`--idle-worktree` 记录实际占用核对，不是新增用户审批；无 source worktree 时可省略。

命令保护代码和文档检出中的新增提交、本地文件、活动或取消记录及主工作区。文档归档保留原代码分支名。assume-unchanged / skip-worktree 标记须先解除并检查文件。无保留价值的来源 worktree 默认删除，无需再确认：主动清除可重建依赖、构建产物、无用临时文件及已核实有副本的配置，再重试，不例行备份、不强制绕过检查。

若因独有成果、配置、数据、占用或无法核实安全性而决定保留，简述具体原因并询问用户是否保留；答复前暂留。用户选择删除时，按授权保存或丢弃相关内容，再完成清理。

退出码 2 表示清理有遗留，合入事实仍成立；处理后重跑同一命令继续清理。合入与逐对象清理结果分别说明。

#### 含子模块的 worktree

Git 会拒绝非强制删除仍有子模块检出或残留子模块 Git 数据的 worktree。即使执行过 `git submodule deinit`，worktree 的 Git 管理目录下仍可能留有 `modules/`。cleanup 遇到这两种情况会保留来源，并在 `reason` 中列出检出路径或 Git 数据位置。只有 gitlink、从未初始化的 worktree 可走常规清理。

1. 在目标工作区运行上述 cleanup，确认交付、来源、文件与占用等常规检查均已通过，并核对输出中的来源路径和子模块数据位置。逐个检查子模块及嵌套子模块。用 `git -C "$submodule" rev-parse --absolute-git-dir` 定位已检出子模块的 Git 数据，用 `git -C "$source" rev-parse --absolute-git-dir` 定位来源 worktree 的管理目录，并检查其中 `modules/` 下已反初始化的仓库。
2. 对仍有检出的子模块，先检查 `git ls-files -v` 中的 `S` 和小写标记，再用 `git status --porcelain --untracked-files=all --ignored=matching --ignore-submodules=none` 检查暂存、未暂存、未跟踪和忽略文件。对每个 Git 目录运行 `git --git-dir="$module_gitdir" stash list` 和 `git --git-dir="$module_gitdir" for-each-ref refs/heads`，并核对 detached HEAD。刷新对应的远端引用并核实它们仍存在，用 `git merge-base --is-ancestor` 确认各本地 tip 均已纳入远端历史。检查是否还有其他 worktree 依赖这些 Git 数据。发现独有提交、stash、文件或无法核实的状态时，先保留来源并报告原因，妥善保存相关数据后再复查。
3. 检查全部通过后，向用户说明将删除的确切 worktree 路径、子模块和随 worktree 一起删除的 Git 数据，请求明确确认。确认后重新核实路径、分支 tip、空闲状态和上述检查，再从目标工作区人工执行 `git worktree remove --force -- "$source"`。该例外仅用于 Git 的子模块限制，cleanup 本身仍使用非强制删除。
4. 确认 worktree 已从 `git worktree list` 消失，重跑同一条 cleanup 命令完成分支清理。先前已经删除的远端分支会标为已完成。

## 正式发布

仅在用户明确要求正式版本时执行；归档不授予发布分支发布授权。读取 integrationBranch / releaseBranch 和项目版本约定，固定发布目标基线与候选提交，核对实际 diff、已集成 Change、关联 PR 和验证记录。默认以集成分支提交 PR；需要冻结候选时才建短期发布准备分支。

操作发布 PR/MR 时，先执行[合并方式检查](#合并方式检查)。

版本或范围尚未明确时，按项目约定提出有依据的候选。创建或更新同一发布 PR，正文集中说明：

- 版本号及本次发布范围。
- 面向使用者的功能、修复和必要升级影响，省略空分类。
- 实际包含的 Change / PR，以及验证结果与已知限制。

提交标题仅作线索，不代替内容整理。候选改变时更新说明和验证；实质修复先经 Change 集成。正文不要求 SpecTrail 标记。无新增归档的维护发布同样允许。

版本沿用项目约定，在已有项目版本文件或 Git tag 中维护，不额外创建 CHANGELOG.md、GitHub Release 或版本清单副本；部署沿用项目约定。

准备 PR 不等于授权合并。清单只列在文档仓已归档且实际代码合并进入发布范围的 Change。沿用会话授权，以普通 merge 保留历史；核对预期源 SHA。候选推进后重查范围与 CI，合并失败或结果未知先核实，不回退直推。确认实际合并提交已在 releaseBranch 后报告合入；PR、服务部署分别说明，不把规划文档或 PR 合入当作功能上线。
