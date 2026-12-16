import { existsSync } from "node:fs";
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
import { expandScopesWithAncestors, scopeMatchesPath, type DocScope } from "./scope.ts";
import { DOCS_REL_DIR, loadStore } from "./store.ts";
import type { DocRepoState } from "./types.ts";

/** Verifies `.spectrail/docs` is on the configured branch, matches configured remote, and has no active git op. */
export function assertDocCheckoutHealthy(
  docDir: string,
  expectedBranch: string,
  expectedRepository?: string,
): void {
  const activeOp = hasGitOperationInProgress(docDir);
  if (activeOp) {
    throw new SpecTrailError({
      code: "DOC_CONFLICT",
      message: `文档仓 \`${DOCS_REL_DIR}\` 正处于未完成的 Git ${activeOp} 操作中，请先在 \`${DOCS_REL_DIR}\` 处理完毕后再继续。`,
    });
  }
  const currentBranch = getCurrentBranch(docDir);
  if (currentBranch !== expectedBranch) {
    throw new SpecTrailError({
      code: "DOC_CONFLICT",
      message: `文档仓 \`${DOCS_REL_DIR}\` 当前位于 \`${currentBranch ?? "(detached HEAD)"}\`，与配置分支 \`${expectedBranch}\` 不一致，请先切回 \`${expectedBranch}\`。`,
    });
  }
  if (expectedRepository) {
    const actualUrl = runGit(docDir, ["remote", "get-url", "origin"], { allowNonZero: true }).stdout.trim();
    if (actualUrl && actualUrl !== expectedRepository) {
      throw new SpecTrailError({
        code: "DOC_CONFLICT",
        message: `文档仓 \`${DOCS_REL_DIR}\` 的 origin 远端（${actualUrl}）与 workflow.json 配置（${expectedRepository}）不一致，请先运行 \`cli init\` 对齐。`,
        nextCommand: "cli init",
      });
    }
  }
}

export interface SyncDocOptions {
  docDir: string;
  docBranch: string;
  docRepository?: string;
  targetScopes?: DocScope[];
  readOnly: boolean;
  allowDivergedForRebase?: boolean;
}

export interface SyncDocResult {
  state: DocRepoState;
  dirtyFiles: number;
  ahead: number;
  behind: number;
  fastForwarded: boolean;
  remoteUpdatedTrailFiles: string[];
  conflictFiles?: string[];
  remoteChangedFiles?: string[];
  localDirtyFiles?: string[];
  offlineError?: string;
}

function computeDocState(dirtyFiles: number, ahead: number, behind: number): DocRepoState {
  if (behind > 0) return "diverged";
  if (dirtyFiles > 0 && ahead > 0) return "dirty+unpushed";
  if (dirtyFiles > 0) return "dirty";
  if (ahead > 0) return "unpushed";
  return "synced";
}

function formatDivergedMessage(
  ahead: number,
  behind: number,
  remoteChangedFiles: string[],
  localDirtyFiles: string[],
): string {
  const parts: string[] = [];
  if (ahead > 0) parts.push(`本地领先 ${ahead} 个提交`);
  if (behind > 0) parts.push(`远端领先 ${behind} 个提交`);
  if (localDirtyFiles.length > 0) parts.push("本地未提交改动与远端存在潜在冲突");
  const lines = [`文档仓 \`.spectrail/docs\` 无法快进同步（${parts.join("，")}）：`];
  if (remoteChangedFiles.length > 0) {
    lines.push(`  - 远端涉及文件：${remoteChangedFiles.slice(0, 10).join(", ")}`);
  }
  if (localDirtyFiles.length > 0) {
    lines.push(`  - 本地未提交文件：${localDirtyFiles.slice(0, 10).join(", ")}`);
  }
  lines.push("请先在 `.spectrail/docs` 处理同步与冲突后再继续执行。");
  return lines.join("\n");
}

