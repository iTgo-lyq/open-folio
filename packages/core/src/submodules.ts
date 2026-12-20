import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { SpecTrailError } from "./errors.ts";
import {
  createRemoteBranchAtomic,
  fetchBranch,
  getLocalRefSha,
  getRemoteBranchSha,
  runGit,
} from "./git.ts";
import type { WorkflowConfig } from "./types.ts";

export interface GitmoduleEntry {
  name: string;
  path: string;
  url: string;
  branch?: string;
}

export interface ModifiedSubmodule {
  entry: GitmoduleEntry;
  oldSha: string;
  newSha: string;
  added: boolean;
}

export function normalizeSubmodulePath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("\\") || trimmed.startsWith("/") || /^[a-zA-Z]:/.test(trimmed)) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `无效的子模块路径 "${raw}"（必须为仓库相对路径）。`,
    });
  }
  let stripped = trimmed;
  while (stripped.startsWith("./")) stripped = stripped.slice(2);
  while (stripped.endsWith("/")) stripped = stripped.slice(0, -1);
  if (!stripped || stripped.includes("//")) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `无效的子模块路径 "${raw}"。`,
    });
  }
  const parts = stripped.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) {
    throw new SpecTrailError({
      code: "INVALID_ARGS",
      message: `无效的子模块路径 "${raw}"（禁止包含 "." 或 ".."）。`,
    });
  }
  return parts.join("/");
}

export function isSubmoduleWorkflowEnabled(workflow: Pick<WorkflowConfig, "submodules">): boolean {
  return workflow.submodules?.enabled === true;
}

export function getIgnoredSubmodulePaths(workflow: Pick<WorkflowConfig, "submodules">): Set<string> {
  const out = new Set<string>();
  for (const raw of workflow.submodules?.ignore ?? []) {
    try {
      out.add(normalizeSubmodulePath(raw));
    } catch {
      // Schema validation catches invalid paths earlier; ignore malformed entries here defensively.
    }
  }
  return out;
}

export function isPathIgnoredSubmodule(subPath: string, ignored: ReadonlySet<string>): boolean {
  if (ignored.size === 0) return false;
  let norm: string;
  try {
    norm = normalizeSubmodulePath(subPath);
  } catch {
    return false;
  }
  if (ignored.has(norm)) return true;
  for (const ig of ignored) {
    if (norm.startsWith(`${ig}/`)) return true;
  }
  return false;
}

export function sortRecordByKey<T>(record: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const key of Object.keys(record).sort((a, b) => a.localeCompare(b))) {
    out[key] = record[key]!;
  }
  return out;
}

/**
 * Parses `.gitmodules` either from the working tree or strictly offline from a Git ref (`<ref>:.gitmodules`).
 * Returns `[]` when `.gitmodules` does not exist at the target location.
 */
