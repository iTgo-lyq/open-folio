import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SpecTrailError } from "./errors.ts";
import type { CodeRepoState } from "./types.ts";

const GIT_INHERITED_ENV_KEYS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_PREFIX",
  "GIT_SUPER_PREFIX",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_SHALLOW_FILE",
] as const;

export const ZERO_SHA = "0000000000000000000000000000000000000000";

/** Removes inherited code-repo Git env vars so cross-repo Git commands never leak into the caller repo. */
export function stripGitEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of GIT_INHERITED_ENV_KEYS) {
    delete next[key];
  }
  return next;
}

export interface GitRunOptions {
  /** Strip inherited GIT_* env vars (default true for cross-repo safety; set false in pre-commit to keep GIT_INDEX_FILE). */
  stripEnv?: boolean;
  /** Disables Git partial-clone lazy fetching (for strictly offline checks such as `ci check-pr`). */
  offline?: boolean;
  input?: string;
  allowNonZero?: boolean;
  timeoutMs?: number;
}

export interface GitRunResult {
  status: number;
  stdout: string;
  stderr: string;
}

export function classifyGitError(stderr: string): "NETWORK_ERROR" | "AUTH_ERROR" | "GIT_ERROR" {
  const s = stderr.toLowerCase();
  if (
    s.includes("authentication failed") ||
    s.includes("permission denied") ||
    s.includes("could not read username") ||
    s.includes("access denied") ||
    s.includes("403") ||
    s.includes("401") ||
    s.includes("publickey")
  ) {
    return "AUTH_ERROR";
  }
  if (
    s.includes("could not resolve host") ||
    s.includes("connection refused") ||
    s.includes("timed out") ||
    s.includes("timeout") ||
    s.includes("unable to access") ||
    s.includes("network is unreachable") ||
    s.includes("failed to connect") ||
    s.includes("etimedout")
  ) {
    return "NETWORK_ERROR";
  }
  return "GIT_ERROR";
}

