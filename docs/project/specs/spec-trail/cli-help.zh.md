# SpecTrail CLI 帮助输出设计（`--help`）

本文件定义顶层、各命令组与全部 33 个子命令的 `--help` 输出文本，与 [cli-io.zh.md](./cli-io.zh.md) 及 [SKILL.zh.md](../../../../skills-src/spec-trail/SKILL.zh.md) 保持逐字一致。

---

## 0. 顶层帮助

```text
$ cli --help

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

---

## 1. 引导与查询

```text
$ cli status --help

定位 .spectrail/docs 与业务仓 Specs，自动快进同步远端文档仓、轻量 fetch 代码仓当前与目标分支（均不做自动 rebase）、核查已归档待合入 Change 的 PR 状态（已合入时自动翻为 merged 并推送）、扫描已终结的本地残留 worktree 并输出活跃项树与聚焦状态。
当前工作区的文档仓无法快进时，提示暂停任务并询问用户是否要先处理。

用法:
  cli status [id] [选项]

参数:
  id                   可选：聚焦指定 Topic / Change / Spike（支持活跃与已归档项）；省略时按当前分支自动聚焦

选项:
  --recent             附带展示近期已合入 Change（最近 20 条，仅含顶层及与当前聚焦相关的子项）及归档目录提示
  --skip-plugin-check  跳过本机 SpecTrail 插件检查与自动更新（同时跳过远端版本更新检查；供程序化/后台调用使用）
  --skip-update-check  跳过远端 SpecTrail 新版本检查（默认每 3 小时检查一次）
  --json               以 JSON 格式输出
  -h, --help           显示帮助

示例:
  cli status
  cli status --recent
  cli status token-rotate
```

```text
$ cli init --help

校验 .spectrail/workflow.json，克隆或快进同步最新远端 .spectrail/docs 并安装缺失 Git hooks（启用 submodules.enabled 时一并为本地已初始化的受管子模块安装 pre-push 护栏）。

用法:
  cli init [选项]

说明:
  仅在 .spectrail/workflow.json 缺失或校验失败时输出接入指南（退出码 1）。

选项:
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli version --help

输出当前 SpecTrail 版本。

用法:
  cli version [选项]

选项:
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

---

## 2. `topic` 命令组

```text
$ cli topic --help

管理长周期 Topic（默认沿用集成分支，可选启用独立分支 topic/<id> 与批次 PR 追溯、归档里程碑）。

用法:
  cli topic <子命令> [选项]

子命令:
  create               创建 Topic（默认不建分支，可选 --branch 建远端 topic/<id>）
  update               编辑活跃 Topic 元数据或移除误登记 PR
  register-pr          为启用独立分支的 Topic 登记 topic/<id> -> 集成分支批次 PR URL
  archive              达成里程碑且无活跃子项后归档 Topic
  cancel               取消 Topic（删除记录或归档留存）

说明:
  在 topic/<id> 分支下运行时，除 create 外各子命令的 --id 均可省略。
```

```text
$ cli topic create --help

创建 Topic：校验不与活跃项重名，仅写入 .spectrail/docs/topics/<id>/topic.json（不建占位正文）；默认不建独立分支（沿用集成分支），传 --branch 时校验本地/远端无同名历史分支并从最新远端集成分支建好 topic/<id>（本地写失败自动条件回滚）。

用法:
  cli topic create --id <id> --title <文本> --milestone <文本> [选项]

选项:
  --id <id>            必填：小写 kebab-case 标识
  --title <文本>       必填：Topic 标题
  --milestone <文本>   必填：明确的归档里程碑
  --branch             可选：启用专属集成分支 topic/<id>（默认不建独立分支）
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli topic update --help

编辑活跃 Topic 元数据（按需传参，未传字段不变）。

用法:
  cli topic update [--id <id>] [选项]

选项:
  --id <id>            Topic id（在 topic/<id> 分支下可省略）
  --title <文本>       更新标题
  --milestone <文本>   更新归档里程碑
  --remove-pr <url>    移除误登记的批次 PR URL
  --submodule <路径>   可选：配合 --remove-pr 移除指定子模块批次 PR
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli topic register-pr --help

为启用独立分支（--branch）的 Topic 登记一次 topic/<id> -> 集成分支的批次 PR URL（按 URL 去重）；登记时会顺带核对 PR 源/目标分支，偏离预期或无法查询时仅输出警告不阻断。

用法:
  cli topic register-pr [--id <id>] --url <url> [--submodule <路径>] [选项]

选项:
  --id <id>            Topic id（在 topic/<id> 分支下可省略）
  --url <url>          必填：PR 链接（http/https）
  --submodule <路径>   可选：启用子模块协同时登记指定受管子模块批次 PR
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli topic archive --help

归档 Topic（要求其下无活跃或待合入 Change/Spike；启用独立分支时还要求批次 PR 均已合入），按北京时间（UTC+8）日期移入 archive/topics/YYYY-MM-DD-<id>/。

用法:
  cli topic archive [--id <id>] [选项]

选项:
  --id <id>            Topic id（在 topic/<id> 分支下可省略）
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli topic cancel --help

取消 Topic（其下不得存在活跃或待合入 Change / 活跃 Spike）：删除记录或按北京时间（UTC+8）日期移入 archive/topics/ 留存。

用法:
  cli topic cancel [--id <id>] --mode <delete|keep> [选项]

选项:
  --id <id>            Topic id（在 topic/<id> 分支下可省略）
  --mode <值>          必填：delete（未合入业务仓代码且已登记 PR 已关闭时直接删除）| keep（归档留存）
  --reason <文本>      --mode keep 时必填：取消原因（写入 cancelReason）
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

---

## 3. `change` 命令组

```text
$ cli change --help