export function parseGitmodules(
  repoRoot: string,
  options: { ref?: string; offline?: boolean } = {},
): GitmoduleEntry[] {
  let stdout = "";
  if (options.ref) {
    const check = runGit(repoRoot, ["cat-file", "-e", `${options.ref}:.gitmodules`], {
      allowNonZero: true,
      offline: options.offline,
    });
    if (check.status !== 0) return [];
    const res = runGit(repoRoot, ["config", "-z", "--blob", `${options.ref}:.gitmodules`, "--list"], {
      allowNonZero: true,
      offline: options.offline,
    });
    if (res.status !== 0) return [];
    stdout = res.stdout;
  } else {
    const abs = join(repoRoot, ".gitmodules");
    if (!existsSync(abs)) return [];
    const res = runGit(repoRoot, ["config", "-z", "--file", abs, "--list"], {
      allowNonZero: true,
      offline: options.offline,
    });
    if (res.status !== 0) return [];
    stdout = res.stdout;
  }

  const byName = new Map<string, Partial<GitmoduleEntry>>();
  for (const entry of stdout.split("\0")) {
    if (!entry) continue;
    const nl = entry.indexOf("\n");
    if (nl < 0) continue;
    const fullKey = entry.slice(0, nl);
    const val = entry.slice(nl + 1);
    if (!fullKey.startsWith("submodule.")) continue;
    const rest = fullKey.slice("submodule.".length);
    const lastDot = rest.lastIndexOf(".");
    if (lastDot <= 0) continue;
    const name = rest.slice(0, lastDot);
    const field = rest.slice(lastDot + 1);
    if (field !== "path" && field !== "url" && field !== "branch") continue;
    let bucket = byName.get(name);
    if (!bucket) {
      bucket = { name };
      byName.set(name, bucket);
    }
    if (field === "path") bucket.path = val.trim();
    else if (field === "url") bucket.url = val.trim();
    else if (field === "branch") bucket.branch = val.trim() || undefined;
  }

  const entries: GitmoduleEntry[] = [];
  for (const bucket of byName.values()) {
    if (!bucket.name || !bucket.path || !bucket.url) continue;
    try {
      const path = normalizeSubmodulePath(bucket.path);
      entries.push({
        name: bucket.name,
        path,
        url: bucket.url,
        ...(bucket.branch ? { branch: bucket.branch } : {}),
      });
    } catch {
      continue;
    }
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return entries;
}

export function getManagedSubmodules(
  repoRoot: string,
  workflow: Pick<WorkflowConfig, "submodules">,
  options: { ref?: string; offline?: boolean } = {},
): GitmoduleEntry[] {
  const ignored = getIgnoredSubmodulePaths(workflow);
  return parseGitmodules(repoRoot, options).filter((sub) => !isPathIgnoredSubmodule(sub.path, ignored));
}

export function readOriginUrl(repoRoot: string, offline = true): string | null {
  const res = runGit(repoRoot, ["config", "--get", "remote.origin.url"], {
    allowNonZero: true,
    offline,
  });
  const url = res.status === 0 ? res.stdout.trim() : "";
  return url || null;
}

function stripGitSuffix(pathPart: string): string {
  return pathPart.replace(/^\/+/, "").replace(/\/+$/, "").replace(/\.git$/i, "");
}

function parseScpOrUrl(raw: string): { host: string; path: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // SCP-style syntax: git@host:org/repo.git
  const scp = /^[^@/\s:]+@([^:/\s]+):(.+)$/.exec(trimmed);
  if (scp && !trimmed.includes("://")) {
    const host = scp[1]!.toLowerCase();
    const path = stripGitSuffix(scp[2]!);
    return path ? { host, path } : null;
  }

  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:" && u.protocol !== "http:" && u.protocol !== "ssh:" && u.protocol !== "git:") {
      return null;
    }
    const host = u.hostname.toLowerCase();
    if (!host) return null;
    const path = stripGitSuffix(u.pathname);
    return path ? { host, path } : null;
  } catch {
    return null;
  }
}

/**
 * Normalizes HTTPS/HTTP/SSH/SCP (and relative `.gitmodules` URLs resolved against `baseOriginUrl`)
 * into `<lowercase-host>/<repo-path-without-.git>`.
 */
export function normalizeRepoIdentity(rawUrl: string, baseOriginUrl?: string | null): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("./") || trimmed.startsWith("../")) {
    if (!baseOriginUrl) return null;
    const base = parseScpOrUrl(baseOriginUrl);
    if (!base) return null;
    const resolved = posix.normalize(posix.join(`/${base.path}`, trimmed));
    const clean = stripGitSuffix(resolved);
    if (!clean || clean.startsWith("..")) return null;
    return `${base.host}/${clean.toLowerCase()}`;
  }

  const parsed = parseScpOrUrl(trimmed);
  if (!parsed) return null;
  return `${parsed.host}/${parsed.path.toLowerCase()}`;
}

/**
 * Extracts `<lowercase-host>/<repo-path>` from a pull/merge request URL across common hosting platforms.
 */
