import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DOCS_REL_DIR,
  SpecTrailError,
  assertDocCheckoutHealthy,
  docPathToScope,
  getAheadBehind,
  getCurrentBranch,
  getDirtyEntries,
  getGitCommonDir,
  getRepoRoot,
  listWorktrees,
  requireWorkflowConfig,
  runGit,
  syncDocRepo,
  withDocLock,
  type DocScope,
  type EntityKind,
  type PlatformRegistry,
  type SyncDocResult,
  type WorkflowConfig,
} from "@open-folio/core";

export interface CliRuntime {
  cwd: string;
  platform: PlatformRegistry;
  stdin?: string;
}

export interface CommandOutput {
  text: string;
  json: unknown;
  exitCode?: 0 | 1 | 2;
}

declare const __SPECTRAIL_VERSION__: string | undefined;

export function getCliVersion(): string {
  if (typeof __SPECTRAIL_VERSION__ === "string" && __SPECTRAIL_VERSION__) {
    return __SPECTRAIL_VERSION__;
  }
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [
    join(here, "version.json"),
    join(here, "..", "..", "..", "..", "skill", "version.json"),
  ]) {
    if (existsSync(candidate)) {
      try {
        const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { version?: string };
        if (parsed.version) return parsed.version;
      } catch {
        // ignore
      }
    }
  }
  return "0.1.0";
}

export function inferBranchEntity(branch: string | null): { kind: EntityKind; id: string } | null {
  if (!branch) return null;
  if (branch.startsWith("change/")) return { kind: "change", id: branch.slice("change/".length) };
  if (branch.startsWith("topic/")) return { kind: "topic", id: branch.slice("topic/".length) };
  if (branch.startsWith("spike/")) return { kind: "spike", id: branch.slice("spike/".length) };
  return null;
}

export function inferBranchScope(branch: string | null): DocScope | null {
  const ent = inferBranchEntity(branch);
  if (!ent) return null;
  return { kind: ent.kind, target: ent.id, id: ent.id, explicitArchive: false, raw: `${ent.kind}/${ent.id}` };
}

export function makeActiveScope(kind: EntityKind, id: string): DocScope {
  return { kind, target: id, id, explicitArchive: false, raw: `${kind}/${id}` };
}

export function resolvePrimaryWorktreeRoot(repoRoot: string): string {
  const wts = listWorktrees(repoRoot);
  return wts[0]?.path ?? repoRoot;
}

export function getWorktreePath(repoRoot: string, dirPrefix: "change" | "spike", id: string): {
  absPath: string;
  relPath: string;
} {
  const primaryRoot = resolvePrimaryWorktreeRoot(repoRoot);
  const projectName = basename(primaryRoot);
  const worktreesDir = join(dirname(primaryRoot), `${projectName}-worktrees`);
  const absPath = join(worktreesDir, `${dirPrefix}-${id}`);
  const relPath = relative(repoRoot, absPath).split("\\").join("/");
  return { absPath, relPath };
}

export interface SyncedWorkspaceContext {
  repoRoot: string;
  docDir: string;
  branch: string | null;
  workflow: WorkflowConfig;
  sync: SyncDocResult;
}

export async function prepareSyncedWorkspace(
  cwd: string,
  options: {
    readOnly: boolean;
    targetScopes?: DocScope[];
    allowDivergedForRebase?: boolean;
  },
): Promise<SyncedWorkspaceContext> {
  const repoRoot = getRepoRoot(cwd);
  const workflow = requireWorkflowConfig(repoRoot);
  const branch = getCurrentBranch(repoRoot);
  const docDir = join(repoRoot, DOCS_REL_DIR);

  const scopes: DocScope[] = [...(options.targetScopes ?? [])];
  const branchScope = inferBranchScope(branch);
  if (branchScope && !scopes.some((s) => s.raw === branchScope.raw)) {
    scopes.push(branchScope);
  }

  const sync = await syncDocRepo({
    docDir,
    docBranch: workflow.documentRepo.branch,
    docRepository: workflow.documentRepo.repository,
    targetScopes: scopes,
    readOnly: options.readOnly,
    allowDivergedForRebase: options.allowDivergedForRebase,
  });

  return { repoRoot, docDir, branch, workflow, sync };
}

