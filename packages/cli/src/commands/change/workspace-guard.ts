import { join as joinWorkspacePath } from "node:path";
import { SpecTrailError, getAheadBehind, getLocalRefSha, runGit } from "@open-folio/core";
import type { SyncedWorkspaceContext } from "../../context.js";

function failWorkspaceGate(message: string): never {
  throw new SpecTrailError({ code: "GATE_FAILED", message });
}

function assertClean(dir: string, label: string): void {
  const status = runGit(dir, ["status", "--porcelain=v1", "-z", "-uall", "--ignore-submodules=none"]);
  if (status.stdout) {
    const path = status.stdout.split("\0", 1)[0]!.slice(3);
    failWorkspaceGate(`${label}存在未提交改动（\`${path}\`），请先提交并推送。`);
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
  { repoRoot, branch }: SyncedWorkspaceContext,
  expectedBranch: string,
  action: string,
): void {
  if (branch !== expectedBranch) {
    failWorkspaceGate(`请在 \`${expectedBranch}\` 对应工作区${action}（当前分支为 \`${branch ?? "(detached)"}\`）。`);
  }

  // foreach skips uninitialized modules. Check deepest first to identify the
  // actual dirty worktree even when a parent hides changes via ignore=all.
  const paths = runGit(repoRoot, [
    "submodule", "foreach", "--quiet", "--recursive", 'printf "%s\\0" "$displaypath"',
  ]).stdout.split("\0").filter(Boolean).reverse();
  for (const path of paths) assertClean(joinWorkspacePath(repoRoot, path), `子模块 \`${path}\``);
  assertClean(repoRoot, "代码工作区");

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