export function extractPrRepoIdentity(prUrl: string): string | null {
  let u: URL;
  try {
    u = new URL(prUrl.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.toLowerCase();
  const pathname = u.pathname;
  const match =
    /^\/(.+?)\/-\/merge_requests\/\d+(?:\/|$)/.exec(pathname) ??
    /^\/(.+?)\/(?:pull|pulls|pull-requests|merge_requests)\/\d+(?:\/|$)/.exec(pathname);
  if (!match || !match[1]) return null;
  const repoPath = stripGitSuffix(match[1]).toLowerCase();
  return repoPath ? `${host}/${repoPath}` : null;
}

export function doesPrUrlMatchRepo(prUrl: string, repoUrl: string, baseOriginUrl?: string | null): boolean {
  const prRepo = extractPrRepoIdentity(prUrl);
  const targetRepo = normalizeRepoIdentity(repoUrl, baseOriginUrl);
  if (!prRepo || !targetRepo) return false;
  return prRepo === targetRepo;
}

/**
 * 1:1 recursive submodule target branch resolution:
 * - When main target is `integrationBranch`, use `workflow.submodules.branches[path] ?? sub.branch ?? workflow.integrationBranch`.
 * - Otherwise (`change/*` or `topic/*`), mirror `mainTargetBranch` verbatim.
 */
export function resolveSubmoduleTargetBranch(
  sub: Pick<GitmoduleEntry, "path" | "branch">,
  mainTargetBranch: string,
  workflow: Pick<WorkflowConfig, "integrationBranch" | "submodules">,
): string {
  if (mainTargetBranch === workflow.integrationBranch) {
    return workflow.submodules?.branches?.[sub.path] ?? sub.branch ?? workflow.integrationBranch;
  }
  return mainTargetBranch;
}

/**
 * Detects managed submodules whose gitlink changed between `<baseRef>...<headRef>` (three-dot diff,
 * naturally excluding unrelated submodule updates merged in from the target branch).
 * Reads `.gitmodules` offline from `headRef` so detached HEAD or same-PR `.gitmodules` edits stay accurate.
 */
export function detectModifiedManagedSubmodules(
  repoRoot: string,
  baseRef: string,
  headRef: string,
  workflow: Pick<WorkflowConfig, "submodules">,
  options: { offline?: boolean; strict?: boolean } = {},
): ModifiedSubmodule[] {
  const managed = getManagedSubmodules(repoRoot, workflow, { ref: headRef, offline: options.offline });
  const byPath = new Map(managed.map((m) => [m.path, m]));
  if (byPath.size === 0) return [];

  const res = runGit(repoRoot, ["diff", "--raw", "--no-renames", "-z", `${baseRef}...${headRef}`], {
    allowNonZero: !options.strict,
    offline: options.offline,
  });
  if (res.status !== 0) {
    if (options.strict) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `无法计算分支 \`${baseRef}...${headRef}\` 的子模块差异（可能是浅克隆缺少 merge-base）：${res.stderr.trim() || "git diff 失败"}`,
      });
    }
    return [];
  }

  const tokens = res.stdout.split("\0").filter(Boolean);
  const modified: ModifiedSubmodule[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const meta = tokens[i]!;
    const filePath = tokens[i + 1]!;
    if (!meta.startsWith(":")) continue;
    const parts = meta.slice(1).split(" ");
    if (parts.length < 5) continue;
    const [oldMode, newMode, oldSha, newSha] = parts as [string, string, string, string];
    const isModifiedGitlink = oldMode === "160000" && newMode === "160000" && oldSha !== newSha;
    const isAddedGitlink = oldMode === "000000" && newMode === "160000";
    if (!isModifiedGitlink && !isAddedGitlink) continue;
    const entry = byPath.get(filePath);
    if (!entry) continue;
    modified.push({ entry, oldSha, newSha, added: isAddedGitlink });
  }
  modified.sort((a, b) => a.entry.path.localeCompare(b.entry.path));
  return modified;
}

