# 执行记录

## T1 建立独立文档来源与本地状态操作

`changeStorage` 可选指定独立仓库和单一文档分支。CLI 初始化当前代码 worktree 的文档检出，支持就地状态操作、指定 Change 的提交和普通推送。代码 hook 在原生 worktree 检出后初始化文档，并在推送前核对实际待推分支所在 worktree 的文档提交。

`node --test .agents/skills/spec-trail/tests/*.test.mjs` 22 项通过。夹具使用两个 bare origin，覆盖原生 worktree 钩子、草稿隔离、从另一 worktree 推分支时的发布检查、代码暂存隔离和同仓回归。`npm run typecheck` 通过。

## T2 跑通跨仓库开发与代码 PR 交付

CLI 在代码工作区推送已验证的候选后记录任务完成和文档归档。归档固定代码提交，预检和可信 PR 校验核对文档与代码，返工要求 Draft 和关闭自动合并。清理保留具有本地成果的文档检出。

`node --test .agents/skills/spec-trail/tests/document-storage.test.mjs` 通过双 bare 仓流程，包括移交、代码未推拒绝记录完成、固定提交归档、PR 校验、相同代码提交的 Draft 返工、普通合并验证和清理保护。PR 元数据由夹具提供。`node --conditions=react-server --test tests/pr-archive-check.test.ts tests/xlarge-integration.test.ts tests/integration-prs.test.ts` 27 项通过。`npm run typecheck` 通过。

## T3 支持工作台从文档仓库安全读取

工作台读取固定代码提交和独立文档提交，正文、索引和作者历史采用文档来源。个人工作台分别核对仓库权限。文档不可读时保留 Specs 和项目当前原型，匿名入口拒绝独立文档模式。

工作台与分享回归 59 项通过，覆盖两个凭据、文档单独刷新、失权后的热缓存和历史正文、匿名入口及同仓行为。命令为 `node --conditions=react-server --test tests/external-document-storage.test.ts tests/repositories.test.ts tests/shares.test.ts tests/central-reading.test.ts tests/incremental-cache.test.ts tests/remote-refresh-batching.test.ts`。`npm run typecheck` 通过。

## T4 从代码历史核验合入和发布状态

工作台按归档固定的代码提交匹配真实 PR，验证普通合并的第二父提交和目标分支可达性。发布状态取自代码发布分支，能够确认版本批次时从对应发布提交读取。源分支删除后仍可读取已核实的代码交付。发布历史回退后，状态随可达性重新计算。

集成、发布及归档回归 63 项通过。双仓夹具覆盖旧候选、普通代码合并、分支删除、版本批次和发布回退，文档提交在状态变化期间保持一致。类型检查通过。

## T5 当前仓库的 GitHub 双仓验收