管理四阶段 Change（discuss -> execute <-> accept -> archive）、父子拆分与直接 PR 追溯。

用法:
  cli change <子命令> [选项]

子命令:
  create               在 discuss 阶段创建 Change 并在远端建好 change/<id> 分支
  update               编辑活跃 Change 元数据与关联关系
  rename               在业务分支无变更且未被引用时重命名 Change ID 与 change/<id> 分支
  handoff              为 change/<id> 创建/复用本地同级 worktree 并初始化文档仓
  stage                在 discuss / execute / accept 之间推进、回流、切换 substage 或解归档回流
  register-pr          登记或更新 Change 的 PR URL
  archive              校验 accept 阶段、工作区干净已推、关联 Spike 与 PR，归档发布并将 PR 转为非草稿
  sync-submodules      归档后将已合入子模块 PR 的 mergeCommit 刷入主仓 gitlink（不触发解归档）
  cancel               取消 Change（删除记录并清理未变更空分支，或归档留存）

说明:
  在 change/<id> 工作区运行时，除 create / rename 外各子命令的 --id 均可省略。
```

```text
$ cli change create --help

在 discuss 阶段新建 Change（仅写 change.json 并同步父 children，不建占位正文）：校验不与活跃项重名、本地/远端无同名 change/<id> 历史分支及「父等待子 + dependsOn」统一等待图无环，按递归目标分支建好远端分支（不切换主工作区；本地写失败自动条件回滚删除刚建远端分支）。

用法:
  cli change create --id <id> --title <文本> [选项]

选项:
  --id <id>            必填：小写 kebab-case 标识
  --title <文本>       必填：Change 标题
  --topic <id>         可选：所属 Topic id（有 --parent 时自动继承）
  --parent <id>        可选：父 Change id（不限层级，自动防成环）
  --depends-on <ids>   可选：逗号分隔的前置依赖 Change id
  --types <json>       可选：短标签 JSON 数组，如 '["新功能","安全"]'
  --urgency <值>       可选：urgent | high | normal | low
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli change update --help

编辑 Change 元数据（按需传参；传 "" 或 '[]' 清空对应可选字段）：
  - 活跃 Change：改 --parent/--depends-on 对统一等待图防环；存在 parent 时 topic 由其推导；改挂递归同步子树/关联 Spike 与父 children
  - 已归档 Change（--id 可传 <id> 或目录名 YYYY-MM-DD-<id>）：仅允许补关联/解除 --topic（merged/cancelled 始终允许；archived 待合入项不改变目标分支时允许）

用法:
  cli change update [--id <id>] [选项]