export function getGitlinkShaAtRef(
  repoRoot: string,
  ref: string,
  subPath: string,
  offline = false,
): string | null {
  const res = runGit(repoRoot, ["ls-tree", ref, "--", subPath], {
    allowNonZero: true,
    offline,
  });
  if (res.status !== 0 || !res.stdout.trim()) return null;
  const line = res.stdout.trim().split("\n")[0]!;
  // Format: "<mode> <type> <sha>\t<path>"
  const tab = line.indexOf("\t");
  const left = tab >= 0 ? line.slice(0, tab) : line;
  const [mode, type, sha] = left.trim().split(/\s+/);
  if (mode === "160000" && type === "commit" && sha && /^[0-9a-f]{40}$/.test(sha)) {
    return sha;
  }
  return null;
}

export function isSubmoduleInitialized(subDir: string): boolean {
  return existsSync(join(subDir, ".git"));
}

export function isCommitReachableInSubmodule(
  subDir: string,
  ancestorSha: string,
  descendantRef = "HEAD",
  fetchTargetBranch?: string,
): boolean {
  if (fetchTargetBranch) {
    fetchBranch(subDir, fetchTargetBranch);
  }
  const hasAncestor = runGit(subDir, ["cat-file", "-e", `${ancestorSha}^{commit}`], {
    allowNonZero: true,
    offline: true,
  });
  if (hasAncestor.status !== 0) return false;
  const res = runGit(subDir, ["merge-base", "--is-ancestor", ancestorSha, descendantRef], {
    allowNonZero: true,
    offline: true,
  });
  return res.status === 0;
}

/**
 * Lazily creates a submodule's upstream `change/<parent>` or `topic/<id>` remote branch
 * anchored at the gitlink SHA pinned in the superproject's `origin/<targetBranch>`.
 */
export function ensureSubmoduleRemoteTargetBranch(
  repoRoot: string,
  subDir: string,
  subPath: string,
  targetBranch: string,
): { created: boolean; baseSha: string } {
  if (!targetBranch.startsWith("change/") && !targetBranch.startsWith("topic/")) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `仅允许为 \`change/*\` 或 \`topic/*\` 上游分支懒建子仓远端分支（收到 \`${targetBranch}\`）。`,
    });
  }
  if (!isSubmoduleInitialized(subDir)) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `子模块 \`${subPath}\` 尚未在当前工作区初始化，请先运行 \`cli change handoff\`。`,
    });
  }

  const existing = getRemoteBranchSha(subDir, targetBranch);
  if (existing) {
    fetchBranch(subDir, targetBranch);
    return { created: false, baseSha: existing };
  }

  const mainFetch = fetchBranch(repoRoot, targetBranch);
  if (mainFetch.status !== 0) {
    throw new SpecTrailError({
      code: "NOT_FOUND",
      message: `无法拉取主仓目标分支 \`origin/${targetBranch}\`：${mainFetch.stderr.trim()}`,
    });
  }
  const baseSha = getGitlinkShaAtRef(repoRoot, `origin/${targetBranch}`, subPath, true);
  if (!baseSha) {
    throw new SpecTrailError({
      code: "NOT_FOUND",
      message: `主仓 \`origin/${targetBranch}\` 中未找到子模块 \`${subPath}\` 的 gitlink 记录。`,
    });
  }
  const localCommit = runGit(subDir, ["cat-file", "-e", `${baseSha}^{commit}`], {
    allowNonZero: true,
    offline: true,
  });
  if (localCommit.status !== 0) {
    // Ensure objects from remote default refs are available locally if pinned SHA is not yet present.
    runGit(subDir, ["fetch", "--no-recurse-submodules", "origin"], { allowNonZero: true });
    const recheck = runGit(subDir, ["cat-file", "-e", `${baseSha}^{commit}`], {
      allowNonZero: true,
      offline: true,
    });
    if (recheck.status !== 0) {
      throw new SpecTrailError({
        code: "NOT_FOUND",
        message: `子模块 \`${subPath}\` 本地缺少基线提交 ${baseSha.slice(0, 8)}，无法创建 \`origin/${targetBranch}\`。`,
      });
    }
  }
  createRemoteBranchAtomic(subDir, baseSha, targetBranch);
  return { created: true, baseSha };
}

