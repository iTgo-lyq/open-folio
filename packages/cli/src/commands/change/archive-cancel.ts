import { join } from "node:path";
import {
  DOCS_REL_DIR,
  SpecTrailError,
  assertDirectChildrenClosed,
  assertStoreHealthy,
  buildArchiveDirName,
  fetchBranch,
  findActiveChange,
  getAheadBehind,
  getDirtyEntries,
  getLocalRefSha,
  loadStore,
  moveAndPublishTrail,
  moveDir,
  pruneEmptyKeys,
  removeDir,
  resolveDependencyStatus,
  updateChangeArrayField,
  writeJsonClean,
  type ChangeState,
  type DocScope,
  type StoredRecord,
} from "@open-folio/core";
import { assertNoExtraPositionals, getStringFlag, parseFlags, requireStringFlag } from "../../args.js";
import { makeActiveScope, withSyncedWorkspace, type CliRuntime, type CommandOutput } from "../../context.js";
import { resolveChangeId } from "./shared.js";

function assertArchiveCodeWorkspaceClean(repoRoot: string, currentBranch: string | null, expectedBranch: string): void {
  if (currentBranch !== expectedBranch) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `请在 \`${expectedBranch}\` 对应工作区执行归档（当前分支为 \`${currentBranch ?? "(detached)"}\`）。`,
    });
  }
  const codeDirty = getDirtyEntries(repoRoot);
  if (codeDirty.length > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `代码工作区存在 ${codeDirty.length} 个未提交改动，请先提交并推送后再归档。`,
    });
  }
  const fCodeRes = fetchBranch(repoRoot, expectedBranch);
  const hasRemoteBranch = fCodeRes.status === 0 && getLocalRefSha(repoRoot, `origin/${expectedBranch}`) !== null;
  if (!hasRemoteBranch) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `代码分支 \`${expectedBranch}\` 尚未推送至远端，请先 \`git push -u origin ${expectedBranch}\` 后再归档。`,
    });
  }
  const { ahead, behind } = getAheadBehind(repoRoot, "HEAD", `origin/${expectedBranch}`, true);
  if (ahead > 0 || behind > 0) {
    throw new SpecTrailError({
      code: "GATE_FAILED",
      message: `代码分支 \`${expectedBranch}\` 未与远端同步（领先 ${ahead} / 落后 ${behind}），请先同步并推送代码后再归档。`,
    });
  }
}