选项:
  --id <id>            Change id 或归档目录名（在 change/<id> 工作区可省略）
  --title <文本>       更新标题
  --topic <id>         更新所属 Topic id（传 "" 清空）
  --parent <id>        更新父 Change id（传 "" 清空）
  --depends-on <ids>   更新前置依赖 id 列表，逗号分隔（传 "" 清空）
  --types <json>       更新短标签 JSON 数组（传 '[]' 清空）
  --urgency <值>       更新优先级：urgent | high | normal | low（传 "" 清空；已绑定 Multica 时即时核对远端，冲突默认拦截，一致或带 --force 立即更新并定向推送）
  --force              强制覆盖（改挂改变目标分支且已有提交/PR 时强制更新关系；或与 Multica 优先级不一致时强制覆盖远端）
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli change rename --help

重命名活跃 Change 的 id 与 change/<id> 分支（可选同步改标题）：仅允许在业务分支无变更（无 PR/previousPrs、无绑定 worktree、相对目标分支无独有提交）且 ID 未被其他 Change（parent/dependsOn/children）、Spike 或 prototypes.json 引用时执行；先做全量离线与文档仓预检，再 CAS 建新远端分支、原子迁移并发布文档仓（含同步活跃父项 children），最后 CAS 清理旧空分支。

用法:
  cli change rename --id <old-id> --to <new-id> [选项]

选项:
  --id <old-id>        必填：当前活跃 Change id
  --to <new-id>        必填：新小写 kebab-case Change id
  --title <文本>       可选：同步更新标题
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli change handoff --help

进入开发时为 change/<id> 创建/复用本地同级 worktree（../<项目名>-worktrees/change-<id>）并初始化其 .spectrail/docs（前置要求目标及关联文档范围干净且已推送远端，不阻塞无关未提交讨论；若分支尚无独有提交则自动快进对齐最新目标分支）。启用 submodules.enabled 时按白名单初始化受管子模块（复用主仓 .git/modules 对象）、建本地 change/<id> 分支并安装子模块 pre-push 护栏。

用法:
  cli change handoff [--id <id>] [--ensure-submodule-base <路径>] [选项]

选项:
  --id <id>                       Change id（在 change/<id> 工作区可省略）
  --ensure-submodule-base <路径>  可选：按需在指定受管子模块懒建远端上游 change/<parent> 或 topic/<id> 分支
  --json                          以 JSON 格式输出
  -h, --help                      显示帮助
```

```text
$ cli change stage --help

在 discuss、execute、accept 之间推进或回流阶段，或切换轻量子状态 substage（Agent 主理中）。

用法:
  cli change stage [--id <id>] [--to <discuss|execute|accept>] [--substage <agent|none>] [选项]

说明:
  - --to 与 --substage 至少传入一个；跨阶段切换且未显式传 --substage 时自动清除 substage
  - 凡涉及 substage 设置或清除（含 --substage agent|none 或跨阶段自动清除），自动仅提交并推送该 Change 的 change.json（不影响同目录未发布草稿）
  - discuss -> execute：校验已通过 handoff 绑定独立 worktree、且 Trail 目录下存在至少一份非空过程资料或外部文档留痕（不强制固定文件名；不阻塞并行开发）
  - execute -> accept：须在对应 Change 工作区，代码干净且与远端同步，递归检查已检出的子模块干净且已推送（不自动检出）；全部直接子 Change 须为 merged 或 cancelled
  - accept -> execute/discuss：验收打回或修复时自然回流
  - archive -> execute/discuss：必须显式传 --to；按末尾 -<id> 匹配唯一 status === "archived" 记录，要求无同名活跃项且平台 PR 未合入；先将 PR 转回草稿，再移回 changes/<id>/、恢复 active 并发布文档仓

选项:
  --id <id>            Change id（在 change/<id> 工作区可省略）
  --to <阶段>          目标阶段：discuss | execute | accept（传 --substage 时可省略）
  --substage <值>      子状态：agent（标记 Agent 主理中）| none（清除子状态）
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli change register-pr --help

创建 Draft PR 后立即登记 PR URL 到 change.json（同一 URL 幂等；替换为不同 URL 时自动将旧链接留存到 previousPrs）。启用子模块协同时传 --submodule <路径> 登记子模块 PR 并校验仓库 URL 匹配（须先登记主仓 PR）；登记时会顺带核对 PR 源/目标分支，偏离推导分支或无法查询时仅输出警告不阻断。

用法:
  cli change register-pr [--id <id>] --url <url> [--submodule <路径>] [选项]

选项:
  --id <id>            Change id（在 change/<id> 工作区可省略）
  --url <url>          必填：PR 链接（http/https）
  --submodule <路径>   可选：受管子模块相对路径
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli change sync-submodules --help

