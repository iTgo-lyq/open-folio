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
