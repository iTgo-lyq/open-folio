import { join as joinWorkspacePath } from "node:path";
import {
  SpecTrailError,
  detectModifiedManagedSubmodules,
  fetchBranch,
  findBlockingDirtyEntry,
  getAheadBehind,
  getCurrentBranch,
  getGitlinkShaAtRef,
  getIgnoredSubmodulePaths,
  getLocalRefSha,
  isCommitReachableInSubmodule,
  isPathIgnoredSubmodule,
  isSubmoduleInitialized,
  isSubmoduleWorkflowEnabled,
  resolveChangeTargetBranch,
  resolveSubmoduleTargetBranch,
  runGit,
  type ChangeState,
  type LoadedStore,
} from "@open-folio/core";
import type { SyncedWorkspaceContext } from "../../context.js";

function failWorkspaceGate(message: string): never {
  throw new SpecTrailError({ code: "GATE_FAILED", message });
}

function assertClean(dir: string, label: string, ignoredSubmodules?: ReadonlySet<string>): void {
  const dirtyPath = findBlockingDirtyEntry(dir, ignoredSubmodules);
  if (dirtyPath) {
    failWorkspaceGate(`${label}存在未提交改动（\`${dirtyPath}\`），请先提交并推送。`);
  }
}

// A pinned or detached HEAD may be an ancestor of a published tip. Never trust
// stale tracking refs or local-only tags as evidence that it was pushed.
function assertSubmodulePushed(dir: string, path: string): void {
  const label = `子模块 \`${path}\``;
  const head = getLocalRefSha(dir, "HEAD");
  if (!head) failWorkspaceGate(`${label} 无法读取当前提交。`);
  const remote = runGit(dir, ["ls-remote", "--heads", "--tags", "origin"], { allowNonZero: true });
  if (remote.status !== 0) failWorkspaceGate(`${label} 无法核对远端 origin，请检查远端配置和连接。`);
  const refs = remote.stdout.split("\n").filter(Boolean).map((line) => {
    const tab = line.indexOf("\t");
    return { sha: line.slice(0, tab), name: line.slice(tab + 1) };
  });
  if (refs.some(({ sha }) => sha === head)) return;

  // Subtract each advertised history from HEAD. Known tips alone can prove
  // publication without downloading unrelated branches that advanced remotely.
  const input = refs.map(({ sha }) => `^${sha}\n`).join("");
  const unpublished = (...options: string[]) =>
    runGit(dir, ["rev-list", "-1", ...options, head, "--stdin"], { input, allowNonZero: true, offline: true });
  const known = unpublished("--ignore-missing");
  if (known.status === 0 && !known.stdout) return;
  let result = unpublished();
  if (result.status !== 0) {
    // Remote tips may have advanced since checkout. Fetch objects only, without
    // updating branches, tags, FETCH_HEAD, or any nested worktrees.
    const names = refs.map(({ name }) => name).filter((name) => !name.endsWith("^{}"));
    const fetched = runGit(dir, [
      "fetch", "--no-recurse-submodules", "--no-tags", "--no-write-fetch-head", "--refmap=", "--stdin", "origin",
    ], { input: names.join("\n"), allowNonZero: true });
    if (fetched.status === 0) result = unpublished();
    if (result.status !== 0) failWorkspaceGate(`${label} 无法核对远端提交历史，请检查连接后重试。`);
  }
  if (result.stdout) failWorkspaceGate(`${label} 当前提交 ${head.slice(0, 8)} 未推送到远端 origin 的分支或标签。`);
}

export function assertCodeWorkspaceReady(
  { repoRoot, branch, workflow }: SyncedWorkspaceContext,
  expectedBranch: string,
  action: string,
): void {
  if (branch !== expectedBranch) {
    failWorkspaceGate(`请在 \`${expectedBranch}\` 对应工作区${action}（当前分支为 \`${branch ?? "(detached)"}\`）。`);
  }

  const ignored = getIgnoredSubmodulePaths(workflow);
  // foreach skips uninitialized modules. Check deepest first to identify the
  // actual dirty worktree even when a parent hides changes via ignore=all.
  const paths = runGit(repoRoot, [
    "submodule", "foreach", "--quiet", "--recursive", 'printf "%s\\0" "$displaypath"',
  ]).stdout.split("\0").filter(Boolean).filter((p) => !isPathIgnoredSubmodule(p, ignored)).reverse();
  for (const path of paths) assertClean(joinWorkspacePath(repoRoot, path), `子模块 \`${path}\``);
  assertClean(repoRoot, "代码工作区", ignored);

  const remoteRef = `refs/remotes/origin/${expectedBranch}`;
  const fetch = runGit(repoRoot, [
    "fetch", "--no-recurse-submodules", "origin", `refs/heads/${expectedBranch}:${remoteRef}`,
  ], { allowNonZero: true });
  if (fetch.status !== 0 || !getLocalRefSha(repoRoot, remoteRef)) {
    failWorkspaceGate(`无法核对远端分支 \`origin/${expectedBranch}\`，请检查连接并确认代码分支已推送。`);
  }
  const { ahead, behind } = getAheadBehind(repoRoot, "HEAD", remoteRef, true);
  if (ahead > 0 || behind > 0) {
    failWorkspaceGate(`代码分支 \`${expectedBranch}\` 未与远端同步（领先 ${ahead} / 落后 ${behind}），请先同步并推送代码。`);
  }
  for (const path of paths) assertSubmodulePushed(joinWorkspacePath(repoRoot, path), path);
}

/**
 * Verifies a single modified managed submodule is checked out on `changeBranch`,
 * clean, pushed to `origin/<changeBranch>`, and aligned with the superproject's gitlink.
 */