归档后且全部已登记子模块 PR 均已合入、主仓 PR 仍为 OPEN 时，校验工作区干净与防回退（origin/<targetBranch> gitlink 为 mergeCommit 祖先），将主仓 gitlink 刷至对应 PR 的 mergeCommit 并仅提交 gitlink 变更（不触发解归档）。

用法:
  cli change sync-submodules [--id <id>] [--push] [选项]

选项:
  --id <id>            Change id（在 change/<id> 工作区可省略）
  --push               提交后同步推送到远端 origin/change/<id>
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli change archive --help

校验处于 active + accept、全部直接子项均已闭环、分支匹配且代码工作区干净并与远端同步、已检出的各级子模块干净且已推送（跳过 ignore）、全部 dependsOn 最新状态均为 merged、无活跃关联 Spike、已登记 PR URL（启用子模块协同还校验改动受管子模块 PR 完整性、源/目标分支并放行已提前合入且 gitlink 对齐项）；按北京时间（UTC+8）日期移入 archive/changes/YYYY-MM-DD-<id>/（status: "archived"）、发布文档仓并将待评审的主/子仓 PR 自动转为非草稿。

用法:
  cli change archive [--id <id>] [选项]

选项:
  --id <id>            Change id（在 change/<id> 工作区可省略）
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli change cancel --help

取消 Change（无活跃或待合入子项、无活跃关联 Spike、未被其他活跃项 dependsOn 引用；自动从父 children 摘除自身）：删除记录或按北京时间（UTC+8）日期移入 archive/changes/ 留存。当 --mode delete 且活跃 Change 业务分支无任何变更（无 PR/worktree/独有提交）时，自动原子发布文档仓删除并 CAS 清理空分支。

用法:
  cli change cancel [--id <id>] --mode <delete|keep> [选项]

选项:
  --id <id>            Change id（在 change/<id> 工作区可省略）
  --mode <值>          必填：delete（未合入业务仓代码且已登记 PR 含 previousPrs 均已关闭时直接删除；分支无变更时同步清理空分支并发布）| keep（归档留存）
  --reason <文本>      --mode keep 时必填：取消原因（写入 cancelReason）
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

---

## 4. `spike` 命令组

```text
$ cli spike --help

管理经用户确认的有界探索分支（spike/<id> 严禁直接合入）。

用法:
  cli spike <子命令> [选项]

子命令:
  start                切出探索分支 spike/<id> 与同级 worktree 并写入 spike.json
  update               编辑活跃 Spike 标题或关联 Topic / Change
  archive              记录结论并归档 Spike（settled 或 dropped）

说明:
  在 spike/<id> 工作区运行时，update 与 archive 的 --id 均可省略。
```

```text
$ cli spike start --help

切出探索分支 spike/<id> 与同级 worktree（../<项目名>-worktrees/spike-<id>）：前置要求目标及关联文档范围无未提交改动且文档仓无未推送提交（不阻塞无关未提交讨论）；校验不与活跃项重名且本地/远端无同名 spike/<id> 历史分支；先建分支与 worktree，再写 spike.json（及同步更新关联 Change 的 spikes，不建占位正文）并自动提交推送远端，最后初始化探索工作区文档仓（任一步失败自动清理与条件回滚）。

用法:
  cli spike start --id <id> --title <文本> [选项]

说明:
  指定 --change 时自动双向同步到该 Change 的 spikes 数组并继承其 topic；
  基线分支默认依次取 change.branch -> change 目标分支 -> topic.branch -> 集成分支。

选项:
  --id <id>            必填：小写 kebab-case 标识
  --title <文本>       必填：探索标题
  --topic <id>         可选：关联 Topic id
  --change <id>        可选：关联 Change id（允许一个 Change 挂多个 Spike）
  --base <分支名>      可选：显式指定基线分支
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli spike update --help

编辑活跃 Spike 元数据（--topic / --change 传 "" 清空；变更 --change 自动同步新旧 Change 的 spikes）。

用法:
  cli spike update [--id <id>] [选项]

选项:
  --id <id>            Spike id（在 spike/<id> 工作区可省略）
  --title <文本>       更新标题
  --topic <id>         更新关联 Topic id（传 "" 清空）
  --change <id>        更新关联 Change id（传 "" 清空）
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli spike archive --help

记录结论并按北京时间（UTC+8）日期移入 archive/spikes/YYYY-MM-DD-<id>/，提示待清理分支与 worktree。

用法:
  cli spike archive [--id <id>] --status <settled|dropped> --summary <文本> [选项]

选项:
  --id <id>            Spike id（在 spike/<id> 工作区可省略）
  --status <值>        必填：settled（定型）| dropped（证伪/废弃）
  --summary <文本>     必填：结论摘要（写入顶层 summary）
  --change <id>        可选：定型转正时关联正式 Change id（自动同步其 spikes）
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

---

## 5. `doc` 命令组

```text
$ cli doc --help