export function runGit(cwd: string, args: string[], options: GitRunOptions = {}): GitRunResult {
  const env = options.stripEnv === false ? { ...process.env } : stripGitEnv(process.env);
  env.GIT_TERMINAL_PROMPT = "0";
  env.LC_ALL = "C";
  env.LANG = "C";
  if (options.offline) {
    env.GIT_NO_LAZY_FETCH = "1";
  }
  try {
    const stdout = execFileSync("git", args, {
      cwd,
      env,
      encoding: "utf8",
      input: options.input,
      stdio: [options.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
      timeout: options.timeoutMs ?? 60_000,
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error: unknown) {
    const err = error as { status?: number | null; stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    const status = typeof err.status === "number" ? err.status : 1;
    const stdout = typeof err.stdout === "string" ? err.stdout : err.stdout?.toString("utf8") ?? "";
    const stderr = typeof err.stderr === "string" ? err.stderr : err.stderr?.toString("utf8") ?? err.message ?? "";
    if (options.allowNonZero) {
      return { status, stdout, stderr };
    }
    const code = classifyGitError(stderr);
    throw new SpecTrailError({
      code,
      retryable: code === "NETWORK_ERROR",
      message: `Git 命令执行失败（git ${args.join(" ")}）：${stderr.trim() || "未知错误"}`,
    });
  }
}

export function getRepoRoot(cwd: string, stripEnv = true): string {
  const res = runGit(cwd, ["rev-parse", "--show-toplevel"], { stripEnv, allowNonZero: true });
  if (res.status !== 0 || !res.stdout.trim()) {
    throw new SpecTrailError({
      code: "GIT_ERROR",
      message: "当前目录不在 Git 仓库内，请在目标业务仓库工作区下运行 cli。",
    });
  }
  return res.stdout.trim();
}

export function getGitDir(repoRoot: string): string {
  return runGit(repoRoot, ["rev-parse", "--path-format=absolute", "--git-dir"]).stdout.trim();
}

export function getGitCommonDir(repoRoot: string): string {
  const res = runGit(repoRoot, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return res.stdout.trim();
}

export function hasGitOperationInProgress(repoRoot: string): string | null {
  let gitDir: string;
  try {
    gitDir = getGitDir(repoRoot);
  } catch {
    return null;
  }
  if (existsSync(join(gitDir, "rebase-merge")) || existsSync(join(gitDir, "rebase-apply"))) return "rebase";
  if (existsSync(join(gitDir, "MERGE_HEAD"))) return "merge";
  if (existsSync(join(gitDir, "CHERRY_PICK_HEAD"))) return "cherry-pick";
  if (existsSync(join(gitDir, "REVERT_HEAD"))) return "revert";
  return null;
}

export function getCurrentBranch(repoRoot: string): string | null {
  const res = runGit(repoRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowNonZero: true });
  if (res.status !== 0) return null;
  const branch = res.stdout.trim();
  return branch || null;
}

export interface DirtyEntry {
  status: string;
  path: string;
}

/** Parses `git status --porcelain=v1 -z -uall`, capturing both destination and source paths on renames/copies. */
export function getDirtyEntries(repoRoot: string): DirtyEntry[] {
  const res = runGit(repoRoot, ["status", "--porcelain=v1", "-z", "-uall"]);
  const tokens = res.stdout.split("\0");
  const entries: DirtyEntry[] = [];
  const seen = new Set<string>();
  const pushUnique = (status: string, filePath: string) => {
    if (!filePath || seen.has(filePath)) return;
    seen.add(filePath);
    entries.push({ status, path: filePath });
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const status = token.slice(0, 2);
    const filePath = token.slice(3);
    pushUnique(status, filePath);
    // In porcelain -z, R/C emits a second NUL-separated source path entry.
    if (status[0] === "R" || status[0] === "C" || status[1] === "R" || status[1] === "C") {
      const sourcePath = tokens[++i];
      if (sourcePath) pushUnique(status, sourcePath);
    }
  }
  return entries;
}

export function localBranchExists(repoRoot: string, branch: string): boolean {
  const res = runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { allowNonZero: true });
  return res.status === 0;
}

export function remoteTrackingRefExists(repoRoot: string, branch: string, remote = "origin"): boolean {
  const res = runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/remotes/${remote}/${branch}`], {
    allowNonZero: true,
  });
  return res.status === 0;
}

export function getRemoteBranchSha(repoRoot: string, branch: string, remote = "origin"): string | null {
  const res = runGit(repoRoot, ["ls-remote", "--heads", remote, `refs/heads/${branch}`]);
  const line = res.stdout.trim().split("\n").find(Boolean);
  if (!line) return null;
  const sha = line.split(/\s+/)[0];
  return sha && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

/** Verifies neither local nor remote branch exists before creating a fresh Topic/Change/Spike branch. */
export function assertBranchAbsent(repoRoot: string, branchName: string, actionVerb = "创建"): void {
  if (localBranchExists(repoRoot, branchName)) {
    throw new SpecTrailError({
      code: "ALREADY_EXISTS",
      message: `本地已存在同名历史分支 \`${branchName}\`，请先核实并经用户确认清理后再${actionVerb}。`,
    });
  }
  const existingRemote = getRemoteBranchSha(repoRoot, branchName);
  if (existingRemote) {
    throw new SpecTrailError({
      code: "ALREADY_EXISTS",
      message: `远端已存在同名历史分支 \`origin/${branchName}\`（${existingRemote.slice(0, 7)}），请先核实并经用户确认清理后再${actionVerb}。`,
    });
  }
}

export function getLocalRefSha(repoRoot: string, ref: string, offline = false): string | null {
  const res = runGit(repoRoot, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], {
    allowNonZero: true,
    offline,
  });
  if (res.status !== 0) return null;
  const sha = res.stdout.trim();
  return sha || null;
}

export function fetchBranch(repoRoot: string, branch: string, remote = "origin"): GitRunResult {
  return runGit(
    repoRoot,
    ["fetch", "--no-recurse-submodules", "--prune", remote, `refs/heads/${branch}:refs/remotes/${remote}/${branch}`],
    { allowNonZero: true },
  );
}

/**
 * Creates a remote branch atomically requiring that the ref did not previously exist.
 * Uses `--no-verify` (CLI-managed empty branch creation) and `--porcelain` to prove `*` creation ownership
 * so concurrent same-SHA `=` (up to date) pushes never claim rollback ownership.
 */
export function createRemoteBranchAtomic(
  repoRoot: string,
  baseSha: string,
  branch: string,
  remote = "origin",
): void {
  const res = runGit(repoRoot, [
    "push",
    "--no-verify",
    "--porcelain",
    remote,
    `--force-with-lease=refs/heads/${branch}:`,
    `${baseSha}:refs/heads/${branch}`,
  ]);

  const targetRef = `refs/heads/${branch}`;
  const createdLine = res.stdout
    .split("\n")
    .find((line) => line.startsWith("*\t") && line.includes(`:${targetRef}\t`));
  if (!createdLine) {
    throw new SpecTrailError({
      code: "ALREADY_EXISTS",
      message: `远端分支 \`${remote}/${branch}\` 已存在（可能被并发创建），已中止以防误覆写或误回滚。`,
    });
  }

  // Refresh local tracking ref so subsequent local checks see origin/<branch>.
  runGit(repoRoot, ["fetch", remote, `refs/heads/${branch}:refs/remotes/${remote}/${branch}`], {
    allowNonZero: true,
  });
}