/** Reads `submodule.<name>.path` entries from `.gitmodules` to locate `<primary>/.git/modules/<name>`. */
export function resolvePrimarySubmoduleGitDir(primaryRoot: string, sub: GitmoduleEntry): string | null {
  const direct = join(primaryRoot, ".git", "modules", sub.name);
  if (existsSync(direct)) return direct;
  const subDir = join(primaryRoot, sub.path);
  if (!isSubmoduleInitialized(subDir)) return null;
  const res = runGit(subDir, ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    allowNonZero: true,
    offline: true,
  });
  if (res.status !== 0) return null;
  const candidate = res.stdout.trim();
  return candidate && existsSync(candidate) ? candidate : null;
}

export function getSubmoduleGitDirIfExists(repoRoot: string, subPath: string): string | null {
  const subDir = join(repoRoot, subPath);
  return isSubmoduleInitialized(subDir) ? subDir : null;
}

export function getMainBranchRefShaOffline(repoRoot: string, ref: string): string | null {
  return getLocalRefSha(repoRoot, ref, true);
}

/** Helper to read and validate `git status --porcelain=v1 -z` excluding unstaged entries of ignored submodules. */
export function findBlockingDirtyEntry(
  dir: string,
  ignoredSubmodules?: ReadonlySet<string>,
): string | null {
  const res = runGit(dir, ["status", "--porcelain=v1", "-z", "-uall", "--ignore-submodules=none"]);
  if (!res.stdout) return null;
  const tokens = res.stdout.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    const status = token.slice(0, 2);
    const filePath = token.slice(3);
    const isRenameOrCopy = status[0] === "R" || status[0] === "C" || status[1] === "R" || status[1] === "C";
    const sourcePath = isRenameOrCopy ? tokens[++i] : undefined;
    const indexStatus = status[0] ?? " ";
    if (
      ignoredSubmodules &&
      ignoredSubmodules.size > 0 &&
      indexStatus === " " &&
      !isRenameOrCopy &&
      isPathIgnoredSubmodule(filePath, ignoredSubmodules)
    ) {
      continue;
    }
    return filePath || sourcePath || token;
  }
  return null;
}

/** Collects all registered PR URLs (current + previous) from a ChangeState. */
export function collectChangeAllPrUrls(change: {
  pr?: string;
  previousPrs?: string[];
  submodulePrs?: Record<string, { pr: string; previousPrs?: string[] }>;
}): string[] {
  const urls: string[] = [];
  if (change.pr) urls.push(change.pr);
  if (change.previousPrs) urls.push(...change.previousPrs);
  if (change.submodulePrs) {
    for (const sub of Object.values(change.submodulePrs)) {
      if (sub.pr) urls.push(sub.pr);
      if (sub.previousPrs) urls.push(...sub.previousPrs);
    }
  }
  return [...new Set(urls.filter(Boolean))];
}

/** Collects the `path -> current pr URL` map for lock-guarded archive merge comparison. */
export function extractSubmodulePrUrlMap(
  submodulePrs: Record<string, { pr: string; previousPrs?: string[] }> | undefined,
): Record<string, string> | undefined {
  if (!submodulePrs) return undefined;
  const keys = Object.keys(submodulePrs);
  if (keys.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const k of keys.sort((a, b) => a.localeCompare(b))) {
    out[k] = submodulePrs[k]!.pr;
  }
  return out;
}

/** Reads `origin/branch` gitlink check helper for tests and callers. */
export function getSubmoduleHeadSha(subDir: string): string | null {
  return getLocalRefSha(subDir, "HEAD", true);
}

/** Helper to read raw `.gitmodules` file content if needed. */
export function hasGitmodulesFile(repoRoot: string): boolean {
  return existsSync(join(repoRoot, ".gitmodules")) && readFileSync(join(repoRoot, ".gitmodules"), "utf8").trim().length > 0;
}