发布独立文档仓（.spectrail/docs）检查点。

用法:
  cli doc <子命令> [选项]

子命令:
  publish              自动同步远端、定向校验提交并快进推送文档仓
```

```text
$ cli doc publish --help

带本地目录锁定向暂存、校验对应 JSON Schema（含 prototypes.json 目标文件、单 Trail 体积上限与媒体静态资源门禁）、提交并推送 .spectrail/docs 至远端（绝不强推）。

用法:
  cli doc publish [选项]

说明:
  - 在 change/<id>、spike/<id>、topic/<id> 工作区自动推导 --scope；在主工作区须显式传 --scope
  - 不隐含夹带其他 scope；若检测到关联对象存在未提交改动则直接拒绝，须在 --scope 用逗号显式合并发布
  - 若 workflow.json 已配置 mediaStorage，默认拦截新增/修改的二进制图片、视频、音频文件（放行 .svg、纯移动与删除操作），引导改用 cli media upload 并替换文档引用；若本地凭据缺失，须先向用户确认再决定补 .env 或传 --allow-media
  - 并发遇非快进拒推（或本地已有分叉未推提交）时自动 fetch + rebase（最多重试 3 次）并重跑校验；有真实文件冲突则 rebase --abort 中止
  - 有未提交改动时必传 -m/--message；工作区干净仅存在未推提交时可省略 -m 直接推送

选项:
  -m, --message <文本> 提交说明（有未提交改动时必填）
  --scope <范围>       提交范围：topic/<id> | change/<id|YYYY-MM-DD-<id>> | spike/<id> | prototypes | multica（可逗号分隔）
  --allow-media        显式跳过本次媒体静态资源拦截检查（凭据缺失时须先经用户确认）
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

---

## 5.2. `media` 命令组

```text
$ cli media --help

管理对象存储媒体素材（按 <仓库>/<kind>/<YYYY-MM-DD>-<id>/<trail内路径> 自动隔离存储，自动读取主工作区 .env 凭据）。

用法:
  cli media <子命令> [选项]

子命令:
  upload               上传一个或多个媒体文件（默认防覆盖、公网回读校验，可选 --rm 删除本地源文件）
  update               显式覆盖更新已有媒体对象并做公网回读校验
  list                 按当前 Trail 或指定前缀列举已上传媒体对象
  info                 查询单个媒体对象的公开 URL 与元数据
```

```text
$ cli media upload --help

上传一个或多个媒体文件到仓库配置的对象存储（默认防覆盖，遇同名对象报 ALREADY_EXISTS 并提示改用 update）。

用法:
  cli media upload <file...> [选项]

说明:
  - 自动从主工作区加载凭据（process.env > .env.local > .env）；任意 worktree 均无需重复复制 .env
  - 传入 .spectrail/docs/<trail>/... 路径时自动识别所属 Trail 与相对路径；传入外部文件时按当前分支或 --scope 落到 assets/<文件名>
  - 每个文件上传并经公开链接回读校验成功后，若指定 --rm 才删除对应本地源文件
  - 若本地凭据缺失或非法，命令将报错并要求先向用户确认，禁止 Agent 擅自绕过

选项:
  --scope <范围>       可选：目标 Trail（change/<id> | topic/<id> | spike/<id>，支持已归档目录名）
  --path <相对路径>    可选：单文件上传时自定义 Trail 内相对路径（如 assets/demo.png）
  --rm                 上传并公开校验通过后自动删除本地源文件
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli media update --help

显式覆盖更新对象存储中的媒体文件并做公网回读校验。

用法:
  cli media update <file> [选项]

选项:
  --scope <范围>       可选：目标 Trail（与 --key 互斥）
  --path <相对路径>    可选：自定义 Trail 内相对路径（与 --key 互斥）
  --key <对象键>       可选：直接指定完整对象路径（与 --scope/--path 互斥）
  --rm                 更新并公开校验通过后自动删除本地源文件
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli media list --help

列举当前 Trail 或指定前缀下已上传的媒体对象与公开 URL。

用法:
  cli media list [选项]

选项:
  --scope <范围>       可选：按指定 Trail 列举（与 --prefix 互斥；省略时按当前分支推导，主分支默认列仓库前缀）
  --prefix <前缀>      可选：按自定义对象前缀列举（与 --scope 互斥）
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli media info --help

查询单个媒体对象的公开 URL、大小、类型与 ETag。

用法:
  cli media info <path|key> [选项]

选项:
  --scope <范围>       可选：当参数为 Trail 内相对路径时指定所属 Trail（省略时自动推导）
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

---

## 5.3. `link` 命令

```text
$ cli link --help