/** Global pre-command doc-repo auto-sync under per-checkout lock. */
export async function syncDocRepo(options: SyncDocOptions): Promise<SyncDocResult> {
  const { docDir, docBranch, docRepository, readOnly, allowDivergedForRebase = false } = options;
  if (!existsSync(docDir) || !existsSync(join(docDir, ".git"))) {
    if (readOnly) {
      return {
        state: "missing",
        dirtyFiles: 0,
        ahead: 0,
        behind: 0,
        fastForwarded: false,
        remoteUpdatedTrailFiles: [],
      };
    }
    throw new SpecTrailError({
      code: "DOC_MISSING",
      message: "文档仓 `.spectrail/docs` 尚未初始化，请先运行 `cli init`。",
      nextCommand: "cli init",
    });
  }

  return withDocLock(docDir, () => {
    const localDirtyFiles = getDirtyEntries(docDir).map((e) => e.path);

    try {
      assertDocCheckoutHealthy(docDir, docBranch, docRepository);
    } catch (err: unknown) {
      if (readOnly) {
        return {
          state: "diverged",
          dirtyFiles: localDirtyFiles.length,
          ahead: 0,
          behind: 0,
          fastForwarded: false,
          remoteUpdatedTrailFiles: [],
          localDirtyFiles,
          offlineError: (err as Error).message,
        };
      }
      throw err;
    }

    const fetchRes = runGit(docDir, ["fetch", "origin", `refs/heads/${docBranch}:refs/remotes/origin/${docBranch}`], {
      allowNonZero: true,
      timeoutMs: 20_000,
    });

    if (fetchRes.status !== 0) {
      const code = classifyGitError(fetchRes.stderr);
      const errMsg = fetchRes.stderr.trim() || "无法连接远端文档仓";
      if (readOnly) {
        return {
          state: "unknown",
          dirtyFiles: localDirtyFiles.length,
          ahead: 0,
          behind: 0,
          fastForwarded: false,
          remoteUpdatedTrailFiles: [],
          localDirtyFiles,
          offlineError: errMsg,
        };
      }
      throw new SpecTrailError({
        code,
        retryable: code === "NETWORK_ERROR",
        message: `无法同步远端文档仓（${code === "AUTH_ERROR" ? "认证失败" : "网络/远端异常"}）：${errMsg}`,
      });
    }

    const remoteRef = `refs/remotes/origin/${docBranch}`;
    const hasRemote = runGit(docDir, ["rev-parse", "--verify", "--quiet", `${remoteRef}^{commit}`], {
      allowNonZero: true,
    }).status === 0;
    const hasHead = runGit(docDir, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
      allowNonZero: true,
    }).status === 0;

    if (!hasRemote || !hasHead) {
      if (!readOnly) {
        throw new SpecTrailError({
          code: "DOC_CONFLICT",
          message: `文档仓缺少本地 HEAD 或远端跟踪分支 \`origin/${docBranch}\`，请先运行 \`cli init\` 确认远端分支已初始化。`,
          nextCommand: "cli init",
        });
      }
      return {
        state: "unknown",
        dirtyFiles: localDirtyFiles.length,
        ahead: 0,
        behind: 0,
        fastForwarded: false,
        remoteUpdatedTrailFiles: [],
        localDirtyFiles,
      };
    }

    const { ahead, behind } = getAheadBehind(docDir, "HEAD", remoteRef, true);
    if (behind === 0) {
      return {
        state: computeDocState(localDirtyFiles.length, ahead, 0),
        dirtyFiles: localDirtyFiles.length,
        ahead,
        behind: 0,
        fastForwarded: false,
        remoteUpdatedTrailFiles: [],
        localDirtyFiles,
      };
    }

    const remoteChangedFiles = getDiffNameOnly(docDir, `HEAD..${remoteRef}`);
    const divergedResult = (conflictFiles?: string[]): SyncDocResult => ({
      state: "diverged",
      dirtyFiles: localDirtyFiles.length,
      ahead,
      behind,
      fastForwarded: false,
      remoteUpdatedTrailFiles: [],
      conflictFiles,
      remoteChangedFiles,
      localDirtyFiles,
    });

    if (ahead > 0) {
      if (readOnly || allowDivergedForRebase) return divergedResult();
      throw new SpecTrailError({
        code: "DOC_CONFLICT",
        message: formatDivergedMessage(ahead, behind, remoteChangedFiles, localDirtyFiles),
        nextCommand: localDirtyFiles.length === 0 ? "cli doc publish" : undefined,
      });
    }

    const dirtySet = new Set(localDirtyFiles);
    const overlapping = remoteChangedFiles.filter((f) => dirtySet.has(f));
    if (overlapping.length > 0) {
      if (readOnly) return divergedResult(overlapping);
      throw new SpecTrailError({
        code: "DOC_CONFLICT",
        message: formatDivergedMessage(0, behind, remoteChangedFiles, localDirtyFiles),
      });
    }

    const ffRes = runGit(docDir, ["merge", "--ff-only", remoteRef], { allowNonZero: true });
    if (ffRes.status !== 0) {
      if (readOnly) return divergedResult();
      throw new SpecTrailError({
        code: "DOC_CONFLICT",
        message: formatDivergedMessage(0, behind, remoteChangedFiles, localDirtyFiles),
      });
    }

    const store = loadStore(docDir);
    const expandedTargets = expandScopesWithAncestors(store, options.targetScopes ?? []);
    const remoteUpdatedTrailFiles =
      expandedTargets.length === 0
        ? []
        : remoteChangedFiles
            .filter((relFile) => expandedTargets.some((scope) => scopeMatchesPath(scope, relFile, docDir)))
            .map((relFile) => `${DOCS_REL_DIR}/${relFile}`);

    if (remoteUpdatedTrailFiles.length > 0 && !readOnly) {
      throw new SpecTrailError({
        code: "DOC_REMOTE_TRAIL_UPDATED",
        message: [
          "远端文档仓已快进更新，以下属于当前目标项（或其上游）的 Trail 文件在远端有修改，请先查阅核对后再重试：",
          ...remoteUpdatedTrailFiles.map((f) => `  - ${f}`),
        ].join("\n"),
      });
    }

    const postDirty = getDirtyEntries(docDir).length;
    return {
      state: computeDocState(postDirty, 0, 0),
      dirtyFiles: postDirty,
      ahead: 0,
      behind: 0,
      fastForwarded: true,
      remoteUpdatedTrailFiles,
      remoteChangedFiles,
      localDirtyFiles,
    };
  });
}
