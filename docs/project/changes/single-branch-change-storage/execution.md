# 执行记录

## T1 建立独立文档来源与本地状态操作

`changeStorage` 可选指定独立仓库和单一文档分支。CLI 初始化当前代码 worktree 的文档检出，支持就地状态操作、指定 Change 的提交和普通推送。代码 hook 在原生 worktree 检出后初始化文档，并在推送前核对实际待推分支所在 worktree 的文档提交。

`node --test .agents/skills/spec-trail/tests/*.test.mjs` 22 项通过。夹具使用两个 bare origin，覆盖原生 worktree 钩子、草稿隔离、从另一 worktree 推分支时的发布检查、代码暂存隔离和同仓回归。`npm run typecheck` 通过。