生成指定 Topic / Change / Spike 的 OpenFolio 链接（基于 .spectrail/workflow.json 的 openfolioUrl 与 origin 远端地址；支持通过环境变量或 .env/.env.local 的 OPENFOLIO_URL 覆盖，worktree 未配置时自动复用主工作区）。默认优先向 OpenFolio 服务端换取工作台短链（/w/<shortId>），服务不可达或传入 --offline 时静默回退为离线工作台长链（/open?...）；加 --share 时输出匿名只读分享链接与 Agent 文本链接。

用法:
  cli link [选项]

选项:
  --id <id>            可选：Trail 标识（支持活跃 <id> 与归档 YYYY-MM-DD-<id>；在 change/topic/spike 分支下可省略）
  --kind <类型>        可选：change | topic | spike（省略时按当前分支或本地文档仓唯一匹配推导）
  --doc <文件名>       可选：定位 Trail 第一层文档文件名（如 requirement.md、acceptance.html）
  --share              可选：输出匿名只读分享链接与 Agent 文本链接（在线优先 /s/<shortId>，离线回退 /share?...）
  --offline            可选：跳过在线短链请求，直接离线拼装长链
  --json               以 JSON 格式输出
  -h, --help           显示帮助

示例:
  cli link
  cli link --id token-rotate --kind change --doc requirement.md
  cli link --share --id token-rotate --kind change
```

---

## 5.4. `multica` 命令组

```text
$ cli multica --help

检查与解除 Multica 协作同步失败锁定状态。

用法:
  cli multica <子命令> [选项]

子命令:
  verify               实时校验 .spectrail/docs/multica.json 与全部已配置项目连通性，通过后自动解除锁文件
```

```text
$ cli multica verify --help

校验 .spectrail/docs/multica.json 并对所有已配置项目执行只读 multica CLI 实时探测（project get）；仅全部实测通过后自动删除主工作区及当前工作区的 .spectrail/multica-sync-failed.json 锁文件（不提供任何跳过或强制参数）。

用法:
  cli multica verify [选项]

选项:
  --json               以 JSON 格式输出
  -h, --help           显示帮助

示例:
  cli multica verify
```

---

## 5.5. `plugin` 命令组

```text
$ cli plugin --help

管理本机用户级 SpecTrail 插件偏好（~/.config/spectrail/config.json）与多宿主（antigravity / codex）安装更新。

用法:
  cli plugin <子命令> [选项]

子命令:
  status               查看用户级插件偏好、当前仓库内置插件元信息与本机各宿主安装状态
  install              安装/更新当前仓库内置插件到显式指定的宿主并清空上游版本忽略记录
  disable              禁用本机插件自动检查与安装（cli status 不再提示）
  ignore-upstream      记录忽略指定上游版本的超前提醒（发生任意插件更新后自动清空）
```

```text
$ cli plugin status --help

查看本机用户级插件配置（~/.config/spectrail/config.json）、当前仓库内置插件元信息及各宿主安装状态。

用法:
  cli plugin status [选项]

选项:
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli plugin install --help

将当前仓库内置的 SpecTrail 插件安装或更新到指定宿主（不自动探测宿主；写入 ~/.config/spectrail/config.json 并清空 ignoredUpstreamVersion）。

用法:
  cli plugin install [--hosts <宿主列表>] [选项]