/**
 * Runs a full write command under a single re-entrant `.spectrail/docs` checkout lock (P0-4),
 * serializing sync -> loadStore -> validate -> mutate -> write/publish within the same checkout.
 */
export async function withSyncedWorkspace<T>(
  cwd: string,
  options: {
    targetScopes?: DocScope[];
    allowDivergedForRebase?: boolean;
  },
  fn: (ctx: SyncedWorkspaceContext) => Promise<T>,
): Promise<T> {
  const repoRoot = getRepoRoot(cwd);
  const workflow = requireWorkflowConfig(repoRoot);
  const docDir = join(repoRoot, DOCS_REL_DIR);
  if (!existsSync(join(docDir, ".git"))) {
    throw new SpecTrailError({
      code: "DOC_MISSING",
      message: "文档仓 `.spectrail/docs` 尚未初始化，请先运行 `cli init`。",
      nextCommand: "cli init",
    });
  }
  return withDocLock(docDir, async () => {
    const ctx = await prepareSyncedWorkspace(cwd, {
      readOnly: false,
      targetScopes: options.targetScopes,
      allowDivergedForRebase: options.allowDivergedForRebase,
    });
    return fn(ctx);
  });
}

/** Verifies `.spectrail/docs` is healthy, clean, and fully pushed to remote (P0-6 + P1-1). */
export function assertDocRepoCleanAndPushed(
  docDir: string,
  docBranch: string,
  currentBranch: string | null,
  actionLabel: string,
  docRepository?: string,
): void {
  assertDocCheckoutHealthy(docDir, docBranch, docRepository);

  const dirty = getDirtyEntries(docDir);
  const remoteRef = `refs/remotes/origin/${docBranch}`;
  const hasRemote = runGit(docDir, ["rev-parse", "--verify", "--quiet", `${remoteRef}^{commit}`], {
    allowNonZero: true,
  }).status === 0;
  if (!hasRemote) {
    throw new SpecTrailError({
      code: "DOC_CONFLICT",
      message: `${actionLabel}前无法验证文档仓远端跟踪分支 \`origin/${docBranch}\`，请先运行 \`cli init\` 同步文档仓。`,
      nextCommand: "cli init",
    });
  }
  const { ahead, behind } = getAheadBehind(docDir, "HEAD", remoteRef, true);

  if (dirty.length === 0 && ahead === 0 && behind === 0) return;

  const branchScope = inferBranchScope(currentBranch);
  let publishCmd: string;
  if (dirty.length === 0) {
    publishCmd = "cli doc publish";
  } else if (branchScope) {
    publishCmd = 'cli doc publish -m "<说明>"';
  } else {
    const dirtyScopes = [
      ...new Set(dirty.map((d) => docPathToScope(d.path)?.raw).filter((v): v is string => Boolean(v))),
    ];
    publishCmd =
      dirtyScopes.length > 0
        ? `cli doc publish --scope ${dirtyScopes.join(",")} -m "<说明>"`
        : 'cli doc publish --scope <范围> -m "<说明>"';
  }

  const reasons: string[] = [];
  if (dirty.length > 0) reasons.push(`存在 ${dirty.length} 个未提交改动`);
  if (ahead > 0) reasons.push(`存在 ${ahead} 个未推送提交`);
  if (behind > 0) reasons.push(`落后远端 ${behind} 个提交`);

  throw new SpecTrailError({
    code: "DOC_DIRTY",
    message: `${actionLabel}前要求文档仓 \`.spectrail/docs\` 干净且已全部推送远端（当前${reasons.join("、")}），请先发布：\n  ${publishCmd}`,
    nextCommand: publishCmd,
  });
}