使用私有文档仓 [open-folio-changes](https://github.com/iTgo-lyq/open-folio-changes) 的唯一分支 `main`，代码验证在 `acceptance/single-branch-change-storage/` 下完成。验收专用代码基线排除了该命名空间的旧同仓 workflow，正式 `develop` 的 `SpecTrail archive` required status 经 GitHub API 核对。两次合并均由受信本地 CLI 读取实际 GitHub PR 事件，并显式指定受信集成分支和已获取文档提交。

| 证据 | 实测结果 |
| --- | --- |
| Git 检出与推送 | 原生 `git worktree add` 自动产生独立的文档检出。文档检查点 `fad7946cf91596863bdc27dd48ebf06455a82994` 在本地时阻止代码 push，文档 push 后代码 push 通过。 |
| 归档校验与返工 | 初次归档前预检和 PR 校验拒绝；首个归档 `fae3f5c5c1110c9255344e16ccc3e306cd7387d1` 通过。Ready PR 拒绝返工，转 Draft 后返工提交 `0e8719b76cd9eed9db2b3f73c95bc0ff01720c47` 使校验失败。重归档 `30f59d02a30740a8965a5dd1d9633cbdfbac032f` 后，两项校验对原代码提交 `c6eb90936e522aaebd2a81546d485d3bd1997511` 再次通过。 |
| 代码合并 | [验收 Change PR #85](https://github.com/iTgo-lyq/open-folio/pull/85) 普通合并为 `b6a331787f8ada67f5ad5f57920d664a5a68dc20`；CLI 确认固定候选是第二父提交。清理按预期源提交删除验收源分支，安全清除空闲工作区。 |
| 验收发布 | [验收发布 PR #86](https://github.com/iTgo-lyq/open-folio/pull/86) 通过可信校验，返回唯一的验收 Change。普通合并 `001f0ef5f3e9ef3da28a7d4168a5b3bbdb4597bc` 进入隔离发布分支，保留集成合并为第二父提交。 |
| 工作台 | 真实 GitHub 凭据下读取私有 Requirement 和 9 项代码 Specs。随归档、代码合并、发布依次观察 `pendingIntegration`、`pendingRelease`、`releaseMerged`，能读取实际代码合入差异，并将已发布 Change 归入 #86 的验收版本 0.1.47。 |
| 权限反例 | 在禁用 GitHub 凭据的 Git 中，公开代码仓可读，私有文档仓要求登录。工作台的代码可读、文档拒绝、热缓存屏蔽和历史正文屏蔽由受控双凭据夹具验证。本机已配置的 GitHub 验收凭据都可读私有文档仓，真实 GitHub 下的仅代码凭据登录仍待补验。 |

从代码仓根目录运行默认 ripgrep，命中独立检出的活动 Change 并排除归档；Git 忽略文档检出，原 Specs 目录无变更。最终候选通过 TypeScript、Next.js 生产构建、应用测试 477 项和 SpecTrail 测试 23 项。隔离工作台使用真实 GitHub 授权，从 Chrome 打开已归档 Change、核对发布 PR #86 并读取 Draft 返工后新增的正文。测试会话已退出并复查为匿名。

## T6 统一 Skill 的文档仓工作流

收到用户对 Skill 的措辞要求后，统一主文、接入、交付、原型、模板与安装入口。文档提交按单一远端分支进行，代码交付以工作分支、固定候选和 PR 为依据。受信归档校验与 CLI 操作提示采用同样的顺序。Skill 校验和 80 条相对链接检查通过，SpecTrail 23 项、原型发布 7 项测试通过。

## T7 同仓到文档仓的迁移工具

`setup migrate` 用路径受限的 `git fast-export` / `fast-import` 导入历史，再以一次转换提交固定代码提交。用 OpenFolio 实际历史试跑：导出 1058 个提交，导入后目录树哈希与代码仓一致，作者与时间保留；126 个归档中 82 个由 merge、44 个由直接提交推算，49 个由 PR 交付的归档的 `codeCommit` 均等于 PR head，78 个无 PR 记录均带历史补记。

## T8 历史兼容与自动固定代码候选

`close archive` 记录已推送的代码 HEAD，未推送时拒绝。工作台在独立模式认可历史补记，去掉修复后回归失败。在临时克隆中模拟切换后的发布 PR，用迁移记录和真实 GitHub PR 数据校验通过。

## T9 切换演练

临时克隆中切换后 `setup check` 就绪，`pre-commit` 放行删除仓内材料的提交，文档未发布时 `pre-push` 拦截，`change show` 正确读取各类迁移记录。文档仓只读 deploy key 能检出、推送被拒，Actions secret 已配置，本地私钥已删除。切换 PR 本身的检查按设计失败，完整 CI 在首个后续 PR 验证。

## T10 评审修正

修正见[迁移返工评审](review.md#迁移返工评审)。修复后重跑 OpenFolio 实际迁移，结果同 T7，取消归档逐字节一致；发布校验模拟通过。类型检查、应用 477 项与 SpecTrail 24 项测试通过。

## T11 保护迁移检出并支持无转换的导入

导入、转换与验证在临时文档 worktree 中完成，目标仅在校验成功后快进。迁移夹具覆盖目标中的 ignored 草稿及仅含活动 Change 的来源。草稿和目标提交在拒绝时保持原状，只有活动 Change 时完成导入并保留历史。首次发布到 main 的过渡步骤已写入迁移方案。

## T12 用实际代码合并确定发布范围

发布基线已经包含代码候选时，使用匹配 PR 的合并提交判断本次是否引入交付。双仓测试覆盖候选已在基线、合并本次进入发布，以及合并已在基线和只有历史补记的记录。

## T13 恢复迁入的固定原型读取

工作台按已核实的合并提交或明确可达的已发布代码历史读取固定原型。对历史修正校验实际代码中的原型清单与文档归档一致，保持原代码交付候选。Git HTML 由登录工作台校验快照、提交与入口后返回，并在沙箱内运行。

本地重放 OpenFolio 的 126 个真实归档，含原型的 16 个归档共 30 个入口全部解析成功。浏览器回归确认私有 Git HTML 可执行内联交互，页面不准备公开链接。测试覆盖已发布修正、源码目录移除、请求中途撤权、固定提交、HTTP 响应与匿名拒绝。独立复核补上的历史预览归档过滤、临时 worktree hooks 和迁移写入路径保护也已回归。

最终候选通过 477 项应用测试、24 项 SpecTrail 测试、类型检查、生产构建和历史原型浏览器回归。真实归档重放仅使用本地演练检出。迁移切换与首次发布在获验收后按已确认的步骤执行。