选项:
  --hosts <列表>              逗号分隔宿主列表：antigravity,codex（首次必填；后续可省略沿用已配置宿主）
  --preferred-origin <源>     设置偏好插件源（默认首次取当前仓库插件 origin）
  --cli-priority <路径列表>   逗号分隔的多 CLI 探测相对路径优先级（默认兜底 .agents/skills/spec-trail/cli.mjs）
  --force                     跨源覆盖安装时跳过偏好源保护（默认保留原 preferredOrigin）
  --json                      以 JSON 格式输出
  -h, --help                  显示帮助
```

```text
$ cli plugin disable --help

明确禁用本机 SpecTrail 插件自动检查与安装（后续 cli status 将静默跳过插件提示）。

用法:
  cli plugin disable [选项]

选项:
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli plugin ignore-upstream --help

当本机偏好下游插件且某上游仓库版本高于当前下游所基于的 upstreamBaseVersion 时，记录忽略该上游版本提醒（一旦发生任意插件更新将自动清空）。

用法:
  cli plugin ignore-upstream <version> [选项]

参数:
  version              必填：合法 SemVer 上游版本号（如 1.2.0）

选项:
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

---

## 6. `hook` 与 `ci` 命令组（隐藏于顶层 `--help`，仅 Git hooks / CI 使用）

```text
$ cli hook --help

Git hooks 校验入口（由 cli init 自动安装）。

用法:
  cli hook <子命令> [选项]

子命令:
  pre-push             校验正式分支文档仓状态、拦截跨工作区推送，并校验直推集成分支的 [skip-spectrail] 标记
  pre-commit           校验暂存区 .spectrail/workflow.json 并拦截误暂存 .spectrail/docs/
```

```text
$ cli hook pre-push --help

先解析 stdin 全部待推引用（跨仓操作 .spectrail/docs 剥离继承的 GIT_* 环境变量）：
  - 仅删远端分支或仅推 spike/*：跳过文档仓同步直接放行
  - 正式 change/*/topic/*：须与当前工作区所在分支一致，同步文档仓（目标 Trail 远端有改则阻断）且 .spectrail/docs 干净已推
  - 直推 integrationBranch/releaseBranch：要求全部新增提交信息均包含经用户确认的 [skip-spectrail] 标记
  - 传入 --submodule-cwd <dir> 时：校验受管子模块禁无 [skip-spectrail] 直推集成分支/发版分支，且推送任意 change/*/topic/* 必须与主仓当前分支一致

用法:
  cli hook pre-push [--submodule-cwd <dir>] [选项]

选项:
  --submodule-cwd <dir>  子模块工作区路径（由子模块共享 pre-push hook 传入）
  --json                 以 JSON 格式输出
  -h, --help             显示帮助
```

```text
$ cli hook pre-commit --help

校验暂存区 .spectrail/workflow.json 合法性，拦截误删 workflow.json 与误暂存 .spectrail/docs/（保留 GIT_INDEX_FILE）。

用法:
  cli hook pre-commit [选项]

选项:
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```

```text
$ cli ci --help

CI 门禁校验命令。

用法:
  cli ci <子命令> [选项]

子命令:
  check-pr             纯离线校验 PR 归档与分支规则
```

```text
$ cli ci check-pr --help

受信归档 CI 门禁（纯离线零网络；自动从当前 cwd 的 .spectrail/workflow.json 读取分支配置，固定读取 .spectrail/docs）。

用法:
  cli ci check-pr --pr-url <url> --head-branch <分支> --base-branch <分支> [选项]

校验规则:
  1. 拦截任何 spike/* 分支直接提 PR
  2. 放行正式发版 PR（integrationBranch -> releaseBranch）
  3. 放行启用独立分支的活跃 Topic 批次 PR（topic.branch -> integrationBranch 且 PR URL 已登记进 topic.json.prs）
  4. 放行免建修正 PR（diff 全部文件仅位于 <specsPath>/ 内，或全部新增提交均包含经用户确认的 [skip-spectrail] 标记）
  5. 其余 Change PR 须匹配唯一 status === "archived" 的 Change：PR URL、源分支（change.branch）、递归目标分支均一致且无活跃关联 Spike；启用 submodules.enabled 时离线校验三点 diff 改动的受管子模块均已在 submodulePrs 登记且仓库 URL 匹配 .gitmodules

选项:
  --pr-url <url>       必填：PR 链接
  --head-branch <分支> 必填：PR 源分支名
  --base-branch <分支> 必填：PR 目标分支名
  --json               以 JSON 格式输出
  -h, --help           显示帮助
```