/** Clones or fast-forwards `.spectrail/docs` inside `targetWorkspaceRoot`. */
export function cloneOrSyncDocRepo(
  targetWorkspaceRoot: string,
  workflow: WorkflowConfig,
): { status: "cloned" | "updated" | "up-to-date" | "dirty-kept"; headSha: string } {
  const docDir = join(targetWorkspaceRoot, DOCS_REL_DIR);
  const { repository, branch } = workflow.documentRepo;

  if (!existsSync(join(docDir, ".git"))) {
    mkdirSync(dirname(docDir), { recursive: true });
    runGit(targetWorkspaceRoot, ["clone", "--branch", branch, "--single-branch", repository, docDir]);
    const sha = runGit(docDir, ["rev-parse", "--short", "HEAD"], { allowNonZero: true }).stdout.trim() || "empty";
    return { status: "cloned", headSha: sha };
  }

  const currentUrl = runGit(docDir, ["remote", "get-url", "origin"], { allowNonZero: true }).stdout.trim();
  if (currentUrl && currentUrl !== repository) {
    runGit(docDir, ["remote", "set-url", "origin", repository]);
  }

  runGit(docDir, ["fetch", "origin", `refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  const dirty = getDirtyEntries(docDir);
  if (dirty.length > 0) {
    const sha = runGit(docDir, ["rev-parse", "--short", "HEAD"], { allowNonZero: true }).stdout.trim() || "empty";
    return { status: "dirty-kept", headSha: sha };
  }

  const beforeSha = runGit(docDir, ["rev-parse", "HEAD"], { allowNonZero: true }).stdout.trim();
  const ffRes = runGit(docDir, ["merge", "--ff-only", `refs/remotes/origin/${branch}`], { allowNonZero: true });
  if (ffRes.status !== 0) {
    throw new SpecTrailError({
      code: "DOC_CONFLICT",
      message: "文档仓 `.spectrail/docs` 无法快进同步，请手动处理后再重试 `cli init`。",
    });
  }
  const afterSha = runGit(docDir, ["rev-parse", "HEAD"], { allowNonZero: true }).stdout.trim();
  const shortSha = runGit(docDir, ["rev-parse", "--short", "HEAD"], { allowNonZero: true }).stdout.trim();
  return { status: beforeSha === afterSha ? "up-to-date" : "updated", headSha: shortSha };
}

const HOOK_MARKER = "# SpecTrail managed hook";

function buildHookSnippet(hookName: "pre-push" | "pre-commit"): string {
  return [
    HOOK_MARKER,
    `if [ -f "$(git rev-parse --show-toplevel)/.agents/skills/spec-trail/cli.mjs" ]; then`,
    `  node "$(git rev-parse --show-toplevel)/.agents/skills/spec-trail/cli.mjs" hook ${hookName} || exit $?`,
    `fi`,
  ].join("\n");
}

export function installGitHooks(repoRoot: string): { installed: string[]; hooksDir: string } {
  const customHooksPath = runGit(repoRoot, ["config", "--get", "core.hooksPath"], { allowNonZero: true }).stdout.trim();
  const hooksDir = customHooksPath
    ? customHooksPath.startsWith("/")
      ? customHooksPath
      : join(repoRoot, customHooksPath)
    : join(getGitCommonDir(repoRoot), "hooks");

  mkdirSync(hooksDir, { recursive: true });
  const installed: string[] = [];

  for (const hookName of ["pre-push", "pre-commit"] as const) {
    const hookFile = join(hooksDir, hookName);
    const snippet = buildHookSnippet(hookName);
    if (!existsSync(hookFile)) {
      writeFileSync(hookFile, `#!/usr/bin/env sh\n${snippet}\n`, "utf8");
      chmodSync(hookFile, 0o755);
      installed.push(hookName);
      continue;
    }
    const existing = readFileSync(hookFile, "utf8");
    if (!existing.includes(`hook ${hookName}`)) {
      const separator = existing.endsWith("\n") ? "\n" : "\n\n";
      writeFileSync(hookFile, `${existing}${separator}${snippet}\n`, "utf8");
      chmodSync(hookFile, 0o755);
      installed.push(hookName);
    }
  }
  return { installed, hooksDir };
}