export function assertSubmoduleOnBranchAndSynced(
  repoRoot: string,
  subPath: string,
  changeBranch: string,
  actionLabel: string,
): void {
  const subDir = joinWorkspacePath(repoRoot, subPath);
  if (!isSubmoduleInitialized(subDir)) {
    failWorkspaceGate(
      `改动子模块 \`${subPath}\` 尚未在当前工作区初始化，${actionLabel}前请先运行 \`cli change handoff\`。`,
    );
  }
  assertClean(subDir, `子模块 \`${subPath}\``);

  const subBranch = getCurrentBranch(subDir);
  if (subBranch !== changeBranch) {
    failWorkspaceGate(
      `改动子模块 \`${subPath}\` 当前位于分支 \`${subBranch ?? "(detached)"}\`，${actionLabel}要求位于同名分支 \`${changeBranch}\`。`,
    );
  }

  const subHead = getLocalRefSha(subDir, "HEAD", true);
  const gitlink = getGitlinkShaAtRef(repoRoot, "HEAD", subPath, true);
  if (!subHead || !gitlink || subHead !== gitlink) {
    failWorkspaceGate(
      `子模块 \`${subPath}\` 当前 HEAD（${subHead?.slice(0, 8) ?? "未知"}）与主仓 gitlink（${gitlink?.slice(0, 8) ?? "未知"}）不一致，请提交主仓 gitlink 更新并推送。`,
    );
  }

  const remoteRef = `refs/remotes/origin/${changeBranch}`;
  const fRes = runGit(subDir, ["fetch", "--no-recurse-submodules", "origin", `refs/heads/${changeBranch}:${remoteRef}`], {
    allowNonZero: true,
  });
  if (fRes.status !== 0 || !getLocalRefSha(subDir, remoteRef, true)) {
    failWorkspaceGate(
      `子模块 \`${subPath}\` 远端分支 \`origin/${changeBranch}\` 不存在或无法拉取，请先执行 \`git -C ${subPath} push -u origin ${changeBranch}\`。`,
    );
  }
  const { ahead, behind } = getAheadBehind(subDir, "HEAD", remoteRef, true);
  if (ahead > 0 || behind > 0) {
    failWorkspaceGate(
      `子模块 \`${subPath}\` 分支 \`${changeBranch}\` 未与远端同步（领先 ${ahead} / 落后 ${behind}），请先同步并推送。`,
    );
  }
}

/**
 * Verifies every managed submodule modified in this Change (relative to its target branch)
 * meets the branch, push, and gitlink invariants required for `accept` or `archive`.
 */
export function assertModifiedSubmodulesReady(
  ctx: SyncedWorkspaceContext,
  change: ChangeState,
  store: LoadedStore,
  actionLabel: string,
  options: { skipPaths?: ReadonlySet<string> } = {},
): string[] {
  if (!isSubmoduleWorkflowEnabled(ctx.workflow)) return [];
  const mainTargetBranch = resolveChangeTargetBranch(change, store, ctx.workflow);
  const fTarget = fetchBranch(ctx.repoRoot, mainTargetBranch);
  if (fTarget.status !== 0) {
    failWorkspaceGate(
      `无法拉取目标分支 \`origin/${mainTargetBranch}\` 以核对改动子模块：${fTarget.stderr.trim() || "远端分支不存在"}`,
    );
  }
  const modified = detectModifiedManagedSubmodules(
    ctx.repoRoot,
    `origin/${mainTargetBranch}`,
    "HEAD",
    ctx.workflow,
    { offline: true, strict: true },
  );
  const paths: string[] = [];
  for (const mod of modified) {
    paths.push(mod.entry.path);
    if (options.skipPaths?.has(mod.entry.path)) continue;
    assertSubmoduleOnBranchAndSynced(ctx.repoRoot, mod.entry.path, change.branch, actionLabel);
    const subTarget = resolveSubmoduleTargetBranch(mod.entry, mainTargetBranch, ctx.workflow);
    if (subTarget !== ctx.workflow.integrationBranch) {
      // Ensure non-default target branch hint is clear only if needed during archive (checked in archive).
      void subTarget;
    }
  }
  return paths;
}

/**
 * Checks whether a Change's current gitlink for `subPath` matches or contains an already-merged submodule PR's `mergeCommit`.
 */
export function isGitlinkAlignedWithMergedCommit(
  repoRoot: string,
  subPath: string,
  mergeCommit: string | undefined,
  subTargetBranch: string,
): { aligned: boolean; gitlink: string | null; reason?: string } {
  const gitlink = getGitlinkShaAtRef(repoRoot, "HEAD", subPath, true);
  if (!gitlink) {
    return { aligned: false, gitlink: null, reason: `主仓 HEAD 中未找到子模块 \`${subPath}\` 的 gitlink 记录` };
  }
  if (!mergeCommit) {
    return { aligned: false, gitlink, reason: `子仓 PR 平台未返回 mergeCommit，无法核验 gitlink 对齐状态` };
  }
  if (gitlink === mergeCommit) {
    return { aligned: true, gitlink };
  }
  const subDir = joinWorkspacePath(repoRoot, subPath);
  if (isSubmoduleInitialized(subDir)) {
    const ok = isCommitReachableInSubmodule(subDir, mergeCommit, gitlink, subTargetBranch);
    if (ok) return { aligned: true, gitlink };
  }
  return {
    aligned: false,
    gitlink,
    reason: `主仓 gitlink（${gitlink.slice(0, 8)}）尚未对齐子仓 PR 合入提交（${mergeCommit.slice(0, 8)}）`,
  };
}
