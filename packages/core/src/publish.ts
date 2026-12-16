import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SpecTrailError } from "./errors.ts";
import {
  classifyGitError,
  getAheadBehind,
  getCurrentBranch,
  getDiffNameOnly,
  getDirtyEntries,
  hasGitOperationInProgress,
  runGit,
} from "./git.ts";
import { withDocLock } from "./lock.ts";
import { validateChange, validateSpike, validateTopic } from "./schema.ts";
import { assertNoRelatedDirtyScopes, scopeMatchesPath, type DocScope } from "./scope.ts";
import { DOCS_REL_DIR, moveDir, writeJsonClean } from "./store.ts";
import { assertDocCheckoutHealthy } from "./sync.ts";
import type { ChangeState } from "./types.ts";

const MAX_REBASE_RETRIES = 3;

function validateDocJsonFile(docDir: string, relPath: string): string[] {
  const absPath = join(docDir, relPath);
  if (!existsSync(absPath)) return [];
  const isArchive = relPath.startsWith("archive/");
  let validator: ((v: unknown) => string[]) | null = null;
  if (/^(?:archive\/)?topics\/[^/]+\/topic\.json$/.test(relPath)) validator = validateTopic;
  else if (/^(?:archive\/)?changes\/[^/]+\/change\.json$/.test(relPath)) validator = validateChange;
  else if (/^(?:archive\/)?spikes\/[^/]+\/spike\.json$/.test(relPath)) validator = validateSpike;
  if (!validator) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(absPath, "utf8"));
  } catch (err: unknown) {
    return [`${relPath}: JSON 解析失败（${(err as Error).message}）`];
  }
  const issues = validator(parsed);
  if (issues.length === 0) {
    const status = (parsed as { status?: string }).status;
    if (!isArchive && status !== "active") {
      issues.push(`活跃目录中状态必须为 "active"，当前为 "${status ?? ""}"`);
    }
    if (isArchive && status === "active") {
      issues.push('归档目录中状态不能为 "active"');
    }
  }
  return issues.map((e) => `${relPath}: ${e}`);
}

function isNonFfPushFailure(stderr: string, stdout: string): boolean {
  const text = `${stderr}\n${stdout}`.toLowerCase();
  return (
    text.includes("non-fast-forward") ||
    text.includes("fetch first") ||
    text.includes("stale info") ||
    text.includes("cannot lock ref")
  );
}

function rebaseOntoRemote(docDir: string, docBranch: string, allowAutostash: boolean): void {
  const remoteRef = `refs/remotes/origin/${docBranch}`;
  runGit(docDir, ["fetch", "origin", `refs/heads/${docBranch}:refs/remotes/origin/${docBranch}`]);

  if (hasGitOperationInProgress(docDir)) {
    throw new SpecTrailError({
      code: "DOC_CONFLICT",
      message: `文档仓 \`${DOCS_REL_DIR}\` 存在未完成的 Git 操作，无法自动变基，请先手动处理。`,
    });
  }

  const useAutostash = allowAutostash && getDirtyEntries(docDir).length > 0;
  const rebaseRes = runGit(docDir, useAutostash ? ["rebase", "--autostash", remoteRef] : ["rebase", remoteRef], {
    allowNonZero: true,
  });

  if (rebaseRes.status !== 0) {
    const conflicted = runGit(docDir, ["diff", "--name-only", "--diff-filter=U"], { allowNonZero: true })
      .stdout.split("\n")
      .filter(Boolean);
    let abortNote = "已中止变基并恢复现场（`git rebase --abort`）";
    if (hasGitOperationInProgress(docDir) === "rebase") {
      const abortRes = runGit(docDir, ["rebase", "--abort"], { allowNonZero: true });
      if (abortRes.status !== 0) {
        abortNote = `自动中止变基失败（${abortRes.stderr.trim()}），请手动在 \`${DOCS_REL_DIR}\` 执行 \`git rebase --abort\``;
      }
    }
    throw new SpecTrailError({
      code: "DOC_CONFLICT",
      message: [
        `并发发布自动变基时发生冲突，${abortNote}：`,
        ...(conflicted.length > 0
          ? conflicted.map((f) => `  - .spectrail/docs/${f}`)
          : ["  - 请检查 `.spectrail/docs` 冲突状态"]),
        "请在 `.spectrail/docs` 解决冲突后重新发布。",
      ].join("\n"),
    });
  }

  const unmergedAfter = runGit(docDir, ["diff", "--name-only", "--diff-filter=U"], { allowNonZero: true })
    .stdout.split("\n")
    .filter(Boolean);
  if (unmergedAfter.length > 0) {
    throw new SpecTrailError({
      code: "DOC_CONFLICT",
      message: [
        "自动变基恢复本地未提交改动时发生冲突，已停止推送：",
        ...unmergedAfter.map((f) => `  - .spectrail/docs/${f}`),
      ].join("\n"),
    });
  }

  const touched = getDiffNameOnly(docDir, `${remoteRef}..HEAD`);
  const schemaErrors: string[] = [];
  for (const relPath of touched) {
    schemaErrors.push(...validateDocJsonFile(docDir, relPath));
  }
  if (schemaErrors.length > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `自动变基后 JSON Schema 校验失败：\n${schemaErrors.map((e) => `  - ${e}`).join("\n")}`,
    });
  }
}