/** Safely deletes a just-created remote branch only if it still points at expectedSha. */
export function deleteRemoteBranchCas(
  repoRoot: string,
  branch: string,
  expectedSha: string,
  remote = "origin",
): GitRunResult {
  const res = runGit(
    repoRoot,
    ["push", "--no-verify", remote, `--force-with-lease=refs/heads/${branch}:${expectedSha}`, `:refs/heads/${branch}`],
    { allowNonZero: true },
  );
  if (res.status === 0) {
    runGit(repoRoot, ["update-ref", "-d", `refs/remotes/${remote}/${branch}`], { allowNonZero: true });
  }
  return res;
}

/** Moves an empty remote branch from expectedOldSha to newBaseSha using CAS protection. */
export function resetRemoteBranchCas(
  repoRoot: string,
  branch: string,
  expectedOldSha: string,
  newBaseSha: string,
  remote = "origin",
): void {
  runGit(repoRoot, [
    "push",
    "--no-verify",
    remote,
    `--force-with-lease=refs/heads/${branch}:${expectedOldSha}`,
    `${newBaseSha}:refs/heads/${branch}`,
  ]);
  runGit(repoRoot, ["fetch", remote, `refs/heads/${branch}:refs/remotes/${remote}/${branch}`], {
    allowNonZero: true,
  });
}

export function revCount(repoRoot: string, range: string, strict = false): number {
  const res = runGit(repoRoot, ["rev-list", "--count", range], { allowNonZero: !strict });
  if (res.status !== 0) return 0;
  const n = Number.parseInt(res.stdout.trim(), 10);
  if (!Number.isFinite(n)) {
    if (strict) {
      throw new SpecTrailError({ code: "GIT_ERROR", message: `无法解析提交计数（${range}）。` });
    }
    return 0;
  }
  return n;
}

export function getAheadBehind(
  repoRoot: string,
  leftRef: string,
  rightRef: string,
  strict = false,
): { ahead: number; behind: number } {
  const res = runGit(repoRoot, ["rev-list", "--left-right", "--count", `${leftRef}...${rightRef}`], {
    allowNonZero: !strict,
  });
  if (res.status !== 0) return { ahead: 0, behind: 0 };
  const parts = res.stdout.trim().split(/\s+/);
  const ahead = Number.parseInt(parts[0] ?? "", 10);
  const behind = Number.parseInt(parts[1] ?? "", 10);
  if (!Number.isFinite(ahead) || !Number.isFinite(behind)) {
    if (strict) {
      throw new SpecTrailError({
        code: "GIT_ERROR",
        message: `无法计算分支领先/落后提交数（${leftRef}...${rightRef}）。`,
      });
    }
    return { ahead: 0, behind: 0 };
  }
  return { ahead, behind };
}

export interface CodeRepoInspection {
  branch: string | null;
  state: CodeRepoState;
  dirtyFiles: number;
  ahead: number;
  behind: number;
  hasUpstream: boolean;
  fetchError?: string;
}

