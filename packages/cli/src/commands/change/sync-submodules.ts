import { join } from "node:path";
import {
  SpecTrailError,
  assertStoreHealthy,
  fetchBranch,
  findBlockingDirtyEntry,
  getGitlinkShaAtRef,
  getIgnoredSubmodulePaths,
  getManagedSubmodules,
  isCommitReachableInSubmodule,
  isSubmoduleInitialized,
  isSubmoduleWorkflowEnabled,
  loadStore,
  resolveChangeTargetBranch,
  resolveSubmoduleTargetBranch,
  runGit,
} from "@open-folio/core";
import { assertNoExtraPositionals, getBoolFlag, getStringFlag, parseFlags } from "../../args.js";
import { makeActiveScope, withSyncedWorkspace, type CliRuntime, type CommandOutput } from "../../context.js";
import { resolveChangeId } from "./shared.js";

export async function changeSyncSubmodules(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    push: { type: "boolean" },
  });
  assertNoExtraPositionals(parsed, 0);

  const shouldPush = getBoolFlag(parsed, "push");
  const explicitId = getStringFlag(parsed, "id");
  const targetScopes = explicitId ? [makeActiveScope("change", explicitId)] : [];

  const syncResult = await withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const id = resolveChangeId(explicitId, ctx.branch);
    if (!isSubmoduleWorkflowEnabled(ctx.workflow)) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: "当前仓库未启用子模块协同（`.spectrail/workflow.json` 中 `submodules.enabled` 不为 `true`）。",
      });
    }

    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const matches = store.archivedChanges.filter((c) => c.id === id && c.state.status === "archived");
    if (matches.length === 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `未找到处于 \`archived\`（待合入）状态的 Change \`${id}\`（\`sync-submodules\` 仅用于归档后同步已合入子仓 PR 的 gitlink）。`,
      });
    }
    if (matches.length > 1) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `存在多条待合入归档记录（${matches.map((m) => m.dirName).join("、")}），无法自动同步。`,
      });
    }

    const rec = matches[0]!;
    if (ctx.branch !== rec.state.branch) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `请在 \`${rec.state.branch}\` 工作区运行 \`cli change sync-submodules\`（当前分支为 \`${ctx.branch ?? "(detached)"}\`）。`,
      });
    }

    const subEntries = Object.entries(rec.state.submodulePrs ?? {}).sort(([a], [b]) => a.localeCompare(b));
    if (subEntries.length === 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 未登记任何子模块 PR（\`submodulePrs\` 为空）。`,
      });
    }
    const prUrl = rec.state.pr;
    if (!prUrl) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 缺少主仓 PR 链接。`,
      });
    }

    const ignored = getIgnoredSubmodulePaths(ctx.workflow);
    const dirtyPath = findBlockingDirtyEntry(ctx.repoRoot, ignored);
    if (dirtyPath) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `主仓工作区存在未提交改动（\`${dirtyPath}\`），请先清理后再运行 \`cli change sync-submodules\`。`,
      });
    }

    const mainPrState = await runtime.platform.getPrState(prUrl, { cwd: ctx.repoRoot });
    if (mainPrState.state !== "OPEN") {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `主仓 PR（${prUrl}）当前状态为 ${mainPrState.state}，仅 \`OPEN\` 状态允许同步子模块 gitlink。`,
      });
    }

    const managedByPath = new Map(getManagedSubmodules(ctx.repoRoot, ctx.workflow).map((s) => [s.path, s]));
    const mainTargetBranch = resolveChangeTargetBranch(rec.state, store, ctx.workflow);
    const mainFetch = fetchBranch(ctx.repoRoot, mainTargetBranch);
    if (mainFetch.status !== 0) {
      throw new SpecTrailError({
        code: "GIT_ERROR",
        message: `无法拉取主仓目标分支 \`origin/${mainTargetBranch}\`：${mainFetch.stderr.trim()}`,
      });
    }

    // Step 1: Validate every registered submodule is initialized, its PR is MERGED with mergeCommit, and no regression.
    const updates: Array<{ path: string; subDir: string; mergeCommit: string; prevGitlink: string | null }> = [];
    for (const [subPath, subState] of subEntries) {
      const subEntry = managedByPath.get(subPath);
      if (!subEntry) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `已登记的子模块 \`${subPath}\` 不在当前受管子模块列表中。`,
        });
      }
      const subDir = join(ctx.repoRoot, subPath);
      if (!isSubmoduleInitialized(subDir)) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `子模块 \`${subPath}\` 尚未在当前工作区初始化，请先运行 \`cli change handoff --id ${id}\`。`,
          nextCommand: `cli change handoff --id ${id}`,
        });
      }
      const subDirty = findBlockingDirtyEntry(subDir);
      if (subDirty) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `子模块 \`${subPath}\` 存在未提交改动（\`${subDirty}\`），请先清理后再同步。`,
        });
      }

      const subPrState = await runtime.platform.getPrState(subState.pr, { cwd: ctx.repoRoot, repoCwd: subDir });
      if (subPrState.state !== "MERGED") {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `子模块 \`${subPath}\` 的 PR（${subState.pr}）尚未合入（当前 ${subPrState.state}），请全部合入后再同步。`,
        });
      }
      if (!subPrState.mergeCommit) {
        throw new SpecTrailError({
          code: "PLATFORM_ERROR",
          message: `子模块 \`${subPath}\` 的 PR（${subState.pr}）已合入，但平台未返回 \`mergeCommit\`。`,
        });
      }

      const subTargetBranch = resolveSubmoduleTargetBranch(subEntry, mainTargetBranch, ctx.workflow);
      const subFetch = fetchBranch(subDir, subTargetBranch);
      if (subFetch.status !== 0) {
        throw new SpecTrailError({
          code: "GIT_ERROR",
          message: `无法拉取子模块 \`${subPath}\` 的目标分支 \`origin/${subTargetBranch}\`：${subFetch.stderr.trim()}`,
        });
      }
      if (!isCommitReachableInSubmodule(subDir, subPrState.mergeCommit, `origin/${subTargetBranch}`)) {
        throw new SpecTrailError({
          code: "GATE_FAILED",
          message: `子模块 \`${subPath}\` PR 的 mergeCommit（${subPrState.mergeCommit.slice(0, 8)}）在远端 \`origin/${subTargetBranch}\` 上不可达，请确认子仓已合入目标分支。`,
        });
      }

      const headGitlink = getGitlinkShaAtRef(ctx.repoRoot, "HEAD", subPath, true);
      if (
        headGitlink &&
        (headGitlink === subPrState.mergeCommit ||
          isCommitReachableInSubmodule(subDir, subPrState.mergeCommit, headGitlink))
      ) {
        continue;
      }

      const baseGitlink = getGitlinkShaAtRef(ctx.repoRoot, `origin/${mainTargetBranch}`, subPath, true);
      if (baseGitlink && baseGitlink !== subPrState.mergeCommit) {
        const isDescendant = isCommitReachableInSubmodule(subDir, baseGitlink, subPrState.mergeCommit);
        if (!isDescendant) {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `防回退拦截：子模块 \`${subPath}\` 在 \`origin/${mainTargetBranch}\` 的 gitlink（${baseGitlink.slice(0, 8)}）不是 PR mergeCommit（${subPrState.mergeCommit.slice(0, 8)}）的祖先，请先在主仓回合 \`origin/${mainTargetBranch}\`。`,
          });
        }
      }

      updates.push({
        path: subPath,
        subDir,
        mergeCommit: subPrState.mergeCommit,
        prevGitlink: headGitlink,
      });
    }

    if (updates.length === 0) {
      return {
        committed: false as const,
        id,
        prUrl,
        branch: rec.state.branch,
        repoRoot: ctx.repoRoot,
        updates,
        commitMessage: "",
      };
    }

    // Step 2: Update submodule checkouts and gitlink index entries ONLY.
    for (const u of updates) {
      runGit(u.subDir, ["checkout", "--detach", u.mergeCommit]);
      runGit(ctx.repoRoot, ["update-index", "--cacheinfo", `160000,${u.mergeCommit},${u.path}`]);
    }

    const changedPaths = updates.map((u) => u.path);
    const commitMessage = `chore(submodules): sync merged gitlinks for ${id}`;
    runGit(ctx.repoRoot, ["commit", "--only", "-m", commitMessage, "--", ...changedPaths]);

    return {
      committed: true as const,
      id,
      prUrl,
      branch: rec.state.branch,
      repoRoot: ctx.repoRoot,
      updates,
      commitMessage,
    };
  });

  if (!syncResult.committed) {
    return {
      text: `Change \`${syncResult.id}\` 的全部子模块 gitlink 已与对应 PR mergeCommit 对齐（无需提交）`,
      json: { id: syncResult.id, updated: [], committed: false, pushed: false },
    };
  }

  // Push AFTER releasing the `.spectrail/docs` lock so the repo's pre-push hook can acquire it cleanly!
  let pushed = false;
  if (shouldPush) {
    const pushRes = runGit(syncResult.repoRoot, ["push", "origin", `HEAD:refs/heads/${syncResult.branch}`], {
      allowNonZero: true,
    });
    if (pushRes.status === 0) {
      pushed = true;
    } else {
      const pushError = pushRes.stderr.trim() || pushRes.stdout.trim();
      const changedPaths = syncResult.updates.map((u) => u.path);
      throw new SpecTrailError({
        code: "GIT_ERROR",
        exitCode: 2,
        retryable: true,
        completedSteps: [`committed ${syncResult.commitMessage} (${changedPaths.join(", ")})`],
        nextCommand: "git push",
        message: `已在本地提交子模块 gitlink 同步（${syncResult.commitMessage}），但推送 \`origin/${syncResult.branch}\` 失败：${pushError}。请手动执行 \`git push\`。`,
      });
    }
  }

  const lines = [
    `已同步 Change \`${syncResult.id}\` 的子模块 gitlink（提交：\`${syncResult.commitMessage}\`）`,
    ...syncResult.updates.map(
      (u) => `- \`${u.path}\`：${u.prevGitlink?.slice(0, 8) ?? "(new)"} -> ${u.mergeCommit.slice(0, 8)}`,
    ),
  ];
  if (shouldPush) {
    lines.push(`- 推送：已推送至 \`origin/${syncResult.branch}\``);
  } else {
    lines.push(`- 下一步：确认后执行 \`git push\`，然后合入主仓 PR（${syncResult.prUrl}）`);
  }

  return {
    text: lines.join("\n"),
    json: {
      id: syncResult.id,
      updated: syncResult.updates.map((u) => ({
        path: u.path,
        from: u.prevGitlink,
        to: u.mergeCommit,
      })),
      committed: true,
      commitMessage: syncResult.commitMessage,
      pushed,
    },
  };
}