export interface PublishDocOptions {
  docDir: string;
  docBranch: string;
  docRepository?: string;
  scopes: DocScope[];
  message?: string;
  /** Exact relative directory prefixes (e.g., `["changes/foo", "archive/changes/2026-12-16-foo"]`) for archive/unarchive. */
  explicitPathPrefixes?: string[];
}

export interface PublishDocResult {
  scopes: string[];
  committed: boolean;
  pushed: boolean;
  commitSha: string;
  fileCount: number;
  branch: string;
  rebasedRetries: number;
}

export async function publishDocScopes(options: PublishDocOptions): Promise<PublishDocResult> {
  const { docDir, docBranch, docRepository, scopes, message, explicitPathPrefixes } = options;

  return withDocLock(docDir, () => {
    assertDocCheckoutHealthy(docDir, docBranch, docRepository);

    const dirtyPaths = getDirtyEntries(docDir).map((e) => e.path);
    const isMatched = (p: string) =>
      explicitPathPrefixes
        ? explicitPathPrefixes.some((prefix) => p === prefix || p.startsWith(`${prefix}/`))
        : scopes.some((s) => scopeMatchesPath(s, p, docDir));
    const matchedPaths = dirtyPaths.filter(isMatched);

    assertNoRelatedDirtyScopes(docDir, scopes, message, explicitPathPrefixes);

    let committed = false;
    let fileCount = 0;

    if (matchedPaths.length > 0) {
      if (!message || !message.trim()) {
        throw new SpecTrailError({
          code: "INVALID_ARGS",
          message: "文档仓存在未提交改动，请传 `-m <说明>` 提供提交信息。",
        });
      }
      const schemaErrors: string[] = [];
      for (const relPath of matchedPaths) {
        schemaErrors.push(...validateDocJsonFile(docDir, relPath));
      }
      if (schemaErrors.length > 0) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `文档仓 JSON 校验失败，已中止发布：\n${schemaErrors.map((e) => `  - ${e}`).join("\n")}`,
        });
      }

      runGit(docDir, ["add", "-A", "--", ...matchedPaths]);
      runGit(docDir, ["commit", "-m", message.trim(), "--", ...matchedPaths]);
      committed = true;
      fileCount = matchedPaths.length;
    }

    const remoteRef = `refs/remotes/origin/${docBranch}`;
    const hasUnpushed = (): boolean => {
      const hasRemote = runGit(docDir, ["rev-parse", "--verify", "--quiet", `${remoteRef}^{commit}`], {
        allowNonZero: true,
      }).status === 0;
      if (!hasRemote) return true;
      return getAheadBehind(docDir, "HEAD", remoteRef, true).ahead > 0;
    };

    if (!committed && !hasUnpushed()) {
      const sha = runGit(docDir, ["rev-parse", "--short", "HEAD"]).stdout.trim();
      return {
        scopes: scopes.map((s) => s.raw),
        committed: false,
        pushed: false,
        commitSha: sha,
        fileCount: 0,
        branch: docBranch,
        rebasedRetries: 0,
      };
    }

    let rebasedRetries = 0;
    for (let attempt = 0; attempt <= MAX_REBASE_RETRIES; attempt++) {
      const pushRes = runGit(docDir, ["push", "--porcelain", "origin", `HEAD:refs/heads/${docBranch}`], {
        allowNonZero: true,
      });
      if (pushRes.status === 0) {
        runGit(docDir, ["fetch", "origin", `refs/heads/${docBranch}:refs/remotes/origin/${docBranch}`], {
          allowNonZero: true,
        });
        const sha = runGit(docDir, ["rev-parse", "--short", "HEAD"]).stdout.trim();
        return {
          scopes: scopes.map((s) => s.raw),
          committed,
          pushed: true,
          commitSha: sha,
          fileCount,
          branch: docBranch,
          rebasedRetries,
        };
      }

      const isNonFf = isNonFfPushFailure(pushRes.stderr, pushRes.stdout);
      if (!isNonFf || attempt === MAX_REBASE_RETRIES) {
        const code = isNonFf ? "DOC_CONFLICT" : classifyGitError(pushRes.stderr);
        throw new SpecTrailError({
          code,
          retryable: code === "NETWORK_ERROR" || isNonFf,
          message: `推送文档仓失败：${pushRes.stderr.trim() || pushRes.stdout.trim() || "远端拒绝"}`,
        });
      }

      rebaseOntoRemote(docDir, docBranch, true);
      rebasedRetries++;
    }

    throw new SpecTrailError({
      code: "DOC_CONFLICT",
      retryable: true,
      message: "文档仓并发推送重试次数已耗尽，请稍后重试 `cli doc publish`。",
    });
  });
}