export function inspectCodeRepo(repoRoot: string, fetchRemote = true): CodeRepoInspection {
  const branch = getCurrentBranch(repoRoot);
  const dirtyFiles = getDirtyEntries(repoRoot).length;

  if (!branch) {
    return {
      branch: null,
      state: dirtyFiles > 0 ? "dirty" : "unknown",
      dirtyFiles,
      ahead: 0,
      behind: 0,
      hasUpstream: false,
    };
  }

  const upstreamConfig = runGit(repoRoot, ["config", "--get", `branch.${branch}.merge`], { allowNonZero: true });
  const configuredUpstream = upstreamConfig.status === 0 && upstreamConfig.stdout.trim().length > 0;
  const remoteNameRes = runGit(repoRoot, ["config", "--get", `branch.${branch}.remote`], { allowNonZero: true });
  const remoteName = (remoteNameRes.status === 0 && remoteNameRes.stdout.trim()) || "origin";

  let fetchFailed = false;
  let fetchError: string | undefined;
  let remoteExistsNow: boolean | null = null;

  if (fetchRemote) {
    const lsRes = runGit(repoRoot, ["ls-remote", "--heads", remoteName, `refs/heads/${branch}`], {
      allowNonZero: true,
      timeoutMs: 15_000,
    });
    if (lsRes.status !== 0) {
      fetchFailed = true;
      fetchError = lsRes.stderr.trim() || "fetch 失败";
    } else {
      remoteExistsNow = lsRes.stdout.trim().length > 0;
      if (remoteExistsNow) {
        const fRes = fetchBranch(repoRoot, branch, remoteName);
        if (fRes.status !== 0) {
          fetchFailed = true;
          fetchError = fRes.stderr.trim() || "fetch 失败";
        }
      } else {
        runGit(repoRoot, ["update-ref", "-d", `refs/remotes/${remoteName}/${branch}`], { allowNonZero: true });
      }
    }
  }

  const upstreamRefRes = runGit(repoRoot, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], {
    allowNonZero: true,
  });
  const hasTrackingRef = upstreamRefRes.status === 0 && upstreamRefRes.stdout.trim().length > 0;

  if (configuredUpstream && (remoteExistsNow === false || !hasTrackingRef)) {
    const trackRes = runGit(repoRoot, ["for-each-ref", "--format=%(upstream:track)", `refs/heads/${branch}`], {
      allowNonZero: true,
    });
    if (remoteExistsNow === false || trackRes.stdout.includes("[gone]") || !hasTrackingRef) {
      return {
        branch,
        state: "upstream-gone",
        dirtyFiles,
        ahead: 0,
        behind: 0,
        hasUpstream: false,
      };
    }
  }

  if (fetchFailed) {
    return {
      branch,
      state: "unknown",
      dirtyFiles,
      ahead: 0,
      behind: 0,
      hasUpstream: hasTrackingRef || configuredUpstream,
      fetchError,
    };
  }

  const compareRef = hasTrackingRef
    ? upstreamRefRes.stdout.trim()
    : remoteTrackingRefExists(repoRoot, branch, remoteName)
      ? `${remoteName}/${branch}`
      : null;

  if (!compareRef) {
    return {
      branch,
      state: "no-upstream",
      dirtyFiles,
      ahead: 0,
      behind: 0,
      hasUpstream: false,
    };
  }

  const { ahead, behind } = getAheadBehind(repoRoot, "HEAD", compareRef);
  let state: CodeRepoState;
  if (ahead > 0 && behind > 0) state = "diverged";
  else if (behind > 0) state = "behind";
  else if (dirtyFiles > 0 && ahead > 0) state = "dirty+unpushed";
  else if (dirtyFiles > 0) state = "dirty";
  else if (ahead > 0) state = "unpushed";
  else state = "synced";

  return {
    branch,
    state,
    dirtyFiles,
    ahead,
    behind,
    hasUpstream: true,
  };
}

export interface WorktreeEntry {
  path: string;
  branch: string | null;
}

export function listWorktrees(repoRoot: string): WorktreeEntry[] {
  const res = runGit(repoRoot, ["worktree", "list", "--porcelain"]);
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | null = null;
  for (const line of res.stdout.split("\n")) {
    if (line.startsWith("worktree ")) {
      if (current) entries.push(current);
      current = { path: line.slice("worktree ".length).trim(), branch: null };
    } else if (line.startsWith("branch refs/heads/") && current) {
      current.branch = line.slice("branch refs/heads/".length).trim();
    }
  }
  if (current) entries.push(current);
  return entries;
}

export function findWorktreeForBranch(repoRoot: string, branch: string): string | null {
  const match = listWorktrees(repoRoot).find((wt) => wt.branch === branch);
  return match ? match.path : null;
}

export function resolvePrimaryWorktreeRoot(repoRoot: string): string {
  const wts = listWorktrees(repoRoot);
  return wts[0]?.path ?? repoRoot;
}

export interface CommitInfo {
  sha: string;
  message: string;
}

/** Lists commits in `range`. When `strict` is true, Git failures throw instead of returning `[]`. */
export function getCommitsInRange(
  repoRoot: string,
  range: string,
  options: { strict?: boolean; offline?: boolean } = {},
): CommitInfo[] {
  const res = runGit(repoRoot, ["log", "--format=%H%x1f%B%x1e", range], {
    allowNonZero: !options.strict,
    offline: options.offline,
  });
  if (res.status !== 0 || !res.stdout) return [];
  const commits: CommitInfo[] = [];
  for (const raw of res.stdout.split("\x1e")) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const sep = trimmed.indexOf("\x1f");
    if (sep < 0) continue;
    commits.push({
      sha: trimmed.slice(0, sep),
      message: trimmed.slice(sep + 1),
    });
  }
  return commits;
}

/** Returns changed file paths without rename folding so moving files across directories emits both sides. */
export function getDiffNameOnly(
  repoRoot: string,
  range: string,
  options: { strict?: boolean; offline?: boolean } = {},
): string[] {
  const res = runGit(repoRoot, ["diff", "--name-only", "--no-renames", "-z", range], {
    allowNonZero: !options.strict,
    offline: options.offline,
  });
  if (res.status !== 0 || !res.stdout) return [];
  return res.stdout.split("\0").filter(Boolean);
}