export async function changeArchive(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, { id: { type: "string" } });
  assertNoExtraPositionals(parsed, 0);

  const explicitId = getStringFlag(parsed, "id");
  const targetScopes: DocScope[] = explicitId ? [makeActiveScope("change", explicitId)] : [];

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const id = resolveChangeId(explicitId, ctx.branch);
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const rec = findActiveChange(store, id);
    if (!rec) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到活跃 Change \`${id}\`。` });
    }

    // Gate 1: status === active && stage === accept (P0-2).
    if (rec.state.status !== "active" || rec.state.stage !== "accept") {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 当前为 \`${rec.state.status}/${rec.state.stage}\`，必须处于 \`active/accept\` 阶段方可归档。`,
        nextCommand: rec.state.stage === "execute" ? `cli change stage --id ${id} --to accept` : undefined,
      });
    }

    // Gate 2: Re-verify all direct children are closed (P0-15).
    assertDirectChildrenClosed(store, rec.state, "归档");

    // Gate 3: Current code workspace branch must match change.branch, clean & pushed (P0-2).
    assertArchiveCodeWorkspaceClean(ctx.repoRoot, ctx.branch, rec.state.branch);

    // Gate 4: All dependsOn Changes must resolve to latest `merged` with no pending `archived` (P0-13).
    const unmergedDeps: string[] = [];
    for (const depId of rec.state.dependsOn ?? []) {
      const depStatus = resolveDependencyStatus(store, depId);
      if (!depStatus.satisfied) {
        unmergedDeps.push(`\`${depId}\`(${depStatus.label})`);
      }
    }
    if (unmergedDeps.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `前置依赖尚未全部合入交付（merged），禁止归档：${unmergedDeps.join("、")}。`,
      });
    }

    // Gate 5: No active linked Spikes.
    const activeSpikes = store.activeSpikes.filter((s) => s.state.change === id);
    if (activeSpikes.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 仍有活跃关联 Spike，请先归档全部 Spike：${activeSpikes.map((s) => `\`${s.id}\``).join("、")}。`,
      });
    }

    // Gate 6: PR URL must be registered.
    const prUrl = rec.state.pr;
    if (!prUrl) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 尚未登记 PR，请先创建 PR 并运行 \`cli change register-pr --url <url>\`。`,
        nextCommand: `cli change register-pr --id ${id} --url <url>`,
      });
    }

    const archiveDirName = buildArchiveDirName(ctx.docDir, "changes", id);
    const archiveRelDir = `archive/changes/${archiveDirName}`;
    const archivedState: ChangeState = pruneEmptyKeys({
      ...rec.state,
      stage: "archive",
      status: "archived",
    });

    await moveAndPublishTrail({
      docDir: ctx.docDir,
      docBranch: ctx.workflow.documentRepo.branch,
      docRepository: ctx.workflow.documentRepo.repository,
      scope: makeActiveScope("change", id),
      fromRelDir: rec.relDir,
      toRelDir: archiveRelDir,
      jsonFileName: "change.json",
      originalState: { ...rec.state },
      nextState: archivedState,
      commitMessage: `${id}: archive Change (pending merge)`,
    });

    const archiveTrail = `${DOCS_REL_DIR}/${archiveRelDir}`;
    try {
      await runtime.platform.setPrDraft(prUrl, false, { cwd: ctx.repoRoot });
    } catch (err: unknown) {
      // P1-11: Exit code 2 uses SpecTrailError so `--json` strictly emits structured `{ ok: false, error }`!
      throw new SpecTrailError({
        code: "PLATFORM_ERROR",
        exitCode: 2,
        retryable: true,
        completedSteps: [`archived Change to ${archiveTrail}`, "published doc repo"],
        message: `已归档并发布 Change \`${id}\`（${archiveTrail}），但自动将 PR 转为非草稿失败：${(err as Error).message}。请手动在 PR 平台将 ${prUrl} 切换为 Ready for review。`,
      });
    }

    return {
      text: [
        `已归档 Change \`${id}\`（状态：\`archived\`，待合入）`,
        `- 归档 Trail：\`${archiveTrail}\``,
        `- PR：${prUrl}（已转为非草稿，等待评审合入）`,
      ].join("\n"),
      json: { change: archivedState, archiveTrail, pr: prUrl, prReadyMarked: true },
    };
  });
}