export async function autoCommitAndPush(
  docDir: string,
  docBranch: string,
  scopes: DocScope[],
  message: string,
  explicitPathPrefixes?: string[],
  docRepository?: string,
): Promise<PublishDocResult> {
  return publishDocScopes({
    docDir,
    docBranch,
    docRepository,
    scopes,
    message,
    explicitPathPrefixes,
  });
}

/**
 * Transactional Trail move + publish helper shared by `change archive` and `change stage` (unarchive).
 * Checks related dirty scopes BEFORE moving; if publishing fails before commit, restores original JSON & dir.
 */
export async function moveAndPublishTrail<T extends object>(options: {
  docDir: string;
  docBranch: string;
  docRepository?: string;
  scope: DocScope;
  fromRelDir: string;
  toRelDir: string;
  jsonFileName: string;
  originalState: T;
  nextState: T;
  commitMessage: string;
}): Promise<PublishDocResult> {
  const {
    docDir,
    docBranch,
    docRepository,
    scope,
    fromRelDir,
    toRelDir,
    jsonFileName,
    originalState,
    nextState,
    commitMessage,
  } = options;
  const explicitPrefixes = [fromRelDir, toRelDir];
  assertNoRelatedDirtyScopes(docDir, [scope], commitMessage, explicitPrefixes);

  const fromAbs = join(docDir, fromRelDir);
  const toAbs = join(docDir, toRelDir);
  const fromJsonAbs = join(fromAbs, jsonFileName);
  const toJsonAbs = join(toAbs, jsonFileName);

  let moved = false;
  try {
    writeJsonClean(fromJsonAbs, nextState);
    moveDir(fromAbs, toAbs);
    moved = true;
    return await autoCommitAndPush(docDir, docBranch, [scope], commitMessage, explicitPrefixes, docRepository);
  } catch (err: unknown) {
    const isStillDirty = getDirtyEntries(docDir).some(
      (e) => e.path.startsWith(`${fromRelDir}/`) || e.path.startsWith(`${toRelDir}/`),
    );
    if (moved && isStillDirty && existsSync(toAbs) && !existsSync(fromAbs)) {
      try {
        writeJsonClean(toJsonAbs, originalState);
        moveDir(toAbs, fromAbs);
      } catch {
        // preserve original error
      }
    }
    throw err;
  }
}

export interface SingleArchiveMergeResult {
  outcome: "merged" | "skipped_dirty" | "skipped_diverged" | "skipped_changed" | "local_only" | "failed";
  warning?: string;
}

/**
 * Used by `cli status` to synchronously flip a single archived Change to `status: "merged"`.
 * Re-reads the file under lock to prevent clobbering concurrent edits, and never runs `--autostash` on dirty trees.
 */
export async function commitAndPushSingleArchiveMerge(
  docDir: string,
  docBranch: string,
  relJsonPath: string,
  expectedId: string,
  expectedPr: string,
  commitMessage: string,
): Promise<SingleArchiveMergeResult> {
  try {
    return await withDocLock(docDir, () => {
      if (hasGitOperationInProgress(docDir) || getCurrentBranch(docDir) !== docBranch) {
        return { outcome: "skipped_diverged", warning: `文档仓状态异常，暂不自动推送 ${expectedId} 的 merged 状态。` };
      }

      if (getDirtyEntries(docDir).some((e) => e.path === relJsonPath)) {
        return { outcome: "skipped_dirty", warning: `跳过自动标记 ${expectedId} 为 merged（该归档文件本地有未提交改动）。` };
      }

      const remoteRef = `refs/remotes/origin/${docBranch}`;
      if (
        runGit(docDir, ["rev-parse", "--verify", "--quiet", `${remoteRef}^{commit}`], { allowNonZero: true }).status !==
        0
      ) {
        return { outcome: "skipped_diverged", warning: `文档仓缺少远端跟踪分支，暂不自动推送 ${expectedId} 的 merged 状态。` };
      }

      const { ahead, behind } = getAheadBehind(docDir, "HEAD", remoteRef, true);
      if (ahead > 0 || behind > 0) {
        return { outcome: "skipped_diverged", warning: `文档仓尚未同步，暂不自动推送 ${expectedId} 的 merged 状态。` };
      }

      const absJsonPath = join(docDir, relJsonPath);
      if (!existsSync(absJsonPath)) return { outcome: "skipped_changed" };

      let freshState: ChangeState;
      try {
        freshState = JSON.parse(readFileSync(absJsonPath, "utf8")) as ChangeState;
      } catch {
        return { outcome: "failed", warning: `归档文件 ${relJsonPath} JSON 损坏，无法自动标记 merged。` };
      }
      if (freshState.id !== expectedId || freshState.status !== "archived" || freshState.pr !== expectedPr) {
        return { outcome: "skipped_changed" };
      }

      writeJsonClean(absJsonPath, { ...freshState, status: "merged" as const });
      const commitRes = runGit(docDir, ["commit", "--only", "-m", commitMessage, "--", relJsonPath], {
        allowNonZero: true,
      });
      if (commitRes.status !== 0) {
        writeJsonClean(absJsonPath, freshState);
        return { outcome: "failed", warning: `自动提交 ${expectedId} 的 merged 状态失败：${commitRes.stderr.trim()}` };
      }

      for (let attempt = 0; attempt <= 2; attempt++) {
        const pushRes = runGit(docDir, ["push", "--porcelain", "origin", `HEAD:refs/heads/${docBranch}`], {
          allowNonZero: true,
        });
        if (pushRes.status === 0) {
          runGit(docDir, ["fetch", "origin", `refs/heads/${docBranch}:refs/remotes/origin/${docBranch}`], {
            allowNonZero: true,
          });
          return { outcome: "merged" };
        }
        const isNonFf = isNonFfPushFailure(pushRes.stderr, pushRes.stdout);
        if (!isNonFf || attempt === 2 || getDirtyEntries(docDir).length > 0) {
          return {
            outcome: "local_only",
            warning: `已将 ${expectedId} 标记为 merged（本地提交），但推送远端失败：${pushRes.stderr.trim() || pushRes.stdout.trim()}`,
          };
        }
        const fRes = runGit(docDir, ["fetch", "origin", `refs/heads/${docBranch}:refs/remotes/origin/${docBranch}`], {
          allowNonZero: true,
        });
        if (fRes.status !== 0) {
          return { outcome: "local_only", warning: `已将 ${expectedId} 标记为 merged（本地提交），但拉取远端重试失败：${fRes.stderr.trim()}` };
        }
        const rbRes = runGit(docDir, ["rebase", remoteRef], { allowNonZero: true });
        if (rbRes.status !== 0) {
          if (hasGitOperationInProgress(docDir) === "rebase") {
            runGit(docDir, ["rebase", "--abort"], { allowNonZero: true });
          }
          return { outcome: "local_only", warning: `自动变基推送 ${expectedId} 的 merged 状态冲突，请稍后手动处理或运行 \`cli doc publish\`。` };
        }
      }
      return { outcome: "local_only", warning: `已将 ${expectedId} 标记为 merged（本地提交），但推送远端失败。` };
    });
  } catch (err: unknown) {
    return { outcome: "failed", warning: `自动更新 ${expectedId} 为 merged 失败：${(err as Error).message}` };
  }
}