export async function changeCancel(argv: string[], runtime: CliRuntime): Promise<CommandOutput> {
  const parsed = parseFlags(argv, {
    id: { type: "string" },
    mode: { type: "string" },
    reason: { type: "string" },
  });
  assertNoExtraPositionals(parsed, 0);

  const mode = requireStringFlag(parsed, "mode", "delete|keep");
  if (mode !== "delete" && mode !== "keep") {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: `--mode 必须为 delete 或 keep，收到 "${mode}"。` });
  }
  const reason = getStringFlag(parsed, "reason")?.trim();
  if (mode === "keep" && !reason) {
    throw new SpecTrailError({ code: "INVALID_ARGS", message: "--mode keep 必须提供 --reason <取消原因>。" });
  }

  const explicitId = getStringFlag(parsed, "id");
  const targetScopes: DocScope[] = explicitId ? [makeActiveScope("change", explicitId)] : [];

  return withSyncedWorkspace(runtime.cwd, { targetScopes }, async (ctx) => {
    const id = resolveChangeId(explicitId, ctx.branch);
    const store = loadStore(ctx.docDir);
    assertStoreHealthy(store);
    const rec: StoredRecord<ChangeState> | undefined =
      findActiveChange(store, id) ?? store.archivedChanges.find((c) => c.id === id && c.state.status === "archived");
    if (!rec) {
      throw new SpecTrailError({ code: "NOT_FOUND", message: `未找到可取消的活跃或待合入 Change \`${id}\`。` });
    }

    const blockingChildren = [
      ...store.activeChanges.filter((c) => c.state.parent === id),
      ...store.archivedChanges.filter((c) => c.state.parent === id && c.state.status === "archived"),
    ];
    if (blockingChildren.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 下仍有活跃或待合入子项，请先处理或改挂：${blockingChildren.map((c) => `\`${c.id}\``).join("、")}。`,
      });
    }
    const blockingSpikes = store.activeSpikes.filter((s) => s.state.change === id);
    if (blockingSpikes.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 下仍有活跃关联 Spike，请先归档或解绑：${blockingSpikes.map((s) => `\`${s.id}\``).join("、")}。`,
      });
    }
    const inboundDeps = store.activeChanges.filter((c) => c.id !== id && (c.state.dependsOn ?? []).includes(id));
    if (inboundDeps.length > 0) {
      throw new SpecTrailError({
        code: "GATE_FAILED",
        message: `Change \`${id}\` 正被其他活跃 Change 依赖（dependsOn），请先解除依赖：${inboundDeps.map((c) => `\`${c.id}\``).join("、")}。`,
      });
    }

    const detachFromParent = () => {
      if (!rec.state.parent) return;
      const parentRec = findActiveChange(store, rec.state.parent);
      if (parentRec) updateChangeArrayField(parentRec, "children", "remove", id);
    };

    if (mode === "delete") {
      // P0-16: Verify BOTH `pr` AND all `previousPrs` are CLOSED (none OPEN or MERGED).
      const allPrs = [...new Set([rec.state.pr, ...(rec.state.previousPrs ?? [])].filter((u): u is string => Boolean(u)))];
      for (const prUrl of allPrs) {
        const prState = await runtime.platform.getPrState(prUrl, { cwd: ctx.repoRoot });
        if (prState.state !== "CLOSED") {
          throw new SpecTrailError({
            code: "GATE_FAILED",
            message: `Change \`${id}\` 关联的 PR 状态为 ${prState.state}（${prUrl}），--mode delete 要求全部已登记 PR（含历史 previousPrs）均已关闭且未向业务仓合入代码。`,
          });
        }
      }
      detachFromParent();
      removeDir(rec.absDir);
      return {
        text: [
          `已删除取消 Change \`${id}\``,
          `- 待清理分支：\`${rec.state.branch}\`（含远端 \`origin/${rec.state.branch}\`，请在发布文档仓并经用户确认后清理）`,
        ].join("\n"),
        json: { id, mode: "delete", branch: rec.state.branch },
      };
    }

    const next: ChangeState = pruneEmptyKeys({
      ...rec.state,
      status: "cancelled",
      cancelReason: reason,
    });
    let archiveDirName = rec.dirName;
    if (rec.archived) {
      writeJsonClean(rec.absJsonPath, next);
    } else {
      archiveDirName = buildArchiveDirName(ctx.docDir, "changes", id);
      const destAbs = join(ctx.docDir, "archive", "changes", archiveDirName);
      writeJsonClean(rec.absJsonPath, next);
      moveDir(rec.absDir, destAbs);
    }
    detachFromParent();

    const archiveTrail = `${DOCS_REL_DIR}/archive/changes/${archiveDirName}`;
    return {
      text: [
        `已取消 Change \`${id}\`（保留归档）`,
        `- 归档 Trail：\`${archiveTrail}\``,
        `- 原因：${reason}`,
        `- 待清理分支：\`${rec.state.branch}\`（含远端 \`origin/${rec.state.branch}\`，请在发布文档仓并经用户确认后清理）`,
      ].join("\n"),
      json: { change: next, mode: "keep", archiveTrail },
    };
  });
}
